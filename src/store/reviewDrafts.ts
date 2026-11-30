// Relecture en brouillon d'une PR / MR : commentaires sur des lignes du diff, gardés dans GitGR
// (la session) jusqu'à leur publication d'un coup, avec l'approbation, la demande de
// changements ou un simple commentaire. GitHub : une relecture (`reviews` avec ses
// `comments`) ; GitLab : des brouillons (`draft_notes`) publiés ensemble.

import { create } from "zustand";
import type { LineAt } from "../lib/diffPos";
import { pullCtxKey, type PullContext } from "./pullList";

export interface DraftComment {
  id: number;
  path: string;
  oldPath: string | null;
  /** Dernière ligne ; `from` : la première d'une plage (même côté). */
  at: LineAt;
  from: LineAt | null;
  body: string;
  /** Tête de la PR / MR quand le commentaire a été écrit. */
  sha: string;
}

interface ReviewDraftsStore {
  drafts: Record<string, DraftComment[]>;
  add(ctx: PullContext, number: number, c: Omit<DraftComment, "id">): void;
  remove(ctx: PullContext, number: number, id: number): void;
  clear(ctx: PullContext, number: number): void;
}

export const draftsKey = (ctx: PullContext, number: number) => `${pullCtxKey(ctx)}#${number}`;
const NONE: DraftComment[] = [];
let seq = 0;

export const useReviewDrafts = create<ReviewDraftsStore>((set) => ({
  drafts: {},
  add: (ctx, number, c) =>
    set((s) => {
      const k = draftsKey(ctx, number);
      return { drafts: { ...s.drafts, [k]: [...(s.drafts[k] ?? []), { ...c, id: ++seq }] } };
    }),
  remove: (ctx, number, id) =>
    set((s) => {
      const k = draftsKey(ctx, number);
      return { drafts: { ...s.drafts, [k]: (s.drafts[k] ?? []).filter((c) => c.id !== id) } };
    }),
  clear: (ctx, number) =>
    set((s) => {
      const { [draftsKey(ctx, number)]: _gone, ...rest } = s.drafts;
      return { drafts: rest };
    }),
}));

/** Brouillons d'une PR / MR (liste stable quand il n'y en a pas). */
export function useDrafts(ctx: PullContext, number: number): DraftComment[] {
  return useReviewDrafts((s) => s.drafts[draftsKey(ctx, number)] ?? NONE);
}

/** Commentaires à joindre à la relecture, et la tête où ils ont été écrits. */
export function reviewPayload(list: DraftComment[]): { comments: { path: string; oldPath: string | null; at: LineAt; from: LineAt | null; body: string }[]; sha?: string } {
  if (!list.length) return { comments: [] };
  return { comments: list.map(({ path, oldPath, at, from, body }) => ({ path, oldPath, at, from, body })), sha: list[list.length - 1].sha };
}
