// Git LFS dans chaque dépôt ouvert : installé, utilisé, motifs suivis (lus à l'ouverture et
// après « Suivre avec LFS »). Sert au bandeau « git-lfs manque » et au menu d'un fichier.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import type { LfsInfo, LfsLock } from "../lib/types";
import { useDialogs } from "./dialogs";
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
  /** Ne suit plus `pattern` avec LFS. */
  untrack(path: string, pattern: string): Promise<boolean>;
  /** Verrous lus sur le serveur (commande réseau : lus à la demande, pas à l'ouverture). */
  locks: Record<string, LfsLock[] | undefined>;
  loadLocks(path: string): Promise<void>;
  lock(path: string, file: string): Promise<void>;
  /** Retire le verrou ; celui de quelqu'un d'autre seulement après confirmation. */
  unlock(path: string, file: string): Promise<void>;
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
  locks: {},
  async loadLocks(path) {
    try {
      const locks = await api.lfsLocks(path);
      set((s) => ({ locks: { ...s.locks, [path]: locks } }));
    } catch {
      // Serveur sans verrous (ou injoignable) : rien à montrer, et pas de nouvel essai à
      // chaque menu.
      set((s) => ({ locks: { ...s.locks, [path]: [] } }));
    }
  },
  async lock(path, file) {
    const out = await useOps.getState().quiet(path, "remote", () => api.lfsLock(path, file));
    if (!out.ok) return void useApp.setState({ error: errorCode(out.error) });
    await get().loadLocks(path);
    useApp.getState().notify(i18n.t("lfs.locked", { file }));
  },
  async unlock(path, file) {
    const lock = get().locks[path]?.find((l) => l.path === file);
    const force = !!lock && !lock.mine;
    if (force) {
      const ok = await useDialogs.getState().choose({
        repo: path,
        title: i18n.t("lfs.forceTitle"),
        body: i18n.t("lfs.forceBody", { file, owner: lock.owner }),
        choices: [{ id: "force", label: i18n.t("lfs.forceUnlock"), danger: true }],
      });
      if (ok !== "force") return;
    }
    const out = await useOps.getState().quiet(path, "remote", () => api.lfsUnlock(path, file, force));
    if (!out.ok) return void useApp.setState({ error: errorCode(out.error) });
    await get().loadLocks(path);
    useApp.getState().notify(i18n.t("lfs.unlocked", { file }));
  },
  async untrack(path, pattern) {
    const out = await useOps.getState().quiet(path, "operation", () => api.lfsUntrack(path, pattern));
    if (!out.ok) {
      useApp.setState({ error: errorCode(out.error) });
      return false;
    }
    await Promise.all([get().load(path), useWork.getState().refresh(path)]);
    useApp.getState().notify(i18n.t("lfs.untracked", { pattern }));
    return true;
  },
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

/** `file` suivi par l'un des motifs LFS (comme `.gitattributes` à la racine) : un motif sans
 *  `/` vaut pour le nom du fichier où qu'il soit, sinon pour le chemin entier ; `*` ne passe
 *  pas un `/`, `**` si. */
export function lfsMatches(patterns: readonly string[], file: string): boolean {
  return lfsMatcher(patterns)(file);
}

/** Comme `lfsMatches`, motifs compilés une fois (une liste de fichiers les teste tous). */
export function lfsMatcher(patterns: readonly string[]): (file: string) => boolean {
  const tests = patterns.map((p) => {
    const pattern = p.replace(/^\//, "");
    const re = new RegExp(
      `^${pattern
        .split(/(\*\*\/?|\*|\?)/)
        .map((part) => (part === "**" || part === "**/" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
        .join("")}$`,
    );
    return { re, whole: pattern.includes("/") };
  });
  return (file) => {
    const name = file.split("/").pop() ?? file;
    return tests.some((t) => t.re.test(t.whole ? file : name));
  };
}

/** Motif LFS proposé pour un fichier : son extension (`*.psd`) ; `null` sans extension. */
export function lfsPatternFor(file: string): string | null {
  const name = file.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return `*.${name.slice(dot + 1)}`;
}
