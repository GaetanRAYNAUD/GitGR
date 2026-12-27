// Agents (serveur MCP, cf. src-tauri/src/mcp.rs) : chaque appel d'outil
// arrive ici. GitGR vérifie que les agents sont activés, que le dépôt est autorisé (demandé au
// premier appel) et que le niveau d'accès permet l'outil (destructif : confirmé par
// l'utilisateur au niveau « Actions courantes »), puis l'exécute :
// - la lecture par le backend (`mcp_read`), ou les stores pour le profil ;
// - les PR / MR et la CI par le backend (agent_forge.rs) : lui seul choisit le remote, le compte
//   et la branche ; une action y est d'abord vérifiée (un plan), puis confirmée et lancée ici ;
// - l'écriture par la file d'opérations du dépôt (`useOps.forAgent`) : comme un clic, avec
//   l'auto-stash, la stratégie de pull, la confirmation d'identité, la pile d'annulation et la
//   pastille, au nom de l'agent.
// Chaque appel est noté dans le journal (Réglages › Agents › Activité) ; chaque écriture
// réussie donne un message, regroupé par lot.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode, inTauri } from "../lib/api";
import { actionText, decide, fail, ok, safeRelative, str, strings, summarize, toolKind, type ToolResult } from "../lib/agents";
import { validBranchName } from "../lib/branchName";
import type { AgentCiPlan, AgentLevel, AgentLogEntry, AgentRefusal, DiffArea, LineRef, McpCall, OpResult, PullStrategy, StatusFile, Worktree } from "../lib/types";
import { groupOf } from "../lib/groups";
import { useApp, whenReady } from "./app";
import { runTitle, useCiDispatch } from "./ciRuns";
import { useDialogs, type ChoiceRequest } from "./dialogs";
import { useGraph } from "./graph";
import { useOps, type AgentOp, type OpName } from "./ops";
import { activeProfile, useProfiles } from "./profiles";
import { usePullList } from "./pullList";
import { nextEntry } from "./undo";
import { areaOf, useWork } from "./worktree";
import { useWorktrees } from "./worktrees";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Le bandeau « Dernière action de … dans ce dépôt » reste tant qu'un agent a agi depuis moins que ça. */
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
  /** Dépôts où le bandeau a été masqué (le temps de la session) ; la pastille reste. */
  hidden: Record<string, true>;
  /** Journal (la plus récente entrée en dernier) ; `null` : pas encore lu. */
  log: AgentLogEntry[] | null;
  /** Dépôts autorisés « cette fois » (le temps de la session). */
  session: string[];
  /** Dépôts principaux dont les worktrees sont autorisés le temps de la session. */
  sessionWorktrees: string[];
  /** Dépôt principal de chaque dépôt ayant demandé l'accès (lui-même s'il n'est pas un worktree). */
  mains: Record<string, string | undefined>;
  loadLog(): Promise<void>;
  /** Exécute un appel d'agent et renvoie son résultat MCP. */
  handle(call: McpCall): Promise<ToolResult>;
  /** Retire l'autorisation du dépôt (de la session et des réglages), arrête la commande réseau
   *  en cours et masque le bandeau. */
  revoke(root: string): void;
  /** Masque le bandeau d'un dépôt (l'agent n'agit plus). */
  idle(root: string): void;
  /** Masque le bandeau d'un dépôt jusqu'à la fermeture de GitGR, même si l'agent continue. */
  hide(root: string): void;
}

const settings = () => useApp.getState().settings;

/** Chemin comparable : git ne rend pas toujours la même casse ni les mêmes séparateurs sous Windows. */
const pathKey = (p: string) => {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^([a-z]:|\/\/)/i.test(s) ? s.toLowerCase() : s;
};
const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);

/** Dépôt principal de `root`, s'il est connu : noté à la demande d'accès, sinon lu dans la liste
 *  des worktrees de son onglet. */
const mainOf = (root: string): string | undefined =>
  useAgents.getState().mains[root] ?? mainIn(useWorktrees.getState().lists[root]?.list ?? []);

/** Le dépôt principal d'une liste de worktrees, si le dépôt lu en fait bien partie (pas le cas
 *  d'un submodule). */
const mainIn = (list: Worktree[]) => (list.some((w) => w.current) ? list.find((w) => w.main)?.path : undefined);

/** Dépôts principaux dont les worktrees sont autorisés (pour de bon, ou le temps de la session). */
const worktreeGrants = () => [...(settings().agentWorktrees ?? []), ...useAgents.getState().sessionWorktrees];

/** Dépôt autorisé en son nom propre. */
const direct = (root: string) => (settings().agentRepos ?? []).includes(root) || useAgents.getState().session.includes(root);

/** Dépôt principal qui autorise `root`, un de ses worktrees (jamais le dépôt principal lui-même). */
function grantedBy(root: string): string | undefined {
  const main = mainOf(root);
  return main && !samePath(main, root) && worktreeGrants().some((g) => samePath(g, main)) ? main : undefined;
}

