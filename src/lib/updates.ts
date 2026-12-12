// Mises à jour de GitGR : ce que permet chaque paquet, notes de version sur le site.

import type { InstallKind } from "./types";

/** Notes de version : la page « Changelog » du site de GitGR, en anglais si l'app l'est. */
export function changelogUrl(language: string): string {
  return `https://git.gaetanraynaud.fr${language.startsWith("en") ? "/en" : ""}/changelog/`;
}

/** Notes d'une version : son ancre (`#vX.Y.Z`) sur la page « Changelog » du site. */
export function releaseUrl(version: string, language: string): string {
  return `${changelogUrl(language)}#v${version.replace(/^v/, "")}`;
}

/** Comment GitGR se met à jour selon son paquet : seul (installateur Windows, AppImage, macOS),
 *  par le gestionnaire de paquets (deb, rpm : l'app prévient seulement), ou pas du tout
 *  (build de développement). */
export function updateMode(kind: InstallKind): "auto" | "manual" | "none" {
  switch (kind) {
    case "nsis":
    case "msi":
    case "appimage":
    case "app":
      return "auto";
    case "deb":
    case "rpm":
      return "manual";
    default:
      return "none";
  }
}
