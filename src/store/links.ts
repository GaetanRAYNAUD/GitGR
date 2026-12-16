// Liens GitGR reçus (cf. lib/links.ts) : retrouver le dépôt d'après son remote parmi ceux que
// GitGR connaît, l'ouvrir, puis montrer la PR / MR, l'issue, le commit ou l'exécution de CI.
// Dépôt introuvable : un message propose de le cloner.

import { create } from "zustand";
import i18n from "../i18n";
import { remoteMarkOf } from "../components/RemoteMark";
import { api } from "../lib/api";
import { linkOf, parseLink, shareLink, type GitgrLink, type LinkKind } from "../lib/links";
import { parseRemote } from "../lib/profiles";
import type { RemoteInfo } from "../lib/types";
import { useApp, whenReady } from "./app";
import { useGraph } from "./graph";
import { useIssues } from "./issues";
import { useProfiles } from "./profiles";
import { type PullContext, usePullList } from "./pullList";
import { closeCenterViews, useCiView } from "./range";

/** Fenêtre de clonage ouverte depuis un lien : URL du dépôt préremplie, et le lien à rouvrir
 *  une fois le dépôt cloné. */
export const useLinkClone = create<{ url: string | null; link: string | null }>(() => ({ url: null, link: null }));

/** Copie le lien GitGR (page du site) d'un objet du dépôt de `ctx`. */
export function copyGitgrLink(ctx: Pick<PullContext, "kind" | "url" | "repo">, kind: LinkKind, id: string | number) {
  void navigator.clipboard?.writeText(shareLink(linkOf(ctx, kind, id), i18n.language)).catch(() => {});
}

/** Dépôt distant d'un lien vers un commit de `path` : `origin`, sinon le premier remote reconnu
 *  (GitHub / GitLab) ; `null` sans remote reconnu. */
export function linkContextOf(path: string, remotes: RemoteInfo[] | undefined): Pick<PullContext, "kind" | "url" | "repo"> | null {
  const profiles = useProfiles.getState();
  const sorted = [...(remotes ?? [])].sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
  for (const r of sorted) {
    const m = remoteMarkOf(profiles.profiles, profiles.repoProfiles[path], r);
    if (m) return { kind: m.provider, url: m.url ?? `https://${m.host}`, repo: m.repo };
  }
  return null;
}

/** Remote du dépôt `path` qui pointe vers le dépôt du lien. */
function matching(remotes: RemoteInfo[] | undefined, link: GitgrLink): RemoteInfo | null {
  return (
    remotes?.find((r) => {
      const p = parseRemote(r.url);
      return !!p && p.host === link.host && p.path === link.repo;
    }) ?? null
  );
}

/** Dépôts connus, les plus probables d'abord : actif, onglets, groupes, récents. */
function candidates(): string[] {
  const s = useApp.getState();
  const all = [s.active, ...s.tabs, ...s.groups.flatMap((g) => g.repos), ...s.repos.map((r) => r.path)];
  return [...new Set(all.filter((p): p is string => !!p))];
}

/** Dépôts lus à la fois quand leurs refs ne sont pas encore chargées (pas des dizaines de
 *  commandes git d'un coup). */
const READ_BATCH = 6;

/** Dépôts connus dont un remote est celui du lien, les plus probables d'abord. Les refs déjà
 *  lues d'abord ; les autres sont lues ici, par lots, jusqu'au premier lot qui trouve. */
export async function findRepos(link: GitgrLink): Promise<{ path: string; remote: RemoteInfo }[]> {
  const list = candidates();
  const remotesOf = new Map<string, RemoteInfo[] | undefined>();
  const unread: string[] = [];
  for (const path of list) {
    const known = useGraph.getState().graphs[path]?.refs;
    if (known) remotesOf.set(path, known.remotes);
    else unread.push(path);
  }
  const found = () =>
    list.flatMap((path) => {
      const remote = matching(remotesOf.get(path), link);
      return remote ? [{ path, remote }] : [];
    });
  for (let i = 0; i < unread.length && found().length === 0; i += READ_BATCH) {
    const batch = unread.slice(i, i + READ_BATCH);
    const read = await Promise.all(
      batch.map((path) =>
        api.repoRefs(path).then(
          (r) => r.remotes,
          () => undefined,
        ),
      ),
    );
    batch.forEach((path, j) => remotesOf.set(path, read[j]));
  }
  return found();
}

/** Le premier lot de commits du dépôt est arrivé (ou n'arrivera pas : `false`). */
function graphLoaded(path: string, timeoutMs = 20_000): Promise<boolean> {
  const ok = () => {
    const g = useGraph.getState().graphs[path];
    return g && (g.commits.length > 0 || g.done) ? true : g?.error ? false : null;
  };
  const now = ok();
  if (now !== null) return Promise.resolve(now);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      stop();
      resolve(false);
    }, timeoutMs);
    const stop = useGraph.subscribe(() => {
      const v = ok();
      if (v === null) return;
      clearTimeout(timer);
      stop();
      resolve(v);
    });
  });
}

/** Ouvre un lien GitGR (lien de l'app ou lien partagé). */
export async function openLink(url: string): Promise<void> {
  const t = i18n.t.bind(i18n);
  const app = useApp.getState();
  const link = parseLink(url);
  if (!link) {
    app.notify(t("links.invalid"), true);
    return;
  }
  const label = `${link.host}/${link.repo}`;
  const matches = await findRepos(link);
  // Un dépôt connu qui ne s'ouvre plus (dossier déplacé) : le suivant.
  let found: (typeof matches)[number] | null = null;
  for (const m of matches) {
    if ((await app.openPath(m.path)) !== null) {
      found = m;
      break;
    }
  }
  if (matches.length === 0) {
    const cloneUrl = `https://${link.host}/${link.repo}.git`;
    app.notify(t("links.notFound", { repo: label }), true, [{ label: t("links.clone"), onClick: () => useLinkClone.setState({ url: cloneUrl, link: url }) }]);
    return;
  }
  if (!found) return; // erreur de l'ouverture déjà affichée
  const { path, remote } = found;
  const profiles = useProfiles.getState();
  const mark = remoteMarkOf(profiles.profiles, profiles.repoProfiles[path], remote);
  const ctx: PullContext = {
    remote: remote.name,
    kind: mark?.provider ?? link.provider,
    url: mark?.url ?? `https://${link.host}`,
    repo: mark?.repo ?? link.repo,
    account: mark?.account ?? null,
  };
  const n = Number(link.id);
  switch (link.kind) {
    case "pull":
      usePullList.getState().show(path, ctx, n);
      break;
    case "issue":
      useIssues.getState().show(path, ctx, n);
      break;
    case "run":
      useCiView.getState().show(path, null, { remote: remote.name, run: n });
      break;
    case "commit":
      closeCenterViews(path);
      if (!(await graphLoaded(path)) || !(await useGraph.getState().reveal(path, link.id))) {
        useApp.getState().notify(t("links.commitMissing", { sha: link.id.slice(0, 8), remote: remote.name }), true);
      }
      break;
  }
}

/** Les liens sont ouverts un par un, dans l'ordre d'arrivée. */
let queue: Promise<void> = Promise.resolve();

async function drain() {
  await whenReady();
  const urls = await api.takeLinks().catch(() => [] as string[]);
  for (const url of urls) queue = queue.then(() => openLink(url)).catch(() => {});
  await queue;
}

/** Écoute les liens reçus (au démarrage de l'app), et ouvre celui qui a lancé GitGR. */
export async function listenLinks(): Promise<() => void> {
  const stop = await api.onOpenLink(() => void drain());
  void drain();
  return stop;
}
