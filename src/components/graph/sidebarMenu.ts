// Configuration du panneau de gauche d'un dépôt (sections masquées, repliées, hauteurs) : masquer une
// section depuis son menu, et appliquer la configuration aux autres dépôts du groupe.

import type { TFunction } from "i18next";
import { groupOf } from "../../lib/groups";
import type { RepoUi } from "../../lib/types";
import { useApp } from "../../store/app";
import type { MenuItem } from "../ContextMenu";
import { DEFAULT_REPO_UI } from "./RefsSidebar";

/** Dossier de branches replié (`local/feature`) : propre à son dépôt, jamais repris ailleurs. */
const isFolder = (key: string) => key.includes("/");

/** Sections de `from` (masquées, repliées, hauteurs) appliquées à `to` : le reste de `to`
 *  (dossiers repliés, options du commit, auto-stash) ne change pas. */
export function withSections(to: RepoUi, from: RepoUi): RepoUi {
  const next: RepoUi = { ...to, hidden: [...from.hidden], collapsed: [...from.collapsed.filter((k) => !isFolder(k)), ...to.collapsed.filter(isFolder)] };
  if (from.heights) next.heights = { ...from.heights };
  else delete next.heights;
  return next;
}

/** Applique le panneau de gauche de `path` aux autres dépôts de son groupe, avec « Annuler ». */
function applyToGroup(t: TFunction, path: string) {
  const app = useApp.getState();
  const g = groupOf(app.groups, path);
  if (!g) return;
  const uiOf = (p: string) => useApp.getState().repoUi[p] ?? DEFAULT_REPO_UI;
  const others = g.repos.filter((p) => p !== path);
  const before = others.map((p) => [p, uiOf(p)] as const);
  for (const p of others) app.setRepoUi(p, withSections(uiOf(p), uiOf(path)));
  app.notify(t("sidebar.groupApplied", { count: others.length, group: g.name }), true, [
    { label: t("groups.undo"), onClick: () => before.forEach(([p, ui]) => useApp.getState().setRepoUi(p, withSections(uiOf(p), ui))) },
  ]);
}

/** « Appliquer aux autres dépôts du groupe » ; `null` hors d'un groupe, ou seul dans le sien. */
export function applyToGroupItem(t: TFunction, path: string): { label: string; title: string; onClick: () => void } | null {
  const g = groupOf(useApp.getState().groups, path);
  if (!g || g.repos.length < 2) return null;
  return { label: t("sidebar.applyToGroup"), title: t("sidebar.applyToGroupHint", { group: g.name }), onClick: () => applyToGroup(t, path) };
}

/** Fin du menu d'un en-tête de section : la masquer, et appliquer le panneau au groupe. */
export function sectionItems(t: TFunction, path: string, key: string): MenuItem[] {
  const ui = useApp.getState().repoUi[path] ?? DEFAULT_REPO_UI;
  const group = applyToGroupItem(t, path);
  return [
    { label: t("sidebar.hideSection"), onClick: () => useApp.getState().setRepoUi(path, { ...ui, hidden: [...ui.hidden, key] }) },
    ...(group ? [group] : []),
  ];
}