/** Niveau d'un dépôt qui n'a pas le sien : celui du dépôt principal pour un worktree autorisé à
 *  travers lui, sinon le général. */
export function inheritedLevel(root: string): { level: AgentLevel; fromMain: boolean } {
  const main = direct(root) ? undefined : grantedBy(root);
  const own = main && Object.entries(settings().agentRepoLevels ?? {}).find(([p]) => samePath(p, main))?.[1];
  return own ? { level: own, fromMain: true } : { level: settings().agentsLevel ?? "common", fromMain: false };
}

/** Niveau d'accès dans un dépôt : le sien (menu de l'onglet › Agents), sinon celui dont il hérite. */
export const levelOf = (root: string): AgentLevel => settings().agentRepoLevels?.[root] ?? inheritedLevel(root).level;
const autoStash = (root: string) => useApp.getState().repoUi[root]?.autoStash ?? settings().autoStash ?? true;
const noVerify = (root: string) => !!useApp.getState().repoUi[root]?.skipHooks;
/** Nom du dépôt tel que l'app l'affiche. */
export function repoLabel(root: string): string {
  const r = useApp.getState().repos.find((x) => x.path === root);
  return r?.alias || r?.name || root.split(/[\\/]/).filter(Boolean).pop() || root;
}

// --- Appel en cours ------------------------------------------------------------------------

/** Un appel d'agent en cours : de quoi dire à l'agent où il en est, et l'arrêter s'il
 *  l'annule (`notifications/cancelled`). */
export interface CallState {
  id: number;
  /** Au-delà, l'agent a déjà reçu `timeout` (cf. `CALL_TIMEOUT_MS`). */
  deadline: number;
  cancelled: boolean;
  /** Ce qui arrête l'étape en cours (fenêtre ouverte, commande réseau). */
  stops: Set<() => void>;
}

/** Appels en cours, par numéro (annulation). */
const calls = new Map<number, CallState>();
/** Annulations arrivées avant leur appel (deux évènements émis par deux fils : l'ordre n'est
 *  pas garanti) ; les 100 dernières. */
const cancelledEarly = new Set<number>();

/** Appel abandonné : annulé par l'agent, ou déjà répondu `timeout` par le serveur. */
const gone = (st: CallState) => st.cancelled || Date.now() >= st.deadline;

/** Dit à l'agent où en est l'appel (`notifications/progress`, s'il en a demandé). */
function progress(st: CallState, message: string) {
  void api.mcpProgress(st.id, message).catch(() => {});
}

/** L'agent annule l'appel : l'étape en cours s'arrête (fenêtre refusée, commande réseau
 *  arrêtée), les suivantes n'ont pas lieu. */
export function cancelCall(id: number) {
  const st = calls.get(id);
  if (!st) {
    cancelledEarly.add(id);
    if (cancelledEarly.size > 100) cancelledEarly.delete(cancelledEarly.values().next().value as number);
    return;
  }
  if (st.cancelled) return;
  st.cancelled = true;
  for (const stop of st.stops) stop();
}

// --- Fenêtres de demande --------------------------------------------------------------------

/** Demandes d'agents posées l'une après l'autre (jamais à la place d'une fenêtre ouverte). */
let askQueue: Promise<unknown> = Promise.resolve();

/** Attend que plus aucune fenêtre ne soit ouverte (une nouvelle remplacerait la sienne). */
async function dialogsFree(): Promise<void> {
  // Relu après chaque attente : une demande qui attendait son onglet a pu prendre la place.
  while (useDialogs.getState().current) {
    await new Promise<void>((resolve) => {
      const stop = useDialogs.subscribe((s) => {
        if (!s.current) {
          stop();
          resolve();
        }
      });
    });
  }
}

/** Fenêtre au premier plan : clignote dans la barre des tâches si elle n'a pas le focus. */
function attention() {
  if (!inTauri) return;
  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow, UserAttentionType }) => getCurrentWindow().requestUserAttention(UserAttentionType.Critical))
    .catch(() => {});
}

/** Lance `open` (qui peut ouvrir une fenêtre) à son tour, une fois les fenêtres fermées ; sa
 *  fenêtre est refusée (fermée sans réponse) au bout de 2 min, ou dès que l'agent annule. Appel
 *  déjà abandonné : `expired`, sans rien ouvrir. */
