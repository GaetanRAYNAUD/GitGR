// Dernière release publiée de GitGR, lue au build sur l'API GitHub : le site est reconstruit à
// chaque publication (workflow site.yml), les liens de téléchargement y sont donc écrits en dur.
// GITHUB_TOKEN (fourni par le workflow) relève la limite de requêtes ; en local, sans token,
// l'API publique suffit (60 requêtes par heure).

export const REPO = "GaetanRAYNAUD/GitGR";
export const REPO_URL = `https://github.com/${REPO}`;

export type Os = "windows" | "linux" | "mac";

export interface Asset {
  name: string;
  url: string;
  size: number;
  os: Os;
  /** Paquet principal de son système (celui du bouton « Télécharger »). */
  main: boolean;
  /** Format affiché : « Installateur », « AppImage », « .deb »… */
  kind: "setup" | "appimage" | "deb" | "rpm" | "dmg";
}

export interface Release {
  version: string;
  tag: string;
  date: string;
  /** SHA court du commit du tag. */
  sha: string;
  url: string;
  assets: Asset[];
}

const KINDS: { test: RegExp; os: Os; kind: Asset["kind"]; main: boolean }[] = [
  { test: /_x64-setup\.exe$/, os: "windows", kind: "setup", main: true },
  { test: /\.AppImage$/, os: "linux", kind: "appimage", main: true },
  { test: /\.deb$/, os: "linux", kind: "deb", main: false },
  { test: /\.rpm$/, os: "linux", kind: "rpm", main: false },
  { test: /\.dmg$/, os: "mac", kind: "dmg", main: true },
];

/** Fichiers à proposer : les paquets, sans les signatures ni les archives de l'updater. */
export function pickAssets(raw: { name: string; browser_download_url: string; size: number }[]): Asset[] {
  return raw.flatMap((a) => {
    const k = KINDS.find((k) => k.test.test(a.name));
    return k ? [{ name: a.name, url: a.browser_download_url, size: a.size, os: k.os, kind: k.kind, main: k.main }] : [];
  });
}

async function api<T>(path: string): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "gitgr-site" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { headers });
  if (!res.ok) throw new Error(`API GitHub ${path} : ${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}

let cached: Promise<Release> | undefined;

/** La dernière release publiée (les brouillons et pré-versions ne comptent pas). */
export function latestRelease(): Promise<Release> {
  cached ??= (async () => {
    const r = await api<{ tag_name: string; published_at: string; html_url: string; assets: { name: string; browser_download_url: string; size: number }[] }>(
      "/releases/latest",
    );
    const ref = await api<{ object: { type: string; sha: string } }>(`/git/ref/tags/${r.tag_name}`);
    let sha = ref.object.sha;
    // Tag annoté : l'objet est le tag, le commit est derrière.
    if (ref.object.type === "tag") sha = (await api<{ object: { sha: string } }>(`/git/tags/${sha}`)).object.sha;
    const assets = pickAssets(r.assets);
    if (!assets.some((a) => a.main)) throw new Error(`release ${r.tag_name} : aucun paquet reconnu`);
    return { version: r.tag_name.replace(/^v/, ""), tag: r.tag_name, date: r.published_at, sha: sha.slice(0, 7), url: r.html_url, assets };
  })();
  return cached;
}
