// Relecture en brouillon d'une PR / MR : commentaires sur des lignes du diff, gardés dans GitGR
// (stockage local de la fenêtre : ils survivent au redémarrage) jusqu'à leur publication d'un coup, avec l'approbation, la demande de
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
  /** Remet un brouillon retiré (« Annuler »), à sa place d'origine dans la liste. */
  restore(ctx: PullContext, number: number, c: DraftComment): void;
  clear(ctx: PullContext, number: number): void;
}

export const draftsKey = (ctx: PullContext, number: number) => `${pullCtxKey(ctx)}#${number}`;
const NONE: DraftComment[] = [];
const STORAGE = "gitgr.reviewDrafts";

/** Brouillons gardés (stockage indisponible ou illisible : aucun ; une entrée d'une autre
 *  forme est ignorée, pas une raison de ne pas démarrer). */
export function loadDrafts(): Record<string, DraftComment[]> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const ok = (c: unknown): c is DraftComment => {
      const d = c as Partial<DraftComment> | null;
      return !!d && typeof d.id === "number" && typeof d.path === "string" && typeof d.body === "string" && typeof d.sha === "string" && !!d.at && typeof d.at === "object";
    };
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).flatMap(([k, l]) => (Array.isArray(l) && l.every(ok) ? [[k, l]] : [])),
    );
  } catch {
    return {};
  }
}

const initial = loadDrafts();
let seq = Math.max(0, ...Object.values(initial).flatMap((l) => l.map((c) => c.id)));

export const useReviewDrafts = create<ReviewDraftsStore>((set) => ({
  drafts: initial,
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
  restore: (ctx, number, c) =>
    set((s) => {
      const k = draftsKey(ctx, number);
      // Relecture publiée ou abandonnée depuis : rien à remettre (il serait publié deux fois).
      if (!s.drafts[k]?.length) return s;
      const list = [...(s.drafts[k] ?? []).filter((x) => x.id !== c.id), c].sort((a, b) => a.id - b.id);
      return { drafts: { ...s.drafts, [k]: list } };
    }),
  clear: (ctx, number) =>
    set((s) => {
      const { [draftsKey(ctx, number)]: _gone, ...rest } = s.drafts;
      return { drafts: rest };
    }),
}));

// Chaque changement est gardé (au mieux : un stockage plein ou refusé n'empêche rien).
useReviewDrafts.subscribe((s) => {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(Object.fromEntries(Object.entries(s.drafts).filter(([, l]) => l.length))));
  } catch {
    /* stockage indisponible */
  }
});

/** Brouillons d'une PR / MR (liste stable quand il n'y en a pas). */
export function useDrafts(ctx: PullContext, number: number): DraftComment[] {
  return useReviewDrafts((s) => s.drafts[draftsKey(ctx, number)] ?? NONE);
}

/** Commentaires à joindre à la relecture, et la tête où ils ont été écrits. */
export function reviewPayload(list: DraftComment[]): { comments: { path: string; oldPath: string | null; at: LineAt; from: LineAt | null; body: string }[]; sha?: string } {
  if (!list.length) return { comments: [] };
  return { comments: list.map(({ path, oldPath, at, from, body }) => ({ path, oldPath, at, from, body })), sha: list[list.length - 1].sha };
}

/** Texte des brouillons (fichier:ligne puis le commentaire), pour les reprendre à la main quand
 *  la PR / MR a changé depuis. */
export function draftsText(list: DraftComment[]): string {
  const line = (c: DraftComment) => {
    const n = (x: LineAt) => x.new ?? x.old ?? 0;
    return c.from ? `${n(c.from)}-${n(c.at)}` : String(n(c.at));
  };
  return list.map((c) => `${c.path}:${line(c)}\n${c.body}`).join("\n\n");
}