function queued<T>(st: CallState, expired: T, open: () => Promise<T>): Promise<T> {
  const run = async () => {
    if (useDialogs.getState().current) progress(st, "Waiting for another dialog in GitGR to be closed.");
    await dialogsFree();
    if (gone(st)) return expired;
    const result = open();
    const id = useDialogs.getState().current?.id;
    if (id === undefined) return result;
    attention();
    const close = () => {
      if (useDialogs.getState().current?.id === id) useDialogs.getState().answer(null);
    };
    const wait = Math.max(0, Math.min(ASK_TIMEOUT_MS, st.deadline - Date.now()));
    const timer = setTimeout(close, wait);
    // Décompte dans la fenêtre : on voit avant qu'elle se ferme d'elle-même.
    useDialogs.getState().expire(id, Date.now() + wait);
    st.stops.add(close);
    try {
      return await result;
    } finally {
      clearTimeout(timer);
      st.stops.delete(close);
    }
  };
  const next = askQueue.then(run, run);
  askQueue = next.catch(() => {});
  return next;
}

/** Pose une question à l'utilisateur pour un agent : refusée (`null`) sans réponse en 2 min. */
function ask(request: Omit<ChoiceRequest, "kind">, st: CallState): Promise<string | null> {
  return queued(st, null, () => useDialogs.getState().choose(request));
}

/** Garde-fou du profil (cf. `confirmIdentity`) : dans la file des demandes d'agents, pour ne
 *  jamais remplacer une fenêtre ouverte. */
function confirmIdentity(root: string, st: CallState): Promise<boolean> {
  return queued(st, false, () => useProfiles.getState().confirmIdentity(root, true));
}

/** Autorisations en cours de demande, par dépôt (plusieurs appels : une seule question), avec
 *  l'appel qui l'a posée (sa fenêtre se ferme s'il est annulé ou expiré). */
const asking = new Map<string, { st: CallState; answer: Promise<boolean> }>();

/** Dépôt où les agents sont autorisés (pour de bon, ou le temps de la session), en son nom ou
 *  comme worktree d'un dépôt dont tous les worktrees le sont. */
export const authorized = (root: string) => direct(root) || !!grantedBy(root);

/** Dépôts affichés dans Réglages › Agents : ceux autorisés, et ceux dont les worktrees le sont. */
export function allowedRepos(): { path: string; repo: "always" | "session" | null; worktrees: "always" | "session" | null }[] {
  const s = settings();
  const { session, sessionWorktrees } = useAgents.getState();
  const has = (list: string[] | undefined, p: string) => !!list?.some((x) => samePath(x, p));
  const paths: string[] = [];
  for (const p of [...(s.agentRepos ?? []), ...session, ...worktreeGrants()]) if (!has(paths, p)) paths.push(p);
  return paths.map((path) => ({
    path,
    repo: has(s.agentRepos, path) ? "always" : has(session, path) ? "session" : null,
    worktrees: has(s.agentWorktrees, path) ? "always" : has(sessionWorktrees, path) ? "session" : null,
  }));
}

/** Dépôt principal de `root`, demandé à git ; absent si git ne le dit pas. */
const readMain = (root: string) => api.listWorktrees(root).then(mainIn, () => undefined);

/** Dépôt jamais ouvert dans GitGR : il entre dans les dépôts récents, sans onglet. */
async function remember(root: string) {
  if (useApp.getState().repos.some((r) => r.path === root)) return;
  const entry = await api.openRepo(root).catch(() => null);
  if (entry) useApp.setState((s) => ({ repos: [entry, ...s.repos.filter((r) => r.path !== entry.path)] }));
}

/** Retient une autorisation : ces dépôts, et les worktrees de ces dépôts principaux. */
function grant(always: boolean, repos: string[], worktrees: string[]) {
  const add = (list: string[] | undefined, more: string[]) => [...new Set([...(list ?? []), ...more])];
  if (always) {
    const s = settings();
    useApp.getState().updateSettings({ agentRepos: add(s.agentRepos, repos), ...(worktrees.length ? { agentWorktrees: add(s.agentWorktrees, worktrees) } : {}) });
  } else useAgents.setState((s) => ({ session: add(s.session, repos), sessionWorktrees: add(s.sessionWorktrees, worktrees) }));
}

