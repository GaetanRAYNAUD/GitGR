import { describe, expect, it } from "vitest";
import { authorOptions } from "./AuthorFilter";

describe("authorOptions", () => {
  const authors = [
    { id: "bob@x.fr", name: "Bob", email: "bob@x.fr", count: 9 },
    { id: "Moi@x.fr", name: "Moi", email: "Moi@x.fr", count: 2 },
    { id: "anon@x.fr", name: "", email: "anon@x.fr", count: 1 },
  ];
  it("l'identité du dépôt en tête (sans casse), puis l'ordre reçu", () => {
    const opts = authorOptions(authors, "moi@X.fr", (n) => `${n} c`);
    expect(opts.map((o) => o.id)).toEqual(["Moi@x.fr", "bob@x.fr", "anon@x.fr"]);
    expect(opts[1].detail).toBe("bob@x.fr · 9 c");
    expect(opts[2].label).toBe("anon@x.fr");
  });
  it("sans identité : l'ordre reçu", () => {
    expect(authorOptions(authors, null, String).map((o) => o.id)).toEqual(["bob@x.fr", "Moi@x.fr", "anon@x.fr"]);
  });
  it("auteur sans e-mail : repéré par son nom, « sans e-mail » en détail", () => {
    const opts = authorOptions([{ id: "<>Zoé", name: "Zoé", email: "", count: 3 }], "", (n) => `${n} c`);
    expect(opts[0]).toMatchObject({ id: "<>Zoé", label: "Zoé", detail: "sans e-mail · 3 c" });
  });
});
