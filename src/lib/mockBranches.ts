// Branches et réseau factices pour le backend simulé (navigateur, tests E2E) : modifient les
// refs de l'historique simulé (mockHistory) comme le ferait git, en restant simples.

import { mockHistory, mockNewCommit, setMockMessage } from "./mockHistory";
type MockCommit = ReturnType<typeof mockHistory>["commits"][number];
import { mockChangeCount, mockCommitIndex, mockDiscardAll, mockRestore, mockRestoreFile, mockSnapshot } from "./mockWorktree";
import { AUTOSTASH_PREFIX, validBranchName, validRemoteName } from "./branchName";
import type { LostEntry, AutoStash, BisectState, FixupResult, FixupTarget, Forecast, RebasePlan, RebaseStep, Worktree, FileChange, GitRef, OpResult, PullStrategy, ReflogEntry, RemoteInfo, ResetMode, StashChanges, StashEntry } from "./types";

const OK: OpResult = { stashed: false, stashKept: false, conflicts: false };

/** Piles de stash simulées, par dépôt (instantanés de la copie de travail). */
interface MockStash {
  sha: string;
  message: string;
  base: string;
  time: number;
  files: ReturnType<typeof mockSnapshot>;
}
const stashes = new Map<string, MockStash[]>();
/** Stashes retirés de la pile, par dépôt (« Travail perdu »). */
const dropped = new Map<string, MockStash[]>();
let stashSeq = 0;

export function mockStashCount(path: string): number {
  return stashes.get(path)?.length ?? 0;
}

/** Dernier stash s'il vient de l'auto-stash (cf. `pending_autostash` côté Rust). */
export function mockAutostash(path: string): AutoStash | null {
  const top = stashes.get(path)?.[0];
  return top?.message.startsWith(AUTOSTASH_PREFIX) ? { sha: top.sha, message: top.message } : null;
}

/** `only` : stash partiel, seulement ces fichiers. */
export function mockStashPush(path: string, message: string, only?: string[]) {
  const list = stashes.get(path) ?? [];
  stashSeq += 1;
  const h = mockHistory(path).refs;
  const all = mockSnapshot(path);
  const picked = only ? all.filter((f) => only.includes(f.path)) : all;
  list.unshift({ sha: stashSeq.toString(16).padStart(40, "0"), message, base: h.head ?? "", time: Math.floor(Date.now() / 1000), files: picked });
  stashes.set(path, list);
  mockRestore(path, only ? all.filter((f) => !only.includes(f.path)) : []);
}

export function mockStashPop(path: string): OpResult {
  const list = stashes.get(path);
  if (!list?.length) throw "no_stash";
  if (mockChangeCount(path) > 0) throw "stash_would_overwrite";
  mockRestore(path, list.shift()!.files);
  return OK;
}

export function mockListStashes(path: string): StashEntry[] {
  const branch = mockHistory(path).refs.headBranch ?? "HEAD";
  return (stashes.get(path) ?? []).map(({ sha, message, base, time }) => ({ sha, base, time, message: `On ${branch}: ${message}` }));
}

export function mockStashChanges(path: string, sha: string): StashChanges {
  const s = [...(stashes.get(path) ?? []), ...(dropped.get(path) ?? [])].find((x) => x.sha === sha);
  if (!s) throw "stash_missing";
  const change = (p: string): FileChange => ({ status: "M", path: p, oldPath: null });
  const untracked = s.files.filter((f) => f.unstaged?.status === "?");
  return {
    base: s.base,
    tip: s.sha,
    untracked: untracked.length ? `${s.sha.slice(0, 39)}u` : null,
    files: s.files.filter((f) => f.unstaged?.status !== "?").map((f) => change(f.path)),
    untrackedFiles: untracked.map((f) => ({ ...change(f.path), status: "A" })),
  };
}

export function mockStashApply(path: string, sha: string, drop: boolean): OpResult {
  const list = stashes.get(path) ?? [];
  const i = list.findIndex((s) => s.sha === sha);
  if (i < 0) throw "stash_missing";
  if (mockChangeCount(path) > 0) throw "stash_would_overwrite";
  mockRestore(path, list[i].files);
  if (drop) list.splice(i, 1);
  touchRefs(path);
  return OK;
}

/** Prévision simulée : seule la branche `fix/ssh-agent` entre en conflit avec une autre. */
export function mockForecast(rebase: boolean, ours: string, theirs: string): Forecast {
  if (![ours, theirs].some((b) => b.endsWith("fix/ssh-agent"))) return { state: "clean", files: [], step: 0, total: 0 };
  return { state: "conflicts", files: ["src/ssh/agent.ts", "src/ssh/keys.ts"], step: rebase ? 2 : 0, total: rebase ? 3 : 0 };
}

/** Conflits simulés : un stash dont le message contient « conflit » touche des fichiers
 *  modifiés depuis. */
export function mockStashConflicts(path: string, sha: string | null): string[] {
  const list = stashes.get(path) ?? [];
  const s = sha ? list.find((x) => x.sha === sha) : list[0];
  if (!s) throw sha ? "stash_missing" : "no_stash";
  return s.message.includes("conflit") ? s.files.map((f) => f.path) : [];
}

/** Un fichier du stash remis dans la copie de travail (ses modifications, non indexées). */
export function mockStashRestoreFile(path: string, sha: string, file: string) {
  const s = (stashes.get(path) ?? []).find((x) => x.sha === sha);
  if (!s) throw "stash_missing";
  const f = s.files.find((x) => x.path === file);
  if (!f) throw "invalid_path";
  mockRestoreFile(path, f);
}

