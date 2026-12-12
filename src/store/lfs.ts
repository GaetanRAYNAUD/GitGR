// Git LFS dans chaque dépôt ouvert : installé, utilisé, motifs suivis (lus à l'ouverture et
// après « Suivre avec LFS »). Sert au bandeau « git-lfs manque » et au menu d'un fichier.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import type { LfsInfo } from "../lib/types";
import { useApp } from "./app";
import { useOps } from "./ops";
import { useWork } from "./worktree";

interface LfsState {
  info: Record<string, LfsInfo | undefined>;
  /** Dépôts dont le bandeau « git-lfs manque » a été fermé (jusqu'au prochain lancement). */
  dismissed: Record<string, boolean>;
  load(path: string): Promise<void>;
  dismiss(path: string): void;
  /** Suit `pattern` avec LFS ; `true` si c'est fait. */
  track(path: string, pattern: string): Promise<boolean>;
}

export const useLfs = create<LfsState>((set, get) => ({
  info: {},
  dismissed: {},
  async load(path) {
    try {
      const info = await api.lfsInfo(path);
      set((s) => ({ info: { ...s.info, [path]: info } }));
    } catch {
      // Sans réponse, rien à signaler : le bandeau et le menu restent comme avant.
    }
  },
  dismiss: (path) => set((s) => ({ dismissed: { ...s.dismissed, [path]: true } })),
  async track(path, pattern) {
    // `.gitattributes` modifié et indexé : dans la file des opérations du dépôt.
    const out = await useOps.getState().quiet(path, "operation", () => api.lfsTrack(path, pattern));
    if (!out.ok) {
      useApp.setState({ error: errorCode(out.error) });
      return false;
    }
    await Promise.all([get().load(path), useWork.getState().refresh(path)]);
    useApp.getState().notify(i18n.t("lfs.tracked", { pattern }));
    return true;
  },
}));

/** Motif LFS proposé pour un fichier : son extension (`*.psd`) ; `null` sans extension. */
export function lfsPatternFor(file: string): string | null {
  const name = file.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return `*.${name.slice(dot + 1)}`;
}
