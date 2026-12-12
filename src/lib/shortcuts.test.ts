import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { comboLabel, comboOf, EDITABLE, filterShortcuts, keyLabel, keyParts, matches, SHORTCUTS, shortcutConflict, shortcutKeys, ZONES } from "./shortcuts";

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

  it("dans une zone : refuse ce qui est pris dans la zone ou partout, pas ailleurs", () => {
    // Même zone (diff) : Ctrl+C copie déjà.
    expect(shortcutConflict("diffBlame", "Ctrl+C")).toEqual({ taken: "diffCopy" });
    // Prise depuis tout le dépôt (Push).
    expect(shortcutConflict("conflictSave", "Ctrl+Shift+K")).toEqual({ taken: "push" });
    // F7 sert aux conflits et au diff, chacun dans sa zone.
    expect(shortcutConflict("diffHunkNext", "F8")).toBeNull();
    expect(shortcutConflict("conflictNext", "Shift+F7")).toEqual({ taken: "conflictPrev" });
    // Un raccourci de partout ne peut pas prendre celui d'une zone.
    expect(shortcutConflict("palette", "Ctrl+S")).toEqual({ taken: "conflictSave" });
    expect(shortcutConflict("find", "Alt+ArrowLeft")).toEqual({ taken: "back" });
  });

  it("aucune combinaison d'origine n'en gêne une autre", () => {
    for (const id of EDITABLE) for (const k of shortcutKeys(id)) expect(shortcutConflict(id, k), `${id} ${k}`).toBeNull();
  });

  it("raccourcis des zones modifiables : graphe, barre latérale, modifications, diff, conflits", () => {
    for (const id of ["find", "back", "sidebarFocus", "commit", "diffHunkNext", "diffHunkPrev", "diffBlame", "conflictNext", "conflictPrev", "conflictAny", "conflictSave"]) {
      expect(EDITABLE.has(id), id).toBe(true);
      expect(SHORTCUTS.some((s) => s.id === id)).toBe(true);
    }
    expect(shortcutKeys("conflictSave", { conflictSave: ["Ctrl+Alt+S"] })).toEqual(["Ctrl+Alt+S"]);
    expect(matches({ key: "F7", ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }, "diffHunkPrev")).toBe(true);
    expect(matches({ key: "F7", ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }, "diffHunkNext")).toBe(false);
  });

  it("combinaison lisible", () => {
    expect(comboLabel("Ctrl+Shift+ArrowLeft", fr.shortcuts.keyNames as Record<string, string>)).toMatch(/^Ctrl\+Maj\+/);
  });
});
