// Accès des agents à un dépôt : même règle que le backend (`access` d'agent_rules.rs), pour les
// écrans qui en ont besoin sans aller-retour (niveau affiché, dépôts autorisés). Un appel
// d'agent, lui, passe toujours par `api.agentCheck`. Les deux côtés partagent les cas de
// agentAccess.cases.json.

import type { AgentLevel, AgentRules, Worktree } from "./types";

/** Chemin comparable : git ne rend pas toujours la même casse ni les mêmes séparateurs sous Windows. */
const pathKey = (p: string) => {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^([a-z]:|\/\/)/i.test(s) ? s.toLowerCase() : s;
};
export const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);

/** Le dépôt principal d'une liste de worktrees, si le dépôt lu en fait bien partie (pas le cas
 *  d'un submodule). */
export const mainIn = (list: Worktree[]) => (list.some((w) => w.current) ? list.find((w) => w.main)?.path : undefined);

export interface Access {
  /** Autorisé en son nom propre. */
  direct: boolean;
  /** Dépôt principal qui autorise ce dépôt, un de ses worktrees (jamais le dépôt principal lui-même). */
  via: string | null;
  level: AgentLevel;
  /** Niveau sans celui propre au dépôt : celui du dépôt principal pour un worktree autorisé à
   *  travers lui, sinon le général. */
  inherited: { level: AgentLevel; fromMain: boolean };
}

export function accessOf(rules: AgentRules, root: string, main?: string | null): Access {
  const direct = rules.repos.includes(root);
  const via = !direct && main && !samePath(main, root) && rules.worktrees.some((w) => samePath(w, main)) ? main : null;
  const own = via && Object.entries(rules.repoLevels).find(([p]) => samePath(p, via))?.[1];
  const inherited: Access["inherited"] = own ? { level: own, fromMain: true } : { level: rules.level ?? "common", fromMain: false };
  return { direct, via, level: rules.repoLevels[root] ?? inherited.level, inherited };
}
