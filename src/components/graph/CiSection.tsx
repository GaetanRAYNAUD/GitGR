// Section « CI » de la barre latérale : les dernières exécutions de CI de chaque remote qui a un
// compte (toutes branches), avec leur état. Clic : l'écran des exécutions, ouvert sur celle-ci
// (ses jobs et le journal) ; clic droit : ouvrir sur la forge, montrer le commit. Repliée
// d'office ; les exécutions sont celles que lit déjà le graphe (une requête par remote).

import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { sectionKey } from "../../lib/layout";
import { PROVIDER_NAMES } from "../../lib/providers";
import type { CiRun, RepoUi } from "../../lib/types";
import { useApp } from "../../store/app";
import { runTitle, useCiDispatch, useCiRuns } from "../../store/ciRuns";
import { watchItem, watchOf } from "../../store/ciWatch";
import { useGraph } from "../../store/graph";
import { pullCtxKey, type PullContext } from "../../store/pullList";
import { useCiView } from "../../store/range";
import { openContextMenu, type MenuItem } from "../ContextMenu";
import { Icon } from "../Icon";
import { sectionItems } from "./sidebarMenu";
import { AccountAlert } from "./AccountAlert";
import { ResizableBlock } from "../Splitter";
import { CI_ICONS } from "./CiView";
import { useCommitWhen } from "./viewKit";
import { copyGitgrLink } from "../../store/links";

export const CI_SECTION = "ci";
/** Marque « dépliée » dans `RepoUi.collapsed` : repliée d'office, comme les releases. */
const OPEN_MARK = "ci:open";
/** Exécutions montrées par remote (les autres : « Toutes les exécutions »). */
const SHOWN = 8;

const runName = (t: TFunction, r: CiRun) => runTitle(t, r);

function runMenu(t: TFunction, path: string, ctx: PullContext, r: CiRun): MenuItem[] {
  return [
    { header: runName(t, r) },
    { label: t("ci.jobs"), onClick: () => useCiView.getState().show(path, null, { remote: ctx.remote, run: r.id }) },
    { label: t("ci.open", { provider: PROVIDER_NAMES[ctx.kind] }), disabled: !r.url, onClick: () => r.url && void api.openUrl(r.url).catch(() => {}) },
    { label: t("links.copy"), title: t("links.copyHint"), onClick: () => copyGitgrLink(ctx, "run", r.id) },
    {
      label: t("ci.showCommit"),
      onClick: () =>
        void useGraph
          .getState()
          .reveal(path, r.sha)
          .then((ok) => ok || useApp.getState().notify(t("ci.notInGraph"))),
    },
    watchItem(watchOf(path, ctx, r), r.state),
  ];
}

