// Menus des dépôts et des groupes, partagés par la barre d'onglets, la deuxième barre (dépôts
// d'un groupe) et l'accueil : un dépôt garde les mêmes actions qu'il soit seul ou dans un
// groupe. Défaire un groupe ou en retirer un dépôt se rattrape (« Annuler » dans le message).

import type { TFunction } from "i18next";
import { api, errorCode } from "../lib/api";
import { groupKey, nextGroupName } from "../lib/groups";
import type { AgentLevel, RepoGroup } from "../lib/types";
import { authorized, inheritedLevel, repoLabel, useAgents } from "../store/agents";
import { repoColor, repoName, useApp } from "../store/app";
import { useDialogs } from "../store/dialogs";
import { branchGroup, commitGroup, fetchGroup, pullGroup, pushGroup, stageGroup, switchGroup } from "../store/groupOps";
import { openRepoAsking } from "../store/openRepo";
import { useOps } from "../store/ops";
import { useProfiles } from "../store/profiles";
import type { MenuItem } from "./ContextMenu";
import { DEFAULT_REPO_UI } from "./graph/RefsSidebar";

/** Couleur d'un groupe : la sienne, sinon une couleur automatique qu'aucun de ses dépôts (à
 *  couleur automatique) n'a déjà, pour ne pas confondre le groupe et un de ses membres. */
export function groupColor(g: RepoGroup): string {
  if (g.color !== undefined) return repoColor(groupKey(g.id), g.color);
  const repos = useApp.getState().repos;
  const used = new Set(g.repos.filter((p) => repos.find((r) => r.path === p)?.color === undefined).map((p) => repoColor(p)));
  const own = repoColor(groupKey(g.id));
  if (!used.has(own)) return own;
  for (let i = 0; i < 4; i++) if (!used.has(`var(--l${i})`)) return `var(--l${i})`;
  return own;
}

/** Niveau d'accès des agents dans un dépôt : le général, ou un des trois niveaux. */
export function agentLevelItems(t: TFunction, path: string): MenuItem[] {
  const app = useApp.getState();
  const own = app.settings.agentRepoLevels?.[path] ?? null;
  const inherited = inheritedLevel(path);
  const choose = (level: AgentLevel | null) => {
    const levels = { ...useApp.getState().settings.agentRepoLevels };
    const before = levels[path] ?? null;
    if (level) levels[path] = level;
    else delete levels[path];
    app.updateSettings({ agentRepoLevels: levels });
    // « Tout, sans confirmation » retire les garde-fous : dit, avec « Annuler ».
    if (level === "all" && before !== "all")
      app.notify(t("agents.levelAllSetRepo", { repo: repoLabel(path) }), false, [{ label: t("agents.undo"), onClick: () => choose(before) }]);
  };
  return [
    { header: t("agents.levelTitle"), plain: true },
    { label: t(inherited.fromMain ? "agents.levelMain" : "agents.levelDefault", { level: t(`agents.levels.${inherited.level}`) }), checked: own === null, onClick: () => choose(null) },
    ...(["read", "common", "all"] as const).map((l) => ({ label: t(`agents.levels.${l}`), checked: own === l, onClick: () => choose(l) })),
  ];
}

/** « Agents » du menu d'un dépôt (agents activés) : niveau d'accès propre au dépôt, et couper
 *  leur accès. */
export function agentsSub(t: TFunction, path: string): MenuItem | null {
  if (!useApp.getState().settings.agentsEnabled) return null;
  const allowed = authorized(path) || !!useAgents.getState().active[path];
  return {
    label: t("agents.title"),
    items: [
      ...agentLevelItems(t, path),
      "sep",
      { label: t("agents.cutAccess"), danger: true, disabled: !allowed, title: allowed ? undefined : t("agents.notAllowedYet"), onClick: () => useAgents.getState().revoke(path) },
    ],
  };
}

