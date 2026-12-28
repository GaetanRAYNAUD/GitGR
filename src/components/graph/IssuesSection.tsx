// Section « Issues » de la barre latérale : les issues ouvertes des remotes GitHub / GitLab du
// dépôt (toutes, les miennes, celles qui me mentionnent), filtrables par étiquette et par jalon
// (parmi ceux des issues lues). Clic : vue de l'issue à la place du graphe. Sans compte
// connecté : une ligne qui invite à en connecter un. Rien n'est lu tant que la section est
// masquée (le parent ne la monte pas).

import { useEffect, useState } from "react";
import { personLabel } from "../../lib/format";
import { useTranslation } from "react-i18next";
import { PROVIDER_NAMES } from "../../lib/providers";
import type { TFunction } from "i18next";
import { api } from "../../lib/api";
import { onRadioGroupKeyDown, radioTabIndex } from "../../lib/radioKeys";
import { errorMessage } from "../../lib/errors";
import { sectionKey } from "../../lib/layout";
import type { IssueSummary, RepoUi } from "../../lib/types";
import { useApp } from "../../store/app";
import { useGraph } from "../../store/graph";
import { type IssueFilter, LIST_LIMIT, listKey, useIssueDialog, useIssues } from "../../store/issues";
import { pullCtxKey, type PullContext } from "../../store/pullList";
import { openContextMenu, openMenuBelow, type MenuItem } from "../ContextMenu";
import { Icon } from "../Icon";
import { sectionItems } from "./sidebarMenu";
import { PersonAvatar } from "../PersonAvatar";
import { AccountAlert, openRemoteAccounts } from "./AccountAlert";
import { copyIssueLink, createIssueBranch } from "./IssueView";
import { ResizableBlock } from "../Splitter";
import { copyGitgrLink } from "../../store/links";

export const ISSUES_SECTION = "issues";
const FILTERS: IssueFilter[] = ["all", "mine", "mentioned"];

export function issueMenu(t: TFunction, path: string, ctx: PullContext, issue: IssueSummary): MenuItem[] {
  return [
    { header: `#${issue.number}` },
    { label: t("issues.view"), onClick: () => useIssues.getState().show(path, ctx, issue.number) },
    { label: t("issues.branch"), onClick: () => void createIssueBranch(path, issue.number, issue.title) },
    "sep",
    { label: t("issues.openForge", { provider: PROVIDER_NAMES[ctx.kind] }), onClick: () => void api.openUrl(issue.url).catch(() => {}) },
    { label: t("pr.copy"), onClick: () => copyIssueLink(issue.url) },
    { label: t("links.copy"), title: t("links.copyHint"), onClick: () => copyGitgrLink(ctx, "issue", issue.number) },
  ];
}

