import { describe, expect, it } from "vitest";
import { fileName, isPatchFile, patchName, patchSummary } from "./patchFile";

describe("fichiers de patch", () => {
  it("reconnus à leur extension, sous Windows comme ailleurs", () => {
    expect(["C:\\x\\a.PATCH", "/x/a.diff", "a.mbox", "a.eml"].every(isPatchFile)).toBe(true);
    expect(["C:\\x.patch\\depot", "/x/patch", "a.txt"].some(isPatchFile)).toBe(false);
    expect(fileName("C:\\x\\a b.patch")).toBe("a b.patch");
  });

  it("nommés d'après le sujet du commit", () => {
    expect(patchName("Conflits : réutiliser une « résolution » déjà faite")).toBe("Conflits-reutiliser-une-resolution-deja-faite");
    expect(patchName("修正")).toBe("commit");
    expect(patchName("a".repeat(200))).toHaveLength(60);
  });

  it("résumé : commits, puis fichiers, le reste compté", () => {
    const files = Array.from({ length: 52 }, (_, i) => ({ path: `f${i}`, additions: 1, deletions: 0 }));
    const text = patchSummary({ commits: [{ subject: "Un", author: "Zoé" }], total: 3, files }, (n) => `et ${n} de plus`);
    const [commits, rest] = text.split("\n\n");
    expect(commits).toBe("Un — Zoé\net 2 de plus");
    expect(rest.split("\n")[0]).toBe("f0  +1 −0");
    expect(rest.split("\n").pop()).toBe("et 2 de plus");
    expect(patchSummary({ commits: [], total: 0, files: [{ path: "a.png", additions: null, deletions: null }] }, String)).toBe("a.png");
  });
});