export function mockStashRename(path: string, sha: string, message: string) {
  const list = stashes.get(path) ?? [];
  const i = list.findIndex((s) => s.sha === sha);
  if (i < 0) throw "stash_missing";
  if (!message.trim()) throw "stash_message_invalid";
  const [s] = list.splice(i, 1);
  list.unshift({ ...s, message: message.trim() });
  touchRefs(path);
}

export function mockStashDrop(path: string, sha: string) {
  const list = stashes.get(path) ?? [];
  const i = list.findIndex((s) => s.sha === sha);
  if (i < 0) throw "stash_missing";
  dropped.set(path, [...list.splice(i, 1), ...(dropped.get(path) ?? [])]);
  touchRefs(path);
}

export function mockStashStore(path: string, sha: string) {
  const s = (dropped.get(path) ?? []).find((x) => x.sha === sha);
  if (!s) throw "stash_missing";
  dropped.set(path, (dropped.get(path) ?? []).filter((x) => x !== s));
  stashes.set(path, [s, ...(stashes.get(path) ?? [])]);
  touchRefs(path);
}

/** Stashes supprimés, puis positions du reflog hors de l'historique (après un reset). */
export function mockLost(path: string): LostEntry[] {
  const known = new Set(mockHistory(path).commits.map((c) => c.sha));
  const commits = mockReflog(path, "HEAD").filter((e, i, all) => !known.has(e.sha) && all.findIndex((x) => x.sha === e.sha) === i);
  return [
    ...(dropped.get(path) ?? []).map((s) => ({ sha: s.sha, base: s.base, message: s.message, author: "Camille", time: s.time, stash: true, commits: 1, rewritten: false })),
    ...commits.map((e) => ({ sha: e.sha, base: "", message: e.subject, author: "Camille", time: e.time, stash: false, commits: 1, rewritten: false })),
  ];
}

/** Nouvel objet refs (nombre de stashes à jour) : l'empreinte change, la barre latérale relit. */
function touchRefs(path: string) {
  const h = mockHistory(path);
  h.refs = { ...h.refs, stashes: mockStashCount(path), autostash: mockAutostash(path) };
}

/** Remplace les refs (nouvel objet : l'empreinte change, le graphe se recharge). */
function setRefs(path: string, refs: GitRef[], head: string | null, headBranch: string | null) {
  const h = mockHistory(path);
  h.refs = { ...h.refs, head, headBranch, refs, stashes: mockStashCount(path), autostash: mockAutostash(path) };
}

const local = (path: string, name: string) => mockHistory(path).refs.refs.find((r) => r.kind === "local" && r.short === name);
const remote = (path: string, name: string) => mockHistory(path).refs.refs.find((r) => r.kind === "remote" && r.short === name);

function makeRef(kind: "local" | "remote" | "tag", short: string, target: string, extra: Partial<GitRef> = {}): GitRef {
  return {
    name: kind === "local" ? `refs/heads/${short}` : kind === "tag" ? `refs/tags/${short}` : `refs/remotes/${short}`,
    short,
    kind,
    target,
    upstream: null,
    ahead: 0,
    behind: 0,
    gone: false,
    ...extra,
  };
}

/** Ancêtres de `sha` (lui compris), d'après l'historique simulé. */
function ancestors(path: string, sha: string | null): Set<string> {
  const byId = new Map(mockHistory(path).commits.map((c) => [c.sha, c]));
  const seen = new Set<string>();
  const todo = sha ? [sha] : [];
  while (todo.length) {
    const s = todo.pop()!;
    if (seen.has(s)) continue;
    seen.add(s);
    todo.push(...(byId.get(s)?.parents ?? []));
  }
  return seen;
}

/** Auto-stash simulé : les modifications « suivent » le changement de branche. */
const stashResult = (path: string, autoStash: boolean): OpResult => ({ ...OK, stashed: autoStash && mockChangeCount(path) > 0 });

function moveHead(path: string, branch: string | null, target: string) {
  seed(path);
  const from = mockHistory(path).refs.headBranch ?? mockHistory(path).refs.head?.slice(0, 7) ?? "";
  setRefs(path, mockHistory(path).refs.refs, target, branch);
  record(path, target, "checkout", `moving from ${from} to ${branch ?? target.slice(0, 7)}`);
}

/** Reflog simulé de HEAD : les opérations faites pendant la session, au-dessus des commits
 *  de la branche courante (premiers parents). */
const reflogs = new Map<string, ReflogEntry[]>();

/** Avant la première opération : les commits de la branche courante, comme point de départ. */
function seed(path: string) {
  if (!reflogs.has(path)) reflogs.set(path, chain(path, mockHistory(path).refs.head));
}

function chain(path: string, from: string | null | undefined): ReflogEntry[] {
  const h = mockHistory(path);
  const out: ReflogEntry[] = [];
  let sha = from ?? undefined;
  for (let n = 0; sha && n < 20; n++) {
    const c = h.commits.find((x) => x.sha === sha);
    if (!c) break;
    out.push({ sha: c.sha, action: n === 19 || c.parents.length === 0 ? "commit (initial)" : "commit", message: c.subject, time: c.time, subject: c.subject });
    sha = c.parents[0];
  }
  return out;
}

