// Historique factice pour le backend simulé (navigateur, tests E2E).
// Déterministe : un même chemin de dépôt donne toujours le même historique.

import { SUB_FROM, SUB_TO } from "./mockSubmodules";
import type { Author, BlobPreview, BlobSide, Commit, CommitDetails, FileChange, FileDiff, GitRef, LfsInfo, LfsLock, RefsInfo, RemoteInfo } from "./types";
import { hunkItems } from "./wordDiff";

/** Petit générateur pseudo-aléatoire déterministe (mulberry32). */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function fakeSha(s: string): string {
  let out = "";
  for (let i = 0; out.length < 40; i++) out += hash(`${s}#${i}`).toString(16).padStart(8, "0");
  return out.slice(0, 40);
}

const AUTHORS = [
  ["Camille Dupont", "camille@exemple.fr"],
  ["Alex Martin", "alex@exemple.fr"],
  ["Sam Leroy", "sam@exemple.fr"],
] as const;

const SUBJECTS = [
  "feat(graph): calcul des lanes",
  "fix(ssh): chemin de clé contenant des espaces",
  "refactor: extraction du module de diff",
  "docs: mise à jour du README",
  "feat(profiles): sélecteur de profil",
  "test: dépôts temporaires pour le log",
  "chore: mise à jour des dépendances (!12)",
  "fix(ui): défilement de la liste des commits",
  "perf: rendu virtualisé des lignes",
  "feat(i18n): traductions anglaises",
];

export interface MockHistory {
  commits: Commit[];
  refs: RefsInfo;
}

const cache = new Map<string, MockHistory>();
/** Nombre de commits générés : assez pour tester le chargement par pages. */
export const MOCK_COMMIT_COUNT = 1200;

export function mockHistory(path: string): MockHistory {
  const hit = cache.get(path);
  if (hit) return hit;

  const rand = rng(hash(path));
  const oldestFirst: Commit[] = [];
  let time = Math.floor(Date.UTC(2026, 0, 1) / 1000);
  let n = 0;
  const make = (parents: string[], subject?: string): string => {
    n += 1;
    time += 600 + Math.floor(rand() * 7200);
    const [author, email] = AUTHORS[Math.floor(rand() * AUTHORS.length)];
    const sha = fakeSha(`${path}:${n}`);
    oldestFirst.push({ sha, parents, author, email, time, subject: subject ?? SUBJECTS[n % SUBJECTS.length] });
    return sha;
  };

  let main = make([], "chore: initialisation du dépôt");
  const tags: [string, string][] = [];
  let feature: string | null = null;
  let featureName = "";
  let branchNo = 0;
  while (n < MOCK_COMMIT_COUNT - 2) {
    if (!feature && rand() < 0.12) {
      branchNo += 1;
      featureName = `feature/sujet-${branchNo}`;
      feature = make([main], `feat: début de ${featureName}`);
    } else if (feature && rand() < 0.15) {
      main = make([main, feature], `Merge branch '${featureName}'`);
      feature = null;
    } else if (feature && rand() < 0.5) {
      feature = make([feature]);
    } else {
      main = make([main]);
    }
    if (n % 150 === 0) tags.push([`v0.${tags.length + 1}.0`, main]);
  }
  // Une branche en cours, non fusionnée, en tête d'historique.
  const wip = make([feature ?? main], "feat(graph): rendu canvas virtualisé");
  const originMain = main;
  main = make([main], "fix: correctif local pas encore poussé");
  // La branche courante et un tag sur le même commit (colonne Branche / tag à l'étroit).
  tags.push([`v0.${tags.length + 1}.0`, main]);

  const commits = oldestFirst.reverse();
  const ref = (kind: GitRef["kind"], short: string, target: string, extra: Partial<GitRef> = {}): GitRef => ({
    name: kind === "local" ? `refs/heads/${short}` : kind === "remote" ? `refs/remotes/${short}` : `refs/tags/${short}`,
    short,
    kind,
    target,
    upstream: null,
    ahead: 0,
    behind: 0,
    gone: false,
    ...extra,
  });
  const refs: GitRef[] = [
    ref("local", "main", main, { upstream: "origin/main", ahead: 1 }),
    ref("local", "feature/graph-rendering", wip, { upstream: "origin/feature/graph-rendering" }),
    ref("local", "feature/profils", commits[40].sha),
    ref("local", "fix/ssh-agent", commits[25].sha, { upstream: "origin/fix/ssh-agent", behind: 1 }),
    ref("remote", "origin/main", originMain),
    ref("remote", "origin/fix/ssh-agent", commits[24].sha),
    ref("remote", "origin/feature/graph-rendering", wip),
    ...tags.reverse().map(([name, sha]) => ref("tag", name, sha)),
  ];
  const name = path.split("/").pop() ?? "repo";
  const remotes: RemoteInfo[] = [{ name: "origin", url: `git@gitlab.exemple.fr:demo/${name}.git`, pushUrl: null }];
  // « site-web » est sur GitHub (les autres dépôts simulés sur GitLab).
  if (name === "site-web") remotes[0] = { name: "origin", url: `git@github.com:demo/${name}.git`, pushUrl: null };
  // « dotfiles » a un second remote (celui d'un client), en retard d'un commit sur origin.
  if (name === "dotfiles") {
    remotes.unshift({ name: "client", url: `git@gitlab.client.fr:projet/${name}.git`, pushUrl: null });
    refs.splice(4, 0, ref("remote", "client/main", commits.find((c) => c.sha === originMain)!.parents[0]));
  }
  const result = { commits, refs: { head: main, headBranch: "main", refs, stashes: 0, autostash: null, remotes } };
  cache.set(path, result);
  return result;
}

