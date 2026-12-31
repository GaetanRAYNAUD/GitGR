// Piles d'annulation / rétablissement par dépôt (en mémoire, pour la session). Remplies par
// `store/ops.ts`, le commit (`store/worktree.ts`) et ce que des agents ont fait GitGR fermé ; rejouées par `useOps.undo / redo`.

import { create } from "zustand";
import { api } from "../lib/api";
import { repoFree } from "../lib/repoFree";
import type { UndoEntry } from "../lib/undo";

/** Opérations gardées par dépôt. */
const LIMIT = 50;

interface Stacks {
  undo: UndoEntry[];
  redo: UndoEntry[];
}

interface UndoStore {
  stacks: Record<string, Stacks | undefined>;
  /** Nouvelle opération : en haut de la pile d'annulation ; plus rien à rétablir. */
  record(path: string, entry: UndoEntry): void;
  /** Opération annulée (`undo`) ou rétablie (`redo`) : passe dans l'autre pile. */
  moved(path: string, dir: "undo" | "redo"): void;
  /** Le dépôt a changé autrement : plus rien d'annulable. */
  clear(path: string): void;
}

const empty: Stacks = { undo: [], redo: [] };

export const useUndo = create<UndoStore>((set) => ({
  stacks: {},
  record: (path, entry) =>
    set((s) => ({ stacks: { ...s.stacks, [path]: { undo: [...(s.stacks[path]?.undo ?? []), entry].slice(-LIMIT), redo: [] } } })),
  moved: (path, dir) =>
    set((s) => {
      const { undo, redo } = s.stacks[path] ?? empty;
      const [from, to] = dir === "undo" ? [undo, redo] : [redo, undo];
      const entry = from[from.length - 1];
      if (!entry) return s;
      const rest = from.slice(0, -1);
      const next = [...to, entry];
      return { stacks: { ...s.stacks, [path]: dir === "undo" ? { undo: rest, redo: next } : { undo: next, redo: rest } } };
    }),
  clear: (path) => set((s) => ({ stacks: { ...s.stacks, [path]: empty } })),
}));

/** Lectures de `restoreAgentUndo`, une par dépôt et par session. */
const restored = new Map<string, Promise<void>>();

/** Reprend ce que des agents ont fait dans ce dépôt GitGR fermé, si le dépôt n'a pas bougé depuis
 *  (src-tauri/src/agent_undo.rs) : une fois par session, avant la première opération. */
export function restoreAgentUndo(path: string): Promise<void> {
  let done = restored.get(path);
  if (!done) {
    done = repoFree(path)
      .then(() => api.agentUndoLeft(path))
      .then(
        (undo) => {
          if (undo.length) useUndo.setState((s) => (s.stacks[path] ? s : { stacks: { ...s.stacks, [path]: { undo, redo: [] } } }));
        },
        // Pas lisible : rien à annuler, retenté à la prochaine occasion.
        () => void restored.delete(path),
      );
    restored.set(path, done);
  }
  return done;
}

/** Appelle `f` à chaque fois que `entry` est annulée (`undo`) ou rétablie (`redo`), tant qu'elle
 *  est dans une des deux piles. */
export function onReplay(path: string, entry: UndoEntry, f: (dir: "undo" | "redo") => void) {
  let done = true;
  const stop = useUndo.subscribe((s) => {
    const st = s.stacks[path];
    const now = !!st?.undo.includes(entry);
    if (!now && !st?.redo.includes(entry)) return stop();
    if (now === done) return;
    done = now;
    f(now ? "redo" : "undo");
  });
}

/** Prochaine opération à annuler (`undo`) ou à rétablir (`redo`). */
export function nextEntry(path: string, dir: "undo" | "redo"): UndoEntry | undefined {
  const st = useUndo.getState().stacks[path];
  const list = dir === "undo" ? st?.undo : st?.redo;
  return list?.[list.length - 1];
}
