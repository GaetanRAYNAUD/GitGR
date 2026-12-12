import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import type { LanguageSetting } from "../lib/types";
import en from "./locales/en.json";
import frGit from "./locales/fr-git.json";
import fr from "./locales/fr.json";

export const LANGUAGES = ["fr", "en"] as const;

/** Français avec le vocabulaire Git en anglais (push, pull, fetch, stage…) : ne contient que
 *  les textes qui changent, le reste vient de `fr`. Étiquette BCP 47 à usage privé : dates et
 *  nombres restent formatés en français. */
export const FR_GIT = "fr-x-git";

/** Langue effective : celle choisie, sinon celle du système (FR si francophone, EN sinon) ;
 *  en français, vocabulaire Git en anglais sauf si `gitTermsFrench`. */
export function resolveLanguage(setting: LanguageSetting, gitTermsFrench = false): string {
  const lng = setting !== "system" ? setting : navigator.language.toLowerCase().startsWith("fr") ? "fr" : "en";
  return lng === "fr" && !gitTermsFrench ? FR_GIT : lng;
}

i18n.use(initReactI18next).init({
  resources: { fr: { translation: fr }, [FR_GIT]: { translation: frGit }, en: { translation: en } },
  lng: resolveLanguage("system"),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

export default i18n;
