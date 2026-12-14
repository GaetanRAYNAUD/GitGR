// Table des raccourcis clavier de GitGR, par zone : la page « Raccourcis clavier » des réglages
// (F1) et la palette de commandes la lisent. Combinaisons écrites en forme canonique
// (`Ctrl+Shift+K`), traduites à l'affichage (`Ctrl+Maj+K`) par `keyLabel`.
//
// À tenir à jour avec les écouteurs (App.tsx, RepoView, CommitGraph, DiffBody…). Ceux de
// `EDITABLE` lisent la table (`matches`) : on peut les changer dans les réglages.

export type ShortcutZone = "global" | "tabs" | "toolbar" | "graph" | "sidebar" | "changes" | "diff" | "conflicts";

export interface Shortcut {
  /** Clé du libellé : `shortcuts.items.<id>`. */
  id: string;
  zone: ShortcutZone;
  /** Une ou plusieurs combinaisons équivalentes (`Ctrl+Y`, `Ctrl+Shift+Z`). */
  keys: string[];
}

export const ZONES: ShortcutZone[] = ["global", "tabs", "toolbar", "graph", "sidebar", "changes", "diff", "conflicts"];

export const SHORTCUTS: Shortcut[] = [
  { id: "palette", zone: "global", keys: ["Ctrl+P"] },
  { id: "openRepo", zone: "global", keys: ["Ctrl+O"] },
  { id: "quickOpen", zone: "global", keys: ["Ctrl+E"] },
  { id: "home", zone: "global", keys: ["Ctrl+T"] },
  { id: "refresh", zone: "global", keys: ["F5"] },
  { id: "undo", zone: "global", keys: ["Ctrl+Z"] },
  { id: "redo", zone: "global", keys: ["Ctrl+Y", "Ctrl+Shift+Z"] },
  { id: "toGraph", zone: "global", keys: ["Ctrl+G"] },
  { id: "notifications", zone: "global", keys: ["Ctrl+Shift+N"] },
  { id: "toast", zone: "global", keys: ["F6"] },
  { id: "shortcuts", zone: "global", keys: ["F1"] },

  { id: "nextTab", zone: "tabs", keys: ["Ctrl+Tab"] },
  { id: "prevTab", zone: "tabs", keys: ["Ctrl+Shift+Tab"] },
  { id: "tabN", zone: "tabs", keys: ["Ctrl+1…8"] },
  { id: "lastTab", zone: "tabs", keys: ["Ctrl+9"] },
  { id: "closeTab", zone: "tabs", keys: ["Ctrl+W"] },
  { id: "moveTab", zone: "tabs", keys: ["Ctrl+Shift+PageUp", "Ctrl+Shift+PageDown"] },
  { id: "renameTab", zone: "tabs", keys: ["F2"] },
  { id: "groupRepoN", zone: "tabs", keys: ["Alt+1…9"] },
  { id: "groupPrevNext", zone: "tabs", keys: ["Alt+PageUp", "Alt+PageDown"] },

  { id: "pull", zone: "toolbar", keys: ["Ctrl+Shift+L"] },
  { id: "push", zone: "toolbar", keys: ["Ctrl+Shift+K"] },
  { id: "fetch", zone: "toolbar", keys: ["Ctrl+Shift+F"] },
  { id: "branch", zone: "toolbar", keys: ["Ctrl+Shift+B"] },
  { id: "stash", zone: "toolbar", keys: ["Ctrl+Shift+S"] },
  { id: "pop", zone: "toolbar", keys: ["Ctrl+Shift+P"] },
  { id: "recentBranches", zone: "toolbar", keys: ["Ctrl+Shift+O"] },
  { id: "createPull", zone: "toolbar", keys: ["Ctrl+Shift+R"] },

  { id: "find", zone: "graph", keys: ["Ctrl+F"] },
  { id: "findNext", zone: "graph", keys: ["Enter", "Shift+Enter"] },
  { id: "move", zone: "graph", keys: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"] },
  { id: "extend", zone: "graph", keys: ["Shift+ArrowUp", "Shift+ArrowDown"] },
  { id: "details", zone: "graph", keys: ["Enter"] },
  { id: "rowMenu", zone: "graph", keys: ["Shift+F10"] },
  { id: "back", zone: "graph", keys: ["Alt+ArrowLeft"] },
  { id: "parentRepo", zone: "graph", keys: ["Alt+ArrowUp"] },
  { id: "graphHead", zone: "graph", keys: ["Alt+Home"] },
  { id: "bisectGood", zone: "graph", keys: ["Alt+G"] },
  { id: "bisectBad", zone: "graph", keys: ["Alt+B"] },
  { id: "bisectSkip", zone: "graph", keys: ["Alt+S"] },

  { id: "sidebarFocus", zone: "sidebar", keys: ["Ctrl+Shift+E"] },
  { id: "sidebarCheckout", zone: "sidebar", keys: ["Shift+Enter"] },
  { id: "sidebarShow", zone: "sidebar", keys: ["Enter"] },
  { id: "sidebarFold", zone: "sidebar", keys: ["ArrowLeft", "ArrowRight"] },
  { id: "sidebarClear", zone: "sidebar", keys: ["Escape"] },

  { id: "stage", zone: "changes", keys: ["Space"] },
  { id: "discard", zone: "changes", keys: ["Delete"] },
  { id: "selectAll", zone: "changes", keys: ["Ctrl+A"] },
  { id: "commit", zone: "changes", keys: ["Ctrl+Enter"] },

  { id: "diffPick", zone: "diff", keys: ["Space"] },
  { id: "diffApply", zone: "diff", keys: ["Enter"] },
  { id: "diffDiscard", zone: "diff", keys: ["Delete"] },
  { id: "diffHunkNext", zone: "diff", keys: ["F7"] },
  { id: "diffHunkPrev", zone: "diff", keys: ["Shift+F7"] },
  { id: "diffCopy", zone: "diff", keys: ["Ctrl+C"] },
  { id: "diffBlame", zone: "diff", keys: ["Ctrl+Alt+B"] },
  { id: "diffClose", zone: "diff", keys: ["Escape"] },

  { id: "conflictNext", zone: "conflicts", keys: ["F7"] },
  { id: "conflictPrev", zone: "conflicts", keys: ["Shift+F7"] },
  { id: "conflictAny", zone: "conflicts", keys: ["Alt+F7"] },
  { id: "conflictSide", zone: "conflicts", keys: ["Alt+ArrowLeft", "Alt+ArrowRight"] },
  { id: "conflictMove", zone: "conflicts", keys: ["Alt+ArrowUp", "Alt+ArrowDown"] },
  { id: "conflictSave", zone: "conflicts", keys: ["Ctrl+S"] },
];

/** Raccourcis qu'on peut changer (Réglages › Raccourcis clavier) : leurs écouteurs lisent la
 *  combinaison choisie (`matches`). Les autres restent fixes : touches d'une liste (flèches,
 *  Entrée, Espace, Suppr, Échap), presse-papiers, paires de directions (Alt+← / →). */
export const EDITABLE = new Set([
  "parentRepo",
  "palette",
  "openRepo",
  "quickOpen",
  "home",
  "refresh",
  "undo",
  "redo",
  "toGraph",
  "notifications",
  "toast",
  "shortcuts",
  "closeTab",
  "pull",
  "push",
  "fetch",
  "branch",
  "stash",
  "pop",
  "recentBranches",
  "createPull",
  "find",
  "back",
  "graphHead",
  "bisectGood",
  "bisectBad",
  "bisectSkip",
  "sidebarFocus",
  "commit",
  "diffHunkNext",
  "diffHunkPrev",
  "diffBlame",
  "conflictNext",
  "conflictPrev",
  "conflictAny",
  "conflictSave",
]);

/** Combinaisons choisies, par raccourci (réglage `shortcuts`) ; absent : celles d'origine. */
export type ShortcutOverrides = Record<string, string[]>;

/** Combinaisons d'un raccourci, celles choisies d'abord. */
export function shortcutKeys(id: string, overrides?: ShortcutOverrides | null): string[] {
  const own = EDITABLE.has(id) ? overrides?.[id] : undefined;
  return own && own.length ? own : (SHORTCUTS.find((s) => s.id === id)?.keys ?? []);
}

/** Touches nommées gardées telles quelles (les autres : un caractère, mis en capitale). */
const NAMED = new Set(["Enter", "Escape", "Tab", "Delete", "Backspace", "Insert", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/** Combinaison d'une touche pressée, en forme canonique (`Ctrl+Shift+K`) ; `null` pour une
 *  touche de modification seule ou une touche inconnue. Cmd compte comme Ctrl. */
export function comboOf(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): string | null {
  let key: string;
  if (e.key === " ") key = "Space";
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key) || NAMED.has(e.key)) key = e.key;
  else if ([...e.key].length === 1) key = e.key.toUpperCase();
  else return null;
  return [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : "", key].filter(Boolean).join("+");
}

/** La touche pressée est-elle une combinaison de ce raccourci ? */
export function matches(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, id: string, overrides?: ShortcutOverrides | null): boolean {
  const combo = comboOf(e);
  return !!combo && shortcutKeys(id, overrides).includes(combo);
}

/** Combinaisons prises par l'app partout et qui ne se changent pas : onglets (Ctrl+Tab,
 *  Ctrl+1…9, déplacer l'onglet). */
const RESERVED = [
  "Ctrl+Tab",
  "Ctrl+Shift+Tab",
  "Ctrl+Shift+PageUp",
  "Ctrl+Shift+PageDown",
  "Alt+PageUp",
  "Alt+PageDown",
  ...Array.from({ length: 9 }, (_, i) => `Ctrl+${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `Alt+${i + 1}`),
];
/** Zones dont les raccourcis marchent depuis tout le dépôt (les autres : dans leur zone). */
const WIDE: ShortcutZone[] = ["global", "tabs", "toolbar"];

/** Pourquoi `combo` ne peut pas devenir un raccourci de `id` : `"plain"` (sans Ctrl ni Alt, elle
 *  gênerait la saisie : seules les touches F le peuvent), `"reserved"` (prise par l'app), ou
 *  le raccourci qui l'a déjà : dans la même zone, ou n'importe où quand l'un des deux marche
 *  depuis tout le dépôt ; `null` si elle est libre. */
export function shortcutConflict(id: string, combo: string, overrides?: ShortcutOverrides | null): { why: "plain" | "reserved" } | { taken: string } | null {
  const parts = keyParts(combo);
  const key = parts[parts.length - 1];
  if (!parts.includes("Ctrl") && !parts.includes("Alt") && !/^F\d+$/.test(key)) return { why: "plain" };
  if (RESERVED.includes(combo)) return { why: "reserved" };
  const zone = SHORTCUTS.find((s) => s.id === id)?.zone;
  const clash = (z: ShortcutZone) => z === zone || WIDE.includes(z) || (!!zone && WIDE.includes(zone));
  const other = SHORTCUTS.find((s) => s.id !== id && clash(s.zone) && shortcutKeys(s.id, overrides).includes(combo));
  return other ? { taken: other.id } : null;
}

/** Combinaison au format de `aria-keyshortcuts` (`Ctrl+Shift+K` → `Control+Shift+K`). */
export function ariaKeys(combo: string): string {
  return keyParts(combo)
    .map((k) => (k === "Ctrl" ? "Control" : k))
    .join("+");
}

/** Touches d'une combinaison (`Ctrl+Shift+K` → `["Ctrl", "Shift", "K"]`). */
export function keyParts(combo: string): string[] {
  return combo.split("+").filter(Boolean);
}

/** Libellé d'une touche dans la langue de l'interface (`names` : `shortcuts.keyNames`). */
export function keyLabel(key: string, names: Record<string, string>): string {
  return names[key] ?? key;
}

/** Combinaison lisible dans la langue de l'interface (`Ctrl+Shift+K` → `Ctrl+Maj+K`). */
export function comboLabel(combo: string, names: Record<string, string>): string {
  return keyParts(combo)
    .map((k) => keyLabel(k, names))
    .join("+");
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Raccourcis dont le libellé ou une touche contient le texte cherché (sans casse ni accents).
 *  Côté touches, espaces et virgules valent un « + » (« ctrl maj k » = « ctrl+maj+k »). */
export function filterShortcuts(list: Shortcut[], query: string, label: (s: Shortcut) => string, combo: (k: string) => string): Shortcut[] {
  const q = fold(query.trim());
  if (!q) return list;
  const keysQ = q.replace(/\s*[\s,+]\s*/g, "+");
  return list.filter((s) => fold(label(s)).includes(q) || s.keys.some((k) => fold(combo(k)).includes(keysQ)));
}
