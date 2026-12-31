// Suggestions de code dans un commentaire de PR / MR : un bloc ```suggestion dont le contenu
// remplace les lignes commentées. GitHub : les lignes du commentaire ; GitLab le dit après le nom
// (`suggestion:-2+0` : la ligne commentée et les deux du dessus).

import type { Hunk, ProviderKind } from "./types";
import { numberOf, type LineAt } from "./diffPos";

export const isSuggestion = (lang: string) => /^suggestion(?::-\d+\+\d+)?$/.test(lang);

/** Contenu actuel des lignes `from` à `at` (nouvelle version) d'un bloc du diff. */
export function linesOf(hunk: Hunk, at: LineAt, from: LineAt | null): string[] {
  const [a, b] = [numberOf(from ?? at), numberOf(at)];
  return hunk.lines.filter((l) => l.new != null && l.new >= a && l.new <= b).map((l) => l.text.replace(/\r$/, ""));
}

/** Bloc à écrire dans le commentaire, à partir du contenu actuel des lignes. */
export function suggestionBlock(kind: ProviderKind, lines: string[]): string {
  // La clôture est plus longue que toute suite de ` du contenu.
  const ticks = Math.max(2, ...lines.flatMap((l) => (l.match(/`+/g) ?? []).map((r) => r.length)));
  const fence = "`".repeat(ticks + 1);
  return `${fence}suggestion${kind === "gitlab" ? `:-${lines.length - 1}+0` : ""}\n${lines.join("\n")}\n${fence}`;
}

/** `text` quand la plage change (`was`, `now` : les blocs de l'ancienne et de la nouvelle) : une
 *  suggestion pas encore modifiée est remplacée ; modifiée, elle garde son code et, chez GitLab,
 *  seul le nombre de lignes de son en-tête suit. */
export function moveSuggestion(text: string, was: string, now: string): string {
  if (text.includes(was)) return text.replace(was, () => now);
  const range = (block: string) => /^`+suggestion(:-\d+\+0)/.exec(block)?.[1];
  const [a, b] = [range(was), range(now)];
  if (!a || !b) return text;
  return text.replace(/^(`{3,}suggestion)(:-\d+\+0)[ \t]*$/m, (m, open: string, r: string) => (r === a ? open + b : m));
}
