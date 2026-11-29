// Releases des remotes GitHub / GitLab (section « Releases ») : lues seulement quand la section
// est dépliée, relues au plus toutes les deux minutes (le bouton Actualiser passe outre).

import { create } from "zustand";
import { api, errorCode } from "../lib/api";
import type { ReleaseSummary } from "../lib/types";
import { pullCtxKey, type PullContext } from "./pullList";

const STALE_MS = 120_000;

interface Entry {
  list: ReleaseSummary[] | null;
  loading: boolean;
  error: string | null;
  at: number;
}

interface ReleasesState {
  lists: Record<string, Entry | undefined>;
  ensure(ctx: PullContext, force?: boolean): Promise<void>;
}

const inflight = new Set<string>();

export const useReleases = create<ReleasesState>((set, get) => ({
  lists: {},
  async ensure(ctx, force = false) {
    if (!ctx.account) return;
    const key = pullCtxKey(ctx);
    const cur = get().lists[key];
    if (inflight.has(key) || (!force && cur && Date.now() - cur.at < STALE_MS)) return;
    inflight.add(key);
    set((s) => ({ lists: { ...s.lists, [key]: { list: cur?.list ?? null, loading: true, error: null, at: Date.now() } } }));
    try {
      const list = await api.listReleases(ctx.kind, ctx.url, ctx.account, ctx.repo);
      set((s) => ({ lists: { ...s.lists, [key]: { list, loading: false, error: null, at: Date.now() } } }));
    } catch (e) {
      set((s) => ({ lists: { ...s.lists, [key]: { list: cur?.list ?? null, loading: false, error: errorCode(e), at: Date.now() } } }));
    } finally {
      inflight.delete(key);
    }
  },
}));

/** La dernière release publiée (ni brouillon, ni pré-version, ni à venir) : celle que la forge
 *  met en avant. */
export function latestRelease(list: ReleaseSummary[]): ReleaseSummary | null {
  return list.filter((r) => r.state === "published").sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0] ?? null;
}