export function IssuesSection({ path, contexts, query, ui }: { path: string; contexts: PullContext[]; query: string; ui: RepoUi }) {
  const { t } = useTranslation();
  const setUi = useApp((s) => s.setRepoUi);
  const lists = useIssues((s) => s.lists);
  const ensure = useIssues((s) => s.ensure);
  const opened = useIssues((s) => s.open[path]);
  // Décidé le 28/11 : les miennes d'abord (celles qu'on a à traiter).
  const [filter, setFilter] = useState<IssueFilter>("mine");
  /** Étiquette choisie (nom) : seulement les issues qui la portent. */
  const [label, setLabel] = useState<string | null>(null);
  /** Jalon choisi (titre) : seulement ses issues. */
  const [milestone, setMilestone] = useState<string | null>(null);
  /** Les fermées au lieu des ouvertes. */
  const [closed, setClosed] = useState(false);
  const withAccount = contexts.filter((c) => c.account);
  const keys = withAccount.map((c) => listKey(c, filter, closed)).join("\n");
  // Relue aussi à chaque nouvel état des refs (fetch, fetch automatique), au plus toutes les
  // deux minutes (cf. store/issues).
  const refs = useGraph((s) => s.graphs[path]?.refs);
  useEffect(() => {
    for (const c of withAccount) void ensure(c, filter, false, closed);
    // `keys` résume les contextes et le filtre.
  }, [keys, refs]);

  const open = query !== "" || !ui.collapsed.includes(ISSUES_SECTION);
  const name = t("issues.section");
  const toggleOpen = () => setUi(path, { ...ui, collapsed: open ? [...ui.collapsed, ISSUES_SECTION] : ui.collapsed.filter((k) => k !== ISSUES_SECTION) });
  const headMenu = (e: React.MouseEvent) =>
    openContextMenu(e, [
      ...(withAccount.length ? [{ label: t("issues.new"), onClick: () => useIssueDialog.getState().show(path, withAccount[0]?.remote ?? null) }, "sep" as const] : []),
      { label: t(open ? "sidebar.collapse" : "sidebar.expand"), onClick: toggleOpen },
      ...sectionItems(t, path, ISSUES_SECTION),
    ]);
  const filtered = closed || !!label || !!milestone;
  const head = (count: number | null) => (
    <button
      className="section-btn pulls-toggle"
      role="treeitem"
      aria-level={1}
      aria-expanded={open}
      data-ti={`section:${ISSUES_SECTION}`}
      onClick={toggleOpen}
      onContextMenu={headMenu}
    >
      <Icon name="chevron" size={13} className={open ? "chev" : "chev closed"} />
      <span className="section-icon">
        <Icon name="comment" size={15} />
      </span>
      <span className="section-name">{name}</span>
      {count !== null && (
        // Filtres actifs (fermées, étiquette, jalon) : dits au compteur, visibles section repliée.
        <span className="section-count" aria-label={filtered ? t("issues.countFiltered", { count }) : undefined}>
          {count}
          {filtered && (
            <span className="section-filtered" aria-hidden="true" title={t("issues.filteredHint")}>
              <Icon name="filter" size={10} />
            </span>
          )}
        </span>
      )}
    </button>
  );

  // Aucun compte connecté pour ces remotes : une ligne qui invite à en connecter un (comme les
  // PR / MR), sans compteur, filtres ni actualiser. Rien n'est lu.
  if (!withAccount.length) {
    if (query || !contexts.length) return null;
    return (
      <div className="side-group issues-group">
        <div className="section-h pulls-head">
          {head(null)}
          <AccountAlert path={path} contexts={contexts} errors={[]} />
        </div>
        {open && (
          <p className="side-empty pulls-invite">
            {t("issues.noAccount", { provider: [...new Set(contexts.map((c) => PROVIDER_NAMES[c.kind]))].join(" / ") })}{" "}
            <button className="link" onClick={() => openRemoteAccounts(path, contexts[0])}>
              {t("pr.manageAccounts")}
            </button>
          </p>
        )}
      </div>
    );
  }
  const q = query.toLowerCase();
  const groups = withAccount.map((ctx) => {
    const entry = lists[listKey(ctx, filter, closed)];
    const issues = (entry?.list ?? []).filter(
      (i) =>
        (!q || i.title.toLowerCase().includes(q) || String(i.number) === q.replace(/^#/, "")) &&
        (!label || i.labels.some((l) => l.name === label)) &&
        (!milestone || i.milestone === milestone),
    );
    return { ctx, entry, issues };
  });
  const loaded = groups.flatMap((g) => g.entry?.list ?? []);
  const milestones = [...new Set([...loaded.flatMap((i) => (i.milestone ? [i.milestone] : [])), ...(milestone ? [milestone] : [])])].sort((a, b) =>
    a.localeCompare(b),
  );
  // Étiquettes des issues lues (toutes forges), triées ; la choisie reste proposée.
  const labels = [...new Set([...groups.flatMap((g) => (g.entry?.list ?? []).flatMap((i) => i.labels.map((l) => l.name))), ...(label ? [label] : [])])].sort(
    (a, b) => a.localeCompare(b),
  );
  // Couleur de chaque étiquette (forge), pour la pastille du menu.
  const labelColors = new Map(groups.flatMap((g) => (g.entry?.list ?? []).flatMap((i) => i.labels.map((l) => [l.name, `#${l.color}`] as const))));
  const total = groups.reduce((n, g) => n + g.issues.length, 0);
  if (q && total === 0) return null;
  const loading = groups.some((g) => g.entry?.loading);
  const gitlab = withAccount.some((c) => c.kind === "gitlab");

  return (
    <div className="side-group issues-group">
      <div className="section-h pulls-head">
        {head(total)}
        <AccountAlert path={path} contexts={withAccount} errors={groups.map((g) => g.entry?.error)} />
        <button
          className="icon-btn pulls-refresh"
          aria-label={t("issues.new")}
          title={t("issues.new")}
          onClick={() => useIssueDialog.getState().show(path, withAccount[0]?.remote ?? null)}
        >
          <Icon name="plus" size={13} />
        </button>
        <button
          className={loading ? "icon-btn pulls-refresh running" : "icon-btn pulls-refresh"}
          aria-label={t("issues.refresh")}
          title={t("issues.refresh")}
          disabled={loading}
          onClick={() => withAccount.forEach((c) => void ensure(c, filter, true, closed))}
        >
          <Icon name="fetch" size={13} />
        </button>
      </div>
      {open && (
        <ResizableBlock repo={path} layoutKey={sectionKey(ISSUES_SECTION)} label={t("layout.section", { name })} className="side-content">
          <div className="pull-filters" role="group" aria-label={t("issues.filter")}>
            {/* Choix exclusif : un seul arrêt de tabulation, flèches pour changer. */}
            <span className="pull-filter-radios attached" role="radiogroup" aria-label={t("issues.filterWho")} onKeyDown={onRadioGroupKeyDown}>
              {FILTERS.map((f) => {
                // GitLab n'a pas de filtre de mention : la réserve est dite, pas seulement survolée.
                const hint = f === "mentioned" && gitlab ? t("issues.mentionedHint") : undefined;
                return (
                  <button
                    key={f}
                    className={filter === f ? "on" : undefined}
                    role="radio"
                    aria-checked={filter === f}
                    tabIndex={radioTabIndex(filter === f, false, true)}
                    title={hint}
                    aria-description={hint}
                    onClick={() => setFilter(f)}
                  >
                    {t(`issues.filters.${f}`)}
                  </button>
                );
              })}
            </span>
            {/* Deuxième ligne, d'une autre forme : une case (fermées) et des listes (étiquette,
                jalon), qui s'ajoutent au choix exclusif au-dessus. */}
            <span className="pull-filter-more">
            <label className="pull-filter-check" title={t("issues.closedHint")}>
              <input type="checkbox" checked={closed} onChange={() => setClosed((v) => !v)} />
              {t("issues.closedFilter")}
            </label>
            {labels.length > 0 && (
              <button
                className={label ? "on pull-filter-pick" : "pull-filter-pick"}
                aria-haspopup="menu"
                aria-label={label ? t("issues.labelChosen", { label }) : t("issues.labelFilter")}
                title={label ?? t("issues.labelHint")}
                onClick={(e) =>
                  openMenuBelow(e.currentTarget, [
                    { label: t("issues.labelAll"), checked: label === null, onClick: () => setLabel(null) },
                    "sep",
                    ...labels.map((l): MenuItem => ({ label: l, checked: l === label, swatch: labelColors.get(l) ?? null, onClick: () => setLabel(l) })),
                  ])
                }
              >
                <span className="pull-filter-text">{label ? t("issues.labelChosen", { label }) : t("issues.labelFilter")}</span>
                <Icon name="chevron" size={10} />
              </button>
            )}
            {milestones.length > 0 && (
              <button
                className={milestone ? "on pull-filter-pick" : "pull-filter-pick"}
                aria-haspopup="menu"
                aria-label={milestone ? t("issues.milestoneChosen", { milestone }) : t("issues.milestoneFilter")}
                title={milestone ?? t("issues.milestoneHint")}
                onClick={(e) =>
                  openMenuBelow(e.currentTarget, [
                    { label: t("issues.milestoneAll"), checked: milestone === null, onClick: () => setMilestone(null) },
                    "sep",
                    ...milestones.map((m): MenuItem => ({ label: m, checked: m === milestone, onClick: () => setMilestone(m) })),
                  ])
                }
              >
                <span className="pull-filter-text">{milestone ? t("issues.milestoneChosen", { milestone }) : t("issues.milestoneFilter")}</span>
                <Icon name="chevron" size={10} />
              </button>
            )}
            </span>
          </div>
          {groups.map(({ ctx, entry, issues }) => (
            <div key={pullCtxKey(ctx)} className="pull-group">
              {withAccount.length > 1 && <div className="pull-group-h">{ctx.remote}</div>}
              {/* Au-dessus de la liste déjà lue, qui reste affichée. */}
              {entry?.error && (
                <p className="side-empty" role="alert">
                  {errorMessage(t, entry.error)}{" "}
                  <button className="link" onClick={() => void ensure(ctx, filter, true, closed)}>
                    {t("prv.retry")}
                  </button>
                </p>
              )}
              {!entry?.list ? (
                !entry?.error && <p className="side-empty">{t("issues.loading")}</p>
              ) : issues.length === 0 ? (
                <p className="side-empty">
                  {label || milestone
                    ? t("issues.emptyFiltered")
                    : closed
                      ? t(filter === "mentioned" && ctx.kind === "gitlab" ? "issues.emptyClosed.mentionedGitlab" : `issues.emptyClosed.${filter}`)
                      : filter === "mentioned" && ctx.kind === "gitlab"
                        ? t("issues.empty.mentionedGitlab")
                        : t(`issues.empty.${filter}`)}
                </p>
              ) : (
                <ul role="group">
                  {issues.map((i) => {
                    const sel = opened?.number === i.number && pullCtxKey(opened.ctx) === pullCtxKey(ctx);
                    return (
                      <li key={i.number} role="none">
                        <button
                          className={sel ? "side-item pull-item sel" : "side-item pull-item"}
                          role="treeitem"
                          aria-level={2}
                          aria-selected={sel}
                          data-ti={`issue:${pullCtxKey(ctx)}#${i.number}`}
                          data-ti-parent={`section:${ISSUES_SECTION}`}
                          onClick={() => useIssues.getState().show(path, ctx, i.number)}
                          onContextMenu={(e) => openContextMenu(e, issueMenu(t, path, ctx, i))}
                          title={`#${i.number} ${i.title}${i.author ? `\n${personLabel(i.author)}` : ""}`}
                        >
                          {i.author && <PersonAvatar ctx={{ kind: ctx.kind, url: ctx.url, account: ctx.account }} person={i.author} size={16} />}
                          <span className="pull-num mono">#{i.number}</span>
                          <span className="side-label">{i.title}</span>
                          {i.comments > 0 && (
                            <span className="side-meta">
                              <span aria-hidden="true">{i.comments}</span>
                              <span className="visually-hidden">{t("issues.comments", { count: i.comments })}</span>
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {/* Une seule page lue : GitHub / GitLab en a peut-être d'autres, plus anciennes. */}
              {(entry?.list?.length ?? 0) >= LIST_LIMIT && (
                <p className="side-empty">{t("issues.truncated", { count: LIST_LIMIT, provider: PROVIDER_NAMES[ctx.kind] })}</p>
              )}
            </div>
          ))}
        </ResizableBlock>
      )}
    </div>
  );
}
