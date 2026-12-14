// Section « Releases » de la barre latérale : les releases GitHub / GitLab des remotes qui ont
// un compte (30 plus récentes), avec leur état (brouillon, pré-version, à venir, la dernière) et
// leur date. Clic : la release à la place du graphe (cf. ReleaseView) ; clic droit : l'ouvrir dans
// le navigateur, copier le lien, montrer le tag dans le graphe. Repliée d'office : rien n'est lu tant qu'elle n'est pas dépliée.

import { PROVIDER_NAMES } from "../../lib/providers";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { sectionKey } from "../../lib/layout";
import type { ReleaseSummary, RepoUi } from "../../lib/types";
import { useApp } from "../../store/app";
import { useGraph } from "../../store/graph";
import { pullCtxKey, type PullContext } from "../../store/pullList";
import { latestRelease, useReleases } from "../../store/releases";
import { openContextMenu, type MenuItem } from "../ContextMenu";
import { Icon } from "../Icon";
import { AccountAlert } from "./AccountAlert";
import { ResizableBlock } from "../Splitter";
import { useCommitWhen } from "./viewKit";

export const RELEASES_SECTION = "releases";
/** Marque « dépliée » dans `RepoUi.collapsed` : la section est repliée d'office (les autres le
 *  sont par leur clé), pour ne rien lire chez qui ne s'en sert pas. */
const OPEN_MARK = "releases:open";

function releaseMenu(t: TFunction, path: string, ctx: PullContext, r: ReleaseSummary): MenuItem[] {
  const tag = useGraph.getState().graphs[path]?.refs?.refs.find((x) => x.kind === "tag" && x.short === r.tag);
  return [
    { header: r.name },
    { label: t("releases.view"), onClick: () => useReleases.getState().show(path, ctx, r) },
    { label: t("ci.open", { provider: PROVIDER_NAMES[ctx.kind] }), onClick: () => void api.openUrl(r.url).catch(() => {}) },
    { label: t("pr.copy"), onClick: () => void navigator.clipboard?.writeText(r.url).catch(() => {}) },
    "sep",
    {
      label: t("releases.showTag", { tag: r.tag }),
      disabled: !tag,
      title: tag ? undefined : t("releases.tagMissing", { tag: r.tag }),
      onClick: () => tag && void useGraph.getState().reveal(path, tag.target),
    },
  ];
}

