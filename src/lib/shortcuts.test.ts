import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { comboOf, filterShortcuts, keyLabel, keyParts, matches, SHORTCUTS, shortcutConflict, shortcutKeys, ZONES } from "./shortcuts";

describe("table des raccourcis", () => {
  it("identifiants uniques, zones connues, libellés en français et en anglais", () => {
    const ids = SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SHORTCUTS) {
      expect(ZONES).toContain(s.zone);
      expect((fr.shortcuts.items as Record<string, string>)[s.id], s.id).toBeTruthy();
      expect((en.shortcuts.items as Record<string, string>)[s.id], s.id).toBeTruthy();
    }
  });

  it("chaque touche nommée a sa traduction", () => {
    const named = new Set(SHORTCUTS.flatMap((s) => s.keys.flatMap(keyParts)).filter((k) => k.length > 1 && !/^F\d+$/.test(k) && !/…/.test(k)));
    for (const k of named) {
      expect((fr.shortcuts.keyNames as Record<string, string>)[k], k).toBeTruthy();
      expect((en.shortcuts.keyNames as Record<string, string>)[k], k).toBeTruthy();
    }
  });

  it("recherche par libellé (sans accents) ou par touche affichée", () => {
    const names = fr.shortcuts.keyNames as Record<string, string>;
    const label = (s: { id: string }) => (fr.shortcuts.items as Record<string, string>)[s.id];
    const combo = (k: string) => keyParts(k).map((p) => keyLabel(p, names)).join("+");
    expect(filterShortcuts(SHORTCUTS, "precedent", label, combo).map((s) => s.id)).toContain("prevTab");
    expect(filterShortcuts(SHORTCUTS, "ctrl+maj+k", label, combo).map((s) => s.id)).toEqual(["push"]);
    expect(filterShortcuts(SHORTCUTS, "ctrl maj k", label, combo).map((s) => s.id)).toEqual(["push"]);
    expect(filterShortcuts(SHORTCUTS, "Ctrl, Maj, K", label, combo).map((s) => s.id)).toEqual(["push"]);
    expect(filterShortcuts(SHORTCUTS, "", label, combo)).toHaveLength(SHORTCUTS.length);
  });
});

describe("raccourcis modifiables", () => {
  const key = (k: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  it("lit une touche en forme canonique", () => {
    expect(comboOf(key("k", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+K");
    expect(comboOf(key("p", { metaKey: true }))).toBe("Ctrl+P");
    expect(comboOf(key("F5"))).toBe("F5");
    expect(comboOf(key(" ", { altKey: true }))).toBe("Alt+Space");
    expect(comboOf(key("Shift", { shiftKey: true }))).toBeNull();
  });
  it("la combinaison choisie remplace celle d'origine, seulement pour un raccourci modifiable", () => {
    const o = { palette: ["Ctrl+Alt+M"], move: ["Ctrl+M"] };
    expect(matches(key("m", { ctrlKey: true, altKey: true }), "palette", o)).toBe(true);
    expect(matches(key("p", { ctrlKey: true }), "palette", o)).toBe(false);
    expect(shortcutKeys("move", o)).toEqual(SHORTCUTS.find((s) => s.id === "move")!.keys);
  });
  it("refuse une combinaison prise, réservée ou sans Ctrl / Alt", () => {
    expect(shortcutConflict("palette", "Ctrl+Shift+K")).toEqual({ taken: "push" });
    expect(shortcutConflict("palette", "Ctrl+3")).toEqual({ why: "reserved" });
    expect(shortcutConflict("palette", "Shift+M")).toEqual({ why: "plain" });
    expect(shortcutConflict("palette", "F9")).toBeNull();
    // Libérée par un autre changement : elle redevient libre.
    expect(shortcutConflict("palette", "Ctrl+Shift+K", { push: ["Ctrl+Alt+K"] })).toBeNull();
  });
});
