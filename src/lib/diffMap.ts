// Lignes choisies dans un diff affiché autrement que celui que git applique (« Ignorer les
// espaces », « Fichier entier ») → les mêmes lignes dans le vrai diff, celui que relisent
// `stage_lines` et `discard_lines`. Les numéros de ligne d'un diff `-w` ou à contexte étendu
// sont ceux des fichiers : une ligne `+` se retrouve par son numéro dans la nouvelle version,
// une ligne `-` par son numéro dans l'ancienne.

import type { FileDiff, LineRef } from "./types";

/** `+12` / `-7` : clé d'une ligne modifiée par son côté et son numéro. */
const keyOf = (kind: "+" | "-", n: number) => `${kind}${n}`;

/** Les lignes `lines` de `shown` dans `real`, ou `null` si l'une n'y est pas, ou plus avec le
 *  même texte (fichier changé depuis l'affichage : `diff_changed`). Un bloc affiché pris en
 *  entier prend aussi les changements de sa plage que l'affichage masquait (espaces). */
export function mapLines(shown: FileDiff, real: FileDiff, lines: LineRef[]): LineRef[] | null {
  const index = new Map<string, { ref: LineRef; text: string }>();
  real.hunks.forEach((h, hunk) =>
    h.lines.forEach((l, line) => {
      const n = l.kind === "+" ? l.new : l.kind === "-" ? l.old : null;
      if (n != null && l.kind !== " ") index.set(keyOf(l.kind, n), { ref: { hunk, line }, text: l.text });
    }),
  );
  const out = new Map<string, LineRef>();
  const add = (r: LineRef) => out.set(`${r.hunk}:${r.line}`, r);
  const picked = new Set(lines.map((r) => `${r.hunk}:${r.line}`));
  for (const r of lines) {
    const l = shown.hunks[r.hunk]?.lines[r.line];
    if (!l || l.kind === " ") return null;
    const n = l.kind === "+" ? l.new : l.old;
    const hit = n == null ? undefined : index.get(keyOf(l.kind, n));
    if (!hit || hit.text !== l.text) return null;
    add(hit.ref);
  }
  // Blocs pris en entier : tout ce qui change entre leur première et leur dernière ligne.
  shown.hunks.forEach((h, hunk) => {
    const changed = h.lines.flatMap((l, line) => (l.kind === " " ? [] : [line]));
    if (!changed.length || !changed.every((line) => picked.has(`${hunk}:${line}`))) return;
    const span = (side: "old" | "new") => {
      const ns = h.lines.map((l) => l[side]).filter((n): n is number => n != null);
      return ns.length ? [Math.min(...ns), Math.max(...ns)] : null;
    };
    const [olds, news] = [span("old"), span("new")];
    real.hunks.forEach((rh, rhunk) =>
      rh.lines.forEach((l, line) => {
        const inOld = l.kind === "-" && olds && l.old != null && l.old >= olds[0] && l.old <= olds[1];
        const inNew = l.kind === "+" && news && l.new != null && l.new >= news[0] && l.new <= news[1];
        if (inOld || inNew) add({ hunk: rhunk, line });
      }),
    );
  });
  return [...out.values()].sort((a, b) => a.hunk - b.hunk || a.line - b.line);
}