async function authorize(agent: string, root: string, st: CallState, call: { tool: string; args: Args }): Promise<boolean> {
  if (direct(root)) return true;
  // Relu à chaque fois : un dossier supprimé puis recréé peut appartenir à un autre dépôt.
  const main = await readMain(root);
  useAgents.setState((s) => ({ mains: { ...s.mains, [root]: main } }));
  if (main && grantedBy(root)) {
    await remember(root);
    return true;
  }
  // Demande d'un worktree : la racine du dépôt principal, telle que l'app la connaît (absente s'il
  // est nu : aucun outil n'y agit).
  const mainRoot = main && !samePath(main, root) ? await api.mcpRoot(main).catch(() => undefined) : undefined;
  progress(st, "Waiting for the user to allow this repository in GitGR.");
  const pending = asking.get(root);
  if (pending) {
    const yes = await pending.answer;
    // Fenêtre fermée parce que l'appel qui l'a posée est annulé (ou expiré), pas par
    // l'utilisateur : reposée pour celui-ci.
    if (!yes && gone(pending.st) && !gone(st)) return authorize(agent, root, st, call);
    return yes;
  }
  const question = queued(st, false, async () => {
    // Autorisé entre-temps par la réponse à une autre demande (tout le groupe, ou les worktrees).
    if (authorized(root)) return true;
    // Ce que l'agent demande et ce que le niveau lui permettra : rien à aller relire ailleurs.
    // Pour la session par défaut ; « Toujours » est un choix, pas le bouton mis en avant.
    const level = levelOf(root);
    const { label, rest } = actionText(call.tool, summarize(call.tool, call.args));
    const group = groupOf(useApp.getState().groups, root);
    const others = group?.repos.filter((p) => p !== root) ?? [];
    const pick = await useDialogs.getState().chooseWith({
      title: t("agents.allowRepo", { agent, repo: repoLabel(root) }),
      body: t("agents.allowRepoBody", {
        action: rest ? `${label} ${rest}` : label,
        level: t(`agents.levels.${level}`),
        hint: t(`agents.levelHint.${level}`),
      }),
      code: root,
      icon: "agent",
      cancelLabel: t("agents.refuse"),
      choices: [],
      radio: {
        label: t("agents.allowFor"),
        initial: "once",
        options: [
          { id: "once", label: t("agents.allowOnce"), hint: t("agents.allowOnceHint"), submit: t("agents.allow") },
          { id: "always", label: t("agents.allowAlways"), hint: t("agents.allowAlwaysHint"), submit: t("agents.allow") },
        ],
      },
      checks: [
        ...(mainRoot && !direct(mainRoot)
          ? [{ id: "main", label: t("agents.allowMain", { repo: repoLabel(mainRoot) }), hint: t("agents.allowMainHint", { level: t(`agents.levels.${levelOf(mainRoot)}`) }) }]
          : []),
        ...(group && others.length
          ? [{ id: "group", label: t("agents.allowGroup", { count: others.length, group: group.name }), hint: t("agents.allowGroupHint", { repos: others.map(repoLabel).join(", ") }) }]
          : []),
        ...(main ? [{ id: "worktrees", label: t("agents.allowWorktrees"), hint: t("agents.allowWorktreesHint") }] : []),
      ],
    });
    if (pick?.id !== "once" && pick?.id !== "always") return false;
    const repos = [root, ...(pick.checks.includes("group") ? others : [])];
    // Avec la case du groupe : les worktrees de chacun de ses dépôts.
    const mains = pick.checks.includes("worktrees") ? await Promise.all(repos.map((p) => (p === root ? main : readMain(p)))) : [];
    if (mainRoot && pick.checks.includes("main")) repos.push(mainRoot);
    await remember(root);
    if (mainRoot && repos.includes(mainRoot)) await remember(mainRoot);
    grant(pick.id === "always", repos, mains.filter((m) => m !== undefined));
    return true;
  });
  asking.set(root, { st, answer: question });
  try {
    return await question;
  } finally {
    asking.delete(root);
  }
}

/** Lancements de CI : confirmés comme une action destructive (un déploiement, souvent), sans
 *  en avoir le nom ni le bouton rouge. */
const CI_STARTS = ["ci_play", "ci_dispatch"];

/** Confirmation d'une action destructive : le dépôt dans le titre (la fenêtre s'ouvre devant
 *  n'importe quel onglet), l'action dans le texte, son verbe sur le bouton. */
async function confirm(agent: string, root: string, tool: string, action: string, st: CallState): Promise<boolean> {
  progress(st, "Waiting for the user to confirm this action in GitGR.");
  const pick = await ask(
    {
      title: t(tool.startsWith("ci_") ? "agents.confirmTitleCi" : "agents.confirmTitle", { agent, repo: repoLabel(root) }),
      body: `${t("agents.confirmAction", { action })} ${t("agents.confirmBody")}`,
      code: root,
      icon: "agent",
      cancelLabel: t("agents.refuse"),
      choices: [{ id: "allow", label: t(`agents.verb.${tool}`, { defaultValue: t("agents.allow") }), danger: !CI_STARTS.includes(tool) }],
    },
    st,
  );
  return pick === "allow";
}

// --- Messages regroupés ---------------------------------------------------------------------

const batches = new Map<string, { agent: string; items: string[]; undoable: boolean; timer: ReturnType<typeof setTimeout> }>();

/** Écriture réussie : ajoutée au message du lot en cours (« Claude Code : commit, push »).
 *  `undoable` faux (CI) : pas d'« Annuler », qui viserait une action d'avant. */
