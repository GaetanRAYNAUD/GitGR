// Submodules de chaque dépôt ouvert : liste et état (relus avec les refs et les modifications
// en cours), bandeau « pas à jour », mise à jour, ouverture dans un onglet, dépôt parent d'un
// submodule ouvert en onglet.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import type { Submodule } from "../lib/types";
import { useApp } from "./app";
import { useGraph } from "./graph";
import { useOps } from "./ops";
import { useProfiles } from "./profiles";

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
  /** Ouvre le submodule dans un onglet (dépôt à part entière), juste après celui du parent ;
   *  à la première ouverture, il prend la couleur et le profil du parent. `sha` : commit à
   *  sélectionner dans son graphe. */
  open(path: string, sub: string, sha?: string): Promise<void>;
  /** Revient à l'onglet du dépôt parent (ou le rouvre). */
  openParent(path: string): boolean;
  /** Demande une URL et un dossier, puis ajoute le submodule (indexé, pas commité). */
  add(path: string): Promise<boolean>;
  /** Retire le submodule, après confirmation. */
  remove(path: string, sub: Submodule): Promise<boolean>;
  setUrl(path: string, sub: Submodule): Promise<boolean>;
  setBranch(path: string, sub: Submodule): Promise<boolean>;
  /** Montre l'onglet de `path` (ou le rouvre) : un maillon du fil d'Ariane. */
  show(path: string): void;
}

/** Fin d'un ajout / retrait / changement : liste et copie de travail relues, puis message. */
async function finish(path: string, out: { ok: boolean; error?: unknown }, done: string): Promise<boolean> {
  const { useWork } = await import("./worktree");
  await Promise.all([useSubmodules.getState().load(path), useWork.getState().refresh(path)]);
  if (!out.ok) {
    if (out.error === "cancelled") useApp.getState().notify(t("repo.netCancelled"));
    else useApp.setState({ error: errorCode(out.error) });
    return false;
  }
  useApp.getState().notify(done);
  return true;
}

/** Dossier d'un submodule : la racine du dépôt + son chemin. */
export const subDir = (path: string, sub: string) => `${path.replace(/[\\/]+$/, "")}/${sub}`;

/** Ceux que le bandeau signale : pas initialisés, ou laissés en retard par une opération. */
export function outdated(list: Submodule[], stale: string[]): Submodule[] {
  return list.filter((s) => s.state === "uninit" || (s.state === "moved" && stale.includes(s.path)));
}

const slash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
const samePath = (a: string, b: string) => slash(a) === slash(b);

/** Première ouverture d'un submodule : la couleur d'onglet et le profil de son parent (un
 *  submodule d'un dépôt client pousse avec l'identité du client) ; modifiables ensuite. */
function inherit(parent: string, sub: string) {
  const app = useApp.getState();
  const color = app.repos.find((r) => r.path === parent)?.color;
  if (color && !app.repos.find((r) => r.path === sub)?.color) app.setRepoColor(sub, color);
  const profiles = useProfiles.getState();
  const profile = profiles.repoProfiles[parent]?.active;
  if (profile && !profiles.repoProfiles[sub]?.active) void profiles.setActive(sub, profile);
}

/** Attend la première page du graphe d'un onglet qui vient de s'ouvrir (faux : rien après 15 s). */
function graphLoaded(path: string): Promise<boolean> {
  const ready = () => {
    const g = useGraph.getState().graphs[path];
    return !!g && (g.commits.length > 0 || g.done || !!g.error);
  };
  if (ready()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const stop = useGraph.subscribe(() => {
      if (!ready()) return;
      stop();
      clearTimeout(timer);
      resolve(true);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(false);
    }, 15_000);
  });
}


/** Nom du dossier d'un dépôt. */
export const baseName = (p: string) => slash(p).split("/").pop() ?? p;

/** Chemin de `child` dans `parent` (`libs/moteur`), sinon son nom de dossier. */
export function relativeTo(parent: string, child: string): string {
  const a = slash(parent);
  const b = slash(child);
  return b.toLowerCase().startsWith(`${a.toLowerCase()}/`) ? b.slice(a.length + 1) : baseName(child);
}

