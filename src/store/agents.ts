// Agents (serveur MCP, cf. src-tauri/src/mcp.rs et docs/cadrage-mcp.md) : chaque appel d'outil
// arrive ici. GitGR vérifie que les agents sont activés, que le dépôt est autorisé (demandé au
// premier appel) et que le niveau d'accès permet l'outil (destructif : confirmé par
// l'utilisateur au niveau « Actions courantes »), puis l'exécute :
// - la lecture par le backend (`mcp_read`), ou les stores pour le profil ;
// - l'écriture par la file d'opérations du dépôt (`useOps.forAgent`) : comme un clic, avec
//   l'auto-stash, la stratégie de pull, la confirmation d'identité, la pile d'annulation et la
//   pastille, au nom de l'agent.
// Chaque appel est noté dans le journal (Réglages › Agents › Activité) ; chaque écriture
// réussie donne un message, regroupé par lot.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode, inTauri } from "../lib/api";
import { decide, fail, ok, safeRelative, str, strings, summarize, toolKind, type ToolResult } from "../lib/agents";
import { validBranchName } from "../lib/branchName";
import type { AgentLevel, AgentLogEntry, McpCall, OpResult, PullStrategy } from "../lib/types";
import { useApp } from "./app";
import { useDialogs, type ChoiceRequest } from "./dialogs";
import { useOps, type AgentOp, type OpName } from "./ops";
import { activeProfile, useProfiles } from "./profiles";
import { nextEntry } from "./undo";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Le bandeau « … travaille dans ce dépôt » reste tant qu'un agent a agi depuis moins que ça. */
export const ACTIVE_MS = 5 * 60_000;
/** Sans réponse de l'utilisateur à une demande d'agent : refusée. */
export const ASK_TIMEOUT_MS = 2 * 60_000;
/** Au-delà, le serveur a déjà répondu `timeout` à l'agent (`REPLY_TIMEOUT` de mcp.rs, 15 min) :
 *  plus rien n'est demandé ni lancé pour cet appel. */
export const CALL_TIMEOUT_MS = 14 * 60_000;
/** Écritures d'un agent réunies en un seul message si elles se suivent de moins que ça. */
const NOTICE_BATCH_MS = 1500;

export interface AgentActivity {
  agent: string;
  at: number;
}

interface AgentsStore {
  /** Dernière action d'un agent par dépôt (racine) : bandeau. */
  active: Record<string, AgentActivity | undefined>;
  /** Journal (la plus récente entrée en dernier) ; `null` : pas encore lu. */
  log: AgentLogEntry[] | null;
  /** Dépôts autorisés « cette fois » (le temps de la session). */
  session: string[];
  loadLog(): Promise<void>;
  /** Exécute un appel d'agent et renvoie son résultat MCP. */
  handle(call: McpCall): Promise<ToolResult>;
  /** Retire l'autorisation du dépôt (de la session et des réglages), arrête la commande réseau
   *  en cours et masque le bandeau. */
  revoke(root: string): void;
  /** Masque le bandeau d'un dépôt (l'agent n'agit plus). */
  idle(root: string): void;
}

const settings = () => useApp.getState().settings;
const level = (): AgentLevel => settings().agentsLevel ?? "common";
const autoStash = (root: string) => useApp.getState().repoUi[root]?.autoStash ?? settings().autoStash ?? true;
const noVerify = (root: string) => !!useApp.getState().repoUi[root]?.skipHooks;
/** Nom du dépôt tel que l'app l'affiche. */
export function repoLabel(root: string): string {
  const r = useApp.getState().repos.find((x) => x.path === root);
  return r?.alias || r?.name || root.split(/[\\/]/).filter(Boolean).pop() || root;
}

// --- Fenêtres de demande --------------------------------------------------------------------

/** Demandes d'agents posées l'une après l'autre (jamais à la place d'une fenêtre ouverte). */
let askQueue: Promise<unknown> = Promise.resolve();

/** Attend que plus aucune fenêtre ne soit ouverte (une nouvelle remplacerait la sienne). */
function dialogsFree(): Promise<void> {
  if (!useDialogs.getState().current) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useDialogs.subscribe((s) => {
      if (!s.current) {
        stop();
        resolve();
      }
    });
  });
}