const FILES = ["src/lib/graph.ts", "src/views/RepoView.tsx", "src-tauri/src/history.rs", "README.md", "src/styles.css"];

export function mockDetails(path: string, sha: string): CommitDetails {
  const c = mockHistory(path).commits.find((x) => x.sha === sha);
  if (!c) throw "invalid_sha";
  const rand = rng(hash(sha));
  const files: FileChange[] = FILES.filter(() => rand() < 0.5).map((p) => ({ status: "M", path: p, oldPath: null }));
  if (files.length === 0) files.push({ status: "M", path: FILES[0], oldPath: null });
  if (rand() < 0.3) files.push({ status: "A", path: "docs/nouveau.md", oldPath: null });
  if (rand() < 0.2) files.push({ status: "R", path: "src/lib/lanes.ts", oldPath: "src/lib/old-lanes.ts" });
  // Une image modifiée dans le commit le plus récent (aperçu des binaires dans le diff).
  if (mockHistory(path).commits[0]?.sha === sha) files.push({ status: "M", path: "docs/logo.png", oldPath: null }, { status: "M", path: LFS_FILE, oldPath: null }, { status: "M", path: "libs/moteur", oldPath: null });
  // Un très long diff dans le deuxième commit (diff virtualisé).
  if (mockHistory(path).commits[1]?.sha === sha) files.push({ status: "M", path: "package-lock.json", oldPath: null });
  return {
    sha: c.sha,
    parents: c.parents,
    author: c.author,
    email: c.email,
    time: c.time,
    committer: c.author,
    committerEmail: c.email,
    commitTime: c.time,
    subject: c.subject,
    body: mockMessages.has(sha) ? mockMessages.get(sha)!.split("\n").slice(1).join("\n").trim() : c.parents.length > 1 ? "" : `Description détaillée du changement, liée à !12.\n\nAvec un second paragraphe, après ${c.parents[0]?.slice(0, 8) ?? "rien"}.`,
    files,
  };
}

/** Version simulée d'un fichier binaire : une image SVG dont la couleur et la taille dépendent
 *  de la version (`rev` : commit, `""` index, `null` copie de travail). */
