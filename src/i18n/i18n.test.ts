import { afterEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import en from "./locales/en.json";
import frGit from "./locales/fr-git.json";
import enText from "./locales/en.json?raw";
import frGitText from "./locales/fr-git.json?raw";
import frText from "./locales/fr.json?raw";
import fr from "./locales/fr.json";
import i18n, { FR_GIT, resolveLanguage } from ".";

/** Liste à plat des clés d'un fichier de traduction ("a.b.c"). */
function keys(obj: object, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    typeof v === "object" && v !== null ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

/** Clés écrites deux fois dans un même objet : la seconde remplace la première sans rien dire. */
function doubles(text: string): string[] {
  const found: string[] = [];
  const walk = (node: ts.Node, prefix: string) => {
    if (!ts.isObjectLiteralExpression(node)) return;
    const seen = new Set<string>();
    for (const p of node.properties) {
      if (!ts.isPropertyAssignment(p) || !ts.isStringLiteral(p.name)) continue;
      const key = prefix + p.name.text;
      if (seen.has(key)) found.push(key);
      seen.add(key);
      walk(p.initializer, `${key}.`);
    }
  };
  const [root] = ts.parseJsonText("x.json", text).statements;
  walk(root.expression, "");
  return found;
}

describe("traductions", () => {
  it("aucune clé en double", () => {
    expect(doubles('{ "a": { "b": 1, "b": 2 }, "a": {} }')).toEqual(["a.b", "a"]);
    for (const text of [frText, enText, frGitText]) expect(doubles(text)).toEqual([]);
  });

  it("FR et EN ont exactement les mêmes clés", () => {
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });

  it("vocabulaire Git en anglais : des clés du français seulement, mêmes variables", () => {
    const all = new Set(keys(fr));
    const get = (o: object, k: string) => k.split(".").reduce<unknown>((d, p) => (d as Record<string, unknown>)[p], o) as string;
    const vars = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort();
    for (const k of keys(frGit)) {
      expect(all.has(k), k).toBe(true);
      expect(vars(get(frGit, k)), k).toEqual(vars(get(fr, k)));
    }
  });

  it("vocabulaire Git en anglais : les textes changés, le reste en français", () => {
    const t = i18n.getFixedT(FR_GIT);
    expect(t("staging.stageAll")).toBe("Tout stager");
    expect(t("repo.pushTo", { remote: "origin" })).toBe("Push vers origin");
    expect(t("settings.language")).toBe("Langue");
  });
});

describe("resolveLanguage", () => {
  afterEach(() => vi.restoreAllMocks());

  it("respecte un choix explicite", () => {
    expect(resolveLanguage("en")).toBe("en");
    // Français : vocabulaire Git en anglais par défaut, en français sur demande.
    expect(resolveLanguage("fr")).toBe(FR_GIT);
    expect(resolveLanguage("fr", true)).toBe("fr");
    expect(resolveLanguage("en", true)).toBe("en");
  });

  it("suit le système : français si francophone", () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("fr-CA");
    expect(resolveLanguage("system")).toBe(FR_GIT);
    expect(resolveLanguage("system", true)).toBe("fr");
  });

  it("suit le système : anglais sinon", () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("de-DE");
    expect(resolveLanguage("system")).toBe("en");
  });
});