/** Fenêtre au premier plan : clignote dans la barre des tâches si elle n'a pas le focus. */
function attention() {
  if (!inTauri) return;
  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow, UserAttentionType }) => getCurrentWindow().requestUserAttention(UserAttentionType.Critical))
    .catch(() => {});
}

/** Lance `open` (qui peut ouvrir une fenêtre) à son tour, une fois les fenêtres fermées ; sa
 *  fenêtre est refusée (fermée sans réponse) au bout de 2 min. Appel déjà abandonné par le
 *  serveur (`deadline` passée) : `expired`, sans rien ouvrir. */
function queued<T>(deadline: number, expired: T, open: () => Promise<T>): Promise<T> {
  const run = async () => {
    await dialogsFree();
    if (Date.now() >= deadline) return expired;
    const result = open();
    const id = useDialogs.getState().current?.id;
    if (id === undefined) return result;
    attention();
    const timer = setTimeout(
      () => {
        if (useDialogs.getState().current?.id === id) useDialogs.getState().answer(null);
      },
      Math.max(0, Math.min(ASK_TIMEOUT_MS, deadline - Date.now())),
    );
    try {
      return await result;
    } finally {
      clearTimeout(timer);
    }
  };
  const next = askQueue.then(run, run);
  askQueue = next.catch(() => {});
  return next;
}

/** Pose une question à l'utilisateur pour un agent : refusée (`null`) sans réponse en 2 min. */
function ask(request: Omit<ChoiceRequest, "kind">, deadline: number): Promise<string | null> {
  return queued(deadline, null, () => useDialogs.getState().choose(request));
}

/** Garde-fou du profil (cf. `confirmIdentity`) : dans la file des demandes d'agents, pour ne
 *  jamais remplacer une fenêtre ouverte. */
function confirmIdentity(root: string, deadline: number): Promise<boolean> {
  return queued(deadline, false, () => useProfiles.getState().confirmIdentity(root));
}

/** Autorisations en cours de demande, par dépôt (plusieurs appels : une seule question). */
const asking = new Map<string, Promise<boolean>>();

async function authorize(agent: string, root: string, deadline: number): Promise<boolean> {
  if ((settings().agentRepos ?? []).includes(root) || useAgents.getState().session.includes(root)) return true;
  const pending = asking.get(root);
  if (pending) return pending;
  const question = (async () => {
    const pick = await ask(
      {
        title: t("agents.allowRepo", { agent, repo: repoLabel(root) }),
        body: t("agents.allowRepoBody", { path: root }),
        cancelLabel: t("agents.refuse"),
        choices: [
          { id: "once", label: t("agents.allowOnce") },
          { id: "always", label: t("agents.allowAlways") },
        ],
      },
      deadline,
    );
    if (pick !== "once" && pick !== "always") return false;
    // Dépôt jamais ouvert dans GitGR : il entre dans les dépôts récents, sans onglet.
    if (!useApp.getState().repos.some((r) => r.path === root)) {
      const entry = await api.openRepo(root).catch(() => null);
      if (entry) useApp.setState((s) => ({ repos: [entry, ...s.repos.filter((r) => r.path !== entry.path)] }));
    }
    if (pick === "always") useApp.getState().updateSettings({ agentRepos: [...new Set([...(settings().agentRepos ?? []), root])] });
    else useAgents.setState((s) => ({ session: [...s.session, root] }));
    return true;
  })();
  asking.set(root, question);
  try {
    return await question;
  } finally {
    asking.delete(root);
  }
}

/** Confirmation d'une action destructive. */
async function confirm(agent: string, action: string, deadline: number): Promise<boolean> {
  const pick = await ask(
    {
      title: t("agents.confirm", { agent, action }),
      body: t("agents.confirmBody"),
      cancelLabel: t("agents.refuse"),
      choices: [{ id: "allow", label: t("agents.allow"), danger: true }],
    },
    deadline,
  );
  return pick === "allow";
}

// --- Messages regroupés ---------------------------------------------------------------------