/** Auto-stash propre au dépôt : comme les réglages, toujours, jamais. */
export function autoStashSub(t: TFunction, path: string): MenuItem {
  const app = useApp.getState();
  const ui = app.repoUi[path] ?? DEFAULT_REPO_UI;
  const own = ui.autoStash ?? null;
  const global = app.settings.autoStash ?? true;
  const choose = (v: boolean | null) => app.setRepoUi(path, { ...ui, autoStash: v });
  return {
    label: t("tabs.autoStash"),
    items: [
      { label: t(global ? "tabs.autoStashDefaultOn" : "tabs.autoStashDefaultOff"), checked: own === null, onClick: () => choose(null) },
      { label: t("tabs.autoStashOn"), checked: own === true, onClick: () => choose(true) },
      { label: t("tabs.autoStashOff"), checked: own === false, onClick: () => choose(false) },
    ],
  };
}

/** Résolutions de conflit réutilisées (`rerere`) : comme la config Git, toujours, jamais. */
export function rerereSub(t: TFunction, path: string): MenuItem {
  const app = useApp.getState();
  const ui = app.repoUi[path] ?? DEFAULT_REPO_UI;
  const own = ui.rerere ?? null;
  const choose = (v: boolean | null) => app.setRepoUi(path, { ...ui, rerere: v });
  return {
    label: t("tabs.rerere"),
    items: [
      { label: t("tabs.rerereConfig"), checked: own === null, onClick: () => choose(null) },
      { label: t("tabs.autoStashOn"), title: t("tabs.rerereHint"), checked: own === true, onClick: () => choose(true) },
      { label: t("tabs.autoStashOff"), checked: own === false, onClick: () => choose(false) },
    ],
  };
}

/** « Appliquer un patch… » : un fichier choisi, montré avant d'être appliqué à ce dépôt, affiché
 *  d'abord (la fenêtre du patch et ses conflits s'ouvrent sur son onglet). */
export function patchItem(t: TFunction, path: string): MenuItem {
  const run = async () => {
    const app = useApp.getState();
    if (!app.tabs.includes(path)) {
      if (!(await app.openPath(path))) return;
    } else if (app.active !== path) app.activate(path);
    await useOps.getState().importPatch(path);
  };
  return { label: t("patchFile.menu"), title: t("patchFile.menuHint"), onClick: () => void run() };
}

/** « Ajouter au groupe » d'un dépôt : un nouveau groupe, ou un groupe existant. Le nouveau
 *  groupe s'ouvre avec son nom en édition : `rename` (champ dans l'onglet), sinon la fenêtre
 *  « Renommer le groupe » ; annulé, il garde son nom par défaut. */
export function addToGroupSub(t: TFunction, path: string, rename?: (id: string) => void): MenuItem {
  const app = useApp.getState();
  const create = () => {
    const id = app.createGroup(nextGroupName(app.groups, t("groups.defaultName")), [path]);
    const g = useApp.getState().groups.find((x) => x.id === id);
    if (!g) return;
    if (rename) rename(id);
    else void renameGroupDialog(t, g);
  };
  return {
    label: t("groups.addTo"),
    items: [
      { label: t("groups.new"), onClick: create },
      ...(app.groups.length ? (["sep"] as MenuItem[]) : []),
      ...app.groups.map((g): MenuItem => ({ label: g.name, checked: g.repos.includes(path), swatch: groupColor(g), onClick: () => app.addToGroup(g.id, path) })),
    ],
  };
}

/** Message avec « Annuler » qui remet les groupes tels qu'avant. */
function undoable(t: TFunction, text: string, before: RepoGroup[]) {
  useApp.getState().notify(text, true, [{ label: t("groups.undo"), onClick: () => useApp.getState().restoreGroups(before) }]);
}

/** Retire un dépôt de son groupe (le groupe vidé disparaît), avec « Annuler ». */
export function removeFromGroupUndoable(t: TFunction, path: string) {
  const app = useApp.getState();
  const g = app.groups.find((x) => x.repos.includes(path));
  if (!g) return;
  const before = app.groups;
  const r = app.repos.find((x) => x.path === path);
  app.removeFromGroup(path);
  undoable(t, t(g.repos.length === 1 ? "groups.removedLast" : "groups.removed", { repo: r ? repoName(r) : path, group: g.name }), before);
}

