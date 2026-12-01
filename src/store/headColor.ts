// Couleur de la branche courante dans le graphe (celle de sa colonne, ou celle que fixe une
// règle), par dépôt : la barre latérale en teinte le dossier qui la contient. Écrite par le
// graphe à chaque mise en page ; gardée quand une autre vue le remplace.

import { create } from "zustand";

interface HeadColorState {
  /** Valeur CSS (`var(--g3)` ou couleur libre d'une règle). */
  colors: Record<string, string | undefined>;
  set(path: string, color: string | undefined): void;
}

export const useHeadColor = create<HeadColorState>((set) => ({
  colors: {},
  set: (path, color) => set((s) => (s.colors[path] === color ? s : { colors: { ...s.colors, [path]: color } })),
}));