const batches = new Map<string, { agent: string; items: string[]; timer: ReturnType<typeof setTimeout> }>();

/** Écriture réussie : ajoutée au message du lot en cours (« Claude Code : commit, push »). */
function announce(root: string, agent: string, item: string) {
  if (settings().agentsNotifyOff) return;
  const key = `${root}\n${agent}`;
  const batch = batches.get(key) ?? { agent, items: [], timer: setTimeout(() => {}, 0) };
  clearTimeout(batch.timer);
  batch.items.push(item);
  batch.timer = setTimeout(() => {
    batches.delete(key);
    const undo = nextEntry(root, "undo");
    const actions = undo?.agent
      ? [{ label: t("agents.undo"), onClick: () => void useOps.getState().replay(root, "undo") }]
      : undefined;
    useApp.getState().notify(t("agents.notice", { agent, repo: repoLabel(root), actions: batch.items.join(", ") }), false, actions);
  }, NOTICE_BATCH_MS);
  batches.set(key, batch);
}

// --- Exécution des outils -------------------------------------------------------------------

type Args = Record<string, unknown>;

/** Fichiers en conflit et état après une opération qui peut s'arrêter en route. */
async function after(root: string, r?: OpResult | null): Promise<Record<string, unknown>> {
  const st = await api.workStatus(root).catch(() => null);
  const conflicts = st?.conflicted.map((f) => f.path) ?? [];
  return {
    ...(r ? { autoStashed: r.stashed, stashKept: r.stashKept } : {}),
    operation: st?.operation ?? null,
    conflicts,
    ...(conflicts.length ? { next: "Resolve the conflicts (edit the files), call mark_resolved, then continue_operation (or abort_operation)." } : {}),
  };
}

/** Référence complète d'une branche locale ou distante (`main`, `origin/main`). */
async function branchRef(root: string, name: string): Promise<{ full: string; kind: "local" | "remote" } | null> {
  const refs = await api.repoRefs(root);
  const local = refs.refs.find((r) => r.kind === "local" && r.short === name);
  if (local) return { full: local.name, kind: "local" };
  const remote = refs.refs.find((r) => r.kind === "remote" && r.short === name);
  return remote ? { full: remote.name, kind: "remote" } : null;
}

/** Description d'une action destructive pour la confirmation (« supprimer la branche x… »). */
async function describe(root: string, tool: string, args: Args, current: string | null): Promise<string> {
  const branch = str(args, "branch") ?? "";
  switch (tool) {
    case "discard": {
      const paths = strings(args, "paths") ?? [];
      return t("agents.do.discard", { count: paths.length, files: paths.slice(0, 3).join(", ") + (paths.length > 3 ? "…" : "") });
    }
    case "delete_branch": {
      if (args.remote === true) return t("agents.do.deleteRemote", { branch });
      const n = Number((await api.mcpRead(root, "branch_unmerged", { branch }).catch(() => ({ count: 0 }))).count ?? 0);
      return n > 0 ? t("agents.do.deleteUnmerged", { branch, count: n }) : t("agents.do.deleteBranch", { branch });
    }
    case "drop_stash":
      return t("agents.do.dropStash", { stash: str(args, "stash") });
    case "rebase":
      return t("agents.do.rebase", { branch: current ?? "HEAD", onto: str(args, "onto") });
    case "reset":
      return t("agents.do.resetHard", { branch: current ?? "HEAD", target: str(args, "target") });
    case "push":
      return t("agents.do.forcePush", { branch: current ?? "HEAD" });
    case "commit":
      return t("agents.do.amendPushed");
    default:
      return tool;
  }
}

/** Ce que l'agent veut faire, pour le message d'après (« push vers origin »). */
function did(tool: string, args: Args, extra: Record<string, unknown> = {}): string {
  return t(`agents.did.${tool}`, { ...args, ...extra, defaultValue: tool });
}

interface Ctx {
  root: string;
  op: AgentOp;
  args: Args;
  /** Branche courante (avant l'action). */
  current: string | null;
  /** Au-delà, l'agent a déjà reçu `timeout` (cf. `CALL_TIMEOUT_MS`). */
  deadline: number;
}