function record(path: string, sha: string, action: string, message: string) {
  const subject = mockHistory(path).commits.find((c) => c.sha === sha)?.subject ?? "";
  reflogs.set(path, [{ sha, action, message, time: Math.floor(Date.now() / 1000), subject }, ...(reflogs.get(path) ?? [])]);
}

export function mockReflog(path: string, refname: string): ReflogEntry[] {
  const h = mockHistory(path);
  if (refname !== "HEAD" && !local(path, refname)) throw "branch_not_found";
  if (refname !== "HEAD") return chain(path, local(path, refname)!.target);
  return reflogs.get(path) ?? chain(path, h.refs.head);
}

export function mockResetTo(path: string, sha: string, mode: ResetMode) {
  const h = mockHistory(path);
  if (!h.commits.some((c) => c.sha === sha)) throw "invalid_start_point";
  seed(path);
  const branch = h.refs.headBranch;
  const refs = h.refs.refs.map((r) => (r.kind === "local" && r.short === branch ? { ...r, target: sha } : r));
  if (mode === "hard") mockDiscardAll(path);
  setRefs(path, refs, sha, branch);
  record(path, sha, "reset", `moving to ${sha.slice(0, 7)}`);
}

export function mockCheckout(path: string, branch: string, autoStash: boolean): OpResult {
  const r = local(path, branch);
  if (!r) throw "branch_not_found";
  if (mockHistory(path).refs.headBranch === branch) return OK;
  const res = stashResult(path, autoStash);
  moveHead(path, branch, r.target);
  return res;
}

export function mockCheckoutRemote(path: string, branch: string, autoStash: boolean): [OpResult, string] {
  const r = remote(path, branch);
  if (!r) throw "branch_not_found";
  const name = branch.slice(branch.indexOf("/") + 1);
  if (local(path, name)) return [mockCheckout(path, name, autoStash), name];
  const res = stashResult(path, autoStash);
  setRefs(path, [makeRef("local", name, r.target, { upstream: branch }), ...mockHistory(path).refs.refs], r.target, name);
  return [res, name];
}

export function mockCheckoutDetached(path: string, sha: string, autoStash: boolean): OpResult {
  if (!mockHistory(path).commits.some((c) => c.sha === sha)) throw "invalid_start_point";
  const res = stashResult(path, autoStash);
  moveHead(path, null, sha);
  return res;
}

export function mockCreateBranch(path: string, name: string, start: string | null, checkout: boolean, autoStash: boolean): OpResult {
  if (!validBranchName(name)) throw "invalid_branch_name";
  if (local(path, name)) throw "branch_exists";
  const h = mockHistory(path);
  const target = start ? (h.refs.refs.find((r) => r.short === start || r.name === start)?.target ?? start) : h.refs.head;
  if (!target || !h.commits.some((c) => c.sha === target)) throw "invalid_start_point";
  const refs = [...h.refs.refs, makeRef("local", name, target)];
  if (!checkout) {
    setRefs(path, refs, h.refs.head, h.refs.headBranch);
    return OK;
  }
  const res = stashResult(path, autoStash);
  setRefs(path, refs, target, name);
  return res;
}

export function mockRenameBranch(path: string, old: string, next: string) {
  if (!local(path, old)) throw "branch_not_found";
  if (!validBranchName(next)) throw "invalid_branch_name";
  if (old === next) return;
  if (local(path, next)) throw "branch_exists";
  const h = mockHistory(path);
  const refs = h.refs.refs.map((r) => (r.kind === "local" && r.short === old ? { ...r, short: next, name: `refs/heads/${next}` } : r));
  setRefs(path, refs, h.refs.head, h.refs.headBranch === old ? next : h.refs.headBranch);
}

export function mockDeleteBranch(path: string, branch: string, force: boolean) {
  const r = local(path, branch);
  if (!r) throw "branch_not_found";
  const h = mockHistory(path);
  if (h.refs.headBranch === branch) throw "branch_is_current";
  if (!force && !ancestors(path, h.refs.head).has(r.target)) throw "branch_not_merged";
  setRefs(path, h.refs.refs.filter((x) => x !== r), h.refs.head, h.refs.headBranch);
}

export function mockDeleteRemoteBranch(path: string, branch: string) {
  const r = remote(path, branch);
  if (!r) throw "branch_not_found";
  const h = mockHistory(path);
  const refs = h.refs.refs
    .filter((x) => x !== r)
    .map((x) => (x.upstream === branch ? { ...x, gone: true, ahead: 0, behind: 0 } : x));
  setRefs(path, refs, h.refs.head, h.refs.headBranch);
}

