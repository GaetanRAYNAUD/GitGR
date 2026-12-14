import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyPositions, fuzzyScore, markedParts } from "./fuzzy";

describe("recherche floue", () => {
  it("trouve les lettres dans l'ordre, sans tenir compte de la casse", () => {
    expect(fuzzyScore("gtg", "GitGR")).not.toBeNull();
    expect(fuzzyScore("rg", "GitGR")).toBeNull();
    expect(fuzzyScore("", "x")).toBe(0);
    expect(fuzzyScore("api back", "api-backend")).not.toBeNull();
  });

  it("préfère les lettres consécutives et les débuts de mot", () => {
    expect(fuzzyScore("back", "api-backend")!).toBeGreaterThan(fuzzyScore("back", "bigrackend")!);
    expect(fuzzyScore("ab", "api-backend")!).toBeGreaterThan(fuzzyScore("ab", "xaxxxb")!);
  });

  it("classe d'après le nom avant le chemin, ordre d'origine à égalité", () => {
    const repos = [
      { name: "dotfiles", path: "C:/Users/demo/dotfiles" },
      { name: "api-backend", path: "C:/Users/demo/work/api-backend" },
      { name: "GitGR", path: "C:/Users/demo/Projects/GitGR" },
    ];
    const names = (q: string) => fuzzyFilter(repos, q, (r) => r.name, (r) => r.path).map((r) => r.name);
    expect(names("")).toEqual(["dotfiles", "api-backend", "GitGR"]);
    expect(names("git")).toEqual(["GitGR"]);
    expect(names("work")).toEqual(["api-backend"]);
    expect(names("demo")).toHaveLength(3);
    expect(names("zzz")).toEqual([]);
  });
});

describe("fuzzyScore : accents et apostrophes", () => {
  it("trouve sans les accents ni l'apostrophe typographique", () => {
    expect(fuzzyScore("theme", "Thème : Sombre")).not.toBeNull();
    expect(fuzzyScore("fermer l'onglet", "Fermer l’onglet")).not.toBeNull();
    expect(fuzzyScore("thème", "Theme")).not.toBeNull();
  });
});

describe("pertinence et alias", () => {
  it("une requête d'un bloc au début d'un mot passe devant les lettres éparses", () => {
    const labels = ["Basculer la colonne", "Commiter…", "Checkout main"];
    const order = (q: string) => fuzzyFilter(labels, q, (l) => l, () => "").map((l) => l);
    expect(order("co")[0]).toBe("Commiter…");
    expect(fuzzyScore("main", "Checkout main")!).toBeGreaterThan(fuzzyScore("main", "mxaxixn")!);
  });

  it("un alias égal à la requête met l'élément en tête", () => {
    const cmds = [
      { label: "Commiter…", aliases: ["ci"] },
      { label: "Checkout main", aliases: ["co", "switch"] },
    ];
    const order = (q: string) => fuzzyFilter(cmds, q, (c) => c.label, () => "", (c) => c.aliases).map((c) => c.label);
    expect(order("co")).toEqual(["Checkout main", "Commiter…"]);
    expect(order("switch")).toEqual(["Checkout main"]);
    expect(order("CO ")[0]).toBe("Checkout main");
    // Début d'un alias : trouvé, après les noms qui correspondent.
    expect(order("swi")).toEqual(["Checkout main"]);
    // Une seule lettre : pas assez pour un alias.
    expect(order("s")).toEqual([]);
  });
});

describe("lettres trouvées", () => {
  it("donne leurs positions, un bloc en début de mot de préférence", () => {
    expect(fuzzyPositions("co", "Checkout commit")).toEqual([9, 10]);
    expect(fuzzyPositions("gtg", "GitGR")).toEqual([0, 2, 3]);
    expect(fuzzyPositions("zz", "GitGR")).toBeNull();
    expect(fuzzyPositions("", "GitGR")).toEqual([]);
  });

  it("garde les positions du texte malgré les accents", () => {
    expect(fuzzyPositions("theme", "Thème")).toEqual([0, 1, 2, 3, 4]);
    expect(markedParts("Thème", fuzzyPositions("me", "Thème"))).toEqual([
      { text: "Thè", hit: false },
      { text: "me", hit: true },
    ]);
  });
});
