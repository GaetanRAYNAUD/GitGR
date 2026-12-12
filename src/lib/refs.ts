// Mise en forme des refs pour le graphe et la barre latérale (fonctions pures, testées dans refs.test.ts).

import type { GitRef, RefsInfo, ReflogEntry } from "./types";

export interface RefChip {
  label: string;
  kind: "head" | "local" | "remote" | "tag";
  /** Branche courante (HEAD). */
  current: boolean;
  /** Branche locale dont la distante du même nom pointe sur le même commit. */
  synced: boolean;
  /** Infobulle : toutes les refs représentées par l'étiquette. */
  title: string;
  /** Remote de la branche : le sien (distante), celui de son upstream ou de sa jumelle (locale). */
  remote?: string;
}

/** Remote d'une branche distante `origin/main` (un nom de remote peut contenir des « / »). */
export function remoteOfShort(short: string | null, remotes: string[]): string | undefined {
  if (!short) return undefined;
  return remotes.filter((r) => short.startsWith(r + "/")).sort((a, b) => b.length - a.length)[0];
}

const remoteName = (r: GitRef) => r.short.slice(0, r.short.indexOf("/"));
const remoteBranch = (r: GitRef) => r.short.slice(r.short.indexOf("/") + 1);

/** Étiquettes à afficher sur chaque commit, indexées par SHA, dans l'ordre d'affichage :
 *  branche courante, autres branches locales, distantes seules, tags. */
export function chipsByCommit(info: RefsInfo | null): Map<string, RefChip[]> {
  const out = new Map<string, RefChip[]>();
  if (!info) return out;
  const push = (sha: string, chip: RefChip) => {
    const list = out.get(sha);
    if (list) list.push(chip);
    else out.set(sha, [chip]);
  };

  const remotes = info.refs.filter((r) => r.kind === "remote");
  const remoteNames = [...new Set([...info.remotes.map((r) => r.name), ...remotes.map(remoteName)])];
  const absorbed = new Set<string>();
  const locals = info.refs
    .filter((r) => r.kind === "local")
    .sort((a, b) => Number(b.short === info.headBranch) - Number(a.short === info.headBranch));
  for (const l of locals) {
    const twins = remotes.filter((r) => r.target === l.target && remoteBranch(r) === l.short);
    twins.forEach((r) => absorbed.add(r.name));
    push(l.target, {
      label: l.short,
      kind: "local",
      current: l.short === info.headBranch,
      synced: twins.length > 0,
      title: [l.short, ...twins.map((r) => r.short)].join(" · "),
      remote: remoteOfShort(l.upstream, remoteNames) ?? remoteOfShort(twins[0]?.short ?? null, remoteNames),
    });
  }
  if (!info.headBranch && info.head) {
    out.set(info.head, [{ label: "HEAD", kind: "head", current: true, synced: false, title: "HEAD" }, ...(out.get(info.head) ?? [])]);
  }
  for (const r of remotes) {
    if (!absorbed.has(r.name)) push(r.target, { label: r.short, kind: "remote", current: false, synced: false, title: r.short, remote: remoteOfShort(r.short, remoteNames) });
  }
  for (const t of info.refs.filter((r) => r.kind === "tag")) {
    push(t.target, { label: t.short, kind: "tag", current: false, synced: false, title: t.short });
  }
  return out;
}

export interface RefSection {
  /** "local", "remote:<nom>", "tags". */
  key: string;
  kind: "local" | "remote" | "tags";
  /** Nom du remote (sections distantes). */
  remote?: string;
  items: GitRef[];
}

/** Sections de la barre latérale : branches locales, une section par remote, tags. */
export function refSections(info: RefsInfo | null): RefSection[] {
  if (!info) return [];
  const byName = (a: GitRef, b: GitRef) => a.short.localeCompare(b.short);
  const sections: RefSection[] = [
    { key: "local", kind: "local", items: info.refs.filter((r) => r.kind === "local").sort(byName) },
  ];
  // Un remote sans branche récupérée (ajouté, pas encore de fetch) a sa section, vide.
  const remotes = new Map<string, GitRef[]>(info.remotes.map((r) => [r.name, []]));
  for (const r of info.refs.filter((x) => x.kind === "remote")) {
    const name = remoteName(r);
    remotes.set(name, [...(remotes.get(name) ?? []), r]);
  }
  for (const [name, items] of [...remotes].sort(([a], [b]) => a.localeCompare(b))) {
    sections.push({ key: `remote:${name}`, kind: "remote", remote: name, items: items.sort(byName) });
  }
  // Tags : les plus récents (selon le nom, versions comprises) en premier.
  const tags = info.refs
    .filter((r) => r.kind === "tag")
    .sort((a, b) => b.short.localeCompare(a.short, undefined, { numeric: true }));
  sections.push({ key: "tags", kind: "tags", items: tags });
  return sections;
}

/** Libellé d'une ref dans sa section (sans le préfixe du remote). */
export function sectionLabel(r: GitRef): string {
  return r.kind === "remote" ? remoteBranch(r) : r.short;
}

export type RefNode =
  | { type: "folder"; name: string; /** Chemin du dossier (`feature`, `feature/ui`). */ path: string; children: RefNode[]; count: number }
  | { type: "ref"; name: string; ref: GitRef };

/** Le dossier contient-il (à n'importe quelle profondeur) la branche locale `branch` ? */
export function folderHolds(node: RefNode, branch: string | null | undefined): boolean {
  if (!branch) return false;
  if (node.type === "ref") return node.ref.kind === "local" && node.ref.short === branch;
  return node.children.some((c) => folderHolds(c, branch));
}

