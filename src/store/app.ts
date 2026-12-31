// État global de l'interface (zustand).

import { create } from "zustand";
import { api, errorCode } from "../lib/api";
import { colorCss } from "../lib/colors";
import type { ColorValue, DiffOpts, GitInfo, RepoEntry, RepoGroup, RepoSummary, RepoUi, Settings } from "../lib/types";
import { addToGroup, groupOf, groupTarget, insertTab, moveInGroup, moveUnit, newGroupId, normalizeTabs, removeFromGroup, tabUnits, unitKeyOf } from "../lib/groups";
import i18n from "../i18n";
import { useDialogs } from "./dialogs";
import { openRepoAsking } from "./openRepo";
import { useGraph } from "./graph";
import { useProfiles } from "./profiles";
import { useWork } from "./worktree";

export interface SummaryState {
  loading: boolean;
  data?: RepoSummary;
  error?: string;
}

interface AppStore {
  ready: boolean;
  git: GitInfo | null;
  repos: RepoEntry[];
  /** Chemins des dépôts ouverts en onglets (ceux d'un groupe côte à côte, cf. lib/groups). */
  tabs: string[];
  /** Groupes de dépôts. */
  groups: RepoGroup[];
  /** Groupe où entre le prochain dépôt ouvert (« + » de la deuxième barre). */
  joinGroup: string | null;
  /** Onglet actif ; `null` = écran d'accueil. */
  active: string | null;
  /** Page des paramètres affichée (par-dessus l'onglet actif). */
  settingsOpen: boolean;
  /** Section ouverte dans la page des réglages (retenue jusqu'à la fermeture de l'app). */
  settingsSection?: string;
  settings: Settings;
  summaries: Record<string, SummaryState>;
  /** Préférences d'affichage par dépôt (absent = valeurs par défaut). */
  repoUi: Record<string, RepoUi>;
  /** Dernière erreur à afficher (code backend ou message). */
  error: string | null;
  /** Message d'information ; `sticky` : reste affiché jusqu'à ce qu'on le ferme. */
  notice: { text: string; sticky: boolean; id: number; actions?: NoticeAction[] } | null;
  /** Actions proposées avec l'erreur affichée (Réessayer, Pull puis push…), valables tant que
   *  c'est la même erreur (`for`). */
  errorActions: { for: string; actions: NoticeAction[] } | null;

