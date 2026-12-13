import { describe, expect, it } from "vitest";
import { mapLines } from "./diffMap";
import type { DiffLine, FileDiff } from "./types";

const diff = (...hunks: DiffLine[][]): FileDiff => ({ binary: false, truncated: false, fingerprint: "f", hunks: hunks.map((lines) => ({ header: "@@", lines })) });
const ctx = (old: number, nw: number, text: string): DiffLine => ({ kind: " ", old, new: nw, text });
const add = (nw: number, text: string): DiffLine => ({ kind: "+", old: null, new: nw, text });
const del = (old: number, text: string): DiffLine => ({ kind: "-", old, new: null, text });

// Vrai diff : ligne 2 réindentée (espaces seuls) et ligne 3 changée.
const real = diff([ctx(1, 1, "a"), del(2, "b"), del(3, "c"), add(2, "  b"), add(3, "C"), ctx(4, 4, "d")]);
// Le même, espaces ignorés : seule la ligne 3 change.
const shown = diff([ctx(1, 1, "a"), ctx(2, 2, "  b"), del(3, "c"), add(3, "C"), ctx(4, 4, "d")]);

describe("mapLines", () => {
  it("retrouve une ligne par son côté et son numéro", () => {
    expect(mapLines(shown, real, [{ hunk: 0, line: 3 }])).toEqual([{ hunk: 0, line: 4 }]);
    expect(mapLines(shown, real, [{ hunk: 0, line: 2 }])).toEqual([{ hunk: 0, line: 2 }]);
  });

  it("un bloc pris en entier emporte aussi les changements d'espaces de sa plage", () => {
    expect(mapLines(shown, real, [{ hunk: 0, line: 2 }, { hunk: 0, line: 3 }])).toEqual([1, 2, 3, 4].map((line) => ({ hunk: 0, line })));
  });

  it("texte différent ou ligne absente : null (le fichier a changé)", () => {
    const changed = diff([ctx(1, 1, "a"), del(2, "b"), del(3, "c"), add(2, "  b"), add(3, "X"), ctx(4, 4, "d")]);
    expect(mapLines(shown, changed, [{ hunk: 0, line: 3 }])).toBeNull();
    expect(mapLines(shown, diff(), [{ hunk: 0, line: 2 }])).toBeNull();
    expect(mapLines(shown, real, [{ hunk: 0, line: 0 }])).toBeNull();
  });

  it("fichier entier : mêmes numéros, mêmes lignes", () => {
    const full = diff([ctx(1, 1, "a"), del(2, "b"), del(3, "c"), add(2, "  b"), add(3, "C"), ctx(4, 4, "d"), ctx(5, 5, "e")]);
    expect(mapLines(full, real, [{ hunk: 0, line: 4 }])).toEqual([{ hunk: 0, line: 4 }]);
  });
});
