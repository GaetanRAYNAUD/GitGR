import { beforeEach, describe, expect, it } from "vitest";
import { type Command, paletteRows, recentCommands, rememberCommand, withRecentFirst } from "./CommandPalette";

const c = (id: string, group = "g"): Command => ({ id, label: id, group, run: () => {} });

describe("withRecentFirst", () => {
  it("met les récentes en tête dans leur ordre, ignore celles qui n'existent plus", () => {
    const list = [c("a"), c("b"), c("c"), c("d")];
    expect(withRecentFirst(list, ["c", "zz", "a"]).map((x) => x.id)).toEqual(["c", "a", "b", "d"]);
    expect(withRecentFirst(list, []).map((x) => x.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("paletteRows", () => {
  const list = [c("r1", "Dépôt"), c("a", "Dépôt"), c("b", "Dépôt"), c("x", "Branches"), c("y", "GitGR")];
  it("sans recherche : « Récentes », puis un en-tête à chaque groupe", () => {
    const rows = paletteRows(list, false, 1, "Récentes");
    expect(rows.map((r) => ("head" in r ? `# ${r.head}` : `${r.c.id}@${r.i}`))).toEqual([
      "# Récentes",
      "r1@0",
      "# Dépôt",
      "a@1",
      "b@2",
      "# Branches",
      "x@3",
      "# GitGR",
      "y@4",
    ]);
  });
  it("pendant une recherche : sans en-têtes", () => {
    expect(paletteRows(list, true, 0, "Récentes").every((r) => "c" in r)).toBe(true);
  });
});

describe("rememberCommand", () => {
  beforeEach(() => localStorage.clear());
  it("garde les 5 dernières, sans doublon, ni les actions d'un commit ou d'un fichier", () => {
    for (const id of ["a", "b", "commit:abc:1", "file:x:0", "c", "a", "d", "e", "f"]) rememberCommand(id);
    expect(recentCommands()).toEqual(["f", "e", "d", "a", "c"]);
  });
});