export function ReleasesSection({ path, contexts, query, ui }: { path: string; contexts: PullContext[]; query: string; ui: RepoUi }) {
  const { t } = useTranslation();
  const { when: whenOf, full } = useCommitWhen();
  const setUi = useApp((s) => s.setRepoUi);
  const lists = useReleases((s) => s.lists);
  const opened = useReleases((s) => s.open[path]);
  const ensure = useReleases((s) => s.ensure);
  const withAccount = contexts.filter((c) => c.account);
  const expanded = ui.collapsed.includes(OPEN_MARK);
  // Un filtre montre ce qui a déjà été lu, sans rien lire de plus (dépliée seulement par l'utilisateur).
  const open = query !== "" || expanded;
  const keys = withAccount.map(pullCtxKey).join("\n");
  const refs = useGraph((s) => s.graphs[path]?.refs);
  useEffect(() => {
    if (expanded) for (const c of withAccount) void ensure(c);
    // `keys` résume les contextes ; relue avec les refs (un tag poussé, une release créée).
  }, [keys, expanded, refs]);

  if (!withAccount.length) return null;
  const q = query.toLowerCase();
  const groups = withAccount.map((ctx) => {
    const entry = lists[pullCtxKey(ctx)];
    const all = entry?.list ?? [];
    const latest = latestRelease(all);
    const items = all.filter((r) => !q || r.name.toLowerCase().includes(q) || r.tag.toLowerCase().includes(q));
    return { ctx, entry, items, latest };
  });
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  // Filtre : seulement si la section a déjà été lue et contient un résultat.
  if (q && total === 0) return null;
  const name = t("releases.section");
  const toggleOpen = () => setUi(path, { ...ui, collapsed: expanded ? ui.collapsed.filter((k) => k !== OPEN_MARK) : [...ui.collapsed, OPEN_MARK] });
  const loaded = groups.every((g) => g.entry?.list);
  const loading = groups.some((g) => g.entry?.loading);
  const multi = withAccount.length > 1;

  return (
    <div className="side-group">
      <div className="section-h pulls-head">
        <button
          className="section-btn pulls-toggle"
          role="treeitem"
          aria-level={1}
          aria-expanded={open}
          data-ti={`section:${RELEASES_SECTION}`}
          onClick={toggleOpen}
          onContextMenu={(e) =>
            openContextMenu(e, [
              { label: t("releases.refresh"), onClick: () => withAccount.forEach((c) => void ensure(c, true)) },
              "sep",
              { label: t(open ? "sidebar.collapse" : "sidebar.expand"), onClick: toggleOpen },
              { label: t("sidebar.hideSection"), onClick: () => setUi(path, { ...ui, hidden: [...ui.hidden, RELEASES_SECTION] }) },
            ])
          }
        >
          <Icon name="chevron" size={13} className={open ? "chev" : "chev closed"} />
          <span className="section-icon">
            <Icon name="tag" size={15} />
          </span>
          <span className="section-name">{name}</span>
          {open && loaded && <span className="section-count">{total}</span>}
        </button>
        <AccountAlert path={path} contexts={withAccount} errors={groups.map((g) => g.entry?.error)} />
        {/* Actualiser visible, comme dans la section des issues (pas seulement au clic droit). */}
        <button
          className={loading ? "icon-btn pulls-refresh running" : "icon-btn pulls-refresh"}
          aria-label={t("releases.refresh")}
          title={t("releases.refresh")}
          disabled={loading}
          onClick={() => withAccount.forEach((c) => void ensure(c, true))}
        >
          <Icon name="fetch" size={13} />
        </button>
      </div>
      {open && (
        <ResizableBlock layoutKey={sectionKey(RELEASES_SECTION)} label={t("layout.section", { name })} className="side-content">
          {loading && !loaded && (
            <p className="side-empty" role="status">
              {t("releases.loading")}
            </p>
          )}
          {groups.map(({ ctx, entry, items, latest }) => (
            <div key={pullCtxKey(ctx)}>
              {multi && <div className="side-subhead">{ctx.remote}</div>}
              {entry?.error && (
                <p className="side-empty" role="alert">
                  {errorMessage(t, entry.error)}{" "}
                  <button className="link" onClick={() => void ensure(ctx, true)}>
                    {t("errors.retry")}
                  </button>
                </p>
              )}
              {entry?.list && entry.list.length === 0 && <p className="side-empty">{t("releases.none")}</p>}
              <ul role="group" aria-label={multi ? `${name} · ${ctx.remote}` : name}>
                {items.map((r) => {
                  const state = r === latest ? t("releases.latest") : r.state === "published" ? null : t(`releases.state.${r.state}`);
                  const when = r.at ? whenOf(r.at) : null;
                  const on = !!opened && opened.id === r.id && pullCtxKey(opened.ctx) === pullCtxKey(ctx);
                  return (
                    <li key={`${r.tag}|${r.url}`} role="none">
                      <button
                        className={["side-item release-item", r.state === "draft" && "draft", on && "sel"].filter(Boolean).join(" ")}
                        aria-selected={on}
                        role="treeitem"
                        aria-level={2}
                        data-ti={`release:${pullCtxKey(ctx)}:${r.tag}`}
                        data-ti-parent={`section:${RELEASES_SECTION}`}
                        style={{ "--depth": 0 } as React.CSSProperties}
                        aria-label={r.name}
                        aria-description={[state, r.name !== r.tag ? r.tag : null, when, r.author].filter(Boolean).join(", ")}
                        // Le nom d'abord : coupé dans une barre étroite, il reste lisible au survol.
                        title={[
                          r.name,
                          r.name !== r.tag ? r.tag : null,
                          r.at ? full(r.at) : null,
                          r.author ? t("releases.by", { author: r.author }) : null,
                          t("releases.openHint"),
                        ]
                          .filter(Boolean)
                          .join("\n")}
                        onClick={() => useReleases.getState().show(path, ctx, r)}
                        onContextMenu={(e) => openContextMenu(e, releaseMenu(t, path, ctx, r))}
                      >
                        <span className="side-label">{r.name}</span>
                        {state && <span className={r === latest ? "release-state latest" : "release-state"}>{state}</span>}
                        {/* Barre étroite : la date cède la place à l'état (elle reste dans l'infobulle). */}
                        {when && !state && <span className="side-meta">{when}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </ResizableBlock>
      )}
    </div>
  );
}
