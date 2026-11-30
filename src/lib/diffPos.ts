// Positions des lignes d'un diff, pour les commentaires de relecture d'une PR / MR : une ligne
// supprimée se commente côté ancienne version, les autres côté nouvelle ; une plage reste d'un
// seul côté et dans un seul bloc.

import type { Hunk } from "./types";

/** Une ligne du diff : ses numéros (`old` absent pour une ligne ajoutée, `new` pour une
 *  supprimée) et ses positions comptées dans chaque version (pour une ligne absente d'une
 *  version : le numéro de la ligne qui la suit, comme GitLab les compte). */
export interface LineAt {
  old: number | null;
  new: number | null;
  oldPos: number;
  newPos: number;
}

/** Côté où se commente la ligne. */
export const sideOf = (at: LineAt): "old" | "new" => (at.new == null ? "old" : "new");
/** Numéro de la ligne de son côté. */
export const numberOf = (at: LineAt): number => (at.new ?? at.old ?? 0);
/** Clé d'une note (fil de relecture) sous une ligne : `new:12`, `old:7`. */
export const noteKey = (side: "old" | "new", line: number) => `${side}:${line}`;

/** Débuts de l'en-tête `@@ -a,b +c,d @@`. */
function starts(header: string): { old: number; new: number } {
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(header);
  return m ? { old: Number(m[1]), new: Number(m[2]) } : { old: 1, new: 1 };
}

/** Positions de chaque ligne d'un bloc. */
export function linePositions(h: Hunk): LineAt[] {
  let { old: o, new: n } = starts(h.header);
  // Un bloc qui commence à 0 (fichier créé ou supprimé) compte à partir de 1.
  o = Math.max(1, o);
  n = Math.max(1, n);
  return h.lines.map((l) => {
    const at: LineAt = { old: l.old, new: l.new, oldPos: l.old ?? o, newPos: l.new ?? n };
    if (l.old != null) o = l.old + 1;
    if (l.new != null) n = l.new + 1;
    return at;
  });
}

/** Lignes où peut commencer une plage qui finit sur `end` : du même côté, dans le même bloc,
 *  avant elle (la plus proche d'abord), `max` au plus. */
export function rangeStarts(h: Hunk, end: LineAt, max = 40): LineAt[] {
  const side = sideOf(end);
  const all = linePositions(h);
  const i = all.findIndex((x) => x.old === end.old && x.new === end.new);
  if (i < 0) return [];
  const out: LineAt[] = [];
  for (let k = i - 1; k >= 0 && out.length < max; k--) {
    const x = all[k];
    // Côté ancienne version : supprimées et contexte (repéré alors par son numéro ancien) ;
    // nouvelle : ajoutées et contexte.
    if (side === "old" ? x.old != null : x.new != null) out.push(side === "old" ? { ...x, new: null } : x);
  }
  return out;
}

/** Bloc qui contient la ligne `at`. */
export function hunkOf(hunks: Hunk[], at: LineAt): Hunk | undefined {
  return hunks.find((h) => h.lines.some((l) => l.old === at.old && l.new === at.new));
}