/** Dépôts dont `path` est un submodule, du plus haut au plus proche (fil d'Ariane). */
export function ancestors(parents: Record<string, string | null | undefined>, path: string): string[] {
  const out: string[] = [];
  for (let p = parents[path]; p && !out.includes(p) && p !== path && out.length < 16; p = parents[p]) out.unshift(p);
  return out;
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
        repo: path,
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

  async add(path) {
    const { useDialogs } = await import("./dialogs");
    const taken = new Set((get().lists[path] ?? []).map((s) => s.path));
    const answer = await useDialogs.getState().input({
      repo: path,
      title: t("submodules.addTitle"),
      label: t("submodules.url"),
      mono: true,
      initial: "",
      submit: t("submodules.add"),
      second: {
        label: t("submodules.folder"),
        initial: "",
        placeholder: "libs/nom",
        validate: (v) => {
          const clean = v.trim().replace(/^\/+|\/+$/g, "");
          if (!clean || clean.split("/").includes("..")) return t("submodules.folderInvalid");
          return taken.has(clean) ? t("submodules.folderTaken") : null;
        },
      },
      validate: (v) => (v.trim() && !v.trim().startsWith("-") ? null : t("submodules.urlInvalid")),
    });
    if (!answer) return false;
    const sub = (answer.second ?? "").trim().replace(/^\/+|\/+$/g, "");
    const out = await useOps.getState().quiet(path, "submodules", () => api.addSubmodule(path, answer.value.trim(), sub, null));
    return finish(path, out, t("submodules.added", { name: sub }));
  },

  async remove(path, sub) {
    const { useDialogs } = await import("./dialogs");
    const risky = sub.dirty || (sub.ahead ?? 0) > 0;
    const ok = await useDialogs.getState().choose({
      repo: path,
      title: t("submodules.removeTitle", { name: sub.path }),
      body: t(risky ? "submodules.removeBodyRisky" : "submodules.removeBody", { name: sub.path }),
      choices: [{ id: "remove", label: t("submodules.remove"), danger: true }],
    });
    if (ok !== "remove") return false;
    const out = await useOps.getState().quiet(path, "submodules", () => api.removeSubmodule(path, sub.path));
    return finish(path, out, t("submodules.removed", { name: sub.path }));
  },

  async setUrl(path, sub) {
    const { useDialogs } = await import("./dialogs");
    const answer = await useDialogs.getState().input({
      repo: path,
      title: t("submodules.urlTitle", { name: sub.path }),
      label: t("submodules.url"),
      mono: true,
      initial: sub.url ?? "",
      submit: t("submodules.change"),
      validate: (v) => (v.trim() && !v.trim().startsWith("-") ? null : t("submodules.urlInvalid")),
    });
    if (!answer || answer.value.trim() === sub.url) return false;
    const out = await useOps.getState().quiet(path, "submodules", () => api.setSubmoduleUrl(path, sub.path, answer.value.trim()));
    return finish(path, out, t("submodules.urlChanged", { name: sub.path }));
  },

  async setBranch(path, sub) {
    const { useDialogs } = await import("./dialogs");
    const current = await api.submoduleBranch(path, sub.path).catch(() => null);
    const answer = await useDialogs.getState().input({
      repo: path,
      title: t("submodules.branchTitle", { name: sub.path }),
      subtitle: t("submodules.branchHint"),
      label: t("submodules.branch"),
      mono: true,
      optional: true,
      initial: current ?? "",
      submit: t("submodules.change"),
      validate: (v) => (/^-|\s/.test(v.trim()) ? t("submodules.branchInvalid") : null),
    });
    if (!answer) return false;
    const branch = answer.value.trim() || null;
    if (branch === current) return false;
    const out = await useOps.getState().quiet(path, "submodules", () => api.setSubmoduleBranch(path, sub.path, branch));
    return finish(path, out, branch ? t("submodules.branchChanged", { name: sub.path, branch }) : t("submodules.branchDefault", { name: sub.path }));
  },

  async open(path, sub, sha) {
    const app = useApp.getState();
    const dir = subDir(path, sub);
    const known = app.repos.some((r) => samePath(r.path, dir));
    const opened = await app.openPath(dir, { after: path });
    if (!opened) return;
    // Le parent est connu (sauf pour un imbriqué, ouvert depuis le dépôt du haut : git le dira).
    if (!get().lists[path]?.find((s) => s.path === sub)?.parent) set((s) => ({ parents: { ...s.parents, [opened]: path } }));
    if (!known) inherit(path, opened);
    if (!sha) return;
    const found = (await graphLoaded(opened)) && (await useGraph.getState().reveal(opened, sha));
    if (!found) useApp.getState().notify(t("submodules.commitNotFound", { sha: sha.slice(0, 7) }));
  },

  openParent(path) {
    const parent = get().parents[path];
    if (!parent) return false;
    get().show(parent);
    return true;
  },

  show(path) {
    const app = useApp.getState();
    if (app.tabs.includes(path)) app.activate(path);
    else void app.openPath(path);
  },
}));