export function mockCreateTag(path: string, name: string, target: string | null) {
  if (!name || name.startsWith("-") || /[\s~^:?*[\\]|\.\.|\/$|\.lock$/.test(name)) throw "invalid_tag_name";
  const h = mockHistory(path);
  if (h.refs.refs.some((r) => r.kind === "tag" && r.short === name)) throw "tag_exists";
  const sha = target ?? h.refs.head;
  if (!sha || !h.commits.some((c) => c.sha === sha)) throw "invalid_start_point";
  setRefs(path, [...h.refs.refs, makeRef("tag", name, sha)], h.refs.head, h.refs.headBranch);
}

export function mockDeleteTag(path: string, name: string) {
  const h = mockHistory(path);
  if (!h.refs.refs.some((r) => r.kind === "tag" && r.short === name)) throw "tag_not_found";
  setRefs(path, h.refs.refs.filter((r) => !(r.kind === "tag" && r.short === name)), h.refs.head, h.refs.headBranch);
}

/** Push ou suppression d'un tag sur un remote : rien à simuler, sinon le choix du remote. */
export function mockTagRemote(path: string, name: string, remote: string | null): string {
  const h = mockHistory(path);
  const names = h.refs.remotes.map((r) => r.name);
  if (remote && !names.includes(remote)) throw "remote_not_found";
  if (!names.length) throw "no_remote";
  if (!name) throw "tag_not_found";
  return remote ?? (names.includes("origin") ? "origin" : names[0]);
}

/** Branche courante et sa distante ; erreurs comme git. */
function tracked(path: string) {
  const h = mockHistory(path);
  if (!h.refs.headBranch) throw "detached_head";
  const l = local(path, h.refs.headBranch)!;
  const up = l.upstream && !l.gone ? remote(path, l.upstream) : undefined;
  return { h, l, up };
}

export function mockPull(path: string, strategy: PullStrategy, autoStash: boolean): OpResult {
  const { h, l, up } = tracked(path);
  if (!up) throw "no_upstream";
  if (l.behind === 0) return OK;
  const res = stashResult(path, autoStash);
  let target = up.target;
  if (l.ahead > 0) {
    if (strategy === "ff-only") throw "not_fast_forward";
    const subject = strategy === "merge" ? `Merge branch '${up.short}' into ${l.short}` : "fix: correctif local (rebasé)";
    target = mockNewCommit(path, strategy === "merge" ? [l.target, up.target] : [up.target], subject);
  }
  const ahead = strategy === "merge" && l.ahead > 0 ? l.ahead + 1 : l.ahead;
  const refs = h.refs.refs.map((r) => (r === l ? { ...r, target, ahead, behind: 0 } : r));
  setRefs(path, refs, target, l.short);
  return res;
}

/** Cherry-pick simulé : un nouveau commit par commit choisi (sujet repris), sur la branche
 *  courante ; un merge est refusé comme par git. */
export function mockCherryPick(path: string, shas: string[], autoStash: boolean): OpResult {
  const h = mockHistory(path);
  if (shas.length === 0) throw "no_commits";
  const picked = shas.map((s) => h.commits.find((c) => c.sha === s));
  if (picked.some((c) => !c)) throw "invalid_start_point";
  if (picked.some((c) => c!.parents.length > 1)) throw "cherry_pick_merge";
  const res = stashResult(path, autoStash);
  let head = h.refs.head!;
  for (const c of picked) head = mockNewCommit(path, [head], c!.subject);
  const branch = h.refs.headBranch;
  const refs = h.refs.refs.map((r) => (r.kind === "local" && r.short === branch ? { ...r, target: head, ahead: r.ahead + shas.length } : r));
  setRefs(path, refs, head, branch);
  return res;
}

/** Squash simulé : les commits choisis (en haut de la branche courante) remplacés par un seul. */
export function mockSquash(path: string, shas: string[], message: string, allowPushed: boolean): OpResult {
  const h = mockHistory(path);
  if (shas.length < 2) throw "no_commits";
  if (!message.trim()) throw "empty_message";
  const branch = h.refs.headBranch;
  const cur = h.refs.refs.find((r) => r.kind === "local" && r.short === branch);
  const remoteHas = h.refs.refs.some((r) => r.kind === "remote" && shas.includes(r.target));
  if (!allowPushed && remoteHas) throw "squash_pushed";
  const oldest = h.commits.find((c) => c.sha === shas[shas.length - 1]);
  if (!oldest || oldest.parents.length !== 1) throw "squash_root";
  const head = mockNewCommit(path, [oldest.parents[0]], message.split("\n")[0]);
  const refs = h.refs.refs.map((r) => (r === cur ? { ...r, target: head } : r));
  setRefs(path, refs, head, branch);
  return OK;
}

/** Message modifié (simulé) : le commit et ceux de la branche courante qui en descendent sont
 *  recréés à la même place. */
export function mockReword(path: string, sha: string, message: string, allowPushed: boolean): string {
  const h = mockHistory(path);
  if (!message.trim()) throw "empty_message";
  const onHead = ancestors(path, h.refs.head);
  if (!onHead.has(sha)) throw "reword_not_on_branch";
  if (!allowPushed && h.refs.refs.some((r) => r.kind === "remote" && ancestors(path, r.target).has(sha))) throw "reword_pushed";
  const renamed = new Map<string, string>();
  const commits = [...h.commits];
  // Du plus ancien au plus récent : les parents d'abord.
  for (let i = commits.length - 1; i >= 0; i--) {
    const c = commits[i];
    if (c.sha !== sha && !(onHead.has(c.sha) && c.parents.some((p) => renamed.has(p)))) continue;
    const next = { ...c, sha: mockNewCommit(path, [], ""), parents: c.parents.map((p) => renamed.get(p) ?? p), subject: c.sha === sha ? message.split("\n")[0] : c.subject };
    renamed.set(c.sha, next.sha);
    if (c.sha === sha) setMockMessage(next.sha, message);
    commits[i] = next;
  }
  // Les anciens, encore tenus par une autre ref, restent dans l'historique.
  const head = renamed.get(h.refs.head!)!;
  const refs = h.refs.refs.map((r) => (r.kind === "local" && r.short === h.refs.headBranch ? { ...r, target: head } : r));
  const kept = new Set(refs.flatMap((r) => [...ancestors(path, r.target)]));
  h.commits = [...commits, ...h.commits.filter((c) => renamed.has(c.sha) && kept.has(c.sha))];
  setRefs(path, refs, head, h.refs.headBranch);
  return renamed.get(sha)!;
}

/** Fixup simulé : vide l'index et recrée les commits ; un commit dont le titre contient
 *  « conflit » le refuse. */
export function mockFixup(path: string, sha: string, allowPushed: boolean): FixupResult {
  const h = mockHistory(path);
  const c = h.commits.find((x) => x.sha === sha);
  if (!c || !ancestors(path, h.refs.head).has(sha)) throw "fixup_not_on_branch";
  if (!allowPushed && h.refs.refs.some((r) => r.kind === "remote" && ancestors(path, r.target).has(sha))) throw "fixup_pushed";
  if (c.subject.includes("conflit")) return { sha: null, conflict: { sha, subject: c.subject, files: ["src/graph/lanes.ts"] } };
  if (!mockCommitIndex(path, false)) throw "nothing_staged";
  return { sha: mockReword(path, sha, c.subject, true), conflict: null };
}

/** Commits proposés pour l'ajout : les deux derniers de la branche, sans merge. */
export function mockFixupTargets(path: string): FixupTarget[] {
  const h = mockHistory(path);
  const mine = ancestors(path, h.refs.head);
  const found = h.commits.filter((c) => mine.has(c.sha) && c.parents.length === 1).slice(0, 2);
  return found.map((c, i) => ({ sha: c.sha, subject: c.subject, lines: 3 - i, files: ["src/graph/lanes.ts"], pushed: i > 0 }));
}

/** Revert simulé : un commit « Revert "…" » par commit choisi (du plus récent au plus ancien). */
export function mockRevert(path: string, shas: string[], autoStash: boolean): OpResult {
  const h = mockHistory(path);
  if (shas.length === 0) throw "no_commits";
  const picked = shas.map((s) => h.commits.find((c) => c.sha === s));
  if (picked.some((c) => !c)) throw "invalid_start_point";
  if (picked.some((c) => c!.parents.length > 1)) throw "revert_merge";
  const res = stashResult(path, autoStash);
  let head = h.refs.head!;
  for (const c of picked) head = mockNewCommit(path, [head], `Revert "${c!.subject}"`);
  const branch = h.refs.headBranch;
  const refs = h.refs.refs.map((r) => (r.kind === "local" && r.short === branch ? { ...r, target: head, ahead: r.ahead + shas.length } : r));
  setRefs(path, refs, head, branch);
  return res;
}

/** Tire `remoteName/branch` dans la branche courante, sans toucher à la branche suivie. */
export function mockPullFrom(path: string, remoteName: string, branch: string, strategy: PullStrategy, autoStash: boolean): OpResult {
  const { h, l } = tracked(path);
  if (!h.refs.remotes.some((r) => r.name === remoteName)) throw "remote_not_found";
  const source = remote(path, `${remoteName}/${branch}`);
  if (!source) throw "remote_ref_not_found";
  if (ancestors(path, l.target).has(source.target)) return OK;
  const res = stashResult(path, autoStash);
  let target = source.target;
  if (!ancestors(path, source.target).has(l.target)) {
    if (strategy === "ff-only") throw "not_fast_forward";
    const subject = strategy === "merge" ? `Merge branch '${branch}' of ${remoteName} into ${l.short}` : "fix: correctif local (rebasé)";
    target = mockNewCommit(path, strategy === "merge" ? [l.target, source.target] : [source.target], subject);
  }
  setRefs(path, h.refs.refs.map((r) => (r === l ? { ...r, target } : r)), target, l.short);
  return res;
}

/** `to` : remote choisi ; `null` : celui de la branche suivie, sinon `origin`. */
export function mockPush(path: string, force: boolean, to: string | null = null) {
  const { h, l, up } = tracked(path);
  if (to && !h.refs.remotes.some((r) => r.name === to)) throw "remote_not_found";
  const upstreamRemote = up?.short.slice(0, up.short.indexOf("/"));
  // Vers un autre remote que celui de la branche suivie : la branche du même nom, sans changer le suivi.
  if (to && up && to !== upstreamRemote) {
    const name = `${to}/${l.short}`;
    const there = remote(path, name);
    if (there && !force && !ancestors(path, l.target).has(there.target)) throw "push_rejected";
    setRefs(path, [...h.refs.refs.filter((r) => r !== there), makeRef("remote", name, l.target)], h.refs.head, h.refs.headBranch);
    return;
  }
  if (up && l.behind > 0 && !force) throw "push_rejected";
  const name = up?.short ?? `${to ?? "origin"}/${l.short}`;
  const others = h.refs.refs.filter((r) => r !== up).map((r) => (r === l ? { ...r, upstream: name, ahead: 0, behind: 0, gone: false } : r));
  setRefs(path, [...others, makeRef("remote", name, l.target)], h.refs.head, h.refs.headBranch);
}

/** Push simulé d'une autre branche que la courante : sa distante du même nom, suivie. */
export function mockPushBranch(path: string, branch: string, force: boolean, to: string | null = null) {
  const h = mockHistory(path);
  if (branch === h.refs.headBranch) return mockPush(path, force, to);
  const l = local(path, branch);
  if (!l) throw "branch_not_found";
  const name = l.upstream && !l.gone ? l.upstream : `${to ?? "origin"}/${branch}`;
  const there = remote(path, name);
  if (there && !force && !ancestors(path, l.target).has(there.target)) throw "push_rejected";
  const others = h.refs.refs.filter((r) => r !== there).map((r) => (r === l ? { ...r, upstream: name, ahead: 0, behind: 0, gone: false } : r));
  setRefs(path, [...others, makeRef("remote", name, l.target)], h.refs.head, h.refs.headBranch);
}

/** Avance rapide simulée d'une branche qui n'est pas la courante. */
export function mockFastForward(path: string, branch: string): boolean {
  const h = mockHistory(path);
  const l = local(path, branch);
  if (!l) throw "branch_not_found";
  if (branch === h.refs.headBranch) throw "same_branch";
  const up = l.upstream && !l.gone ? remote(path, l.upstream) : undefined;
  if (!up) throw "no_upstream";
  if (up.target === l.target || ancestors(path, l.target).has(up.target)) return false;
  if (!ancestors(path, up.target).has(l.target)) throw "not_fast_forward";
  const refs = h.refs.refs.map((r) => (r === l ? { ...r, target: up.target, behind: 0 } : r));
  setRefs(path, refs, h.refs.head, h.refs.headBranch);
  return true;
}

export function mockMoveBranch(path: string, branch: string, sha: string) {
  const h = mockHistory(path);
  const l = local(path, branch);
  if (!l) throw "branch_not_found";
  if (branch === h.refs.headBranch) throw "same_branch";
  if (!h.commits.some((c) => c.sha === sha)) throw "invalid_start_point";
  const refs = h.refs.refs.map((r) => (r === l ? { ...r, target: sha } : r));
  setRefs(path, refs, h.refs.head, h.refs.headBranch);
}

/** Annuler / rétablir simulé : la branche (ou HEAD détachée) de `expected` à `target`. */
export function mockSetBranchTip(path: string, branch: string | null, expected: string | null, target: string | null) {
  const h = mockHistory(path);
  if (branch === null || branch === h.refs.headBranch) {
    if (h.refs.head !== expected || !target) throw "undo_stale";
    const refs = h.refs.refs.map((r) => (r.kind === "local" && r.short === branch ? { ...r, target } : r));
    setRefs(path, refs, target, h.refs.headBranch);
    return;
  }
  const l = local(path, branch);
  if ((l?.target ?? null) !== expected) throw "undo_stale";
  const others = h.refs.refs.filter((r) => r !== l);
  const refs = target ? [...others, l ? { ...l, target } : makeRef("local", branch, target)] : others;
  setRefs(path, refs, h.refs.head, h.refs.headBranch);
}

export function mockSetUpstream(path: string, branch: string, upstream: string | null) {
  const h = mockHistory(path);
  const l = local(path, branch);
  if (!l) throw "branch_not_found";
  if (upstream && !remote(path, upstream)) throw "branch_not_found";
  const refs = h.refs.refs.map((r) => (r === l ? { ...r, upstream, ahead: 0, behind: 0, gone: false } : r));
  setRefs(path, refs, h.refs.head, h.refs.headBranch);
}

/** Merge / rebase simulés : un commit de merge, ou la branche rejouée (un commit) sur l'autre. */
export function mockMergeOrRebase(path: string, full: string, rebase: boolean, autoStash: boolean): OpResult {
  const h = mockHistory(path);
  const other = h.refs.refs.find((r) => r.name === full && (r.kind === "local" || r.kind === "remote"));
  if (!other) throw "branch_not_found";
  const { l } = tracked(path);
  if (other === l) throw "same_branch";
  const mine = ancestors(path, l.target);
  if (mine.has(other.target)) return OK;
  const res = stashResult(path, autoStash);
  let target = other.target;
  // Avance rapide si la branche courante est un ancêtre de l'autre.
  if (!ancestors(path, other.target).has(l.target)) {
    target = rebase
      ? mockNewCommit(path, [other.target], `${l.short} (rebasée)`)
      : mockNewCommit(path, [l.target, other.target], `Merge branch '${other.short}' into ${l.short}`);
  }
  const refs = h.refs.refs.map((r) => (r === l ? { ...r, target } : r));
  setRefs(path, refs, target, l.short);
  return res;
}

// --- Remotes -------------------------------------------------------------------

const sortRemotes = (list: RemoteInfo[]) => [...list].sort((a, b) => a.name.localeCompare(b.name));

function setRemotes(path: string, remotes: RemoteInfo[], refs = mockHistory(path).refs.refs) {
  const h = mockHistory(path);
  h.refs = { ...h.refs, refs, remotes: sortRemotes(remotes) };
}

export function mockAddRemote(path: string, name: string, url: string) {
  const { remotes } = mockHistory(path).refs;
  if (!validRemoteName(name)) throw "invalid_remote_name";
  if (!url.trim()) throw "invalid_remote_url";
  if (remotes.some((r) => r.name === name)) throw "remote_exists";
  setRemotes(path, [...remotes, { name, url, pushUrl: null }]);
}

export function mockRenameRemote(path: string, old: string, next: string) {
  const { remotes, refs } = mockHistory(path).refs;
  if (!remotes.some((r) => r.name === old)) throw "remote_not_found";
  if (!validRemoteName(next)) throw "invalid_remote_name";
  if (old === next) return;
  if (remotes.some((r) => r.name === next)) throw "remote_exists";
  const moved = (short: string) => `${next}/${short.slice(old.length + 1)}`;
  setRemotes(
    path,
    remotes.map((r) => (r.name === old ? { ...r, name: next } : r)),
    refs.map((r) => {
      if (r.kind === "remote" && r.short.startsWith(`${old}/`)) return { ...r, short: moved(r.short), name: `refs/remotes/${moved(r.short)}` };
      return r.upstream?.startsWith(`${old}/`) ? { ...r, upstream: moved(r.upstream) } : r;
    }),
  );
}

export function mockSetRemoteUrl(path: string, name: string, url: string) {
  const { remotes } = mockHistory(path).refs;
  if (!remotes.some((r) => r.name === name)) throw "remote_not_found";
  if (!url.trim()) throw "invalid_remote_url";
  setRemotes(path, remotes.map((r) => (r.name === name ? { ...r, url } : r)));
}

export function mockRemoveRemote(path: string, name: string) {
  const { remotes, refs } = mockHistory(path).refs;
  if (!remotes.some((r) => r.name === name)) throw "remote_not_found";
  setRemotes(
    path,
    remotes.filter((r) => r.name !== name),
    refs
      .filter((r) => !(r.kind === "remote" && r.short.startsWith(`${name}/`)))
      .map((r) => (r.upstream?.startsWith(`${name}/`) ? { ...r, upstream: null, ahead: 0, behind: 0, gone: false } : r)),
  );
}

/** Tests : repart de piles de stash vides. */
export function resetMockBranches() {
  stashes.clear();
  reflogs.clear();
}

// --- Bisect simulé ------------------------------------------------------------

interface MockBisect {
  start: { head: string | null; branch: string | null };
  terms: BisectState["terms"];
  bad: string | null;
  good: string[];
  skipped: string[];
}
const bisects = new Map<string, MockBisect>();

function bisectView(path: string, b: MockBisect): BisectState {
  const commits = mockHistory(path).commits;
  const base: BisectState = { bad: b.bad, good: b.good, skipped: b.skipped, current: mockHistory(path).refs.head, remaining: null, steps: null, firstBad: null, possible: [], candidates: [], terms: b.terms };
  if (!b.bad || !b.good.length) return base;
  const reach = ancestors(path, b.bad);
  const out = new Set<string>();
  for (const g of b.good) for (const s of ancestors(path, g)) out.add(s);
  const candidates = commits.map((c) => c.sha).filter((s) => reach.has(s) && !out.has(s));
  const open = candidates.filter((s) => !b.skipped.includes(s));
  const left = Math.max(0, open.length - 1);
  return { ...base, candidates, remaining: left, steps: left ? Math.max(1, Math.floor(Math.log2(left))) : 0, firstBad: open.length === 1 && open[0] === b.bad ? b.bad : null };
}

export function mockBisectState(path: string): BisectState | null {
  const b = bisects.get(path);
  return b ? bisectView(path, b) : null;
}

export function mockBisectMark(path: string, verdict: "good" | "bad" | "skip", sha: string | null, autoStash: boolean, terms: [string, string] | null = null): [OpResult, BisectState] {
  const h = mockHistory(path);
  let b = bisects.get(path);
  if (!b) {
    if (verdict === "skip") throw "bisect_not_started";
    const [old, neu] = (terms ?? []).map((x) => x.trim());
    if (terms && (!old || !neu || old === neu || /\s/.test(old + neu))) throw "bisect_invalid_terms";
    b = { start: { head: h.refs.head, branch: h.refs.headBranch }, terms: terms ? { old, new: neu } : null, bad: null, good: [], skipped: [] };
    bisects.set(path, b);
  }
  const target = sha ?? h.refs.head!;
  if (verdict === "bad") b.bad = target;
  else if (verdict === "good") b.good = [...b.good, target];
  else b.skipped = [...b.skipped, target];
  let res = OK;
  const view = bisectView(path, b);
  if (view.remaining !== null && !view.firstBad) {
    const open = view.candidates.filter((s) => s !== b!.bad && !b!.skipped.includes(s));
    const next = open[Math.floor(open.length / 2)];
    if (next) {
      res = stashResult(path, autoStash);
      moveHead(path, null, next);
    }
  }
  return [res, bisectView(path, b)];
}

/** Bisect automatique simulé : la commande « échoue » sur chaque commit testé (tous mauvais),
 *  sauf si elle contient « introuvable » (git abandonne). */
export function mockBisectRun(path: string, command: string, autoStash: boolean): [OpResult, BisectState, string] {
  const b = bisects.get(path);
  if (!b) throw "bisect_not_started";
  if (bisectView(path, b).remaining === null) throw "bisect_needs_marks";
  if (command.includes("introuvable")) throw `bisect_run_failed:${command}: command not found`;
  let res = OK;
  for (let i = 0; i < 50; i++) {
    const view = bisectView(path, b);
    if (view.firstBad || view.possible.length) break;
    const [r] = mockBisectMark(path, "bad", null, autoStash);
    if (r.stashed) res = r;
  }
  const view = bisectView(path, b);
  return [res, view, `running '${command}'\n${view.firstBad} is the first bad commit`];
}

export function mockBisectReset(path: string, autoStash: boolean): OpResult {
  const b = bisects.get(path);
  if (!b) return OK;
  bisects.delete(path);
  const res = stashResult(path, autoStash);
  if (b.start.head) moveHead(path, b.start.branch, b.start.branch ? (local(path, b.start.branch)?.target ?? b.start.head) : b.start.head);
  return res;
}

// --- Worktrees simulés ------------------------------------------------------------

const worktrees = new Map<string, Worktree[]>();

export function mockListWorktrees(path: string): Worktree[] {
  const h = mockHistory(path);
  const main: Worktree = { path, head: h.refs.head, branch: h.refs.headBranch, main: true, current: true, locked: null, prunable: null };
  return [main, ...(worktrees.get(path) ?? [])];
}

export function mockSuggestWorktreeDir(path: string, branch: string): string {
  return `${path}-${branch.replace(/[\\/\s]/g, "-")}`;
}

export function mockAddWorktree(path: string, dir: string, o: { branch?: string; newBranch?: string; start?: string }) {
  const list = mockListWorktrees(path);
  if (!dir.trim()) throw "invalid_path";
  if (list.some((w) => w.path === dir)) throw "worktree_dir_exists";
  if (o.branch && list.some((w) => w.branch === o.branch)) throw "branch_in_worktree";
  if (o.newBranch && local(path, o.newBranch)) throw "branch_exists";
  const h = mockHistory(path);
  const target = o.branch ? local(path, o.branch)?.target ?? null : o.start ? (h.refs.refs.find((r) => r.short === o.start)?.target ?? o.start) : h.refs.head;
  if (o.newBranch) setRefs(path, [...h.refs.refs, makeRef("local", o.newBranch, target!)], h.refs.head, h.refs.headBranch);
  worktrees.set(path, [...(worktrees.get(path) ?? []), { path: dir, head: target, branch: o.branch ?? o.newBranch ?? null, main: false, current: false, locked: null, prunable: null }]);
}

export function mockRemoveWorktree(path: string, dir: string, force: boolean) {
  const list = worktrees.get(path) ?? [];
  const w = list.find((x) => x.path === dir);
  if (!w) throw "invalid_path";
  if (!force && w.branch?.includes("sale")) throw "worktree_dirty";
  worktrees.set(path, list.filter((x) => x !== w));
}

export function mockLockWorktree(path: string, dir: string, reason: string | null, unlock = false) {
  const w = (worktrees.get(path) ?? []).find((x) => x.path === dir);
  if (!w) throw "invalid_path";
  w.locked = unlock ? null : (reason?.trim() ?? "");
}

export function mockPruneWorktrees(path: string) {
  worktrees.set(path, (worktrees.get(path) ?? []).filter((w) => !w.prunable));
}

// --- Rebase interactif simulé ------------------------------------------------

/** Commits de la branche courante après `base`, du plus ancien au plus récent ; avec des merges,
 *  rangés par segment comme `rebase.rs` (`shape`) : tronçon principal, branche ramenée (linéaire),
 *  merge, tronçon suivant. */
export function mockRebasePlan(path: string, base: string | null): RebasePlan {
  const h = mockHistory(path);
  if (!h.refs.headBranch) throw "detached_head";
  const byId = new Map(h.commits.map((c) => [c.sha, c]));
  const baseSha = base ? (h.refs.refs.find((r) => r.short === base || r.name === base)?.target ?? base) : null;
  const stop = baseSha ? ancestors(path, baseSha) : new Set<string>();
  const main: MockCommit[] = [];
  for (let s: string | undefined = h.refs.head ?? undefined; s && !stop.has(s) && main.length < 50; ) {
    const c = byId.get(s);
    if (!c) break;
    main.push(c);
    s = c.parents[0];
  }
  if (!main.length) throw "rebase_nothing";
  main.reverse();
  const merges = main.some((c) => c.parents.length > 1);
  if (merges && !baseSha) throw "rebase_merges_root";
  const inMain = new Set(main.map((c) => c.sha));
  const row = (c: MockCommit, segment: number, side = false) => ({ sha: c.sha, subject: c.subject, message: c.subject, author: c.author, time: c.time, pushed: false, segment, merge: c.parents.length > 1, side });
  const out = [];
  let segment = 0;
  // Commits déjà rangés : une branche fusionnée une seconde fois s'arrête là (comme rebase.rs).
  const taken = new Set<string>();
  for (const c of main) {
    if (c.parents.length > 2) throw "rebase_merges_complex";
    if (c.parents.length === 2) {
      const side: MockCommit[] = [];
      for (let s: string | undefined = c.parents[1]; s && !stop.has(s) && !inMain.has(s) && !taken.has(s); ) {
        const x = byId.get(s);
        if (!x) break;
        if (x.parents.length > 1) throw "rebase_merges_complex";
        side.push(x);
        s = x.parents[0];
      }
      if (side.length) {
        segment++;
        for (const x of side.reverse()) {
          taken.add(x.sha);
          out.push(row(x, segment, true));
        }
      }
      out.push(row(c, ++segment));
      segment++;
    } else out.push(row(c, segment));
  }
  return { commits: out, base: baseSha, merges };
}

/** Rebase simulé : les commits retirés quittent la branche (le graphe simulé ne réécrit pas
 *  les autres). */
export const mockRebases: { base: string | null; steps: RebaseStep[] }[] = [];
export function mockInteractiveRebase(path: string, base: string | null, steps: RebaseStep[], autoStash: boolean): OpResult {
  mockRebases.push({ base, steps });
  if (!steps.some((s) => s.action !== "drop")) throw "rebase_all_dropped";
  record(path, mockHistory(path).refs.head ?? "", "rebase (finish)", `returning to refs/heads/${mockHistory(path).refs.headBranch}`);
  return stashResult(path, autoStash);
}
