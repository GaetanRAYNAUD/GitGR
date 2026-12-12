// Submodules de chaque dépôt ouvert : liste et état (relus avec les refs et les modifications
// en cours), bandeau « pas à jour », mise à jour, ouverture dans un onglet, dépôt parent d'un
// submodule ouvert en onglet.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import type { Submodule } from "../lib/types";
import { useApp } from "./app";
import { useOps } from "./ops";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

interface SubmodulesState {
  lists: Record<string, Submodule[] | undefined>;
  /** Commit enregistré vu au dernier chargement, par submodule : un changement venu du
   *  dépôt parent (pull, checkout…) laisse le submodule en retard. */
  seen: Record<string, Record<string, string | null> | undefined>;
  /** Submodules laissés en retard par une opération du dépôt parent (pas par l'utilisateur). */
  stale: Record<string, string[] | undefined>;
  /** Bandeau fermé (« Plus tard ») jusqu'à la prochaine opération qui en laisse en retard. */
  dismissed: Record<string, boolean | undefined>;
  /** Dépôt dont celui-ci est un submodule (`null` : aucun ; absent : pas encore lu). */
  parents: Record<string, string | null | undefined>;
  load(path: string): Promise<void>;
  loadParent(path: string): void;
  dismiss(path: string): void;
  /** `git submodule update --recursive` (`--init` pour ceux pas initialisés) ; `paths` vide : tous. */
  update(path: string, paths: string[], opts?: { confirm?: boolean }): Promise<boolean>;
  /** Ouvre le submodule dans un onglet (dépôt à part entière). */
  open(path: string, sub: string): void;
  /** Revient à l'onglet du dépôt parent (ou le rouvre). */
  openParent(path: string): boolean;
}

/** Dossier d'un submodule : la racine du dépôt + son chemin. */
export const subDir = (path: string, sub: string) => `${path.replace(/[\\/]+$/, "")}/${sub}`;

/** Ceux que le bandeau signale : pas initialisés, ou laissés en retard par une opération. */
export function outdated(list: Submodule[], stale: string[]): Submodule[] {
  return list.filter((s) => s.state === "uninit" || (s.state === "moved" && stale.includes(s.path)));
}

export const useSubmodules = create<SubmodulesState>((set, get) => ({
  lists: {},
  seen: {},
  stale: {},
  dismissed: {},
  parents: {},

  async load(path) {
    let list: Submodule[];
    try {
      list = await api.listSubmodules(path);
    } catch {
      return;
    }
    const prev = get().seen[path];
    const stale = new Set((get().stale[path] ?? []).filter((p) => list.some((s) => s.path === p && s.state === "moved")));
    let fresh: string[] = [];
    if (prev) {
      fresh = list.filter((s) => s.state === "moved" && s.path in prev && prev[s.path] !== s.recorded).map((s) => s.path);
      for (const p of fresh) stale.add(p);
    }
    const seen = Object.fromEntries(list.map((s) => [s.path, s.recorded]));
    set((s) => ({
      lists: { ...s.lists, [path]: list },
      seen: { ...s.seen, [path]: seen },
      stale: { ...s.stale, [path]: [...stale] },
      dismissed: fresh.length ? { ...s.dismissed, [path]: false } : s.dismissed,
    }));
    // Réglage « Mettre à jour les submodules après un pull ou un checkout ».
    if (fresh.length && useApp.getState().settings.autoUpdateSubmodules) void get().update(path, fresh);
  },

  loadParent(path) {
    if (path in get().parents) return;
    set((s) => ({ parents: { ...s.parents, [path]: null } }));
    api.submoduleParent(path).then(
      (parent) => set((s) => ({ parents: { ...s.parents, [path]: parent } })),
      () => {},
    );
  },

  dismiss: (path) => set((s) => ({ dismissed: { ...s.dismissed, [path]: true } })),

  async update(path, paths, opts) {
    const list = get().lists[path] ?? [];
    const chosen = paths.length ? list.filter((s) => paths.includes(s.path)) : list;
    // Revenir au commit enregistré jette les commits du submodule qui ne sont sur aucune
    // branche, et git refuse s'il y a des modifications en cours : on prévient.
    if (opts?.confirm && chosen.some((s) => s.dirty || (s.ahead ?? 0) > 0)) {
      const { useDialogs } = await import("./dialogs");
      const names = chosen.filter((s) => s.dirty || (s.ahead ?? 0) > 0).map((s) => s.path);
      const ok = await useDialogs.getState().choose({
        title: t("submodules.updateTitle"),
        body: t("submodules.updateBody", { names: names.join(", ") }),
        choices: [{ id: "update", label: t("submodules.updateAnyway"), danger: true }],
      });
      if (ok !== "update") return false;
    }
    const init = chosen.some((s) => s.state === "uninit");
    const out = await useOps.getState().quiet(path, "submodules", () => api.updateSubmodules(path, paths, init));
    await get().load(path);
    if (!out.ok) {
      if (out.error === "cancelled") useApp.getState().notify(t("repo.netCancelled"));
      else useApp.setState({ error: errorCode(out.error) });
      return false;
    }
    set((s) => ({ stale: { ...s.stale, [path]: (s.stale[path] ?? []).filter((p) => paths.length > 0 && !paths.includes(p)) } }));
    useApp.getState().notify(paths.length === 1 ? t("submodules.updatedOne", { name: paths[0] }) : t("submodules.updated"));
    return true;
  },

  open(path, sub) {
    void useApp.getState().openPath(subDir(path, sub));
  },

  openParent(path) {
    const parent = get().parents[path];
    if (!parent) return false;
    const app = useApp.getState();
    if (app.tabs.includes(parent)) app.activate(parent);
    else void app.openPath(parent);
    return true;
  },
}));