  init(): Promise<void>;
  recheckGit(): Promise<void>;
  /** Ouvre le dépôt dans un onglet (`after` : juste après cet onglet, cf. `insertTab`) ;
   *  renvoie sa racine telle que l'app la connaît, `null` s'il n'a pas pu être ouvert. */
  openPath(path: string, opts?: { after?: string }): Promise<string | null>;
  /** Dossier qui n'est pas un dépôt : ses sous-dossiers qui en sont, à cocher, ouverts dans un
   *  groupe à son nom (ou celui du « + » de la deuxième barre). `false` : aucun dépôt trouvé. */
  openReposIn(path: string): Promise<boolean>;
  pickAndOpen(title: string): Promise<void>;
  activate(path: string | null): void;
  openSettings(): void;
  closeSettings(): void;
  closeTab(path: string): void;
  cycleTab(delta: number): void;
  /** Déplace l'onglet `path` à la position `index` (bornée). */
  moveTab(path: string, index: number): void;
  /** Déplace l'unité `key` (dépôt, ou `group:<id>`) de la barre principale à la position `index`. */
  moveUnit(key: string, index: number): void;
  /** Crée un groupe avec ces dépôts ; renvoie son identifiant. */
  createGroup(name: string, paths: string[]): string;
  addToGroup(id: string, path: string): void;
  removeFromGroup(path: string): void;
  /** Remet les groupes tels qu'ils étaient (« Annuler » d'un groupe défait, d'un retrait). */
  restoreGroups(groups: RepoGroup[]): void;
  /** Remplace un dépôt introuvable de son groupe par `next` (même place, dernier consulté). */
  replaceInGroup(old: string, next: string): void;
  /** Déplace `path` à la position `index` de son groupe (ordre de la deuxième barre). */
  moveInGroup(path: string, index: number): void;
  renameGroup(id: string, name: string): void;
  setGroupColor(id: string, color: ColorValue | null): void;
  /** Icône d'onglet d'un groupe (nom donné par `api.saveIcon`) ; `null` = la pastille. */
  setGroupIcon(id: string, icon: string | null): void;
  setGroupProfile(id: string, profile: string | null): void;
  /** Supprime le groupe ; ses dépôts restent (en onglets séparés s'ils sont ouverts). */
  ungroup(id: string): void;
  /** Montre le groupe : son dernier dépôt consulté (ouvert s'il ne l'est pas). */
  activateGroup(id: string): void;
  /** Ferme tous les dépôts ouverts du groupe (le groupe reste défini). */
  closeGroup(id: string): void;
  forget(path: string): Promise<void>;
  /** Nom affiché d'un dépôt (vide / `null` = nom du dossier). */
  rename(path: string, alias: string | null): void;
  /** Couleur de la pastille d'onglet (`null` = automatique). */
  setRepoColor(path: string, color: ColorValue | null): void;
  /** Icône d'onglet d'un dépôt (nom donné par `api.saveIcon`) ; `null` = la pastille. */
  setRepoIcon(path: string, icon: string | null): void;
  updateSettings(patch: Partial<Settings>): void;
  /** Change des tailles (`null` = retour à la valeur par défaut). Pendant un glisser,
   *  `persist: false` évite d'écrire l'état à chaque mouvement ; on enregistre au relâcher. */
  setLayout(patch: Record<string, number | null>, persist?: boolean): void;
  /** Hauteur d'une section du panneau de gauche de `path` (`null` = par défaut) ; `persist`
   *  comme pour `setLayout`. */
  setRepoHeight(path: string, key: string, value: number | null, persist?: boolean): void;
  refreshSummary(path: string): Promise<void>;
  /** Résumé, graphe puis copie de travail (F5, retour du focus, modification sur disque).
   *  Un appel pendant un rafraîchissement en cours en relance un seul à la fin. */
  refreshRepo(path: string): Promise<void>;
  setRepoUi(path: string, ui: RepoUi): void;
  /** Réglages que ces worktrees viennent de reprendre de leur dépôt principal ; leur affichage
   *  (sections, hauteurs) reste celui de l'interface. */
  followOptions(changed: Record<string, RepoUi>): void;
  dismissError(): void;
  /** `actions` : boutons du message (Ouvrir, Copier le lien…) ; il reste alors affiché plus longtemps. */
  notify(text: string, sticky?: boolean, actions?: NoticeAction[]): void;
  dismissNotice(): void;
}

let noticeSeq = 0;

/** L'état de l'app est lu (`useApp.ready` : réglages, dépôts, groupes). */
export function whenReady(): Promise<void> {
  if (useApp.getState().ready) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useApp.subscribe((s) => {
      if (!s.ready) return;
      stop();
      resolve();
    });
  });
}

/** Panneau de gauche d'un dépôt jamais réglé : Tags replié. */
export const DEFAULT_REPO_UI: RepoUi = { collapsed: ["tags"], hidden: [] };

/** Hauteurs de sections des réglages généraux (d'avant le réglage par dépôt), reprises par un
 *  dépôt à son premier réglage pour que les autres sections ne changent pas de taille. */
export function inheritedHeights(layout: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(layout ?? {})) {
    // Hauteurs de la barre latérale seulement : pas les détails d'un commit, la liste des
    // exécutions de CI ni le panneau des modifications.
    if (k.startsWith("h:") && k !== "h:details" && k !== "h:ci-runs" && !k.startsWith("h:stage:")) out[k] = v;
  }
  return out;
}

/** Bouton d'un message : un clic lance l'action ; keep le laisse ouvert (Copier le lien). */
export interface NoticeAction {
  label: string;
  onClick: () => void;
  keep?: boolean;
}

function persistSession(tabs: string[], active: string | null) {
  api.setSession({ openTabs: tabs, active }).catch(() => {});
}

/** Dernière requête de résumé lancée par dépôt : une réponse plus ancienne qui
 *  arriverait après une plus récente est ignorée. */
const summaryRequest: Record<string, number> = {};

/** Rafraîchissement complet en cours par dépôt ; `again` : redemandé entre-temps. */
const repoRefresh: Record<string, { again: boolean; done: Promise<void> }> = {};

