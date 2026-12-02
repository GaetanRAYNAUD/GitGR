// Le raccourci « Relire » (F5 par défaut) relit le dépôt et, quand une page en pleine largeur
// est ouverte (exécutions de CI, PR, issue, release), les données de cette page : chaque page
// s'inscrit ici le temps qu'elle est affichée. Une seule vue de dépôt est montée à la fois
// (l'onglet actif) : la dernière inscrite est celle qu'on voit.

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useApp } from "../store/app";
import { ariaKeys, keyLabel, keyParts, shortcutKeys } from "./shortcuts";

const pages: { current: () => void }[] = [];

/** Inscrit la relecture de la page affichée tant que le composant est monté. */
export function useViewRefresh(reload: () => void) {
  const ref = useRef(reload);
  ref.current = reload;
  useEffect(() => {
    pages.push(ref);
    return () => {
      const i = pages.lastIndexOf(ref);
      if (i >= 0) pages.splice(i, 1);
    };
  }, []);
}

/** Relit la page ouverte, s'il y en a une ; `true` si elle l'a été. */
export function refreshOpenView(): boolean {
  const top = pages[pages.length - 1];
  if (!top) return false;
  top.current();
  return true;
}

/** Infobulle et `aria-keyshortcuts` d'un bouton « Relire » : le libellé suivi de la combinaison
 *  choisie dans les réglages (« Relire (F5) »). */
export function useRefreshHint(label: string): { title: string; "aria-keyshortcuts"?: string } {
  const { t } = useTranslation();
  const combo = useApp((s) => shortcutKeys("refresh", s.settings.shortcuts)[0]);
  if (!combo) return { title: label };
  const names = t("shortcuts.keyNames", { returnObjects: true }) as Record<string, string>;
  const keys = keyParts(combo)
    .map((k) => keyLabel(k, names))
    .join("+");
  return { title: `${label} (${keys})`, "aria-keyshortcuts": ariaKeys(combo) };
}
