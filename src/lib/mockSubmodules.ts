// Submodules simulés : GitGR en a quatre (un décalé, un pas initialisé, un modifié avec un
// submodule imbriqué) ; les autres dépôts aucun.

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

export function mockSubmoduleLog(path: string, sub: string, from: string | null, to: string | null): SubmoduleLog {
  const s = mockSubmodules(path).find((x) => x.path === sub);
  if (!s?.head || !from || !to) return { added: [], removed: [], unavailable: !s?.head, truncated: false };
  const day = 86_400;
  const t0 = Date.UTC(2026, 11, 2, 9) / 1000;
  return {
    added: [
      { sha: SUB_TO, author: "Alex Martin", time: t0, summary: "fix(audio): fuite mémoire du mixeur" },
      { sha: "4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f", author: "Alex Martin", time: t0 - day, summary: "feat(audio): réverbération" },
      { sha: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567", author: "Sam Leroy", time: t0 - 2 * day, summary: "chore: mise à jour des dépendances" },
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
    if (sub) return parent;
  }
  const m = /^(.*GitGR)\/(libs\/moteur|themes\/base)$/.exec(path);
  return m ? m[1] : null;
}