/** Lance `fn` dans la file du dépôt au nom de l'agent ; pas lancée si l'appel a été abandonné
 *  pendant qu'elle attendait son tour. */
function run<T>(c: Ctx, op: OpName | [OpName, string], fn: () => Promise<T>, soft = false) {
  return useOps.getState().forAgent(
    c.root,
    c.op,
    op,
    () => {
      if (Date.now() >= c.deadline) throw "timeout";
      return fn();
    },
    soft,
  );
}

/** SHA du commit désigné par `rev` (`HEAD~1`, `main`…) : reset et cherry-pick n'acceptent qu'un
 *  SHA ; `null` : inconnu ou refusé. */
async function resolve(root: string, rev: string): Promise<string | null> {
  const out = await api.mcpRead(root, "resolve", { rev }).catch(() => null);
  return typeof out?.sha === "string" && out.sha ? out.sha : null;
}

/** Exécute un outil d'écriture ; `[résultat, message]` (message : écriture réussie). */
async function write(tool: string, c: Ctx): Promise<[ToolResult, string | null]> {
  const { root, args } = c;
  const done = (data: Record<string, unknown>, extra: Record<string, unknown> = {}): [ToolResult, string] => [ok(data), did(tool, args, extra)];
  const failed = (error: string): [ToolResult, null] => [fail(error), null];
  const paths = strings(args, "paths");
  if (paths && !paths.every(safeRelative)) return failed("invalid_path");
  switch (tool) {
    case "stage":
    case "unstage":
    case "mark_resolved": {
      if (!paths) return failed("missing_argument");
      if (tool === "mark_resolved") {
        const st = await api.workStatus(root);
        const conflicted = new Set(st.conflicted.map((f) => f.path));
        if (!paths.every((p) => conflicted.has(p))) return failed("not_conflicted");
      }
      const out = await run(c, "work", () => (tool === "unstage" ? api.unstageFiles(root, paths) : api.stageFiles(root, paths)));
      return out.ok ? done({ [tool === "unstage" ? "unstaged" : "staged"]: paths, ...(tool === "mark_resolved" ? await after(root) : {}) }, { count: paths.length }) : failed(out.error);
    }
    case "commit": {
      const message = str(args, "message");
      if (!message) return failed("missing_argument");
      const amend = args.amend === true;
      if (!(await confirmIdentity(root, c.deadline))) return failed("refused_by_user");
      const out = await run(c, ["work", amend ? "amend" : "commit"], () => api.commit(root, message, amend, noVerify(root)), true);
      if (!out.ok) return failed(out.error);
      const profile = activeProfile(root);
      const data: Record<string, unknown> = {
        sha: out.value,
        branch: c.current,
        amended: amend,
        profile: profile ? { name: profile.name, signing: profile.signing || "git config" } : null,
      };
      const push = typeof args.push === "boolean" ? args.push : !!useApp.getState().repoUi[root]?.pushAfterCommit && !!c.current;
      if (push) {
        const pushed = await run(c, "push", () => api.push(root, false, null));
        data.pushed = pushed.ok;
        if (!pushed.ok) data.pushError = pushed.error;
      }
      return done(data, { subject: message.split("\n")[0], sha: out.value.slice(0, 7) });
    }
    case "fetch": {
      const out = await run(c, "fetch", () => api.fetch(root));
      return out.ok ? done({ fetched: true }) : failed(out.error);
    }
    case "pull": {
      const asked = str(args, "strategy");
      if (asked && !["ff-only", "merge", "rebase"].includes(asked)) return failed("invalid_argument");
      const mode = (asked ?? settings().pullStrategy ?? "ff-only") as PullStrategy;
      const out = await run(c, ["pull", "pull"], () => api.pull(root, mode, autoStash(root), noVerify(root)));
      if (!out.ok) return out.error === "not_fast_forward" ? [fail(out.error, { hint: "The branches have diverged: pull again with strategy `merge` or `rebase`." }), null] : failed(out.error);
      return done({ strategy: mode, ...(await after(root, out.value)) }, { branch: c.current });
    }
    case "push": {
      const force = args.force_with_lease === true;
      const remote = str(args, "remote");
      if (!force && !(await confirmIdentity(root, c.deadline))) return failed("refused_by_user");
      const out = await run(c, "push", () => api.push(root, force, remote));
      return out.ok ? done({ pushed: c.current, remote: remote ?? "upstream", forceWithLease: force }, { branch: c.current, remote: remote ?? "origin" }) : failed(out.error);
    }
    case "checkout": {
      const target = str(args, "target");
      if (!target || target.startsWith("-")) return failed("missing_argument");
      const ref = await branchRef(root, target);
      const out = await run(c, ["checkout", "checkout"], async () => {
        if (ref?.kind === "local") return api.checkout(root, target, autoStash(root));
        if (ref?.kind === "remote") return (await api.checkoutRemote(root, target, autoStash(root)))[0];
        return api.checkoutDetached(root, target, autoStash(root));
      });
      if (!out.ok) return failed(out.error);
      const refs = await api.repoRefs(root).catch(() => null);
      return done({ branch: refs?.headBranch ?? null, head: refs?.head ?? null, detached: !refs?.headBranch, ...(await after(root, out.value)) });
    }
    case "create_branch": {
      const name = str(args, "name");
      if (!name || !validBranchName(name)) return failed(name ? "invalid_argument" : "missing_argument");
      const from = str(args, "from");
      if (from?.startsWith("-")) return failed("invalid_argument");
      const checkout = args.checkout !== false;
      const out = await run(c, ["branch", "newBranch"], () => api.createBranch(root, name, from, checkout, autoStash(root)));
      return out.ok ? done({ created: name, checkedOut: checkout, ...(await after(root, out.value)) }) : failed(out.error);
    }
    case "create_tag": {
      const name = str(args, "name");
      const target = str(args, "target");
      if (!name || name.startsWith("-") || target?.startsWith("-")) return failed(name ? "invalid_argument" : "missing_argument");
      const out = await run(c, "branch", () => api.createTag(root, name, target, str(args, "message")));
      return out.ok ? done({ created: name, annotated: !!str(args, "message") }) : failed(out.error);
    }
    case "stash": {
      const message = str(args, "message") ?? "";
      const out = await run(c, "stash", () => (paths ? api.stashFiles(root, message, paths) : api.stashAll(root, message)));
      return out.ok ? done({ stashed: paths ?? "all" }) : failed(out.error);
    }
    case "stash_pop": {
      const out = await run(c, "pop", () => api.stashPop(root));
      return out.ok ? done({ popped: true, ...(await after(root, out.value)) }) : failed(out.error);
    }
    case "merge":
    case "rebase": {
      const name = str(args, tool === "merge" ? "branch" : "onto");
      if (!name) return failed("missing_argument");
      if (!c.current) return failed("detached_head");
      const ref = await branchRef(root, name);
      if (!ref) return failed("unknown_ref");
      const out = await run(c, ["operation", tool], () =>
        tool === "merge" ? api.mergeBranch(root, ref.full, autoStash(root), noVerify(root)) : api.rebaseOnto(root, ref.full, autoStash(root)),
      );
      // Message : « merge de <branche fusionnée> », « <branche courante> rebasée sur <onto> ».
      return out.ok
        ? done({ [tool === "merge" ? "merged" : "rebasedOnto"]: name, into: c.current, ...(await after(root, out.value)) }, tool === "rebase" ? { branch: c.current } : {})
        : failed(out.error);
    }
    case "cherry_pick": {
      const commits = strings(args, "commits");
      if (!commits) return failed("missing_argument");
      if (commits.some((x) => x.startsWith("-"))) return failed("invalid_argument");
      const shas: string[] = [];
      for (const x of commits) {
        const sha = await resolve(root, x);
        if (!sha) return failed("unknown_ref");
        shas.push(sha);
      }
      const out = await run(c, ["operation", "cherryPick"], () => api.cherryPick(root, shas, autoStash(root)));
      return out.ok ? done({ picked: commits, ...(await after(root, out.value)) }, { count: commits.length }) : failed(out.error);
    }
    case "continue_operation": {
      const out = await run(c, "operation", () => api.continueOperation(root));
      return out.ok ? done({ continued: true, ...(await after(root, out.value)) }) : failed(out.error);
    }
    case "abort_operation": {
      const out = await run(c, "operation", () => api.abortOperation(root));
      return out.ok ? done({ aborted: true }) : failed(out.error);
    }
    case "undo": {
      const entry = nextEntry(root, "undo");
      if (!entry?.agent) return failed("nothing_to_undo");
      const label = entry.label;
      useApp.setState({ error: null });
      const undone = await useOps.getState().replay(root, "undo");
      // `replay` affiche son erreur dans l'app : l'agent en reçoit le code.
      if (!undone) return failed(useApp.getState().error ?? "undo_failed");
      return done({ undone: label });
    }
    case "reset": {
      const target = str(args, "target");
      if (!target || target.startsWith("-")) return failed("missing_argument");
      const mode = str(args, "mode") ?? "mixed";
      if (mode !== "soft" && mode !== "mixed" && mode !== "hard") return failed("invalid_argument");
      const sha = await resolve(root, target);
      if (!sha) return failed("unknown_ref");
      const out = await run(c, ["operation", "reset"], () => api.resetTo(root, sha, mode));
      return out.ok ? done({ reset: c.current ?? "HEAD", to: target, mode }, { branch: c.current ?? "HEAD", mode }) : failed(out.error);
    }
    case "discard": {
      if (!paths) return failed("missing_argument");
      const st = await api.workStatus(root);
      const untracked = new Set(st.unstaged.filter((f) => f.status === "?").map((f) => f.path));
      const out = await run(c, "work", () => api.discardFiles(root, paths.filter((p) => !untracked.has(p)), paths.filter((p) => untracked.has(p))));
      return out.ok ? done({ discarded: paths }, { count: paths.length }) : failed(out.error);
    }
    case "delete_branch": {
      const branch = str(args, "branch");
      if (!branch || branch.startsWith("-")) return failed("missing_argument");
      const remote = args.remote === true;
      const out = await run(c, remote ? "push" : ["branch", "deleteBranch"], () => (remote ? api.deleteRemoteBranch(root, branch) : api.deleteBranch(root, branch, true)));
      return out.ok ? done({ deleted: branch, remote }) : failed(out.error);
    }
    case "drop_stash": {
      const which = str(args, "stash");
      if (!which) return failed("missing_argument");
      const list = await api.listStashes(root);
      const index = /^stash@\{(\d+)\}$/.exec(which);
      const entry = index ? list[Number(index[1])] : list.find((s) => s.sha === which || (which.length >= 7 && s.sha.startsWith(which)));
      if (!entry) return failed("stash_not_found");
      const out = await run(c, "stash", () => api.stashDrop(root, entry.sha));
      return out.ok ? done({ dropped: entry.sha, message: entry.message }) : failed(out.error);
    }
    default:
      return failed("unknown_tool");
  }
}

