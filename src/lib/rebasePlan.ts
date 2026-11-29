// Plan d'un rebase interactif (fonctions pures, testées dans rebasePlan.test.ts) : lignes
// réordonnées, actions, ce qui empêche de lancer, résumé.

export type RebaseAction = "pick" | "reword" | "edit" | "squash" | "fixup" | "drop";

export const ACTIONS: RebaseAction[] = ["pick", "reword", "edit", "squash", "fixup", "drop"];

/** Touche de chaque action (comme dans la liste de `git rebase -i`). */
export const ACTION_KEYS: Record<string, RebaseAction> = { p: "pick", r: "reword", e: "edit", s: "squash", f: "fixup", d: "drop" };

export interface PlanRow {
  sha: string;
  subject: string;
  /** Message d'origine. */
  original: string;
  action: RebaseAction;
  /** Nouveau message (`reword`). */
  message: string;
  /** Message choisi pour le commit réuni (avec les commits qui s'y fondent) ; absent : celui
   *  proposé (`proposedMessage`). */
  groupMessage?: string | null;
  pushed: boolean;
  /** Date du commit (secondes Unix). */
  time: number;
}

/** Commits qui se fondent dans la ligne `i` : les `squash` / `fixup` qui la suivent (les
 *  retirés entre eux ne comptent pas). Vide pour une ligne elle-même réunie ou retirée. */
export function followers(rows: PlanRow[], i: number): number[] {
  const out: number[] = [];
  if (["squash", "fixup", "drop"].includes(rows[i].action)) return out;
  for (let k = i + 1; k < rows.length; k++) {
    const a = rows[k].action;
    if (a === "drop") continue;
    if (a !== "squash" && a !== "fixup") break;
    out.push(k);
  }
  return out;
}

/** Message proposé pour le commit réuni de la ligne `i` (comme git) : le sien (ou son nouveau
 *  message), puis ceux des commits réunis avec leur message (`squash`, pas `fixup`). */
export function proposedMessage(rows: PlanRow[], i: number): string {
  const own = rows[i].action === "reword" ? rows[i].message : rows[i].original;
  const squashed = followers(rows, i)
    .filter((k) => rows[k].action === "squash")
    .map((k) => rows[k].original);
  return [own, ...squashed]
    .map((m) => m.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Message envoyé pour la ligne `i` : `null` laisse git faire (commit gardé, ou réuni sans
 *  message choisi). */
export function stepMessage(rows: PlanRow[], i: number): string | null {
  const r = rows[i];
  if (followers(rows, i).length) return r.groupMessage ?? (r.action === "reword" ? proposedMessage(rows, i) : null);
  return r.action === "reword" ? r.message : null;
}

/** Déplace la ligne `from` en position `to`. */
export function moveRow<T>(rows: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= rows.length) return rows;
  const out = rows.slice();
  const [r] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, r);
  return out;
}

/** Raison pour laquelle le plan ne peut pas être lancé (clé i18n), `null` s'il peut l'être.
 *  `onto` : rejoué sur une autre branche, ce qui change déjà quelque chose. */
export function planProblem(rows: PlanRow[], original: string[], onto = false): string | null {
  if (!rows.some((r) => r.action !== "drop")) return "rebase.why.allDropped";
  const first = rows.findIndex((r) => r.action !== "drop");
  if (rows[first].action === "squash" || rows[first].action === "fixup") return "rebase.why.squashFirst";
  if (rows.some((r, i) => (r.action === "reword" || followers(rows, i).length > 0) && stepMessage(rows, i) !== null && !stepMessage(rows, i)!.trim())) return "rebase.why.emptyMessage";
  if (!onto && !changed(rows, original)) return "rebase.why.nothing";
  return null;
}

/** Le plan change-t-il quelque chose (ordre, action, message) ? */
export function changed(rows: PlanRow[], original: string[]): boolean {
  return rows.some((r, i) => r.sha !== original[i] || r.action !== "pick");
}

/** Des commits déjà poussés seront-ils réécrits ? Tout commit après le premier changement
 *  (dans l'ordre d'origine) change de SHA. */
export function rewritesPushed(rows: PlanRow[], original: string[], onto = false): boolean {
  // Rejoués sur une autre branche : tous changent de SHA.
  const firstChange = onto ? 0 : rows.findIndex((r, i) => r.sha !== original[i] || r.action !== "pick");
  if (firstChange < 0) return false;
  const touched = new Set(original.slice(firstChange));
  return rows.some((r) => r.pushed && touched.has(r.sha));
}

/** Compteurs pour le résumé : renommés, à modifier, réunis, retirés, déplacés. */
export function summary(rows: PlanRow[], original: string[]) {
  return {
    reword: rows.filter((r) => r.action === "reword").length,
    edit: rows.filter((r) => r.action === "edit").length,
    squash: rows.filter((r) => r.action === "squash" || r.action === "fixup").length,
    drop: rows.filter((r) => r.action === "drop").length,
    moved: rows.filter((r, i) => r.sha !== original[i]).length,
  };
}
