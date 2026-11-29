import { describe, expect, it } from "vitest";
import { dueRecent, dueTab } from "./autoFetch";

describe("dueTab", () => {
  const last: Record<string, number> = { a: 0, b: 500, c: 900 };
  it("le plus anciennement récupéré, hors onglet affiché et dépôts occupés", () => {
    expect(dueTab(["a", "b", "c"], "a", () => false, (p) => last[p], 1000, 400)).toBe("b");
    expect(dueTab(["a", "b", "c"], null, (p) => p === "a", (p) => last[p], 1000, 400)).toBe("b");
    expect(dueTab(["a", "b", "c"], null, () => false, (p) => last[p], 1000, 400)).toBe("a");
  });
  it("aucun s'ils sont tous récents", () => {
    expect(dueTab(["b", "c"], null, () => false, (p) => last[p], 1000, 600)).toBeNull();
  });
});

describe("dueRecent", () => {
  const st = (lastFetch: number | null, upstream: string | null = "origin/main") => ({ upstream, lastFetch });
  it("le plus anciennement récupéré, hors onglets, avec une branche suivie", () => {
    const states = { a: st(100), b: st(null), c: st(50, null), d: "error" as const, e: st(10) };
    // b (jamais récupéré) d'abord ; e est en onglet ; c n'a pas de branche suivie.
    expect(dueRecent(states, ["e"], () => 0, 1_000_000, 500_000)).toBe("b");
    expect(dueRecent(states, ["e", "b"], () => 0, 1_000_000, 500_000)).toBe("a");
  });
  it("pas deux fois de suite après un essai raté, ni un dépôt récent", () => {
    const states = { a: st(null) };
    expect(dueRecent(states, [], (p) => (p === "a" ? 900_000 : 0), 1_000_000, 500_000)).toBeNull();
    expect(dueRecent({ a: st(900) }, [], () => 0, 1_000_000, 500_000)).toBeNull();
  });
});