/** Exécute un outil de lecture. */
async function read(tool: string, root: string, args: Args): Promise<ToolResult> {
  if (tool === "profile") {
    const p = activeProfile(root);
    const identity = await api.commitIdentity(root).catch(() => null);
    return ok({
      profile: p ? { name: p.name, userName: p.userName, userEmail: p.userEmail, signing: p.signing || "git config", sshKey: !!p.sshKey, accounts: (p.accounts ?? []).map((a) => a.kind) } : null,
      identity,
    });
  }
  return ok(await api.mcpRead(root, tool, args));
}

/** Entrée du journal pour un appel. */
function entry(call: McpCall, root: string | null, result: ToolResult): AgentLogEntry {
  const sc = result.structuredContent ?? {};
  const error = result.isError ? String(sc.error ?? "error") : undefined;
  const sha = typeof sc.sha === "string" ? sc.sha : undefined;
  return {
    at: Date.now(),
    client: call.client,
    repo: root,
    tool: call.tool,
    summary: summarize(call.tool, call.args),
    result: !error ? "done" : ["refused_by_user", "repo_refused", "not_allowed", "disabled"].includes(error) ? "refused" : "error",
    ...(error ? { error } : {}),
    ...(sha ? { sha } : {}),
  };
}

const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const useAgents = create<AgentsStore>((set, get) => ({
  active: {},
  log: null,
  session: [],

  async loadLog() {
    const log = await api.agentsLog().catch(() => []);
    set({ log });
  },

  async handle(call) {
    const args = call.args ?? {};
    const deadline = Date.now() + CALL_TIMEOUT_MS;
    let root: string | null = null;
    const finish = (result: ToolResult): ToolResult => {
      const e = entry(call, root, result);
      void api.appendAgentsLog(e).catch(() => {});
      set((s) => ({ log: s.log ? [...s.log, e].slice(-500) : s.log }));
      return result;
    };
    if (!settings().agentsEnabled) return finish(fail("disabled"));
    const kind0 = toolKind(call.tool, args);
    if (!kind0) return finish(fail("unknown_tool"));
    const repo = str(args, "repo");
    if (!repo) return finish(fail("missing_argument"));
    try {
      root = await api.mcpRoot(repo);
    } catch (e) {
      return finish(fail(errorCode(e)));
    }
    if (!(await authorize(call.client, root, deadline))) return finish(fail("repo_refused"));
    // Amend d'un commit déjà poussé : destructif.
    let kind = kind0;
    if (call.tool === "commit" && args.amend === true) {
      const pushed = await api.mcpRead(root, "head_pushed", {}).catch(() => ({ pushed: false }));
      if (pushed.pushed) kind = "destructive";
    }
    const verdict = decide(level(), kind);
    if (verdict === "deny") return finish(fail("not_allowed"));
    const current = (await api.repoRefs(root).catch(() => null))?.headBranch ?? null;
    if (verdict === "confirm" && !(await confirm(call.client, await describe(root, call.tool, args, current), deadline))) return finish(fail("refused_by_user"));
    if (kind === "read") {
      try {
        return finish(await read(call.tool, root, args));
      } catch (e) {
        return finish(fail(errorCode(e)));
      }
    }
    // Écriture : bandeau du dépôt, pendant l'action et un moment après.
    const r = root;
    set((s) => ({ active: { ...s.active, [r]: { agent: call.client, at: Date.now() } } }));
    clearTimeout(idleTimers.get(r));
    idleTimers.set(r, setTimeout(() => get().idle(r), ACTIVE_MS));
    let result: ToolResult;
    let message: string | null = null;
    try {
      [result, message] = await write(call.tool, { root, args, current, deadline, op: { agent: call.client, tool: call.tool } });
    } catch (e) {
      result = fail(errorCode(e));
    }
    if (message) announce(root, call.client, message);
    return finish(result);
  },

  revoke(root) {
    const s = settings();
    if (s.agentRepos?.includes(root)) useApp.getState().updateSettings({ agentRepos: s.agentRepos.filter((p) => p !== root) });
    set((st) => ({ session: st.session.filter((p) => p !== root) }));
    if (useOps.getState().agentOps[root]) void api.cancelNetwork(root).catch(() => {});
    get().idle(root);
  },

  idle(root) {
    clearTimeout(idleTimers.get(root));
    idleTimers.delete(root);
    set((s) => ({ active: { ...s.active, [root]: undefined } }));
  },
}));

/** Écoute les appels des agents (au démarrage de l'app) ; renvoie de quoi arrêter. */
export async function listenAgents(): Promise<() => void> {
  const stop = await api.onMcpCall((call) => {
    void useAgents
      .getState()
      .handle(call)
      .catch((e) => fail(errorCode(e)))
      .then((result) => api.mcpReply(call.id, result))
      .catch(() => {});
  });
  await api.mcpReady().catch(() => {});
  return stop;
}

/** Ouvre Réglages › Agents (Activité, palette). */
export function openAgentSettings() {
  // Fermés puis rouverts : la page relit la section au montage.
  useApp.setState({ settingsSection: "agents", settingsOpen: false });
  requestAnimationFrame(() => useApp.getState().openSettings());
}
