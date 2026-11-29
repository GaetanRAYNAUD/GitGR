// Bisect en cours, par dépôt : relu avec le dépôt (refs) et après chaque marque.

import { create } from "zustand";
import { api } from "../lib/api";
import type { BisectState } from "../lib/types";

/** Bisect automatique en cours : la commande, et la fin de sa sortie. */
export interface BisectRun {
  command: string;
  lines: string[];
  /** Interruption demandée, pas encore effective. */
  stopping: boolean;
}

/** Lignes de sortie gardées pendant un bisect automatique. */
export const RUN_LINES = 500;

interface BisectStore {
  /** `null` : aucun bisect ; absent : pas encore lu. */
  states: Record<string, BisectState | null | undefined>;
  /** Bisects automatiques en cours, par dépôt. */
  runs: Record<string, BisectRun | undefined>;
  load(path: string): Promise<void>;
  set(path: string, state: BisectState | null): void;
  startRun(path: string, command: string): void;
  addLine(path: string, line: string): void;
  stopRun(path: string): Promise<void>;
  endRun(path: string): void;
}

export const useBisect = create<BisectStore>((set, get) => ({
  states: {},
  runs: {},
  startRun: (path, command) => set((s) => ({ runs: { ...s.runs, [path]: { command, lines: [], stopping: false } } })),
  addLine: (path, line) =>
    set((s) => {
      const run = s.runs[path];
      if (!run) return s;
      const lines = run.lines.length >= RUN_LINES ? [...run.lines.slice(run.lines.length - RUN_LINES + 1), line] : [...run.lines, line];
      return { runs: { ...s.runs, [path]: { ...run, lines } } };
    }),
  async stopRun(path) {
    const run = get().runs[path];
    if (!run || run.stopping) return;
    set((s) => ({ runs: { ...s.runs, [path]: { ...run, stopping: true } } }));
    await api.bisectCancel(path).catch(() => false);
  },
  endRun: (path) => set((s) => ({ runs: { ...s.runs, [path]: undefined } })),
  async load(path) {
    try {
      const state = await api.bisectState(path);
      set((s) => ({ states: { ...s.states, [path]: state } }));
    } catch {
      // Dépôt illisible : l'erreur est déjà montrée ailleurs.
    }
  },
  set: (path, state) => set((s) => ({ states: { ...s.states, [path]: state } })),
}));