export const useApp = create<AppStore>((set, get) => ({
  ready: false,
  git: null,
  repos: [],
  tabs: [],
  groups: [],
  joinGroup: null,
  settingsOpen: false,
  active: null,
  settings: { theme: "system", language: "system" },
  summaries: {},
  repoUi: {},
  error: null,
  notice: null,
  errorActions: null,

  async init() {
    let state, git, home;
    try {
      [state, git, home] = await Promise.all([api.getState(), api.gitInfo(), api.homeDir().catch(() => null)]);
    } catch (e) {
      // Ne jamais laisser une fenêtre vide : on démarre sur l'accueil avec l'erreur affichée.
      set({ ready: true, error: errorCode(e) });
      return;
    }
    const known = new Set(state.repos.map((r) => r.path));
    const groups = state.groups ?? [];
    const tabs = normalizeTabs(
      state.session.openTabs.filter((p) => known.has(p)),
      groups,
    );
    const active = state.session.active && tabs.includes(state.session.active) ? state.session.active : null;
    useProfiles.getState().load(state, home);
    set({ ready: true, git, repos: state.repos, tabs, groups, active, settings: state.settings, repoUi: state.repoUi ?? {} });
    // Tous les onglets : leur indicateur de travail en attente (barre d'onglets) en dépend.
    for (const p of tabs) get().refreshSummary(p);
  },

  async recheckGit() {
    set({ git: await api.gitInfo() });
  },

  async openPath(path, opts) {
    try {
      const entry = await openRepoAsking(path);
      if (!entry) return null;
      // « + » de la deuxième barre : le dépôt ouvert entre dans ce groupe.
      const join = get().joinGroup;
      if (join) {
        set({ joinGroup: null });
        if (get().groups.some((g) => g.id === join)) get().addToGroup(join, entry.path);
      }
      const { repos, tabs, groups } = get();
      const nextTabs = insertTab(tabs, entry.path, groups, opts?.after);
      set({
        repos: [entry, ...repos.filter((r) => r.path !== entry.path)],
        tabs: nextTabs,
        active: entry.path,
        error: null,
        settingsOpen: false,
      });
      useProfiles.getState().closePage();
      persistSession(nextTabs, entry.path);
      get().refreshSummary(entry.path);
      // Dernier dépôt consulté de son groupe, comme par `activate`.
      const g = groupOf(get().groups, entry.path);
      if (g && g.last !== entry.path) saveGroups(set, get, get().groups.map((x) => (x.id === g.id ? { ...x, last: entry.path } : x)));
      return entry.path;
    } catch (e) {
      const code = errorCode(e);
      if (code === "not_a_repo" && (await get().openReposIn(path))) return null;
      set({ error: code });
      return null;
    }
  },

  async openReposIn(path) {
    const found = await api.findRepos(path).catch(() => [] as string[]);
    if (found.length === 0) return false;
    const t = i18n.t.bind(i18n);
    const name = folderName(path);
    const join = get().joinGroup;
    const joined = join ? get().groups.find((g) => g.id === join) : undefined;
    const answer = await useDialogs.getState().input({
      title: t("folderRepos.title", { name }),
      subtitle: t(joined ? "folderRepos.bodyJoin" : "folderRepos.body", { count: found.length, group: joined?.name ?? name }),
      label: "",
      initial: "",
      noField: true,
      submit: t(joined ? "folderRepos.submitJoin" : "folderRepos.submit", { group: joined?.name ?? name }),
      picks: {
        label: t("folderRepos.pick"),
        items: found.map((p) => ({ id: p, label: relativeTo(path, p) })),
        checked: found,
      },
    });
    set({ joinGroup: null });
    const picked = answer?.picked ?? [];
    // Annulé : rien à signaler (le dossier n'est pas une erreur).
    if (picked.length === 0) return true;
    const entries: RepoEntry[] = [];
    const failed: string[] = [];
    for (const p of picked) {
      try {
        const entry = await openRepoAsking(p);
        if (entry) entries.push(entry);
      } catch {
        failed.push(relativeTo(path, p));
      }
    }
    if (failed.length) get().notify(t("folderRepos.failed", { list: failed.join(", ") }), true);
    if (entries.length === 0) return true;
    const paths = entries.map((e) => e.path);
    // Un seul dépôt choisi : ouvert seul, sans groupe (sauf « + » d'un groupe).
    if (joined) for (const p of paths) get().addToGroup(joined.id, p);
    else if (paths.length > 1) get().createGroup(name, paths);
    const { repos, groups } = get();
    let tabs = get().tabs;
    for (const p of paths) tabs = insertTab(tabs, p, groups);
    const opened = new Set(paths);
    set({
      repos: [...entries, ...repos.filter((r) => !opened.has(r.path))],
      tabs,
      active: paths[0],
      error: null,
      settingsOpen: false,
    });
    useProfiles.getState().closePage();
    persistSession(tabs, paths[0]);
    for (const p of paths) get().refreshSummary(p);
    const g = groupOf(get().groups, paths[0]);
    if (g && g.last !== paths[0]) saveGroups(set, get, get().groups.map((x) => (x.id === g.id ? { ...x, last: paths[0] } : x)));
    return true;
  },

  async pickAndOpen(title) {
    let path: string | null;
    try {
      path = await api.pickFolder(title);
    } catch (e) {
      set({ error: errorCode(e) });
      return;
    }
    if (path) await get().openPath(path);
  },

  openSettings() {
    useProfiles.getState().closePage();
    set({ settingsOpen: true });
  },

  closeSettings() {
    set({ settingsOpen: false });
  },

  activate(path) {
    set({ active: path, settingsOpen: false });
    useProfiles.getState().closePage();
    persistSession(get().tabs, path);
    if (path) get().refreshSummary(path);
    // Dernier dépôt consulté du groupe : celui que rouvre le groupe.
    const g = groupOf(get().groups, path);
    if (g && path && g.last !== path) saveGroups(set, get, get().groups.map((x) => (x.id === g.id ? { ...x, last: path } : x)));
  },

  closeTab(path) {
    const { tabs, active } = get();
    const idx = tabs.indexOf(path);
    if (idx < 0) return;
    const nextTabs = tabs.filter((p) => p !== path);
    let nextActive = active;
    if (active === path) nextActive = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
    set({ tabs: nextTabs, active: nextActive });
    persistSession(nextTabs, nextActive);
    useGraph.getState().drop(path);
    useWork.getState().drop(path);
  },

  cycleTab(delta) {
    // L'accueil (null) fait partie du cycle, en dernière position ; un groupe compte une fois.
    const { tabs, groups, active } = get();
    const units = tabUnits(tabs, groups);
    const ring: (string | null)[] = [...units.map((u) => u.key), null];
    const i = ring.indexOf(unitKeyOf(groups, active));
    const next = ring[(i + delta + ring.length) % ring.length];
    const unit = units.find((u) => u.key === next);
    if (unit?.kind === "group") get().activateGroup(unit.group.id);
    else get().activate(next);
  },

  moveUnit(key, index) {
    const { tabs, groups, active } = get();
    const next = moveUnit(tabs, groups, key, index);
    if (next === tabs) return;
    set({ tabs: next });
    persistSession(next, active);
  },

  createGroup(name, paths) {
    const id = newGroupId();
    let groups: RepoGroup[] = [...get().groups, { id, name, repos: [] }];
    for (const p of paths) groups = addToGroup(groups, id, p);
    saveGroups(set, get, groups);
    return id;
  },

  addToGroup(id, path) {
    saveGroups(set, get, addToGroup(get().groups, id, path));
    // Profil du groupe proposé au dépôt qui arrive : pris s'il n'en a pas, sinon proposé.
    const g = get().groups.find((x) => x.id === id);
    const profiles = useProfiles.getState();
    const own = profiles.repoProfiles[path]?.active ?? null;
    const wanted = g?.profile ? profiles.profiles.find((p) => p.id === g.profile) : undefined;
    if (!g || !wanted || own === wanted.id) return;
    if (!own) void profiles.setActive(path, wanted.id);
    else
      get().notify(i18n.t("groups.profileOther", { group: g.name, profile: wanted.name }), true, [
        { label: i18n.t("groups.profileAlign", { profile: wanted.name }), onClick: () => void profiles.setActive(path, wanted.id) },
      ]);
  },

  removeFromGroup(path) {
    saveGroups(set, get, removeFromGroup(get().groups, path));
  },

  restoreGroups(groups) {
    saveGroups(set, get, groups);
  },

  replaceInGroup(old, next) {
    const without = removeFromGroup(get().groups, next).map((g) => (g.repos.includes(old) ? { ...g, repos: g.repos.map((p) => (p === old ? next : p)), last: g.last === old ? next : g.last } : g));
    saveGroups(set, get, without);
  },

  moveInGroup(path, index) {
    const groups = get().groups;
    const next = moveInGroup(groups, path, index);
    if (next.some((g, i) => g !== groups[i])) saveGroups(set, get, next);
  },

  renameGroup(id, name) {
    const n = name.trim();
    if (n) saveGroups(set, get, get().groups.map((g) => (g.id === id ? { ...g, name: n } : g)));
  },

  setGroupColor(id, color) {
    saveGroups(set, get, get().groups.map((g) => (g.id === id ? { ...g, color: color ?? undefined } : g)));
  },

  setGroupIcon(id, icon) {
    saveGroups(set, get, get().groups.map((g) => (g.id === id ? { ...g, icon: icon ?? undefined } : g)));
  },

  setGroupProfile(id, profile) {
    saveGroups(set, get, get().groups.map((g) => (g.id === id ? { ...g, profile } : g)));
    // Profil par défaut du groupe : pris par ses dépôts qui n'en ont pas ; proposé à ceux qui
    // en ont un autre (choisi exprès, on ne l'écrase pas sans le demander).
    const g = get().groups.find((x) => x.id === id);
    const profiles = useProfiles.getState();
    const wanted = profile ? profiles.profiles.find((p) => p.id === profile) : undefined;
    if (!g || !wanted) return;
    const others: string[] = [];
    for (const path of g.repos) {
      const own = profiles.repoProfiles[path]?.active ?? null;
      if (!own) void profiles.setActive(path, wanted.id);
      else if (own !== wanted.id) others.push(path);
    }
    if (others.length)
      get().notify(i18n.t("groups.profileOthers", { count: others.length, group: g.name, profile: wanted.name }), true, [
        { label: i18n.t("groups.profileAlign", { profile: wanted.name }), onClick: () => others.forEach((p) => void profiles.setActive(p, wanted.id)) },
      ]);
  },

  ungroup(id) {
    saveGroups(set, get, get().groups.filter((g) => g.id !== id));
  },

  activateGroup(id) {
    const g = get().groups.find((x) => x.id === id);
    if (!g) return;
    // Le dernier consulté, sinon le premier ; un dépôt plus dans les récents ou illisible
    // (dossier déplacé, supprimé) cède la place au suivant.
    const known = (p: string) => get().repos.some((r) => r.path === p) && !get().summaries[p]?.error;
    const first = groupTarget(g);
    const target = [first, ...g.repos].find((p): p is string => !!p && known(p)) ?? first;
    if (!target) return;
    // Les autres dépôts du groupe : leur état pour la deuxième barre, sans les charger.
    for (const p of g.repos) if (p !== target && !get().summaries[p]) void get().refreshSummary(p);
    if (get().tabs.includes(target)) get().activate(target);
    else void get().openPath(target);
  },

  closeGroup(id) {
    const g = get().groups.find((x) => x.id === id);
    if (!g) return;
    const { tabs, active } = get();
    const open = tabs.filter((p) => g.repos.includes(p));
    if (!open.length) return;
    // L'onglet qui prend la place : l'unité suivante, sinon la précédente, sinon l'accueil.
    const units = tabUnits(tabs, get().groups);
    const at = units.findIndex((u) => u.kind === "group" && u.group.id === id);
    const near = units[at + 1] ?? units[at - 1];
    const nextActive = active && g.repos.includes(active) ? (near ? (near.kind === "repo" ? near.path : near.open[0]) : null) : active;
    const nextTabs = tabs.filter((p) => !g.repos.includes(p));
    set({ tabs: nextTabs, active: nextActive });
    persistSession(nextTabs, nextActive);
    for (const p of open) {
      useGraph.getState().drop(p);
      useWork.getState().drop(p);
    }
  },

  moveTab(path, index) {
    const { tabs, active } = get();
    const from = tabs.indexOf(path);
    const to = Math.max(0, Math.min(index, tabs.length - 1));
    if (from < 0 || from === to) return;
    const next = [...tabs];
    next.splice(from, 1);
    next.splice(to, 0, path);
    set({ tabs: next });
    persistSession(next, active);
  },

  async forget(path) {
    try {
      await api.forgetRepo(path);
    } catch (e) {
      set({ error: errorCode(e) });
      return;
    }
    const { repos, tabs, active, repoUi, groups } = get();
    const nextTabs = tabs.filter((p) => p !== path);
    // Retiré de son groupe (le backend l'a déjà fait dans l'état enregistré).
    set({ groups: removeFromGroup(groups, path) });
    const nextUi = { ...repoUi };
    delete nextUi[path];
    set({
      repos: repos.filter((r) => r.path !== path),
      tabs: nextTabs,
      active: active === path ? null : active,
      repoUi: nextUi,
    });
    useGraph.getState().drop(path);
    useWork.getState().drop(path);
    useProfiles.getState().forget(path);
  },

  rename(path, alias) {
    const a = alias?.trim() || undefined;
    patchRepo(set, get, path, { alias: a }, () => api.renameRepo(path, a ?? null));
  },

  setRepoColor(path, color) {
    patchRepo(set, get, path, { color: color ?? undefined }, () => api.setRepoColor(path, color));
  },

  setRepoIcon(path, icon) {
    patchRepo(set, get, path, { icon: icon ?? undefined }, () => api.setRepoIcon(path, icon));
  },

  updateSettings(patch) {
    const settings = { ...get().settings, ...patch };
    set({ settings });
    api.setSettings(settings).catch(() => {});
  },

  setLayout(patch, persist = true) {
    const layout = { ...get().settings.layout };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete layout[k];
      // NaN / Infinity deviendraient `null` en JSON et feraient échouer l'enregistrement côté Rust.
      else if (Number.isFinite(v)) layout[k] = Math.round(v * 1000) / 1000;
    }
    const settings = { ...get().settings, layout };
    set({ settings });
    if (persist) api.setSettings(settings).catch(() => {});
  },

  setRepoHeight(path, key, value, persist = true) {
    if (value !== null && !Number.isFinite(value)) return;
    const ui = get().repoUi[path] ?? DEFAULT_REPO_UI;
    const heights = { ...(ui.heights ?? inheritedHeights(get().settings.layout)) };
    if (value === null) delete heights[key];
    else heights[key] = Math.round(value * 1000) / 1000;
    const next = { ...ui, heights };
    set((s) => ({ repoUi: { ...s.repoUi, [path]: next } }));
    if (persist) api.setRepoUi(path, next).then((followers) => get().followOptions(followers), () => {});
  },

  async refreshSummary(path) {
    const req = (summaryRequest[path] ?? 0) + 1;
    summaryRequest[path] = req;
    const apply = (next: SummaryState) => {
      if (summaryRequest[path] !== req) return; // une requête plus récente a été lancée
      set((s) => ({ summaries: { ...s.summaries, [path]: next } }));
    };
    set((s) => ({ summaries: { ...s.summaries, [path]: { ...s.summaries[path], loading: true } } }));
    try {
      apply({ loading: false, data: await api.repoSummary(path) });
      // Le remote est connu : profil choisi d'après les règles si le dépôt n'en a pas.
      if (summaryRequest[path] === req) useProfiles.getState().adopt(path);
    } catch (e) {
      apply({ loading: false, error: errorCode(e) });
    }
  },

  refreshRepo(path) {
    const running = repoRefresh[path];
    if (running) {
      running.again = true;
      return running.done;
    }
    const run = { again: false, done: Promise.resolve() };
    repoRefresh[path] = run;
    run.done = (async () => {
      try {
        do {
          run.again = false;
          get().refreshSummary(path);
          // Les refs avant l'état de la copie de travail : lus en parallèle, un commit fait
          // ailleurs entre les deux lectures donnait le nouveau commit dans le graphe ET ses
          // fichiers encore « en cours ». Dans cet ordre, l'état est toujours au moins aussi
          // récent que le graphe (et la vue sélectionne le nouveau HEAD, cf. worktree.after).
          await useGraph.getState().refresh(path);
          await useWork.getState().refresh(path);
          await useWork.getState().reloadDiff(path);
        } while (run.again);
      } finally {
        delete repoRefresh[path];
      }
    })();
    return run.done;
  },

  followOptions(changed) {
    const { repoUi } = get();
    const next = { ...repoUi };
    for (const [path, ui] of Object.entries(changed)) {
      const { autoStash, skipHooks, pushAfterCommit, rerere } = ui;
      next[path] = repoUi[path] ? { ...repoUi[path], autoStash, skipHooks, pushAfterCommit, rerere } : ui;
    }
    set({ repoUi: next });
  },

  setRepoUi(path, ui) {
    set((s) => ({ repoUi: { ...s.repoUi, [path]: ui } }));
    api.setRepoUi(path, ui).then((followers) => get().followOptions(followers), () => {});
  },

  dismissError() {
    set({ error: null, errorActions: null });
  },

  notify(text, sticky = false, actions) {
    set({ notice: { text, sticky, id: ++noticeSeq, actions } });
  },

  dismissNotice() {
    set({ notice: null });
  },
}));

