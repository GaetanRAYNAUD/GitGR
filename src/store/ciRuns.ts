// Dernières exécutions de CI d'un remote (toutes branches, une page) : une seule requête par
// dépôt, partagée par les marques du graphe et la section « CI » de la barre latérale. Relues au
// plus toutes les minutes quand les refs changent ; tant qu'une exécution tourne, toutes les 20 s,
// de moins en moins souvent si rien ne bouge, et jamais fenêtre cachée ou inactive
// (lib/activity.ts).

import type { TFunction } from "i18next";
import { create } from "zustand";
import { api, errorCode } from "../lib/api";
import type { CiRun } from "../lib/types";
import { pullCtxKey, type PullContext } from "./pullList";

const STALE_MS = 60_000;
export const CI_LIVE_MS = 20_000;

interface Entry {
  list: CiRun[] | null;
  loading: boolean;
  error: string | null;
  at: number;
}

interface CiRunsState {
  lists: Record<string, Entry | undefined>;
  ensure(ctx: PullContext, force?: boolean): Promise<void>;
}

const inflight = new Set<string>();

export const useCiRuns = create<CiRunsState>((set, get) => ({
  lists: {},
  async ensure(ctx, force = false) {
    if (!ctx.account) return;
    const key = pullCtxKey(ctx);
    const cur = get().lists[key];
    if (inflight.has(key) || (!force && cur && Date.now() - cur.at < STALE_MS)) return;
    inflight.add(key);
    set((s) => ({ lists: { ...s.lists, [key]: { list: cur?.list ?? null, loading: true, error: null, at: Date.now() } } }));
    try {
      const list = await api.ciRuns(ctx.kind, ctx.url, ctx.account, ctx.repo, null);
      set((s) => ({ lists: { ...s.lists, [key]: { list, loading: false, error: null, at: Date.now() } } }));
    } catch (e) {
      set((s) => ({ lists: { ...s.lists, [key]: { list: cur?.list ?? null, loading: false, error: errorCode(e), at: Date.now() } } }));
    } finally {
      inflight.delete(key);
    }
  },
}));

let dispatchSeq = 0;

/** Fenêtre « Lancer un workflow / un pipeline » ; `stamps[dépôt]` change à chaque lancement
 *  (l'écran des exécutions de ce dépôt se relit). */
interface CiDispatchState {
  open: { id: number; path: string; remote: string | null; branch: string | null } | null;
  stamps: Record<string, number>;
  show(path: string, remote?: string | null, branch?: string | null): void;
  close(): void;
  /** Lancé : listes relues (tout de suite, puis quand la forge a créé l'exécution). */
  launched(path: string, ctx: PullContext): void;
}

export const useCiDispatch = create<CiDispatchState>((set) => ({
  open: null,
  stamps: {},
  show: (path, remote = null, branch = null) => set({ open: { id: ++dispatchSeq, path, remote, branch } }),
  close: () => set({ open: null }),
  launched(path, ctx) {
    const again = () => {
      void useCiRuns.getState().ensure(ctx, true);
      set((s) => ({ stamps: { ...s.stamps, [path]: (s.stamps[path] ?? 0) + 1 } }));
    };
    again();
    // GitHub ne renvoie pas l'exécution créée : elle apparaît un peu après.
    setTimeout(again, 3000);
  },
}));

/** Du plus au moins important : l'état montré pour un commit qui a plusieurs exécutions. */
const ORDER = ["failure", "running", "pending", "manual", "canceled", "success", "neutral", "skipped"];

/** Nom d'une exécution : son workflow et son numéro (« Nouvelle version #8 ») chez GitHub,
 *  « Pipeline #id » chez GitLab. */
export function runTitle(t: TFunction, r: Pick<CiRun, "id" | "name" | "number">): string {
  if (!r.name) return t("ci.pipeline", { id: r.id });
  return r.number ? t("ci.runName", { name: r.name, id: r.number }) : r.name;
}

export const isLive = (state: string) => state === "running" || state === "pending";

/** Résumé d'une liste d'exécutions (identifiants, états, mises à jour) : les relectures en
 *  direct s'espacent tant qu'il ne change pas. */
export const ciSignature = (list: { id: number; state: string; updated?: number }[]) => list.map((r) => `${r.id}:${r.state}:${r.updated ?? 0}`).join(",");

/** État de CI de chaque commit qui a des exécutions dans la liste : le plus important, et les
 *  exécutions (la plus récente d'abord). */
export function ciByCommit(list: CiRun[]): Map<string, { state: string; runs: CiRun[] }> {
  const out = new Map<string, { state: string; runs: CiRun[] }>();
  for (const r of list) {
    if (!r.sha) continue;
    const cur = out.get(r.sha);
    if (!cur) out.set(r.sha, { state: r.state, runs: [r] });
    else {
      cur.runs.push(r);
      if (rank(r.state) < rank(cur.state)) cur.state = r.state;
    }
  }
  return out;
}

function rank(state: string): number {
  const i = ORDER.indexOf(state);
  return i < 0 ? ORDER.length : i;
}

/** Remote dont le graphe montre la CI : `origin` s'il a un compte, sinon le premier qui en a un. */
export function graphCiContext(contexts: PullContext[]): PullContext | null {
  const withAccount = contexts.filter((c) => c.account);
  return withAccount.find((c) => c.remote === "origin") ?? withAccount[0] ?? null;
}
