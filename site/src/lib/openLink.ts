// Libellé d'un lien GitGR (page « Ouvrir dans GitGR », rappel sur la page Télécharger).

import type { GitgrLink } from "../../../src/lib/links";
import { fill } from "../i18n";

export interface Kinds {
  pull: string;
  mr: string;
  issue: string;
  commit: string;
  run: string;
  pipeline: string;
}

export const providerName = (l: GitgrLink) => (l.provider === "gitlab" ? "GitLab" : "GitHub");

/** « Merge request !42 », « Pipeline #9 »… ; un commit : « Commit » et son SHA court à part (mono). */
export function linkTitle(l: GitgrLink, kinds: Kinds): { text: string; sha: string | null } {
  if (l.kind === "commit") return { text: kinds.commit, sha: l.id.slice(0, 8) };
  const key = l.kind === "pull" ? (l.provider === "gitlab" ? "mr" : "pull") : l.kind === "run" ? (l.provider === "gitlab" ? "pipeline" : "run") : "issue";
  return { text: fill(kinds[key], { id: l.id }), sha: null };
}

/** Le même libellé en une chaîne (titre de l'onglet, rappel). */
export function linkLabel(l: GitgrLink, kinds: Kinds): string {
  const t = linkTitle(l, kinds);
  return t.sha ? `${t.text} ${t.sha}` : t.text;
}
