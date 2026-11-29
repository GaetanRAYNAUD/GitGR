// Fetch en arrière-plan des onglets qui ne sont pas affichés (fonction pure, testée dans
// autoFetch.test.ts).

/** Onglet à récupérer maintenant : pas celui affiché, pas occupé, le plus anciennement récupéré
 *  parmi ceux dont le dernier fetch date d'au moins `everyMs`. `null` : aucun. */
export function dueTab(tabs: string[], active: string | null, busy: (p: string) => boolean, last: (p: string) => number, now: number, everyMs: number): string | null {
  let best: string | null = null;
  for (const p of tabs) {
    if (p === active || busy(p) || now - last(p) < everyMs) continue;
    if (best === null || last(p) < last(best)) best = p;
  }
  return best;
}

/** Dépôt récent de l'accueil à récupérer maintenant : pas en onglet (récupérés à part), avec une
 *  branche suivie, sans fetch depuis `everyMs` (ni essai raté depuis : `tried`) ; le plus
 *  anciennement récupéré. `null` : aucun. */
export function dueRecent(
  states: Record<string, { upstream: string | null; lastFetch: number | null } | "error" | undefined>,
  tabs: string[],
  tried: (p: string) => number,
  now: number,
  everyMs: number,
): string | null {
  let best: string | null = null;
  let bestAt = Infinity;
  for (const [p, st] of Object.entries(states)) {
    if (!st || st === "error" || !st.upstream || tabs.includes(p)) continue;
    const at = Math.max((st.lastFetch ?? 0) * 1000, tried(p));
    if (now - at < everyMs || at >= bestAt) continue;
    best = p;
    bestAt = at;
  }
  return best;
}
