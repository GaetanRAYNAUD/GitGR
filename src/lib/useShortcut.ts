// Raccourcis choisis dans les réglages, pour les écouteurs et les textes qui les citent
// (infobulles, aides, `aria-keyshortcuts`) : cf. `lib/shortcuts.ts`.

import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import { useApp } from "../store/app";
import { ariaKeys, comboLabel, matches, shortcutKeys } from "./shortcuts";

/** La touche pressée est-elle une combinaison (choisie, ou d'origine) du raccourci `id` ? */
export function pressed(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, id: string): boolean {
  return matches(e, id, useApp.getState().settings.shortcuts);
}

const names = () => i18n.t("shortcuts.keyNames", { returnObjects: true }) as Record<string, string>;

/** Première combinaison du raccourci `id`, lisible (`Ctrl+Maj+K`), hors composant. */
export function shortcutText(id: string): string {
  return comboLabel(shortcutKeys(id, useApp.getState().settings.shortcuts)[0] ?? "", names());
}

/** Dans un composant : `label(id)` (première combinaison, lisible) et `aria(id)` (toutes, au
 *  format de `aria-keyshortcuts`), relus quand les réglages ou la langue changent. */
export function useShortcuts(): { label: (id: string) => string; aria: (id: string) => string } {
  const { t } = useTranslation();
  const overrides = useApp((s) => s.settings.shortcuts);
  const keyNames = t("shortcuts.keyNames", { returnObjects: true }) as Record<string, string>;
  return {
    label: (id) => comboLabel(shortcutKeys(id, overrides)[0] ?? "", keyNames),
    aria: (id) => shortcutKeys(id, overrides).map(ariaKeys).join(" "),
  };
}
