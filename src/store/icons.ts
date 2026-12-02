// Icônes d'onglet enregistrées dans le dossier de GitGR (src-tauri/src/icons.rs), lues une
// fois par session : nom du fichier → data URL.

import { useEffect } from "react";
import { create } from "zustand";
import { api } from "../lib/api";

interface IconsStore {
  /** Nom → data URL ; `null` : fichier disparu ; absent : jamais lu. */
  data: Record<string, string | null>;
}

export const useIcons = create<IconsStore>(() => ({ data: {} }));
const pending = new Set<string>();

/** Une icône qu'on vient d'enregistrer : affichée sans la relire. */
export function rememberIcon(name: string, data: string) {
  useIcons.setState((s) => ({ data: { ...s.data, [name]: data } }));
}

/** Image de l'icône `name`, lue au premier affichage ; `null` tant qu'elle n'est pas là, ou si
 *  son fichier a disparu (la pastille la remplace). */
export function useIconUrl(name: string | undefined): string | null {
  const url = useIcons((s) => (name ? s.data[name] : undefined));
  useEffect(() => {
    if (!name || pending.has(name) || name in useIcons.getState().data) return;
    pending.add(name);
    api.iconData(name).then(
      (d) => useIcons.setState((s) => ({ data: { ...s.data, [name]: d } })),
      () => pending.delete(name),
    );
  }, [name]);
  return url ?? null;
}
