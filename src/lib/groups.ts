// Groupes de dépôts (fonctions pures, testées dans groups.test.ts). Les onglets restent la liste
// des dépôts ouverts (`tabs`) ; un groupe en rassemble les siens en un seul onglet de la barre
// principale (une « unité »), ses dépôts étant listés dans une deuxième barre. Un dépôt
// n'appartient qu'à un groupe.

import type { RepoGroup } from "./types";

/** Une entrée de la barre principale : un dépôt seul, ou un groupe (ses dépôts ouverts). */
export type TabUnit = { kind: "repo"; key: string; path: string } | { kind: "group"; key: string; group: RepoGroup; open: string[] };

export const groupKey = (id: string) => `group:${id}`;

export function groupOf(groups: RepoGroup[], path: string | null | undefined): RepoGroup | undefined {
  return path ? groups.find((g) => g.repos.includes(path)) : undefined;
}

/** Barre principale : chaque dépôt hors groupe, et chaque groupe une fois, à la place de son
 *  premier dépôt ouvert. */
export function tabUnits(tabs: string[], groups: RepoGroup[]): TabUnit[] {
  const units: TabUnit[] = [];
  const seen = new Map<string, TabUnit & { kind: "group" }>();
  for (const path of tabs) {
    const g = groupOf(groups, path);
    if (!g) {
      units.push({ kind: "repo", key: path, path });
      continue;
    }
    const u = seen.get(g.id);
    if (u) u.open.push(path);
    else {
      const unit = { kind: "group" as const, key: groupKey(g.id), group: g, open: [path] };
      seen.set(g.id, unit);
      units.push(unit);
    }
  }
  return units;
}

/** Clé de l'unité d'un dépôt (celle de son groupe s'il en a un). */
export function unitKeyOf(groups: RepoGroup[], path: string | null): string | null {
  if (!path) return null;
  const g = groupOf(groups, path);
  return g ? groupKey(g.id) : path;
}

/** Onglets remis en ordre : les dépôts d'un groupe côte à côte, à la place du premier. */
export function normalizeTabs(tabs: string[], groups: RepoGroup[]): string[] {
  return tabUnits(tabs, groups).flatMap((u) => (u.kind === "repo" ? [u.path] : u.open));
}

/** Onglets après l'ouverture de `path` : à la suite des dépôts ouverts de son groupe, sinon
 *  juste après l'onglet `after` (submodule ouvert depuis son parent ; après le groupe de
 *  `after` s'il en a un), sinon à la fin. */
export function insertTab(tabs: string[], path: string, groups: RepoGroup[], after?: string | null): string[] {
  if (tabs.includes(path)) return tabs;
  const g = groupOf(groups, path) ?? (after && tabs.includes(after) ? groupOf(groups, after) : undefined);
  const last = g
    ? Math.max(-1, ...tabs.map((p, i) => (g.repos.includes(p) ? i : -1)))
    : after
      ? tabs.indexOf(after)
      : -1;
  if (last < 0) return [...tabs, path];
  return [...tabs.slice(0, last + 1), path, ...tabs.slice(last + 1)];
}

/** Onglets après avoir déplacé l'unité `key` à la position `index` (en unités, bornée). */
export function moveUnit(tabs: string[], groups: RepoGroup[], key: string, index: number): string[] {
  const units = tabUnits(tabs, groups);
  const from = units.findIndex((u) => u.key === key);
  const to = Math.max(0, Math.min(index, units.length - 1));
  if (from < 0 || from === to) return tabs;
  const [u] = units.splice(from, 1);
  units.splice(to, 0, u);
  return units.flatMap((x) => (x.kind === "repo" ? [x.path] : x.open));
}

/** Dépôt à montrer en ouvrant le groupe : le dernier consulté, sinon le premier. */
export function groupTarget(g: RepoGroup): string | null {
  return g.last && g.repos.includes(g.last) ? g.last : (g.repos[0] ?? null);
}

/** Groupes après l'ajout de `path` au groupe `id` (retiré de son groupe précédent ; un groupe
 *  vidé disparaît). */
export function addToGroup(groups: RepoGroup[], id: string, path: string): RepoGroup[] {
  return removeFromGroup(groups, path, id).map((g) => (g.id === id && !g.repos.includes(path) ? { ...g, repos: [...g.repos, path] } : g));
}

/** Groupes après le retrait de `path` (`keep` : ce groupe n'est pas supprimé s'il se vide). */
export function removeFromGroup(groups: RepoGroup[], path: string, keep?: string): RepoGroup[] {
  return groups
    .map((g) => (g.repos.includes(path) ? { ...g, repos: g.repos.filter((p) => p !== path), last: g.last === path ? null : g.last } : g))
    .filter((g) => g.repos.length > 0 || g.id === keep);
}

/** Groupes après le déplacement de `path` à la position `index` (bornée) de son groupe. */
export function moveInGroup(groups: RepoGroup[], path: string, index: number): RepoGroup[] {
  return groups.map((g) => {
    const from = g.repos.indexOf(path);
    const to = Math.max(0, Math.min(index, g.repos.length - 1));
    if (from < 0 || from === to) return g;
    const repos = [...g.repos];
    repos.splice(from, 1);
    repos.splice(to, 0, path);
    return { ...g, repos };
  });
}

/** Identifiant d'un nouveau groupe. */
export function newGroupId(): string {
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Nom proposé pour un nouveau groupe : « Groupe », puis « Groupe 2 »… */
export function nextGroupName(groups: RepoGroup[], base: string): string {
  const names = new Set(groups.map((g) => g.name));
  if (!names.has(base)) return base;
  for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}

/** État des dépôts d'un groupe d'après leurs résumés : ceux avec du travail en attente, ceux à
 *  pousser / tirer. */
export function groupState(g: RepoGroup, summary: (p: string) => { changes: number; ahead: number; behind: number } | undefined) {
  const pending: string[] = [];
  const sync: string[] = [];
  for (const p of g.repos) {
    const s = summary(p);
    if (!s) continue;
    if (s.changes > 0) pending.push(p);
    if (s.ahead > 0 || s.behind > 0) sync.push(p);
  }
  return { pending, sync };
}