/** Range les refs en arborescence selon les `/` de leur nom (`feature/a`, `feature/b` →
 *  dossier `feature`). Dossiers d'abord, puis refs, chacun par ordre alphabétique. */
export function refTree(items: GitRef[], label: (r: GitRef) => string = sectionLabel): RefNode[] {
  type Folder = { folders: Map<string, Folder>; refs: { name: string; ref: GitRef }[] };
  const root: Folder = { folders: new Map(), refs: [] };
  for (const ref of items) {
    const parts = label(ref).split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let next = node.folders.get(part);
      if (!next) node.folders.set(part, (next = { folders: new Map(), refs: [] }));
      node = next;
    }
    node.refs.push({ name: parts[parts.length - 1], ref });
  }
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const build = (f: Folder, prefix: string): RefNode[] => [
    ...[...f.folders]
      .sort(([a], [b]) => cmp(a, b))
      .map(([name, sub]): RefNode => {
        const path = prefix ? `${prefix}/${name}` : name;
        const children = build(sub, path);
        const count = children.reduce((n, c) => n + (c.type === "ref" ? 1 : c.count), 0);
        return { type: "folder", name, path, children, count };
      }),
    ...f.refs.sort((a, b) => cmp(a.name, b.name)).map(({ name, ref }): RefNode => ({ type: "ref", name, ref })),
  ];
  return build(root, "");
}

/** Remote et branche locale d'une branche distante : `origin/feature/x` → `origin`,
 *  `feature/x`. Même lecture que `local_name_of` (src-tauri/src/branches.rs). */
export function splitRemoteBranch(remotes: string[], branch: string): { remote: string; local: string } | null {
  const remote = remoteOfShort(branch, remotes);
  return remote && branch.length > remote.length + 1 ? { remote, local: branch.slice(remote.length + 1) } : null;
}

/** Largeurs d'une étiquette du graphe : entière, et raccourcie au plus (quelques lettres + « … »). */
export interface ChipSize {
  natural: number;
  min: number;
}

/** Combien d'étiquettes d'un commit montrer dans `available` px (la première, branche
 *  courante en tête, toujours) ; les autres, si elles ne tiennent pas même raccourcies,
 *  regroupées dans une pastille « +N » de largeur `more`. */
export function fitChips(sizes: ChipSize[], available: number, more: number, gap = 4): number {
  const n = sizes.length;
  if (n <= 1) return n;
  const natural = sizes.reduce((a, s) => a + s.natural, 0) + gap * (n - 1);
  if (natural <= available) return n;
  const minAll = sizes.reduce((a, s) => a + s.min, 0) + gap * (n - 1);
  if (minAll <= available) return n;
  let used = sizes[0].min;
  let shown = 1;
  // Les suivantes tant qu'elles tiennent raccourcies, avec la place du « +N » qui suivra.
  while (shown < n && used + gap + sizes[shown].min + gap + more <= available) {
    used += gap + sizes[shown].min;
    shown++;
  }
  return shown;
}

/** Branches locales extraites récemment (reflog de HEAD : « checkout: moving from a to b »), de
 *  la plus récente à la plus ancienne, sans la courante ni celles qui n'existent plus. */
export function recentBranches(reflog: ReflogEntry[], locals: string[], current: string | null, max = 10): string[] {
  const exists = new Set(locals);
  const out: string[] = [];
  const add = (name: string) => {
    if (name && name !== current && exists.has(name) && !out.includes(name)) out.push(name);
  };
  for (const e of reflog) {
    if (e.action !== "checkout") continue;
    const m = /^moving from (.+) to (.+)$/.exec(e.message);
    if (!m) continue;
    // La branche d'arrivée d'abord (plus récente), puis celle qu'on quittait.
    add(m[2]);
    add(m[1]);
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}

/** Branches locales dont la branche suivie n'existe plus sur le serveur (`[gone]`), sans la
 *  courante (on ne supprime pas la branche où l'on est), triées par nom. */
export function goneBranches(info: RefsInfo | null): GitRef[] {
  return (info?.refs ?? [])
    .filter((r) => r.kind === "local" && r.gone && r.short !== info?.headBranch)
    .sort((a, b) => a.short.localeCompare(b.short));
}

/** HEAD détachée (cas normal d'un submodule) : branche à proposer qui pointe sur le même
 *  commit. Une locale d'abord (main / master en premier) ; sinon une distante dont la locale
 *  du même nom n'existe pas encore (elle sera créée et la suivra). `null` : aucune. */
export function sameCommitBranch(refs: GitRef[], remotes: string[], head: string): { branch: string; local: string; remote: boolean } | null {
  const rank = (name: string) => (name === "main" || name === "master" ? 0 : 1);
  const locals = refs.filter((r) => r.kind === "local" && r.target === head).sort((a, b) => rank(a.short) - rank(b.short));
  if (locals.length) return { branch: locals[0].short, local: locals[0].short, remote: false };
  const taken = new Set(refs.filter((r) => r.kind === "local").map((r) => r.short));
  const candidates = refs
    .filter((r) => r.kind === "remote" && r.target === head)
    .map((r) => ({ r, split: splitRemoteBranch(remotes, r.short) }))
    .filter((x): x is { r: GitRef; split: { remote: string; local: string } } => !!x.split && x.split.local !== "HEAD" && !taken.has(x.split.local))
    .sort((a, b) => rank(a.split.local) - rank(b.split.local) || Number(b.split.remote === "origin") - Number(a.split.remote === "origin"));
  return candidates.length ? { branch: candidates[0].r.short, local: candidates[0].split.local, remote: true } : null;
}
