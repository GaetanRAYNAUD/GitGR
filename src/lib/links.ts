// Liens GitGR : une PR / MR, une issue, un commit ou une exécution de CI d'un dépôt distant,
// à partager (Slack, Discord…) pour l'ouvrir dans GitGR chez la personne qui clique.
//
// - lien de l'app : `gitgr://open/<provider>/<hôte>/<dépôt>/-/<type>/<id>` ;
// - lien partagé : la page « Ouvrir dans GitGR » du site, le même chemin après `#` (cliquable
//   partout, et jamais envoyé au serveur) ; elle relance le lien de l'app.
// Le dépôt est repéré par son remote (hôte + chemin), pas par un dossier local.
// La page du site (site/src/views/Open.astro) lit les liens avec ce même fichier : il ne dépend
// de rien d'autre que des types.

import type { ProviderKind } from "./types";

export type LinkKind = "pull" | "issue" | "commit" | "run";

export interface GitgrLink {
  provider: ProviderKind;
  /** Hôte du remote, sans port, en minuscules (`github.com`). */
  host: string;
  /** Chemin du dépôt (`propriétaire/nom`, sous-groupes GitLab compris), en minuscules. */
  repo: string;
  kind: LinkKind;
  /** Numéro (PR / MR, issue, exécution) ou SHA complet (commit). */
  id: string;
}

export const SITE_URL = "https://git.gaetanraynaud.fr";
const SITE_PAGE = { fr: "/ouvrir/", en: "/en/open/" } as const;

const KINDS: LinkKind[] = ["pull", "issue", "commit", "run"];
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const SEGMENT = /^[a-z0-9_.][a-z0-9_.-]*$/;

/** Le lien est-il bien formé ? (Lu depuis l'extérieur : rien n'est cru sur parole.) */
function valid(l: GitgrLink): boolean {
  if (l.provider !== "github" && l.provider !== "gitlab") return false;
  if (!HOST.test(l.host) || l.host.length > 253) return false;
  const segs = l.repo.split("/");
  if (segs.length < 2 || segs.length > 20 || !segs.every((s) => SEGMENT.test(s) && s !== "." && s !== "..")) return false;
  if (!KINDS.includes(l.kind)) return false;
  return l.kind === "commit" ? /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(l.id) : /^[1-9][0-9]{0,11}$/.test(l.id);
}

/** Lien vers un objet du dépôt `repo` de l'instance `url` (cf. PullContext). */
export function linkOf(ctx: { kind: ProviderKind; url: string; repo: string }, kind: LinkKind, id: string | number): GitgrLink {
  // Hôte sans port ni chemin (cf. instanceHost de lib/providers.ts).
  const host = ctx.url
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/[:/].*$/, "")
    .toLowerCase();
  return { provider: ctx.kind, host, repo: ctx.repo.toLowerCase(), kind, id: String(id).toLowerCase() };
}

const pathOf = (l: GitgrLink) => `${l.provider}/${l.host}/${l.repo}/-/${l.kind}/${l.id}`;

/** `gitgr://open/…` */
export const appLink = (l: GitgrLink) => `gitgr://open/${pathOf(l)}`;

/** Lien à partager : la page du site dans la langue de l'interface. */
export const shareLink = (l: GitgrLink, lang: string) => `${SITE_URL}${lang.startsWith("en") ? SITE_PAGE.en : SITE_PAGE.fr}#${pathOf(l)}`;

/** Lit un lien de l'app ou un lien partagé ; `null` s'il n'est pas bien formé. */
export function parseLink(url: string): GitgrLink | null {
  const u = url.trim();
  let path: string | null = null;
  const app = u.match(/^gitgr:\/\/open\/(.+)$/i);
  if (app) path = app[1];
  else if (u.toLowerCase().startsWith(SITE_URL) && u.includes("#")) path = u.slice(u.indexOf("#") + 1);
  if (!path) return null;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  const m = path
    .replace(/\/+$/, "")
    .toLowerCase()
    .match(/^([a-z]+)\/([^/]+)\/(.+)\/-\/([a-z]+)\/([^/]+)$/);
  if (!m) return null;
  const l: GitgrLink = { provider: m[1] as ProviderKind, host: m[2], repo: m[3], kind: m[4] as LinkKind, id: m[5] };
  return valid(l) ? l : null;
}

/** La même chose sur le site du provider (instance en https sur l'hôte du lien). */
export function webUrl(l: GitgrLink): string {
  const base = `https://${l.host}/${l.repo}`;
  if (l.provider === "gitlab") {
    const part = { pull: "merge_requests", issue: "issues", commit: "commit", run: "pipelines" }[l.kind];
    return `${base}/-/${part}/${l.id}`;
  }
  const part = { pull: "pull", issue: "issues", commit: "commit", run: "actions/runs" }[l.kind];
  return `${base}/${part}/${l.id}`;
}