// Une erreur posée sans ses actions (directement, hors `fail` des opérations) n'hérite pas de
// celles de l'erreur précédente.
useApp.subscribe((s, prev) => {
  if (s.error !== prev.error && s.errorActions && s.errorActions === prev.errorActions) useApp.setState({ errorActions: null });
});

// Une demande (confirmation, saisie) ne s'affiche que sur l'onglet de son dépôt : les fenêtres
// suivent l'onglet affiché, et un message dit quand un autre dépôt attend une réponse.
useApp.subscribe((s, prev) => {
  if (s.active !== prev.active || s.tabs !== prev.tabs) useDialogs.getState().show(s.active, s.tabs);
});
useDialogs.subscribe((s, prev) => {
  if (s.waiting === prev.waiting) return;
  const path = s.waiting.find((w) => !prev.waiting.includes(w))?.request.repo;
  // Même onglet : elle attend seulement la fermeture de la fenêtre affichée (`patient`).
  if (!path || path === s.shown.active) return;
  const entry = useApp.getState().repos.find((r) => r.path === path);
  useApp.getState().notify(i18n.t("dialog.waiting", { repo: entry ? repoName(entry) : folderName(path) }), false, [
    { label: i18n.t("dialog.waitingShow"), onClick: () => useApp.getState().activate(path) },
  ]);
});

