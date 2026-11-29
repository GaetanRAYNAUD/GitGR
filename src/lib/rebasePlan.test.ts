import { describe, expect, it } from "vitest";
import { followers, moveRow, planProblem, type PlanRow, proposedMessage, rewritesPushed, stepMessage, summary } from "./rebasePlan";

const row = (sha: string, extra: Partial<PlanRow> = {}): PlanRow => ({ sha, subject: sha, original: sha, action: "pick", message: sha, pushed: false, time: 0, ...extra });
const orig = ["a", "b", "c"];

describe("plan de rebase", () => {
  it("déplace une ligne", () => {
    expect(moveRow(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveRow(["a", "b", "c"], 0, 5)).toEqual(["b", "c", "a"]);
  });

  it("dit ce qui empêche de lancer", () => {
    expect(planProblem([row("a"), row("b"), row("c")], orig)).toBe("rebase.why.nothing");
    expect(planProblem(orig.map((s) => row(s, { action: "drop" })), orig)).toBe("rebase.why.allDropped");
    expect(planProblem([row("a", { action: "drop" }), row("b", { action: "fixup" }), row("c")], orig)).toBe("rebase.why.squashFirst");
    expect(planProblem([row("a", { action: "reword", message: " " }), row("b"), row("c")], orig)).toBe("rebase.why.emptyMessage");
    expect(planProblem([row("b"), row("a"), row("c")], orig)).toBeNull();
    // Sur une autre branche : tout garder suffit.
    expect(planProblem([row("a"), row("b"), row("c")], orig, true)).toBeNull();
  });

  it("commits poussés réécrits : seulement à partir du premier changement", () => {
    const rows = [row("a", { pushed: true }), row("b"), row("c", { action: "drop" })];
    expect(rewritesPushed(rows, orig)).toBe(false);
    expect(rewritesPushed([row("a", { pushed: true, action: "reword", message: "x" }), row("b"), row("c")], orig)).toBe(true);
    expect(rewritesPushed([row("a", { pushed: true }), row("b"), row("c")], orig, true)).toBe(true);
  });

  it("résumé", () => {
    expect(summary([row("b"), row("a", { action: "squash" }), row("c", { action: "drop" })], orig)).toEqual({ reword: 0, edit: 0, squash: 1, drop: 1, moved: 2 });
    expect(summary([row("a", { action: "edit" }), row("b"), row("c")], orig).edit).toBe(1);
  });
});

describe("message d'un commit réuni", () => {
  const rows = (): PlanRow[] => [
    row("a", { original: "A" }),
    row("x", { action: "drop" }),
    row("b", { action: "squash", original: "B" }),
    row("c", { action: "fixup", original: "C" }),
    row("d"),
  ];
  it("les commits réunis suivent leur cible, les retirés entre eux sautés", () => {
    expect(followers(rows(), 0)).toEqual([2, 3]);
    expect(followers(rows(), 2)).toEqual([]);
    expect(followers(rows(), 4)).toEqual([]);
  });
  it("message proposé comme git : le sien et ceux des squash, pas des fixup", () => {
    expect(proposedMessage(rows(), 0)).toBe("A\n\nB");
    const r = rows();
    r[0] = { ...r[0], action: "reword", message: "A2" };
    expect(proposedMessage(r, 0)).toBe("A2\n\nB");
    expect(stepMessage(r, 0)).toBe("A2\n\nB");
  });
  it("message envoyé : celui choisi, sinon git fait (pick), vide refusé", () => {
    const r = rows();
    expect(stepMessage(r, 0)).toBeNull();
    r[0] = { ...r[0], groupMessage: "Tout" };
    expect(stepMessage(r, 0)).toBe("Tout");
    r[0] = { ...r[0], groupMessage: "  " };
    expect(planProblem(r, ["a", "x", "b", "c", "d"])).toBe("rebase.why.emptyMessage");
  });
});
