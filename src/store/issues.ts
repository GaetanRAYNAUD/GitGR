// Issues des remotes GitHub / GitLab : listes (toutes les ouvertes, les miennes), détail d'une
// issue, vue ouverte à la place du graphe. Lues seulement quand la section est affichée.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import { feedbackAccounts, feedbackEnv, feedbackIssueUrl, feedbackTemplate, type FeedbackKind } from "../lib/feedback";
import type { IssueDetail, IssueSummary } from "../lib/types";
import { useApp } from "./app";
import { useProfiles } from "./profiles";
import { accountLogin, pullCtxKey, type PullContext, usePullList } from "./pullList";
import { closeCenterViews } from "./range";

/** Une liste est relue au plus toutes les deux minutes (le bouton passe outre). */
const STALE_MS = 120_000;

export type IssueFilter = "all" | "mine" | "mentioned";

interface ListEntry {
  list: IssueSummary[] | null;
  loading: boolean;
  error: string | null;
  at: number;
}

interface IssuesState {
  lists: Record<string, ListEntry | undefined>;
  details: Record<string, { detail: IssueDetail | null; error: string | null; loading?: boolean } | undefined>;
  open: Record<string, { ctx: PullContext; number: number } | undefined>;
  /** `closed` : les issues fermées au lieu des ouvertes. */
  ensure(ctx: PullContext, filter: IssueFilter, force?: boolean, closed?: boolean): Promise<void>;
  loadDetail(ctx: PullContext, number: number): Promise<void>;
  show(path: string, ctx: PullContext, number: number): void;
  close(path: string): void;
  /** Issue supprimée : retirée des listes et du détail, sa vue fermée. */
  forget(path: string, ctx: PullContext, number: number): void;
}

export const listKey = (ctx: PullContext, filter: IssueFilter, closed = false) => `${pullCtxKey(ctx)}|${filter}${closed ? "|closed" : ""}`;

/** Les listes d'un dépôt déjà lues (filtres, ouvertes ou fermées) relues : pas une requête pour
 *  une liste jamais affichée. */
export function refreshLists(ctx: PullContext) {
  const { lists, ensure } = useIssues.getState();
  for (const f of ["all", "mine", "mentioned"] as const) for (const closed of [false, true]) if (lists[listKey(ctx, f, closed)]) void ensure(ctx, f, true, closed);
}

/** Une liste de 100 issues : la forge en a peut-être d'autres (une seule page lue). */
export const LIST_LIMIT = 100;
export const detailKey = (ctx: PullContext, n: number) => `${pullCtxKey(ctx)}#${n}`;
const inflight = new Set<string>();

export const useIssues = create<IssuesState>((set, get) => ({
  lists: {},
  details: {},
  open: {},
  async ensure(ctx, filter, force = false, closed = false) {
    if (!ctx.account) return;
    const key = listKey(ctx, filter, closed);
    const cur = get().lists[key];
    if (inflight.has(key) || (!force && cur && Date.now() - cur.at < STALE_MS)) return;
    inflight.add(key);
    set((s) => ({ lists: { ...s.lists, [key]: { list: cur?.list ?? null, loading: true, error: null, at: Date.now() } } }));
    try {
      const login = accountLogin(ctx.account);
      const list = await api.listIssues(ctx.kind, ctx.url, ctx.account, ctx.repo, filter === "mine" ? login : null, filter === "mentioned" ? login : null, closed);
      set((s) => ({ lists: { ...s.lists, [key]: { list, loading: false, error: null, at: Date.now() } } }));
    } catch (e) {
      set((s) => ({ lists: { ...s.lists, [key]: { list: cur?.list ?? null, loading: false, error: errorCode(e), at: Date.now() } } }));
    } finally {
      inflight.delete(key);
    }
  },
  async loadDetail(ctx, number) {
    const key = detailKey(ctx, number);
    set((s) => ({ details: { ...s.details, [key]: { detail: s.details[key]?.detail ?? null, error: null, loading: true } } }));
    try {
      const detail = await api.issueDetail(ctx.kind, ctx.url, ctx.account, ctx.repo, number);
      set((s) => ({ details: { ...s.details, [key]: { detail, error: null } } }));
    } catch (e) {
      set((s) => ({ details: { ...s.details, [key]: { detail: s.details[key]?.detail ?? null, error: errorCode(e) } } }));
    }
  },
  show(path, ctx, number) {
    // Une seule vue à la place du graphe (cf. `closeCenterViews`, qui ferme aussi celle-ci).
    closeCenterViews(path);
    usePullList.getState().close(path);
    set((s) => ({ open: { ...s.open, [path]: { ctx, number } } }));
    void get().loadDetail(ctx, number);
  },
  close: (path) => set((s) => (s.open[path] === undefined ? s : { open: { ...s.open, [path]: undefined } })),
  forget(path, ctx, number) {
    const prefix = `${pullCtxKey(ctx)}|`;
    set((s) => ({
      lists: Object.fromEntries(
        Object.entries(s.lists).map(([k, e]) => [k, k.startsWith(prefix) && e?.list ? { ...e, list: e.list.filter((i) => i.number !== number) } : e]),
      ),
      details: { ...s.details, [detailKey(ctx, number)]: undefined },
      open: s.open[path]?.number === number && pullCtxKey(s.open[path]!.ctx) === pullCtxKey(ctx) ? { ...s.open, [path]: undefined } : s.open,
    }));
  },
}));

/** Fenêtre « Nouvelle issue » : sur un dépôt (`remote` : celui proposé d'abord), ou sur celui de
 *  GitGR pour signaler un bug / proposer une amélioration (`feedback`, sans dépôt). */
export type IssueDialogOpen = { id: number; path: string; remote: string | null; feedback?: undefined } | { id: number; path: null; remote: null; feedback: FeedbackKind };

export const useIssueDialog = create<{
  open: IssueDialogOpen | null;
  show(path: string, remote?: string | null): void;
  showFeedback(kind: FeedbackKind): void;
  close(): void;
}>((set) => ({
  open: null,
  show: (path, remote = null) => set({ open: { id: Date.now(), path, remote } }),
  showFeedback: (feedback) => set({ open: { id: Date.now(), path: null, remote: null, feedback } }),
  close: () => set({ open: null }),
}));

/** « Signaler un bug » / « Proposer une amélioration » : la fenêtre « Nouvelle issue » sur le
 *  dépôt de GitGR avec un compte github.com, sinon la page de GitHub déjà remplie. */
export async function reportFeedback(kind: FeedbackKind) {
  if (feedbackAccounts(useProfiles.getState().profiles).length) return useIssueDialog.getState().showFeedback(kind);
  const env = await feedbackEnv(useApp.getState().git?.version ?? null);
  await api.openUrl(feedbackIssueUrl(feedbackTemplate(i18n.t, kind, env))).catch(() => {});
}
