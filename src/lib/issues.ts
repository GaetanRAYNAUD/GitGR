// Lien entre une issue et le travail qui la traite : une branche dont le nom commence par son
// numéro (`12-titre-court`, éventuellement sous un préfixe `feature/12-…`, comme le propose
// « Créer une branche… »), et la PR / MR ouverte depuis cette branche, qui la ferme à la fusion
// (« Closes #12 », compris par GitHub et GitLab).

/** Numéro d'issue d'un nom de branche (`12-titre`, `feature/12-titre`, `12`), sinon `null`.
 *  `prefix` : préfixe des branches d'issue des Réglages, qui peut finir sans « / »
 *  (`issue-12-titre`). */
export function issueOfBranch(branch: string, prefix = ""): number | null {
  let last = branch.split("/").pop() ?? "";
  const tail = prefix.split("/").pop() ?? "";
  if (tail && !/^\d/.test(last) && last.startsWith(tail)) last = last.slice(tail.length);
  const m = /^(\d{1,7})(?:-|$)/.exec(last);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/** La description dit-elle déjà qu'elle ferme l'issue `n` (« Closes #12 », « fixes #12 »…) ? */
export function closesIssue(body: string, n: number): boolean {
  return new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s*:?\\s+#${n}\\b`, "i").test(body);
}

/** La description, avec « Closes #n » à la fin si elle ne le dit pas déjà. */
export function withCloses(body: string, n: number): string {
  if (closesIssue(body, n)) return body;
  const text = body.trimEnd();
  return text ? `${text}\n\nCloses #${n}` : `Closes #${n}`;
}
