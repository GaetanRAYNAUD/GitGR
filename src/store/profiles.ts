// Profils (identités Git) et profil actif de chaque dépôt.
//
// L'identité du profil actif est injectée par le backend dans chaque commande git du dépôt
// (src-tauri/src/git.rs), et la clé SSH du profil de chaque remote dans les commandes réseau
// (src-tauri/src/remotes.rs) ; ici : la liste, l'association dépôt ↔ profils, le profil choisi
// pour un remote, la sélection automatique et le garde-fou avant un commit / push.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import { parseRemote, remoteLabel } from "../lib/profiles";
import { withAccount } from "../lib/providers";
import type { Account, AppState, Profile, ProviderKind, RepoProfiles } from "../lib/types";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Profil actif qui ne va pas avec le remote (`url`), et celui qui y va mieux. */
export interface Mismatch {
  active: Profile;
  other: Profile;
  url: string;
}

interface ProfilesStore {
  profiles: Profile[];
  /** Par chemin de dépôt ; absent = jamais choisi. */
  repoProfiles: Record<string, RepoProfiles>;
  /** Incrémenté une fois un choix de profil enregistré côté Rust (l'état est mis à jour avant) :
   *  ce qui relit l'identité injectée par git attend ce signal. */
  saved: number;
  home: string | null;
  /** Page de gestion des profils ouverte (à la place du dépôt / de l'accueil). */
  pageOpen: boolean;
  /** Profil à montrer en ouvrant la page. */
  pageSelect: string | null;
  /** Sous-page ouverte dans la page des profils (retenue jusqu'à la fermeture de l'app). */
  pageSection?: string;

  load(state: AppState, home: string | null): void;
  /** Enregistre toute la liste (ajout, modification, suppression). */
  save(profiles: Profile[]): Promise<boolean>;
  /** Profil actif du dépôt (`null` : configuration Git) ; il est associé au dépôt au passage. */
  setActive(path: string, id: string | null): Promise<boolean>;
  /** Retire un profil des profils associés au dépôt (et du profil actif). */
  dissociate(path: string, id: string): Promise<void>;
  /** Profil d'un remote du dépôt (clé SSH, compte de l'API) : un profil, `null` (aucun) ou
   *  `undefined` (automatique : règles sur l'URL du remote, sinon le profil du dépôt). */
  setRemoteProfile(path: string, remote: string, id: string | null | undefined): Promise<boolean>;
  /** Remote renommé (`next`) ou supprimé (`null`) : le profil choisi pour lui suit, ou est oublié. */
  moveRemoteProfile(path: string, remote: string, next: string | null): Promise<boolean>;
  /** Dépôt sans profil choisi : prend celui que le backend lui trouve (dépôt principal d'un
   *  worktree, parent d'un submodule, règles sur le remote ou le dossier). Un worktree prend aussi
   *  les réglages de son dépôt principal (auto-stash, hooks, push après le commit). */
  adopt(path: string): Promise<void>;
  /** Garde-fou avant un commit ou un push : ce qui ne va pas entre le profil actif et le remote,
   *  s'il y a une question à poser. */
  mismatch(path: string): Promise<Mismatch | null>;
  /** Pose la question de `mismatch`. `false` : l'utilisateur annule. `agent` : demandé par un
   *  agent, affiché quel que soit l'onglet (sa demande a un délai). */
  askIdentity(path: string, found: Mismatch, agent?: boolean): Promise<boolean>;
  /** Les deux : `false`, l'utilisateur annule. */
  confirmIdentity(path: string): Promise<boolean>;
  /** Écrit l'identité du profil actif dans `.git/config`. */
  applyIdentity(path: string): Promise<void>;
  /** Connecte un compte GitHub / GitLab au profil (token vérifié par le backend, rangé dans le
   *  trousseau). Rejette avec le code d'erreur : la fenêtre de connexion l'affiche. */
  connectAccount(profileId: string, kind: ProviderKind, url: string, token: string): Promise<Account>;
  /** Compte connecté au profil par un autre chemin (OAuth GitHub) : l'état suit le backend. */
  accountConnected(profileId: string, account: Account): void;
  /** Retire un compte du profil (et oublie son token s'il ne sert plus). */
  disconnectAccount(profileId: string, accountId: string): Promise<boolean>;
  /** Dépôt retiré de la liste. */
  forget(path: string): void;
  openPage(select?: string | null): void;
  closePage(): void;
}