/** Groupes changés : remis dans l'état (onglets d'un groupe côte à côte) et enregistrés. */
function saveGroups(set: (p: Partial<AppStore>) => void, get: () => AppStore, groups: RepoGroup[]) {
  const { tabs, active } = get();
  const nextTabs = normalizeTabs(tabs, groups);
  set({ groups, tabs: nextTabs });
  api.setGroups(groups).catch((e) => set({ error: errorCode(e) }));
  if (nextTabs.join("\n") !== tabs.join("\n")) persistSession(nextTabs, active);
}

/** Change une entrée de dépôt tout de suite, l'enregistre, et revient en arrière si
 *  l'enregistrement échoue (l'interface ne montre pas un nom ou une couleur perdus). */
function patchRepo(
  set: (p: Partial<AppStore>) => void,
  get: () => AppStore,
  path: string,
  patch: Partial<Pick<RepoEntry, "alias" | "color" | "icon">>,
  save: () => Promise<void>,
) {
  const before = get().repos.find((r) => r.path === path);
  if (!before) return;
  const swap = (entry: RepoEntry) => set({ repos: get().repos.map((r) => (r.path === path ? entry : r)) });
  swap({ ...before, ...patch });
  save().catch((e) => {
    swap(before);
    set({ error: errorCode(e) });
  });
}

/** Nom affiché d'un dépôt : celui choisi dans l'app, sinon le nom du dossier. */
/** Options des diffs lues dans les réglages (« Ignorer les espaces », « Fichier entier »). */
export function diffOpts(): DiffOpts {
  const s = useApp.getState().settings;
  return { ignoreWs: !!s.diffIgnoreWs, full: !!s.diffFull };
}

/** Dernier élément d'un chemin (nom du dossier). */
export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** `child` relatif à `parent`, avec des `/` (sous-dossier d'un dossier de dépôts). */
export function relativeTo(parent: string, child: string): string {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const a = norm(parent);
  const b = norm(child);
  return b.toLowerCase().startsWith(a.toLowerCase() + "/") ? b.slice(a.length + 1) : b;
}

export function repoName(r: RepoEntry): string {
  return r.alias || r.name;
}

/** Couleur d'un dépôt (pastille d'onglet, liste) : celle choisie, sinon une couleur stable
 *  tirée du chemin. */
export function repoColor(path: string, color?: ColorValue): string {
  if (color !== undefined) return colorCss(color);
  let h = 0;
  for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) | 0;
  return `var(--l${Math.abs(h) % 4})`;
}
