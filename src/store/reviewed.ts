// Dernière version relue de chaque PR / MR (« Depuis ma relecture » dans l'onglet Fichiers) : la
// tête affichée quand une relecture est envoyée d'ici, ou quand tous les fichiers sont vus. Gardée
// en local.

import type { PullContext } from "./pullList";
import { draftsKey } from "./reviewDrafts";

const STORAGE = "gitgr.reviewedHeads";
/** PR / MR gardées : les dernières relues. */
const KEPT = 500;

interface Saved {
  at: number;
  sha: string;
}

function load(): Record<string, Saved> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v as Record<string, Partial<Saved> | null>).filter((e): e is [string, Saved] => typeof e[1]?.at === "number" && typeof e[1].sha === "string"));
  } catch {
    return {};
  }
}

export const reviewedHead = (ctx: PullContext, number: number): string | null => load()[draftsKey(ctx, number)]?.sha ?? null;

export function markReviewed(ctx: PullContext, number: number, sha: string) {
  const all = { ...load(), [draftsKey(ctx, number)]: { at: Date.now(), sha } };
  const kept = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, KEPT);
  try {
    localStorage.setItem(STORAGE, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* stockage indisponible */
  }
}