export function mockBlobPreview(side: BlobSide, path = ""): BlobPreview | null {
  if (side.file === LFS_FILE) {
    const parent = side.rev?.endsWith("^") ?? false;
    return { size: parent ? 48_000_000 : 52_500_000, mime: null, data: null, lfs: { oid: parent ? "a".repeat(64) : "b".repeat(64), downloaded: lfsPulled.has(path) } };
  }
  if (!side.file.endsWith(".png")) return side.file.endsWith(".bin") ? { size: 2048, mime: null, data: null } : null;
  const parent = (side.rev?.endsWith("^") ?? false) || side.rev === ":2";
  const w = parent ? 64 : 96;
  const fill = parent ? "#3b82f6" : "#f97316";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="64"><rect x="8" y="8" width="${w - 16}" height="48" rx="8" fill="${fill}"/></svg>`;
  return { size: parent ? 1200 : 1850, mime: "image/png", data: `data:image/svg+xml;base64,${btoa(svg)}` };
}

/** Auteurs de l'historique simulé, du plus actif au moins actif. */
export function mockAuthors(path: string): Author[] {
  const by = new Map<string, Author>();
  for (const c of mockHistory(path).commits) {
    const a = by.get(c.email) ?? { id: c.email || `<>${c.author}`, name: c.author, email: c.email, count: 0 };
    a.count++;
    by.set(c.email, a);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Très long diff (6 000 lignes en 30 blocs), pour la virtualisation. */
function mockBigDiff(sha: string): FileDiff {
  const hunks = Array.from({ length: 30 }, (_, b) => {
    const start = 1 + b * 300;
    const lines = Array.from({ length: 200 }, (_, i): FileDiff["hunks"][number]["lines"][number] => {
      const n = start + i;
      if (i % 10 === 4) return { kind: "-", old: n, new: null, text: `    "node_modules/paquet-${b}-${i}": { "version": "1.${i}.0" },` };
      if (i % 10 === 5) return { kind: "+", old: null, new: n, text: `    "node_modules/paquet-${b}-${i}": { "version": "2.${i}.0" },` };
      return { kind: " ", old: n, new: n, text: `    "node_modules/paquet-${b}-${i}": { "version": "1.0.${i}" },` };
    });
    return { header: `@@ -${start},200 +${start},200 @@ bloc ${b + 1}`, lines };
  });
  return { binary: false, truncated: false, fingerprint: `${sha}:big`, hunks };
}

// --- Git LFS simulé ------------------------------------------------------------
// « GitGR » suit les *.psd avec LFS (une maquette modifiée dans le dernier commit, pas encore
// téléchargée) ; dans « dotfiles », git-lfs manque alors que le dépôt s'en sert.

/** Fichier LFS du dernier commit simulé. */
export const LFS_FILE = "design/maquette.psd";
const lfsPulled = new Set<string>();
const lfsPatterns = new Map<string, string[]>();

export function mockLfsInfo(path: string): LfsInfo {
  const patterns = lfsPatterns.get(path) ?? (path.endsWith("GitGR") ? ["*.psd"] : path.endsWith("dotfiles") ? ["*.zip"] : []);
  return { installed: !path.endsWith("dotfiles"), used: patterns.length > 0, patterns };
}

export function mockLfsPull(path: string, _files: string[]) {
  if (!mockLfsInfo(path).installed) throw "lfs_missing";
  lfsPulled.add(path);
}

export function mockLfsTrack(path: string, pattern: string) {
  const info = mockLfsInfo(path);
  if (!info.installed) throw "lfs_missing";
  if (!info.patterns.includes(pattern)) lfsPatterns.set(path, [...info.patterns, pattern]);
}

export function mockLfsUntrack(path: string, pattern: string) {
  const info = mockLfsInfo(path);
  if (!info.installed) throw "lfs_missing";
  lfsPatterns.set(path, info.patterns.filter((p) => p !== pattern));
}

/** Verrous LFS simulés : `art/fond.psd` verrouillé par quelqu'un d'autre dans GitGR. */
const lfsLocks = new Map<string, LfsLock[]>();
export function mockLfsLocks(path: string): LfsLock[] {
  if (!mockLfsInfo(path).installed) throw "lfs_missing";
  if (!lfsLocks.has(path)) lfsLocks.set(path, path.endsWith("GitGR") ? [{ id: "1", path: "art/fond.psd", owner: "camille", mine: false }] : []);
  return lfsLocks.get(path)!;
}

export function mockLfsLock(path: string, file: string) {
  const locks = mockLfsLocks(path);
  if (locks.some((l) => l.path === file)) throw "lfs_lock_exists";
  lfsLocks.set(path, [...locks, { id: String(locks.length + 2), path: file, owner: "moi", mine: true }]);
}

export function mockLfsUnlock(path: string, file: string, force: boolean) {
  const locks = mockLfsLocks(path);
  const lock = locks.find((l) => l.path === file);
  if (!lock) throw "lfs_not_locked";
  if (!lock.mine && !force) throw "lfs_lock_theirs";
  lfsLocks.set(path, locks.filter((l) => l !== lock));
}

export function mockDiff(sha: string, file: string): FileDiff {
  if (file === LFS_FILE) return { binary: true, lfs: true, truncated: false, hunks: [], fingerprint: "lfs" };
  if (file === "libs/moteur") return { binary: false, submodule: { from: SUB_FROM, to: SUB_TO, dirty: false }, truncated: false, hunks: [], fingerprint: "sub" };
  if (file.endsWith(".png")) return { binary: true, truncated: false, hunks: [], fingerprint: "bin" };
  if (file === "package-lock.json") return mockBigDiff(sha);
  const rand = rng(hash(sha + file));
  const start = 1 + Math.floor(rand() * 40);
  return {
    binary: false,
    truncated: false,
    fingerprint: `${sha}:${file}`,
    hunks: [
      {
        header: `@@ -${start},6 +${start},7 @@ export function exemple()`,
        lines: [
          { kind: " ", old: start, new: start, text: "  const lanes = [];" },
          { kind: " ", old: start + 1, new: start + 1, text: "  for (const c of commits) {" },
          { kind: "-", old: start + 2, new: null, text: "    lanes.push(c.sha);" },
          { kind: "+", old: null, new: start + 2, text: "    const col = lanes.indexOf(c.sha);" },
          { kind: "+", old: null, new: start + 3, text: "    lanes[col] = c.parents[0] ?? null;" },
          { kind: " ", old: start + 3, new: start + 4, text: "  }" },
          { kind: " ", old: start + 4, new: start + 5, text: "  return lanes;" },
          { kind: " ", old: start + 5, new: start + 6, text: "}" },
        ],
      },
      // Espaces seuls (disparaît avec « Ignorer les espaces »), ligne longue, fin sans retour.
      {
        header: `@@ -${start + 40},4 +${start + 41},4 @@ export const LIMITES`,
        lines: [
          { kind: " ", old: start + 40, new: start + 41, text: "export const LIMITES = {" },
          { kind: "-", old: start + 41, new: null, text: "  pageSize: 200," },
          { kind: "+", old: null, new: start + 42, text: "    pageSize:   200," },
          { kind: " ", old: start + 42, new: start + 43, text: `  message: "${"Le graphe se charge par pages de deux cents commits, la suite arrive au défilement. ".repeat(3).trim()}",` },
          { kind: " ", old: start + 43, new: start + 44, text: "};", noEol: true },
        ],
      },
    ],
  };
}

/** Commit simulé (backend factice) : nouveau commit sur la branche courante, ou
 *  remplacement du dernier (`amend`). Renvoie le SHA créé. */
export function mockCommit(path: string, message: string, amend: boolean): string {
  const h = mockHistory(path);
  const head = h.refs.head;
  const old = h.commits.find((c) => c.sha === head);
  const [subject] = message.trim().split("\n");
  const sha = fakeSha(`${path}:commit:${Date.now()}:${Math.random()}`);
  const parents = amend ? (old?.parents ?? []) : head ? [head] : [];
  const [author, email] = AUTHORS[0];
  const commit: Commit = { sha, parents, author, email, time: Math.floor(Date.now() / 1000), subject };
  h.commits = [commit, ...h.commits.filter((c) => !(amend && c.sha === head))];
  mockMessages.set(sha, message.trim());
  // Nouvel objet refs : l'empreinte change, le graphe se recharge.
  h.refs = {
    ...h.refs,
    head: sha,
    refs: h.refs.refs.map((r) =>
      r.kind === "local" && r.short === h.refs.headBranch ? { ...r, target: sha, ahead: r.ahead + (amend ? 0 : 1) } : r,
    ),
  };
  return sha;
}

/** Ajoute un commit simulé (pull avec merge / rebase) et renvoie son SHA ; les refs sont
 *  à mettre à jour par l'appelant. */
export function mockNewCommit(path: string, parents: string[], subject: string): string {
  const h = mockHistory(path);
  const sha = fakeSha(`${path}:new:${Date.now()}:${Math.random()}`);
  const [author, email] = AUTHORS[0];
  h.commits = [{ sha, parents, author, email, time: Math.floor(Date.now() / 1000), subject }, ...h.commits];
  return sha;
}

/** Messages complets des commits simulés créés pendant la session. */
const mockMessages = new Map<string, string>();

/** Message complet d'un commit simulé (message modifié). */
export const setMockMessage = (sha: string, message: string) => void mockMessages.set(sha, message);

export function mockHeadMessage(path: string): string {
  const h = mockHistory(path);
  const c = h.commits.find((x) => x.sha === h.refs.head);
  return (h.refs.head && mockMessages.get(h.refs.head)) ?? c?.subject ?? "";
}

/** Tests : repart des historiques générés (oublie les commits simulés). */
export function resetMockHistory() {
  cache.clear();
  mockMessages.clear();
}

/** « Ignorer les espaces » du backend simulé : une suppression et l'ajout apparié qui ne
 *  diffèrent que par les espaces deviennent une ligne de contexte ; un bloc sans changement
 *  restant disparaît. Proche de `git diff -w`, sans recalcul des en-têtes. */
export function mockIgnoreWs(d: FileDiff, ignoreWs?: boolean): FileDiff {
  if (!ignoreWs) return d;
  const squash = (s: string) => s.replace(/\s+/g, "");
  const hunks = d.hunks
    .map((h) => {
      const lines: typeof h.lines = [];
      for (const item of hunkItems(h)) {
        if ("context" in item) {
          lines.push(h.lines[item.context]);
          continue;
        }
        const same = item.dels.length === item.adds.length && item.dels.every((di, k) => squash(h.lines[di].text) === squash(h.lines[item.adds[k]].text));
        if (same) {
          item.adds.forEach((ai, k) => lines.push({ ...h.lines[ai], kind: " ", old: h.lines[item.dels[k]].old }));
        } else {
          for (const i of [...item.dels, ...item.adds]) lines.push(h.lines[i]);
        }
      }
      return { ...h, lines };
    })
    .filter((h) => h.lines.some((l) => l.kind !== " "));
  return { ...d, hunks, fingerprint: `${d.fingerprint}:w` };
}