/** Garde-fou déjà accepté pour ce dépôt et ce profil, le temps de la session. */
const acknowledged = new Set<string>();
/** Dépôts dont le backend a déjà regardé s'ils suivent les réglages d'un autre. */
const optionsRead = new Set<string>();

/** Oublie les garde-fous acceptés (tests). */
export function resetProfileGuards() {
  acknowledged.clear();
  optionsRead.clear();
}

/** Profil actif d'un dépôt (`null` : aucun). */
export function activeProfile(path: string, s: Pick<ProfilesStore, "profiles" | "repoProfiles"> = useProfiles.getState()): Profile | null {
  // `s` : l'état du store (sélecteur React) ; par défaut, l'état courant.
  const id = s.repoProfiles[path]?.active;
  return (id && s.profiles.find((p) => p.id === id)) || null;
}

export const useProfiles = create<ProfilesStore>((set, get) => {
  /** Enregistre les profils d'un dépôt ; en cas d'échec, l'état précédent est remis (le backend
   *  injecterait encore l'ancienne identité) et `false` est renvoyé. */
  const bind = async (path: string, chosen: RepoProfiles) => {
    // Choisi pour ce dépôt : un worktree ne suit plus son dépôt principal.
    const binding = { ...chosen };
    delete binding.follows;
    const before = get().repoProfiles[path];
    set((s) => ({ repoProfiles: { ...s.repoProfiles, [path]: binding } }));
    try {
      const { [path]: _own, ...followers } = await api.setRepoProfiles(path, binding);
      set((s) => ({ saved: s.saved + 1, repoProfiles: { ...s.repoProfiles, ...followers } }));
      return true;
    } catch (e) {
      set((s) => {
        const next = { ...s.repoProfiles };
        if (before) next[path] = before;
        else delete next[path];
        return { repoProfiles: next };
      });
      useApp.setState({ error: errorCode(e) });
      return false;
    }
  };

  return {
    profiles: [],
    repoProfiles: {},
    saved: 0,
    home: null,
    pageOpen: false,
    pageSelect: null,

    load(state, home) {
      set({ profiles: state.profiles ?? [], repoProfiles: state.repoProfiles ?? {}, home });
    },

    async save(profiles) {
      try {
        const repoProfiles = await api.setProfiles(profiles);
        set({ profiles, repoProfiles });
      } catch (e) {
        useApp.setState({ error: errorCode(e) });
        return false;
      }
      // Une nouvelle règle peut désigner un profil pour les dépôts ouverts qui n'en ont pas.
      for (const path of useApp.getState().tabs) await get().adopt(path);
      return true;
    },

    async setActive(path, id) {
      const cur = get().repoProfiles[path] ?? { active: null, allowed: [] };
      const allowed = id && !cur.allowed.includes(id) ? [...cur.allowed, id] : cur.allowed;
      return bind(path, { ...cur, active: id, allowed });
    },

    async dissociate(path, id) {
      const cur = get().repoProfiles[path];
      if (!cur) return;
      await bind(path, { ...cur, active: cur.active === id ? null : cur.active, allowed: cur.allowed.filter((a) => a !== id) });
    },

    async setRemoteProfile(path, remote, id) {
      const cur = get().repoProfiles[path];
      const remotes = { ...cur?.remotes };
      if (id === undefined) delete remotes[remote];
      else remotes[remote] = id;
      // Dépôt sans profil choisi et retour à l'automatique : rien à enregistrer (un dépôt
      // enregistré ne passe plus par la sélection automatique de son profil).
      if (!cur && id === undefined) return true;
      return bind(path, { active: cur?.active ?? null, allowed: cur?.allowed ?? [], remotes });
    },

    async moveRemoteProfile(path, remote, next) {
      const cur = get().repoProfiles[path];
      const choice = cur?.remotes?.[remote];
      if (!cur || choice === undefined) return true;
      // Remotes communs à tous les worktrees : le choix est celui du dépôt principal.
      if (cur.follows && get().repoProfiles[cur.follows]) return get().moveRemoteProfile(cur.follows, remote, next);
      const remotes = { ...cur.remotes };
      delete remotes[remote];
      if (next !== null) remotes[next] = choice;
      return bind(path, { ...cur, remotes });
    },

    async adopt(path) {
      const { profiles, repoProfiles } = get();
      const settled = !!repoProfiles[path] || profiles.length === 0;
      // Réglages : une fois par session suffit, un worktree suit ensuite son dépôt principal.
      if (settled && optionsRead.has(path)) return;
      const found = await api.adoptRepo(path).catch(() => null);
      if (found) optionsRead.add(path);
      if (found?.ui) useApp.getState().followOptions({ [path]: found.ui });
      // Choisi à la main pendant la recherche : c'est ce choix qui compte.
      if (!found || !Object.keys(found.profiles).length || get().repoProfiles[path]) return;
      set((s) => ({ repoProfiles: { ...s.repoProfiles, ...found.profiles } }));
      const profile = activeProfile(path);
      if (!found.rule || !profile) return;
      const repo = useApp.getState().repos.find((r) => r.path === path)?.name ?? path;
      useApp.getState().notify(t("profiles.autoSelected", { profile: profile.name, repo }));
    },

    async mismatch(path) {
      await get().adopt(path);
      const active = activeProfile(path);
      if (!active || acknowledged.has(`${path}\n${active.id}`)) return null;
      const found = await api.expectedProfile(path).catch(() => null);
      const other = found && get().profiles.find((p) => p.id === found.profile);
      return other ? { active, other, url: found.url } : null;
    },

    async confirmIdentity(path) {
      const found = await get().mismatch(path);
      return !found || get().askIdentity(path, found);
    },

    async askIdentity(path, { active, other, url }, agent) {
      const key = `${path}\n${active.id}`;
      // Déjà répondu pendant l'attente (plusieurs appels d'agents).
      if (acknowledged.has(key) || activeProfile(path)?.id !== active.id) return true;
      const remote = parseRemote(url);
      const pick = await useDialogs.getState().choose({
        repo: agent ? undefined : path,
        title: t("profiles.mismatchTitle"),
        body: t("profiles.mismatchBody", { active: active.name, host: remote && remoteLabel(remote), other: other.name }),
        choices: [
          { id: "keep", label: t("profiles.keep", { name: active.name }) },
          { id: "switch", label: t("profiles.switchTo", { name: other.name }) },
        ],
      });
      if (pick === "keep") acknowledged.add(key);
      if (pick === "switch") return get().setActive(path, other.id);
      return pick !== null;
    },

    async applyIdentity(path) {
      const p = activeProfile(path);
      if (!p) return;
      try {
        await api.applyIdentity(path);
        const signing = p.signing ? ` ${t("profiles.appliedSigning")}` : "";
        useApp.getState().notify(t("profiles.applied", { name: p.userName, email: p.userEmail }) + signing);
      } catch (e) {
        useApp.setState({ error: errorCode(e) });
      }
    },

    async connectAccount(profileId, kind, url, token) {
      const account = await api.connectAccount(profileId, kind, url, token);
      set((s) => ({ profiles: s.profiles.map((p) => (p.id === profileId ? { ...p, accounts: withAccount(p.accounts, account) } : p)) }));
      return account;
    },

    accountConnected(profileId, account) {
      set((s) => ({ profiles: s.profiles.map((p) => (p.id === profileId ? { ...p, accounts: withAccount(p.accounts, account) } : p)) }));
    },

    async disconnectAccount(profileId, accountId) {
      try {
        await api.disconnectAccount(profileId, accountId);
      } catch (e) {
        useApp.setState({ error: errorCode(e) });
        return false;
      }
      set((s) => ({ profiles: s.profiles.map((p) => (p.id === profileId ? { ...p, accounts: (p.accounts ?? []).filter((a) => a.id !== accountId) } : p)) }));
      return true;
    },

    forget(path) {
      optionsRead.delete(path);
      const next = { ...get().repoProfiles };
      delete next[path];
      set({ repoProfiles: next });
    },

    openPage(select = null) {
      useApp.getState().closeSettings();
      set({ pageOpen: true, pageSelect: select });
    },

    closePage() {
      set({ pageOpen: false, pageSelect: null });
    },
  };
});
