// Couleur de voie de chaque branche, telle que le graphe la dessine (voie de son commit, ou
// couleur fixe de ses règles) : reprise devant son nom dans la barre latérale et la palette.
// Publiée par le graphe du dépôt affiché ; absente tant qu'il n'est pas dessiné, ou pour une
// branche dont le commit n'est pas chargé.

import { create } from "zustand";

interface LaneColorsStore {
  /** Par dépôt : nom complet de la ref (`refs/heads/main`) → couleur CSS. */
  byRepo: Record<string, Record<string, string> | undefined>;
  set(path: string, colors: Record<string, string>): void;
}

export const useLaneColors = create<LaneColorsStore>((set) => ({
  byRepo: {},
  set: (path, colors) => set((s) => ({ byRepo: { ...s.byRepo, [path]: colors } })),
}));