function announce(root: string, agent: string, item: string, undoable: boolean) {
  if (settings().agentsNotifyOff) return;
  const key = `${root}\n${agent}`;
  const batch = batches.get(key) ?? { agent, items: [], undoable: false, timer: setTimeout(() => {}, 0) };
  clearTimeout(batch.timer);
  batch.items.push(item);
  batch.undoable ||= undoable;
  batch.timer = setTimeout(() => {
    batches.delete(key);
    const undo = batch.undoable ? nextEntry(root, "undo") : null;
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
  st: CallState;
  /** Action de CI déjà préparée pour la confirmation : c'est elle qui est lancée. */
  ci: AgentCiPlan | null;
}

/** Opérations qui passent par le réseau : l'annulation de l'agent les arrête. */
const NETWORK: OpName[] = ["fetch", "pull", "push"];

/** Lance `fn` dans la file du dépôt au nom de l'agent ; pas lancée si l'appel a été abandonné
 *  (annulé, ou répondu `timeout`) pendant qu'elle attendait son tour. */
async function run<T>(c: Ctx, op: OpName | [OpName, string], fn: () => Promise<T>, soft = false) {
  const { st, root } = c;
  if (st.cancelled) throw "cancelled";
  if (useOps.getState().running[root]) progress(st, "Waiting for another operation in this repository to finish.");
  const name = Array.isArray(op) ? op[0] : op;
  const stop = () => void api.cancelNetwork(root).catch(() => {});
  return useOps.getState().forAgent(
    root,
    c.op,
    op,
    async () => {
      if (st.cancelled) throw "cancelled";
      if (Date.now() >= st.deadline) throw "timeout";
      progress(st, `Running ${c.op.tool} in GitGR.`);
      if (NETWORK.includes(name)) st.stops.add(stop);
      try {
        return await fn();
      } finally {
        st.stops.delete(stop);
      }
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

/** Résultat d'une erreur : refus du backend avec ses précisions (`AgentRefusal`), ou code. */
const asResult = (e: unknown): ToolResult => {
  const refusal = e && typeof e === "object" && "error" in e ? (e as AgentRefusal) : null;
  return refusal ? fail(refusal.error, refusal.extra) : fail(errorCode(e));
};

/** Une action sur la CI en mots : la confirmation (`text`) et le message d'après (`said`). */
function ciWords({ action: a }: AgentCiPlan): { text: string; said: Record<string, unknown> } {
  switch (a.do) {
    case "retryRun":
    case "retryJob": {
      const what = a.do === "retryRun" ? `#${a.run}` : `job ${a.job}`;
      return { text: what, said: { what } };
    }
    case "play": {
      const said = { job: a.name, run: t("ci.pipeline", { id: a.run }) };
      return { text: t("agents.do.ciPlay", said), said };
    }
    case "cancel": {
      const name = a.name === null ? `#${a.run}` : runTitle(i18n.t, { id: a.run, name: a.name, number: a.number });
      const said = { run: a.branch ? `${name} (${a.branch})` : name };
      return { text: t("agents.do.ciCancel", said), said };
    }
    case "dispatch": {
      const what = a.workflow ? t("agents.do.ciWorkflow", { name: a.name }) : t("agents.do.ciPipeline");
      const said = { what, branch: a.branch, params: a.params };
      return { text: t(a.params ? "agents.do.ciDispatchWith" : "agents.do.ciDispatch", said), said };
    }
  }
}

/** Ouvre une PR / MR pour une branche du dépôt, poussée d'abord si besoin. */
async function createPull(c: Ctx): Promise<[ToolResult, string | null]> {
  const { root, args } = c;
  const plan = await api.agentPullPlan(root, args);
  const { push, forge, request } = plan;
  if (push) {
    if (!(await confirmIdentity(root, c.st))) return [fail("refused_by_user"), null];
    const out = await run(c, "push", () => (push.current ? api.push(root, false, push.remote) : api.pushBranch(root, push.branch, false, push.remote)));
    if (!out.ok) return [fail(out.error), null];
  }
  if (c.st.cancelled) return [fail("cancelled"), null];
  progress(c.st, "Creating the pull request.");
  const pull = await api.agentPullCreate(plan);
  void usePullList.getState().ensure(forge, true);
  const ref = forge.kind === "gitlab" ? `MR !${pull.number}` : `PR #${pull.number}`;
  return [ok(pull), pull.existing ? null : did("create_pull", {}, { ref, branch: request.sourceBranch, target: request.targetBranch })];
}

/** Indexe ou retire de l'index des lignes données comme dans un diff (`+12`, `-7`). */
async function stageLines(c: Ctx): Promise<[ToolResult, string | null]> {
  const { root, args } = c;
  const path = str(args, "path");
  const lines = strings(args, "lines");
  if (!path || !lines) return [fail("missing_argument"), null];
  if (!safeRelative(path)) return [fail("invalid_path"), null];
  const unstage = args.unstage === true;
  const out = await run(c, "work", async () => {
    // Indices lus dans la file : le diff est celui qui sera modifié.
    const found = await api.mcpRead(root, "line_refs", { path, lines, unstage });
    const refs = found.lines as LineRef[];
    await api.stageLines(root, path, null, refs, String(found.fingerprint), unstage);
    // Lignes du diff (une plage `+12..20` en compte 9), pas éléments de `lines`.
    return refs.length;
  });
  if (!out.ok) return [fail(out.error), null];
  return [ok({ [unstage ? "unstaged" : "staged"]: { path, lines } }), did(unstage ? "unstage_lines" : "stage_lines", {}, { path, count: out.value })];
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
      if (!(await confirmIdentity(root, c.st))) return failed("refused_by_user");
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
      const tag = str(args, "tag");
      // Un tag vide ou mal formé ne doit pas faire pousser la branche à sa place.
      if (args.tag != null && (!tag || tag.startsWith("-"))) return failed("invalid_argument");
      if (!force && !(await confirmIdentity(root, c.st))) return failed("refused_by_user");
      if (tag) {
        const out = await run(c, "push", () => api.pushTag(root, tag, remote));
        if (!out.ok) return failed(out.error === "push_rejected" ? "remote_tag_differs" : out.error);
        return [ok({ pushedTag: tag, remote: out.value }), t("agents.did.pushTag", { tag, remote: out.value })];
      }
      const out = await run(c, "push", () => api.push(root, force, remote));
      // Sans remote demandé : celui de la branche suivie, qu'on ne nomme pas plutôt que de le deviner.
      if (!out.ok) return failed(out.error);
      const data = { pushed: c.current, remote: remote ?? "upstream", forceWithLease: force };
      return remote ? done(data, { branch: c.current, remote }) : [ok(data), t("agents.did.pushUpstream", { branch: c.current })];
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
    case "stage_lines":
      return stageLines(c);
    case "create_pull":
      return createPull(c);
    case "ci_retry":
    case "ci_play":
    case "ci_dispatch":
    case "ci_cancel": {
      const plan = c.ci ?? (await api.agentCiPlan(root, tool, args));
      if (c.st.cancelled) return failed("cancelled");
      const data = await api.agentCiRun(plan);
      // Listes de CI de l'app relues, comme après un clic.
      useCiDispatch.getState().launched(root, plan.forge);
      return [ok(data), t(`agents.did.${tool}`, ciWords(plan).said)];
    }
    default:
      return failed("unknown_tool");
  }
}

/** Exécute un outil de lecture. */
async function read(tool: string, root: string, args: Args, st: CallState): Promise<ToolResult> {
  if (tool === "profile") {
    const p = activeProfile(root);
    const identity = await api.commitIdentity(root).catch(() => null);
    return ok({
      profile: p ? { name: p.name, userName: p.userName, userEmail: p.userEmail, signing: p.signing || "git config", sshKey: !!p.sshKey, accounts: (p.accounts ?? []).map((a) => a.kind) } : null,
      identity,
    });
  }
  switch (tool) {
    case "pulls":
    case "ci_runs":
    case "ci_jobs":
    case "ci_log":
      return ok(await api.agentForgeRead(root, tool, args));
    case "ci_wait":
      return ciWait(root, args, st);
    case "show_in_gitgr":
      return showInGitgr(root, args);
    default:
      return ok(await api.mcpRead(root, tool, args));
  }
}

/** Attend la fin d'une exécution ou d'un job de CI, et dit ce qui a échoué. */
async function ciWait(root: string, args: Args, st: CallState): Promise<ToolResult> {
  let stopped = st.cancelled;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    void api.agentCiStop(st.id).catch(() => {});
  };
  st.stops.add(stop);
  // Accès coupé (ou agents désactivés) pendant l'attente : plus rien n'est lu ni rendu.
  const allowed = () => !!settings().agentsEnabled && authorized(root);
  const check = () => allowed() || stop();
  const unsubscribe = [useApp.subscribe(check), useAgents.subscribe(check)];
  try {
    const result = stopped ? null : await api.agentCiWait(st.id, root, args, Math.max(0, st.deadline - Date.now()));
    if (!result || stopped) return fail(allowed() ? "cancelled" : settings().agentsEnabled ? "repo_refused" : "disabled");
    return ok(result);
  } finally {
    for (const off of unsubscribe) off();
    st.stops.delete(stop);
  }
}

/** Montre à l'utilisateur un commit (sélectionné dans le graphe) ou les modifications d'un
 *  fichier (diff ouvert), dans l'onglet du dépôt (ouvert au besoin). */
async function showInGitgr(root: string, args: Args): Promise<ToolResult> {
  const commit = str(args, "commit");
  const path = str(args, "path");
  if (!commit && !path) return fail("missing_argument");
  if (path && !safeRelative(path)) return fail("invalid_path");
  const sha = commit ? await resolve(root, commit) : null;
  if (commit && !sha) return fail("unknown_ref");
  let file: StatusFile | null = null;
  let diffArea: DiffArea = "unstaged";
  const staged = args.staged === true;
  if (path) {
    const st = await api.workStatus(root);
    const conflicted = staged ? undefined : st.conflicted.find((f) => f.path === path);
    const found = conflicted ?? (staged ? st.staged : st.unstaged).find((f) => f.path === path);
    if (!found) return fail("no_changes", { hint: `No ${staged ? "staged" : "unstaged"} changes for this file.` });
    file = found;
    diffArea = areaOf(found, conflicted ? "conflicted" : staged ? "staged" : "unstaged");
  }
  const opened = await useApp.getState().openPath(root);
  if (!opened) return fail("not_a_repo");
  if (sha && !(await useGraph.getState().reveal(opened, sha))) return fail("commit_not_shown");
  if (file) await useWork.getState().openDiff(opened, file, diffArea);
  return ok({ shown: { ...(sha ? { commit: sha } : {}), ...(file ? { path, staged } : {}) } });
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
  hidden: {},
  log: null,
  session: [],
  sessionWorktrees: [],
  mains: {},

  async loadLog() {
    const log = await api.agentsLog().catch(() => []);
    set({ log });
  },

  async handle(call) {
    const st: CallState = { id: call.id, deadline: Date.now() + CALL_TIMEOUT_MS, cancelled: cancelledEarly.delete(call.id), stops: new Set() };
    calls.set(call.id, st);
    try {
      return await handleCall(call, st);
    } finally {
      calls.delete(call.id);
    }
  },

  revoke(root) {
    const s = settings();
    // Worktrees autorisés avec ce dépôt, ou à travers son dépôt principal : coupés aussi, sinon
    // l'accès reviendrait au prochain appel.
    const main = mainOf(root);
    const cut = (p: string) => samePath(p, root) || (!!main && samePath(p, main));
    const grants = { always: (s.agentWorktrees ?? []).filter(cut), session: get().sessionWorktrees.filter(cut) };
    const family = grants.always.length + grants.session.length > 0;
    // De quoi revenir en arrière : autorisation (durable ou de session) et niveau du dépôt.
    const before = { always: !!s.agentRepos?.includes(root), level: s.agentRepoLevels?.[root], session: get().session.includes(root) };
    const reached = Object.keys(get().mains).filter((p) => p !== root && authorized(p));
    if (before.always || before.level || grants.always.length) {
      const levels = { ...s.agentRepoLevels };
      delete levels[root];
      useApp.getState().updateSettings({
        agentRepos: (s.agentRepos ?? []).filter((p) => p !== root),
        agentRepoLevels: levels,
        ...(grants.always.length ? { agentWorktrees: (s.agentWorktrees ?? []).filter((p) => !cut(p)) } : {}),
      });
    }
    set((st) => ({ session: st.session.filter((p) => p !== root), sessionWorktrees: st.sessionWorktrees.filter((p) => !cut(p)) }));
    for (const p of [root, ...reached.filter((p) => !authorized(p))]) {
      if (useOps.getState().agentOps[p]) void api.cancelNetwork(p).catch(() => {});
      get().idle(p);
    }
    if (!before.always && !before.session && !before.level && !family) return;
    useApp.getState().notify(t(family ? "agents.cutDoneWorktrees" : "agents.cutDone", { repo: repoLabel(root) }), false, [
      {
        label: t("agents.undo"),
        onClick: () => {
          const now = settings();
          useApp.getState().updateSettings({
            agentRepos: before.always ? [...new Set([...(now.agentRepos ?? []), root])] : now.agentRepos,
            agentRepoLevels: before.level ? { ...now.agentRepoLevels, [root]: before.level } : now.agentRepoLevels,
            ...(grants.always.length ? { agentWorktrees: [...new Set([...(now.agentWorktrees ?? []), ...grants.always])] } : {}),
          });
          if (before.session) set((st) => ({ session: [...new Set([...st.session, root])] }));
          if (grants.session.length) set((st) => ({ sessionWorktrees: [...new Set([...st.sessionWorktrees, ...grants.session])] }));
        },
      },
    ]);
  },

  idle(root) {
    clearTimeout(idleTimers.get(root));
    idleTimers.delete(root);
    set((s) => ({ active: { ...s.active, [root]: undefined } }));
  },

  hide(root) {
    set((s) => ({ hidden: { ...s.hidden, [root]: true } }));
  },
}));

/** Journal des agents (ressource `gitgr://activity`) : seulement les dépôts où les agents sont
 *  autorisés, les 100 dernières entrées. */
function activity(): ToolResult {
  const log = useAgents.getState().log ?? [];
  return ok({ entries: log.filter((e) => e.repo && authorized(e.repo)).slice(-100) });
}

/** Exécute un appel d'agent : agents activés, dépôt autorisé, niveau, confirmation, puis
 *  l'outil ; noté dans le journal. */
async function handleCall(call: McpCall, st: CallState): Promise<ToolResult> {
  const args = call.args ?? {};
  let root: string | null = null;
  const finish = (result: ToolResult): ToolResult => {
    const e = entry(call, root, result);
    void api.appendAgentsLog(e).catch(() => {});
    useAgents.setState((s) => ({ log: s.log ? [...s.log, e].slice(-500) : s.log }));
    return result;
  };
  if (!settings().agentsEnabled) return finish(fail("disabled"));
  if (call.tool === "activity") {
    if (useAgents.getState().log === null) await useAgents.getState().loadLog();
    return activity();
  }
  const kind0 = toolKind(call.tool, args);
  if (!kind0) return finish(fail("unknown_tool"));
  const repo = str(args, "repo");
  if (!repo) return finish(fail("missing_argument"));
  // Avant toute confirmation : un tag ne se pousse jamais en force.
  if (call.tool === "push" && args.tag != null && args.force_with_lease === true) return finish(fail("tag_force"));
  try {
    root = await api.mcpRoot(repo);
  } catch (e) {
    return finish(fail(errorCode(e)));
  }
  if (!(await authorize(call.client, root, st, { tool: call.tool, args }))) return finish(fail(st.cancelled ? "cancelled" : "repo_refused"));
  // Amend d'un commit déjà poussé : destructif.
  let kind = kind0;
  if (call.tool === "commit" && args.amend === true) {
    const pushed = await api.mcpRead(root, "head_pushed", {}).catch(() => ({ pushed: false }));
    if (pushed.pushed) kind = "destructive";
  }
  const verdict = decide(levelOf(root), kind);
  if (verdict === "deny") return finish(fail("not_allowed"));
  const current = (await api.repoRefs(root).catch(() => null))?.headBranch ?? null;
  let ci: AgentCiPlan | null = null;
  if (verdict === "confirm") {
    let action: string;
    try {
      // Gardée telle que confirmée : la branche courante peut changer avant la réponse.
      if (call.tool.startsWith("ci_")) ci = await api.agentCiPlan(root, call.tool, args);
      action = ci ? ciWords(ci).text : await describe(root, call.tool, args, current);
    } catch (e) {
      return finish(asResult(e));
    }
    if (!(await confirm(call.client, root, call.tool, action, st))) return finish(fail(st.cancelled ? "cancelled" : "refused_by_user"));
  }
  if (st.cancelled) return finish(fail("cancelled"));
  if (kind === "read") {
    try {
      return finish(await read(call.tool, root, args, st));
    } catch (e) {
      return finish(asResult(e));
    }
  }
  // Écriture : bandeau du dépôt, pendant l'action et un moment après.
  const r = root;
  useAgents.setState((s) => ({ active: { ...s.active, [r]: { agent: call.client, at: Date.now() } } }));
  clearTimeout(idleTimers.get(r));
  idleTimers.set(r, setTimeout(() => useAgents.getState().idle(r), ACTIVE_MS));
  let result: ToolResult;
  let message: string | null = null;
  try {
    [result, message] = await write(call.tool, { root, args, current, st, ci, op: { agent: call.client, tool: call.tool } });
  } catch (e) {
    result = asResult(e);
  }
  if (message) announce(root, call.client, message, !call.tool.startsWith("ci_"));
  return finish(result);
}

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
  // Une fonction à cet appel : deux écoutes (React en double) ne se retirent pas l’une l’autre.
  const stopCancel = await api.onMcpCancel((id) => cancelCall(id));
  // Prête seulement une fois l'état lu (réglages, dépôts) : un appel arrivé au démarrage
  // (GitGR ouvert par l'agent) attend côté serveur, au lieu d'être refusé (« disabled »).
  await whenReady();
  await api.mcpReady().catch(() => {});
  return () => {
    stop();
    stopCancel();
  };
}

/** Réglages › Agents ouverts pour l'activité : le journal prend le focus (lu une fois). */
let activityFocus = false;
export function consumeActivityFocus(): boolean {
  const was = activityFocus;
  activityFocus = false;
  return was;
}

/** Niveau d'accès général. Passer à « Tout, sans confirmation » retire tous les garde-fous : un
 *  message le dit, avec « Annuler ». */
export function setAgentsLevel(level: AgentLevel) {
  const app = useApp.getState();
  const before = app.settings.agentsLevel ?? "common";
  app.updateSettings({ agentsLevel: level });
  if (level === "all" && before !== "all")
    app.notify(t("agents.levelAllSet"), false, [{ label: t("agents.undo"), onClick: () => useApp.getState().updateSettings({ agentsLevel: before }) }]);
}

/** Ouvre Réglages › Agents sur l'activité des agents (bandeau, palette). */
export function openAgentSettings() {
  activityFocus = true;
  // Fermés puis rouverts : la page relit la section au montage.
  useApp.setState({ settingsSection: "agents", settingsOpen: false });
  requestAnimationFrame(() => useApp.getState().openSettings());
}