export function CiSection({ path, contexts, query, ui }: { path: string; contexts: PullContext[]; query: string; ui: RepoUi }) {
  const { t } = useTranslation();
  const { when: whenOf, full } = useCommitWhen();
  const setUi = useApp((s) => s.setRepoUi);
  const lists = useCiRuns((s) => s.lists);
  const ensure = useCiRuns((s) => s.ensure);
  const withAccount = contexts.filter((c) => c.account);
  const expanded = ui.collapsed.includes(OPEN_MARK);
  const openedRun = useCiView((s) => s.current[path]);
  const open = query !== "" || expanded;
  const keys = withAccount.map(pullCtxKey).join("\n");
  const refs = useGraph((s) => s.graphs[path]?.refs);
  useEffect(() => {
    if (expanded) for (const c of withAccount) void ensure(c);
    // `keys` résume les contextes ; relue avec les refs (un push lance une exécution).
  }, [keys, expanded, refs]);

  if (!withAccount.length) return null;
  const q = query.toLowerCase();
  const groups = withAccount.map((ctx) => {
    const entry = lists[pullCtxKey(ctx)];
    const all = entry?.list ?? [];
    const items = (q ? all.filter((r) => [runName(t, r), r.title ?? "", r.branch ?? ""].some((x) => x.toLowerCase().includes(q))) : all).slice(0, SHOWN);
    return { ctx, entry, items };
  });
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  if (q && total === 0) return null;
  const name = t("ci.section");
  const toggleOpen = () => setUi(path, { ...ui, collapsed: expanded ? ui.collapsed.filter((k) => k !== OPEN_MARK) : [...ui.collapsed, OPEN_MARK] });
  const loaded = groups.every((g) => g.entry?.list);
  const loading = groups.some((g) => g.entry?.loading);
  const multi = withAccount.length > 1;
  const showAll = (remote?: string) => useCiView.getState().show(path, null, remote ? { remote } : undefined);
  const runState = (s: string) => t(`ci.state.${s}`, { defaultValue: s });

  return (
    <div className="side-group">
      <div className="section-h pulls-head">
        <button
          className="section-btn pulls-toggle"
          role="treeitem"
          aria-level={1}
          aria-expanded={open}
          data-ti={`section:${CI_SECTION}`}
          onClick={toggleOpen}
          onContextMenu={(e) =>
            openContextMenu(e, [
              { label: t("ci.showAll"), onClick: () => showAll() },
              {
                label: t(withAccount[0].kind === "gitlab" ? "ci.dispatch.openPipeline" : "ci.dispatch.open"),
                onClick: () => useCiDispatch.getState().show(path, withAccount[0].remote),
              },
              { label: t("ci.refresh"), onClick: () => withAccount.forEach((c) => void ensure(c, true)) },
              "sep",
              { label: t(open ? "sidebar.collapse" : "sidebar.expand"), onClick: toggleOpen },
              ...sectionItems(t, path, CI_SECTION),
            ])
          }
        >
          <Icon name="chevron" size={13} className={open ? "chev" : "chev closed"} />
          <span className="section-icon">
            <Icon name="ci" size={15} />
          </span>
          <span className="section-name">{name}</span>
        </button>
        <AccountAlert path={path} contexts={withAccount} errors={groups.map((g) => g.entry?.error)} />
        {/* Actualiser visible, comme dans la section des issues (pas seulement au clic droit). */}
        <button
          className={loading ? "icon-btn pulls-refresh running" : "icon-btn pulls-refresh"}
          aria-label={t("ci.refresh")}
          title={t("ci.refresh")}
          disabled={loading}
          onClick={() => withAccount.forEach((c) => void ensure(c, true))}
        >
          <Icon name="fetch" size={13} />
        </button>
      </div>
      {open && (
        <ResizableBlock repo={path} layoutKey={sectionKey(CI_SECTION)} label={t("layout.section", { name })} className="side-content">
          {loading && !loaded && (
            <p className="side-empty" role="status">
              {t("ci.loading")}
            </p>
          )}
          {groups.map(({ ctx, entry, items }) => (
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
              {entry?.list && entry.list.length === 0 && <p className="side-empty">{t("ci.empty")}</p>}
              <ul role="group" aria-label={multi ? `${name} · ${ctx.remote}` : name}>
                {items.map((r) => {
                  const label = runName(t, r);
                  // Exécution ouverte au centre : marquée, comme une issue ou une release ouverte.
                  const sel = openedRun?.run === r.id && openedRun.remote === ctx.remote;
                  // Le titre du commit distingue deux exécutions d'un même workflow.
                  const text = r.title ? `${label} · ${r.title}` : label;
                  return (
                    <li key={r.id} role="none">
                      <button
                        className={sel ? "side-item ci-item sel" : "side-item ci-item"}
                        aria-selected={sel}
                        role="treeitem"
                        aria-level={2}
                        data-ti={`ci:${pullCtxKey(ctx)}:${r.id}`}
                        data-ti-parent={`section:${CI_SECTION}`}
                        style={{ "--depth": 0 } as React.CSSProperties}
                        aria-label={`${label}, ${runState(r.state)}`}
                        aria-description={[r.title, r.branch, whenOf(r.created)].filter(Boolean).join(", ")}
                        title={[`${label} · ${runState(r.state)}`, r.title, r.branch, full(r.created), t("ci.openHint")].filter(Boolean).join("\n")}
                        onClick={() => useCiView.getState().show(path, null, { remote: ctx.remote, run: r.id })}
                        onContextMenu={(e) => openContextMenu(e, runMenu(t, path, ctx, r))}
                      >
                        <span className={`ci-dot ci-${r.state}`} aria-hidden="true">
                          <Icon name={CI_ICONS[r.state] ?? "commit"} size={12} />
                        </span>
                        <span className="side-label">{text}</span>
                        {r.branch && <span className="side-meta mono ci-item-branch">{r.branch}</span>}
                      </button>
                    </li>
                  );
                })}
                {entry?.list && entry.list.length > 0 && !q && (
                  <li role="none">
                    <button
                      className="side-item ci-item ci-more"
                      role="treeitem"
                      aria-level={2}
                      data-ti={`ci:${pullCtxKey(ctx)}:all`}
                      data-ti-parent={`section:${CI_SECTION}`}
                      style={{ "--depth": 0 } as React.CSSProperties}
                      onClick={() => showAll(ctx.remote)}
                    >
                      <span className="side-label">{t("ci.showAll")}</span>
                    </button>
                  </li>
                )}
              </ul>
            </div>
          ))}
        </ResizableBlock>
      )}
    </div>
  );
}
