// Submodules simulés : GitGR en a quatre (un décalé, un pas initialisé, un modifié avec un
// submodule imbriqué) ; les autres dépôts aucun.

import { mockHistory } from "./mockHistory";
import type { Submodule, SubmoduleLog } from "./types";

export const SUB_FROM = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
export const SUB_TO = "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";

const lists = new Map<string, Submodule[]>();

function initial(path: string): Submodule[] {
  if (!/GitGR$/.test(path)) return [];
  const base = { url: "https://gitlab.exemple.fr/camille/x.git", dirty: false, ahead: null, behind: null, depth: 0, parent: null };
  return [
    { ...base, path: "libs/moteur", name: "libs/moteur", url: "https://gitlab.exemple.fr/camille/moteur.git", recorded: SUB_FROM, head: SUB_TO, state: "moved", ahead: 2, behind: 0 },
    { ...base, path: "vendor/icones", name: "vendor/icones", url: "https://github.com/exemple/icones.git", recorded: "c0ffee0000000000000000000000000000000001", head: null, state: "uninit" },
    { ...base, path: "themes/base", name: "themes/base", url: "../themes.git", recorded: "beef000000000000000000000000000000000002", head: "beef000000000000000000000000000000000002", state: "ok", dirty: true },
    { ...base, path: "themes/base/fonts", name: "fonts", url: "../fonts.git", recorded: "f0f0000000000000000000000000000000000003", head: "f0f0000000000000000000000000000000000003", state: "ok", depth: 1, parent: "themes/base" },
  ];
}

export function mockSubmodules(path: string): Submodule[] {
  let l = lists.get(path);
  if (!l) lists.set(path, (l = initial(path)));
  return l.map((s) => ({ ...s }));
}

export function mockUpdateSubmodules(path: string, paths: string[], init: boolean) {
  const l = mockSubmodules(path).map((s) => {
    const chosen = paths.length === 0 || paths.some((p) => s.path === p || s.path.startsWith(`${p}/`));
    if (!chosen || (s.state === "uninit" && !init) || s.state === "conflict" || s.state === "missing") return s;
    return { ...s, head: s.recorded, state: "ok" as const, ahead: null, behind: null };
  });
  lists.set(path, l);
}

const branches = new Map<string, string>();

export function mockAddSubmodule(path: string, url: string, sub: string, branch: string | null) {
  const clean = sub.trim().replace(/^\/+|\/+$/g, "");
  if (!url.trim() || url.startsWith("-")) throw "invalid_remote_url";
  if (!clean || clean.split("/").includes("..")) throw "invalid_path";
  const l = mockSubmodules(path);
  if (l.some((s) => s.path === clean)) throw "submodule_exists";
  const sha = "add0000000000000000000000000000000000004";
  l.push({ path: clean, name: clean, url, recorded: sha, head: sha, state: "ok", dirty: false, ahead: null, behind: null, depth: 0, parent: null });
  lists.set(path, l);
  if (branch) branches.set(`${path}|${clean}`, branch);
}

export function mockRemoveSubmodule(path: string, sub: string) {
  const l = mockSubmodules(path);
  if (!l.some((s) => s.path === sub)) throw "submodule_not_found";
  lists.set(path, l.filter((s) => s.path !== sub && !s.path.startsWith(`${sub}/`)));
}

export function mockSetSubmoduleUrl(path: string, sub: string, url: string) {
  if (!url.trim() || url.startsWith("-")) throw "invalid_remote_url";
  lists.set(path, mockSubmodules(path).map((s) => (s.path === sub ? { ...s, url } : s)));
}

export function mockSetSubmoduleBranch(path: string, sub: string, branch: string | null) {
  if (branch) branches.set(`${path}|${sub}`, branch);
  else branches.delete(`${path}|${sub}`);
}

export const mockSubmoduleBranch = (path: string, sub: string) => branches.get(`${path}|${sub}`) ?? null;

export function mockSubmoduleLog(path: string, sub: string, from: string | null, to: string | null): SubmoduleLog {
  const s = mockSubmodules(path).find((x) => x.path === sub);
  if (!s?.head || !from || !to) return { added: [], removed: [], unavailable: !s?.head, truncated: false };
  const day = 86_400;
  const inner = mockHistory(`${path}/${sub}`).commits.map((c) => c.sha);
  const t0 = Date.UTC(2026, 11, 2, 9) / 1000;
  return {
    added: [
      { sha: SUB_TO, author: "Alex Martin", time: t0, summary: "fix(audio): fuite mémoire du mixeur" },
      // Commits pris dans l'historique simulé du submodule : Entrée les retrouve dans son onglet.
      { sha: inner[1], author: "Alex Martin", time: t0 - day, summary: "feat(audio): réverbération" },
      { sha: inner[2], author: "Sam Leroy", time: t0 - 2 * day, summary: "chore: mise à jour des dépendances" },
    ],
    removed: [],
    unavailable: false,
    truncated: false,
  };
}

/** Submodule ouvert dans un onglet : `…/GitGR/libs/moteur` → `…/GitGR`. */
export function mockSubmoduleParent(path: string): string | null {
  for (const parent of lists.keys()) {
    const sub = mockSubmodules(parent).find((s) => path === `${parent}/${s.path}` && s.head);
    // Imbriqué : son parent est le submodule qui le contient, pas le dépôt du haut.
    if (sub) return sub.parent ? `${parent}/${sub.parent}` : parent;
  }
  const nested = /^(.*GitGR\/themes\/base)\/fonts$/.exec(path);
  if (nested) return nested[1];
  const m = /^(.*GitGR)\/(libs\/moteur|themes\/base)$/.exec(path);
  return m ? m[1] : null;
}

/** Submodule en conflit simulé (gitlink) : le chemin est un submodule du dépôt. */
export const mockIsSubmodule = (path: string, file: string) => mockSubmodules(path).some((s) => s.path === file);

/** Submodule en conflit, comme le lit le backend : état « conflict », pas de commit enregistré
 *  (trois versions dans l'index). */
export function mockConflictSubmodule(path: string, file: string) {
  lists.set(
    path,
    mockSubmodules(path).map((s) => (s.path === file ? { ...s, recorded: null, state: "conflict" as const, ahead: null, behind: null } : s)),
  );
}

/** Le commit choisi pour un submodule en conflit devient le commit enregistré. */
export function mockRecordSubmodule(path: string, file: string, sha: string | null) {
  lists.set(
    path,
    mockSubmodules(path).map((s) =>
      s.path === file ? { ...s, recorded: sha, state: !s.head ? ("uninit" as const) : s.head !== sha ? ("moved" as const) : ("ok" as const) } : s,
    ),
  );
}
