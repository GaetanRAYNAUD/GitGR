import { describe, expect, it } from "vitest";
import { addToGroup, groupState, moveInGroup, groupTarget, insertTab, moveUnit, nextGroupName, normalizeTabs, removeFromGroup, tabUnits, unitKeyOf } from "./groups";
import type { RepoGroup } from "./types";

const g = (id: string, repos: string[], last?: string): RepoGroup => ({ id, name: id, repos, last });

describe("groupes de dépôts", () => {
  const groups = [g("x", ["front", "back", "infra"])];

  it("un groupe ne fait qu'une unité, à la place de son premier dépôt ouvert", () => {
    const units = tabUnits(["a", "front", "b", "back"], groups);
    expect(units.map((u) => u.key)).toEqual(["a", "group:x", "b"]);
    expect(units[1].kind === "group" && units[1].open).toEqual(["front", "back"]);
    expect(unitKeyOf(groups, "back")).toBe("group:x");
    expect(unitKeyOf(groups, "a")).toBe("a");
    expect(normalizeTabs(["a", "front", "b", "back"], groups)).toEqual(["a", "front", "back", "b"]);
  });

  it("un dépôt ouvert rejoint les siens", () => {
    expect(insertTab(["a", "front", "b"], "infra", groups)).toEqual(["a", "front", "infra", "b"]);
    expect(insertTab(["a"], "c", groups)).toEqual(["a", "c"]);
    // Submodule ouvert depuis son parent : juste après lui, ou après le groupe du parent.
    expect(insertTab(["a", "b", "c"], "a/sub", groups, "a")).toEqual(["a", "a/sub", "b", "c"]);
    expect(insertTab(["a", "front", "b"], "front/sub", groups, "front")).toEqual(["a", "front", "front/sub", "b"]);
    expect(insertTab(["a"], "x/sub", groups, "x")).toEqual(["a", "x/sub"]);
    expect(insertTab(["a", "front"], "front", groups)).toEqual(["a", "front"]);
  });

  it("déplacer une unité déplace tous les dépôts ouverts du groupe", () => {
    expect(moveUnit(["a", "front", "back", "b"], groups, "group:x", 2)).toEqual(["a", "b", "front", "back"]);
    expect(moveUnit(["a", "front", "back", "b"], groups, "b", 0)).toEqual(["b", "a", "front", "back"]);
  });

  it("un dépôt dans un seul groupe ; un groupe vidé disparaît", () => {
    const two = [g("x", ["front"]), g("y", ["back"])];
    const moved = addToGroup(two, "y", "front");
    expect(moved.map((x) => [x.id, x.repos])).toEqual([["y", ["back", "front"]]]);
    expect(removeFromGroup([g("x", ["front", "back"], "back")], "back")).toEqual([{ id: "x", name: "x", repos: ["front"], last: null }]);
    // Le groupe visé n'est pas supprimé quand il se vide en chemin.
    expect(addToGroup([g("n", [])], "n", "a")).toEqual([{ id: "n", name: "n", repos: ["a"] }]);
  });

  it("réordonner les dépôts d'un groupe", () => {
    const moved = moveInGroup(groups, "infra", 0);
    expect(moved[0].repos).toEqual(["infra", "front", "back"]);
    expect(moveInGroup(groups, "front", 99)[0].repos).toEqual(["back", "infra", "front"]);
    // Pas de changement : le même tableau de groupes (rien à enregistrer).
    expect(moveInGroup(groups, "front", 0)[0]).toBe(groups[0]);
  });

  it("le groupe s'ouvre sur son dernier dépôt consulté", () => {
    expect(groupTarget(g("x", ["front", "back"], "back"))).toBe("back");
    expect(groupTarget(g("x", ["front", "back"], "gone"))).toBe("front");
    expect(nextGroupName([g("Groupe", [])], "Groupe")).toBe("Groupe 2");
  });

  it("état agrégé des dépôts du groupe", () => {
    const s: Record<string, { changes: number; ahead: number; behind: number }> = { front: { changes: 2, ahead: 0, behind: 0 }, back: { changes: 0, ahead: 0, behind: 1 } };
    expect(groupState(groups[0], (p) => s[p])).toEqual({ pending: ["front"], sync: ["back"] });
  });
});
