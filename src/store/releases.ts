// Releases des remotes GitHub / GitLab (section « Releases ») : lues seulement quand la section
// est dépliée, relues au plus toutes les deux minutes (le bouton Actualiser passe outre). Une
// release s'ouvre à la place du graphe (vue de détail, cf. ReleaseView).

import { create } from "zustand";
import { api, errorCode } from "../lib/api";
import type { ReleaseDetail, ReleaseSummary } from "../lib/types";
import { pullCtxKey, type PullContext, usePullList } from "./pullList";
import { closeCenterViews } from "./range";

const STALE_MS = 120_000;

interface Entry {
  list: ReleaseSummary[] | null;
  loading: boolean;
  error: string | null;
  at: number;
}

/** Release ouverte : `name` et `tag` viennent de la liste, affichés avant que le détail arrive. */
export interface OpenRelease {
  ctx: PullContext;
  id: string;
  name: string;
  tag: string;
}

interface ReleasesState {
  lists: Record<string, Entry | undefined>;
  details: Record<string, { detail: ReleaseDetail | null; error: string | null; loading?: boolean } | undefined>;
  open: Record<string, OpenRelease | undefined>;
  ensure(ctx: PullContext, force?: boolean): Promise<void>;
  loadDetail(ctx: PullContext, id: string): Promise<void>;
  /** Détail relu par une action (modification) : gardé tel que la forge l'a rendu. */
  setDetail(ctx: PullContext, detail: ReleaseDetail): void;
  show(path: string, ctx: PullContext, release: Pick<ReleaseSummary, "id" | "name" | "tag">): void;
  close(path: string): void;
  /** Release supprimée : retirée de la liste et du détail, sa vue fermée. */
  forget(path: string, ctx: PullContext, id: string): void;
}

export const releaseKey = (ctx: PullContext, id: string) => `${pullCtxKey(ctx)}|${id}`;

const inflight = new Set<string>();
/** Une lecture plus récente (après une action) l'emporte sur celle déjà en cours. */
const detailSeq = new Map<string, number>();

/** La ligne de la liste mise à jour d'après le détail (nom, état). */
const summaryOf = (d: ReleaseDetail, old: ReleaseSummary): ReleaseSummary => ({ ...old, name: d.name, state: d.state, at: d.at ?? old.at });

export const useReleases = create<ReleasesState>((set, get) => ({
  lists: {},
  details: {},
  open: {},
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
  async loadDetail(ctx, id) {
    const key = releaseKey(ctx, id);
    const seq = (detailSeq.get(key) ?? 0) + 1;
    detailSeq.set(key, seq);
    set((s) => ({ details: { ...s.details, [key]: { detail: s.details[key]?.detail ?? null, error: null, loading: true } } }));
    try {
      const detail = await api.releaseDetail(ctx.kind, ctx.url, ctx.account, ctx.repo, id);
      if (detailSeq.get(key) === seq) get().setDetail(ctx, detail);
    } catch (e) {
      if (detailSeq.get(key) === seq) set((s) => ({ details: { ...s.details, [key]: { detail: s.details[key]?.detail ?? null, error: errorCode(e) } } }));
    }
  },
  setDetail(ctx, detail) {
    const key = releaseKey(ctx, detail.id);
    detailSeq.set(key, (detailSeq.get(key) ?? 0) + 1);
    const lk = pullCtxKey(ctx);
    set((s) => {
      const entry = s.lists[lk];
      const list = entry?.list?.map((r) => (r.id === detail.id ? summaryOf(detail, r) : r));
      return { details: { ...s.details, [key]: { detail, error: null } }, lists: entry && list ? { ...s.lists, [lk]: { ...entry, list } } : s.lists };
    });
  },
  show(path, ctx, release) {
    // Une seule vue à la place du graphe (cf. `closeCenterViews`, qui ferme aussi celle-ci).
    closeCenterViews(path);
    usePullList.getState().close(path);
    set((s) => ({ open: { ...s.open, [path]: { ctx, id: release.id, name: release.name, tag: release.tag } } }));
    void get().loadDetail(ctx, release.id);
  },
  close: (path) => set((s) => (s.open[path] === undefined ? s : { open: { ...s.open, [path]: undefined } })),
  forget(path, ctx, id) {
    const lk = pullCtxKey(ctx);
    set((s) => {
      const entry = s.lists[lk];
      const o = s.open[path];
      return {
        lists: entry?.list ? { ...s.lists, [lk]: { ...entry, list: entry.list.filter((r) => r.id !== id) } } : s.lists,
        details: { ...s.details, [releaseKey(ctx, id)]: undefined },
        open: o && o.id === id && pullCtxKey(o.ctx) === lk ? { ...s.open, [path]: undefined } : s.open,
      };
    });
  },
}));

/** La dernière release publiée (ni brouillon, ni pré-version, ni à venir) : celle que la forge
 *  met en avant. */
export function latestRelease(list: ReleaseSummary[]): ReleaseSummary | null {
  return list.filter((r) => r.state === "published").sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0] ?? null;
}
