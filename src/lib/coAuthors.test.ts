import { describe, expect, it } from "vitest";
import { coAuthorOptions, splitCoAuthors, withCoAuthors } from "./coAuthors";

const zoe = "Zoé <z@x.fr>";

describe("co-auteurs", () => {
  it("ajoute au dernier paragraphe, à la suite des trailers", () => {
    expect(withCoAuthors("", [zoe])).toBe(`Co-authored-by: ${zoe}`);
    expect(withCoAuthors("corps", [zoe])).toBe(`corps\n\nCo-authored-by: ${zoe}`);
    expect(withCoAuthors("corps\n\nRefs: 1\n", [zoe])).toBe(`corps\n\nRefs: 1\nCo-authored-by: ${zoe}`);
    expect(withCoAuthors(" corps ")).toBe("corps");
  });

  it("ne répète pas celui que le texte cite déjà", () => {
    const text = "corps\n\nCo-Authored-By: Z <Z@x.fr>";
    expect(withCoAuthors(text, [zoe])).toBe(text);
  });

  it("sépare les co-auteurs du reste, et seulement à la fin", () => {
    expect(splitCoAuthors(`corps\n\nRefs: 1\nco-authored-by: ${zoe}\nCo-authored-by: Zoé L <Z@x.fr>`)).toEqual({ body: "corps\n\nRefs: 1", coAuthors: [zoe] });
    expect(splitCoAuthors(`Co-authored-by: ${zoe}`)).toEqual({ body: "", coAuthors: [zoe] });
    const quoted = `Co-authored-by: ${zoe}\n\nsuite`;
    expect(splitCoAuthors(quoted)).toEqual({ body: quoted, coAuthors: [] });
    expect(splitCoAuthors("")).toEqual({ body: "", coAuthors: [] });
  });

  it("propose les auteurs avec e-mail, sans soi, et garde les choisis", () => {
    const a = (name: string, email: string) => ({ id: email, name, email, count: 1 });
    expect(coAuthorOptions([a("Moi", "Moi@x.fr"), a("Zoé L", "Z@x.fr"), a("Sans", ""), a("Max", "m@x.fr")], "moi@x.fr", [zoe])).toEqual([
      { id: zoe, label: "Zoé", detail: "z@x.fr" },
      { id: "Max <m@x.fr>", label: "Max", detail: "m@x.fr" },
    ]);
  });
});