/** Défait un groupe (ses dépôts restent), avec « Annuler ». */
export function ungroupUndoable(t: TFunction, id: string) {
  const app = useApp.getState();
  const g = app.groups.find((x) => x.id === id);
  if (!g) return;
  const before = app.groups;
  app.ungroup(id);
  undoable(t, t("groups.ungrouped", { group: g.name }), before);
}

/** Renomme un groupe par une fenêtre de saisie (depuis l'accueil ou la palette). */
export async function renameGroupDialog(t: TFunction, g: RepoGroup) {
  const answer = await useDialogs.getState().input({
    title: t("groups.rename"),
    label: t("groups.name"),
    initial: g.name,
    submit: t("groups.renameSubmit"),
    validate: (v) => (v.trim() ? null : t("groups.nameEmpty")),
  });
  if (answer) useApp.getState().renameGroup(g.id, answer.value);
}

/** Renomme un dépôt par une fenêtre de saisie (deuxième barre). */
export async function renameRepoDialog(t: TFunction, path: string) {
  const r = useApp.getState().repos.find((x) => x.path === path);
  if (!r) return;
  const answer = await useDialogs.getState().input({
    title: t("tabs.rename"),
    label: t("groups.name"),
    initial: repoName(r),
    submit: t("groups.renameSubmit"),
  });
  if (!answer) return;
  const v = answer.value.trim();
  useApp.getState().rename(path, !v || v === r.name ? null : v);
}

/** Dépôt introuvable : on choisit son nouveau dossier, qui le remplace dans le groupe. */
export async function locateRepo(t: TFunction, path: string) {
  const app = useApp.getState();
  let picked: string | null;
  try {
    picked = await api.pickFolder(t("groups.locateTitle"));
  } catch (e) {
    useApp.setState({ error: errorCode(e) });
    return;
  }
  if (!picked) return;
  try {
    const entry = await openRepoAsking(picked);
    if (!entry) return;
    app.replaceInGroup(path, entry.path);
    await useApp.getState().openPath(entry.path);
  } catch (e) {
    useApp.setState({ error: errorCode(e) });
  }
}

/** Actions d'un groupe ; `edit` : comment le renommer et choisir sa couleur et son icône à cet
 *  endroit. */
export function groupActions(t: TFunction, g: RepoGroup, edit: { rename: () => void; color?: () => void; icon?: () => void }): MenuItem[] {
  const app = useApp.getState();
  const profiles = useProfiles.getState().profiles;
  return [
    { header: g.name, plain: true },
    { label: t("groups.rename"), onClick: edit.rename },
    ...(edit.color ? [{ label: t("tabs.color"), onClick: edit.color }] : []),
    ...(edit.icon ? [{ label: t("tabIcon.menu"), onClick: edit.icon }] : []),
    {
      label: t("groups.profile"),
      items: [
        { label: t("groups.profileNone"), checked: !g.profile, onClick: () => app.setGroupProfile(g.id, null) },
        ...(profiles.length ? (["sep"] as MenuItem[]) : []),
        ...profiles.map((p): MenuItem => ({ label: p.name, checked: g.profile === p.id, onClick: () => app.setGroupProfile(g.id, p.id) })),
      ],
    },
    "sep",
    { label: t("groups.fetch"), onClick: () => void fetchGroup(g.id) },
    { label: t("groups.pull"), title: t("groups.pullHint"), onClick: () => void pullGroup(g.id) },
    { label: t("groups.push"), title: t("groups.pushHint"), onClick: () => void pushGroup(g.id) },
    "sep",
    { label: t("groups.branch"), title: t("groups.branchHint"), onClick: () => void branchGroup(g.id) },
    { label: t("groups.switch"), title: t("groups.switchHint"), onClick: () => void switchGroup(g.id) },
    { label: t("groups.stage"), title: t("groups.stageHint"), onClick: () => void stageGroup(g.id) },
    { label: t("groups.commit"), title: t("groups.commitHint"), onClick: () => void commitGroup(g.id) },
    "sep",
    { label: t("groups.close"), disabled: !app.tabs.some((p) => g.repos.includes(p)), onClick: () => app.closeGroup(g.id) },
    "sep",
    { label: t("groups.ungroup"), title: t("groups.ungroupHint"), onClick: () => ungroupUndoable(t, g.id) },
  ];
}
