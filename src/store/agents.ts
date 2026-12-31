// Agents (serveur MCP, cf. src-tauri/src/mcp.rs) : chaque appel d'outil
// arrive ici. Le backend dit ce qu'il peut faire (`api.agentCheck`, règles d'agent_rules.rs) :
// refusé, à faire autoriser (premier appel dans un dépôt), à confirmer (action destructive au
// niveau « Actions courantes ») ou prêt. Les questions sont posées ici, puis l'outil exécuté :
// - la lecture par le backend (`mcp_read`), ou les stores pour le profil ;
// - les PR / MR et la CI par le backend (agent_forge.rs) : lui seul choisit le remote, le compte
//   et la branche ;
// - l'écriture par le backend aussi (agent_write.rs), à son tour dans la file d'opérations du
//   dépôt (`useOps.forAgent`) : comme un clic, avec la confirmation d'identité, la relecture du
//   dépôt, la pile d'annulation et la pastille, au nom de l'agent.
// Une action est d'abord vérifiée par le backend (un plan), puis confirmée s'il le faut et lancée.
// L'issue de chaque appel est rendue au backend (`api.mcpReply`), qui répond à l'agent et la note
// au journal (Réglages › Agents › Activité) ; chaque écriture réussie donne un message, regroupé
// par lot.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode, inTauri } from "../lib/api";
import { accessOf, mainIn, samePath } from "../lib/agentAccess";
import { actionText, explicit, fail, ok, safeRelative, str } from "../lib/agents";
import type { AgentCiPlan, AgentGate, AgentLevel, AgentLogEntry, AgentOutcome, AgentRefusal, AgentRules, AgentWrite, AgentWritePlan, AgentWritten, DiffArea, McpCall, StatusFile } from "../lib/types";
import { groupOf } from "../lib/groups";
import type { UndoEntry } from "../lib/undo";
import { useApp, whenReady } from "./app";
import { runTitle, useCiDispatch } from "./ciRuns";
import { useDialogs, type ChoiceRequest } from "./dialogs";
import { useGraph } from "./graph";
import { useOps, type AgentOp, type OpName } from "./ops";
import { openRepoAsking } from "./openRepo";
import { activeProfile, useProfiles } from "./profiles";
import { usePullList } from "./pullList";
import { useAgentReview } from "./range";
import { nextEntry, restoreAgentUndo } from "./undo";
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
  /** Exécute un appel d'agent, y répond et renvoie son issue. */
  handle(call: McpCall): Promise<AgentOutcome>;
  /** Retire l'autorisation du dépôt (de la session et des réglages), arrête la commande réseau
   *  en cours et masque le bandeau. */
  revoke(root: string): void;
  /** Masque le bandeau d'un dépôt (l'agent n'agit plus). */
  idle(root: string): void;
  /** Masque le bandeau d'un dépôt jusqu'à la fermeture de GitGR, même si l'agent continue. */
  hide(root: string): void;
}

const settings = () => useApp.getState().settings;

/** Dépôt principal de `root`, s'il est connu : noté à la demande d'accès, sinon lu dans la liste
 *  des worktrees de son onglet. */
const mainOf = (root: string): string | undefined =>
  useAgents.getState().mains[root] ?? mainIn(useWorktrees.getState().lists[root]?.list ?? []);

/** Dépôts principaux dont les worktrees sont autorisés (pour de bon, ou le temps de la session). */
const worktreeGrants = () => [...(settings().agentWorktrees ?? []), ...useAgents.getState().sessionWorktrees];

/** Règles en vigueur, pour le backend : les réglages, et les autorisations de la session. */
function rules(): AgentRules {
  const s = settings();
  return {
    enabled: !!s.agentsEnabled,
    level: s.agentsLevel,
    repos: [...(s.agentRepos ?? []), ...useAgents.getState().session],
    worktrees: worktreeGrants(),
    repoLevels: s.agentRepoLevels ?? {},
  };
}

/** Accès à un dépôt, pour les écrans (un appel, lui, passe par `api.agentCheck`). */
const access = (root: string) => accessOf(rules(), root, mainOf(root));

/** Niveau d'un dépôt qui n'a pas le sien : celui du dépôt principal pour un worktree autorisé à
 *  travers lui, sinon le général. */
export const inheritedLevel = (root: string) => access(root).inherited;

/** Niveau d'accès dans un dépôt : le sien (menu de l'onglet › Agents), sinon celui dont il hérite. */
export const levelOf = (root: string): AgentLevel => access(root).level;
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
async function confirmIdentity(root: string, st: CallState): Promise<boolean> {
  const found = await useProfiles.getState().mismatch(root);
  return !found || queued(st, false, () => useProfiles.getState().askIdentity(root, found, true));
}

/** Autorisations en cours de demande, par dépôt (plusieurs appels : une seule question), avec
 *  l'appel qui l'a posée (sa fenêtre se ferme s'il est annulé ou expiré). */
const asking = new Map<string, { st: CallState; answer: Promise<boolean> }>();

/** Dépôt où les agents sont autorisés (pour de bon, ou le temps de la session), en son nom ou
 *  comme worktree d'un dépôt dont tous les worktrees le sont. */
export const authorized = (root: string) => {
  const { direct, via } = access(root);
  return direct || !!via;
};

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

/** Dépôt jamais ouvert dans GitGR : il entre dans les dépôts récents, sans onglet. `false` :
 *  l'utilisateur n'accepte pas les commandes de sa configuration, rien ne doit y être lancé. */
async function remember(root: string): Promise<boolean> {
  if (useApp.getState().repos.some((r) => r.path === root)) return true;
  const entry = await openRepoAsking(root).catch(() => undefined);
  if (entry) useApp.setState((s) => ({ repos: [entry, ...s.repos.filter((r) => r.path !== entry.path)] }));
  return entry !== null;
}

/** Retient une autorisation : ces dépôts, et les worktrees de ces dépôts principaux. */
function grant(always: boolean, repos: string[], worktrees: string[]) {
  const add = (list: string[] | undefined, more: string[]) => [...new Set([...(list ?? []), ...more])];
  if (always) {
    const s = settings();
    useApp.getState().updateSettings({ agentRepos: add(s.agentRepos, repos), ...(worktrees.length ? { agentWorktrees: add(s.agentWorktrees, worktrees) } : {}) });
  } else useAgents.setState((s) => ({ session: add(s.session, repos), sessionWorktrees: add(s.sessionWorktrees, worktrees) }));
}

/** Fait autoriser le dépôt d'un appel ; `false` : refusé. L'accès lui-même est revérifié ensuite
 *  par `api.agentCheck`. */
async function authorize(call: McpCall, gate: Extract<AgentGate, { state: "ask" }>, st: CallState): Promise<boolean> {
  const { root, mainRoot } = gate;
  const agent = call.client;
  const main = gate.main ?? undefined;
  useAgents.setState((s) => ({ mains: { ...s.mains, [root]: main } }));
  progress(st, "Waiting for the user to allow this repository in GitGR.");
  const pending = asking.get(root);
  if (pending) {
    const yes = await pending.answer;
    // Fenêtre fermée parce que l'appel qui l'a posée est annulé (ou expiré), pas par
    // l'utilisateur : reposée pour celui-ci.
    if (!yes && gone(pending.st) && !gone(st)) return authorize(call, gate, st);
    return yes;
  }
  const question = queued(st, false, async () => {
    // Autorisé entre-temps par la réponse à une autre demande (tout le groupe, ou les worktrees).
    if (authorized(root)) return true;
    // Ce que l'agent demande et ce que le niveau lui permettra : rien à aller relire ailleurs.
    // Pour la session par défaut ; « Toujours » est un choix, pas le bouton mis en avant.
    const level = levelOf(root);
    const { label, rest } = actionText(call.tool, gate.summary);
    const group = groupOf(useApp.getState().groups, root);
    const others = group?.repos.filter((p) => p !== root) ?? [];
    const pick = await useDialogs.getState().chooseWith({
      title: t("agents.allowRepo", { agent, repo: repoLabel(root) }),
      body: t("agents.allowRepoBody", {
        action: label,
        level: t(`agents.levels.${level}`),
        hint: t(`agents.levelHint.${level}`),
      }),
      code: root,
      // Choisis par l'agent : à part, jamais dans la phrase qui dit ce qui lui est permis.
      output: rest ? explicit(rest) : undefined,
      outputLabel: t("agents.detail"),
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
        ...(mainRoot && !access(mainRoot).direct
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
    if (!(await remember(root))) return false;
    if (mainRoot && repos.includes(mainRoot) && !(await remember(mainRoot))) return false;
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
const CI_STARTS = ["ci_play", "ci_dispatch", "ci_retry"];

/** Ce qu'une confirmation dit de l'action : une phrase, et une liste entière à part (fichiers,
 *  paramètres), un élément par ligne. */
interface Words {
  text: string;
  list?: string;
}

/** Confirmation d'une action destructive : le dépôt dans le titre (la fenêtre s'ouvre devant
 *  n'importe quel onglet), l'action dans le texte, son verbe sur le bouton. */
async function confirm(agent: string, root: string, tool: string, action: Words, st: CallState): Promise<boolean> {
  progress(st, "Waiting for the user to confirm this action in GitGR.");
  const pick = await ask(
    {
      title: t(tool.startsWith("ci_") ? "agents.confirmTitleCi" : "agents.confirmTitle", { agent, repo: repoLabel(root) }),
      body: `${t("agents.confirmAction", { action: action.text })} ${t("agents.confirmBody")}`,
      code: root,
      output: action.list,
      outputLabel: t("agents.detail"),
      icon: "agent",
      cancelLabel: t("agents.refuse"),
      choices: [{ id: "allow", label: t(`agents.verb.${tool}`, { defaultValue: t("agents.allow") }), danger: !CI_STARTS.includes(tool) }],
    },
    st,
  );
  return pick === "allow";
}

/** « Travail des agents à relire » à la place du graphe : un diff ou une PR ouverts le cacheraient. */
export function openAgentReview(path: string) {
  usePullList.getState().close(path);
  useGraph.getState().closeDiff(path);
  useWork.getState().closeDiff(path);
  useAgentReview.getState().show(path);
}

// --- Messages regroupés ---------------------------------------------------------------------

const batches = new Map<string, { agent: string; items: string[]; undo: UndoEntry | null; commits: boolean; timer: ReturnType<typeof setTimeout> }>();

/** Écriture réussie : ajoutée au message du lot en cours (« Claude Code : commit, push »).
 *  `undo` : ce que l'écriture a mis dans la pile d'annulation. Rien (CI, stage, push…) : pas
 *  d'« Annuler », qui viserait une action d'avant. `commits` : de quoi relire. */
function announce(root: string, agent: string, item: string, undo: UndoEntry | null, commits: boolean) {
  if (settings().agentsNotifyOff) return;
  const key = `${root}\n${agent}`;
  const batch = batches.get(key) ?? { agent, items: [], undo: null, commits: false, timer: setTimeout(() => {}, 0) };
  clearTimeout(batch.timer);
  batch.items.push(item);
  batch.undo = undo ?? batch.undo;
  batch.commits ||= commits;
  batch.timer = setTimeout(() => {
    batches.delete(key);
    const actions = [
      ...(batch.commits ? [{ label: t("agents.review"), onClick: () => void useApp.getState().openPath(root).then((opened) => opened && openAgentReview(opened)) }] : []),
      ...(batch.undo && nextEntry(root, "undo") === batch.undo ? [{ label: t("agents.undo"), onClick: () => void useOps.getState().replay(root, "undo") }] : []),
    ];
    useApp.getState().notify(t("agents.notice", { agent, repo: repoLabel(root), actions: batch.items.join(", ") }), false, actions.length ? actions : undefined);
  }, NOTICE_BATCH_MS);
  batches.set(key, batch);
}

// --- Exécution des outils -------------------------------------------------------------------

type Args = Record<string, unknown>;

const short = (sha: string) => sha.slice(0, 7);

/** Description d'une écriture destructive pour la confirmation (« supprimer la branche x… »). */
function describe(a: AgentWrite): Words {
  // Noms et messages du dépôt : jamais laissés jouer sur l'affichage de la question.
  const say = (key: string, opts: Record<string, unknown> = {}) =>
    t(`agents.do.${key}`, Object.fromEntries(Object.entries(opts).map(([k, v]) => [k, typeof v === "string" ? explicit(v, 120) : v])));
  switch (a.do) {
    case "discard": {
      const parts = [
        ...(a.files.length ? [say("discard", { count: a.files.length })] : []),
        ...(a.deleted.length ? [say("discardDeleted", { count: a.deleted.length })] : []),
      ];
      const lines = [...a.files, ...a.deleted.map((f) => `${f} ${t("agents.do.untracked")}`)];
      return { text: parts.join(t("agents.do.and")), list: lines.map((l) => explicit(l)).join("\n") };
    }
    case "deleteBranch":
      if (a.remote) return { text: say("deleteRemote", { branch: a.branch }) };
      return { text: a.unmerged > 0 ? say("deleteUnmerged", { branch: a.branch, count: a.unmerged }) : say("deleteBranch", { branch: a.branch }) };
    case "dropStash":
      return { text: say("dropStash", { stash: a.name, message: a.message, sha: short(a.sha) }) };
    case "rebase":
      return { text: say(a.full.startsWith("refs/remotes/") ? "rebaseRemote" : "rebase", { branch: a.branch, onto: a.name, sha: short(a.sha) }) };
    case "reset":
      return { text: say("resetHard", { branch: a.branch ?? "HEAD", target: a.target, sha: short(a.sha) }) };
    case "push":
      return { text: say("forcePush", { branch: a.branch, to: a.forced?.to ?? "", sha: short(a.forced?.sha ?? "") }) };
    case "commit":
      return { text: say("amendPushed", { subject: a.replaced?.subject ?? "", sha: short(a.replaced?.sha ?? "") }) };
    case "abortOperation":
      return { text: say("abortOperation") };
    default:
      return { text: a.do };
  }
}

/** Ce que l'agent a fait, pour le message d'après (« push vers origin »). */
function did(tool: string, a: AgentWrite, { data, lines }: AgentWritten): string {
  const said = (extra: Record<string, unknown> = {}, key = tool) => t(`agents.did.${key}`, { ...a, ...extra, defaultValue: tool });
  switch (a.do) {
    case "stage":
    case "unstage":
    case "markResolved":
      return said({ count: a.paths.length });
    case "discard":
      return said({ count: a.files.length + a.deleted.length });
    case "stageLines":
      return said({ count: lines ?? a.lines.length }, a.unstage ? "unstage_lines" : "stage_lines");
    case "commit":
      return said({ subject: a.message.split("\n")[0] });
    case "pushTag":
      return said({ remote: data.remote }, "pushTag");
    case "push":
      // Sans remote demandé : celui de la branche suivie, qu'on ne nomme pas plutôt que de le deviner.
      return a.remote ? said() : said({}, "pushUpstream");
    case "merge":
      return said({ branch: a.name });
    case "rebase":
      return said({ onto: a.name });
    case "cherryPick":
      return said({ count: a.commits.length });
    case "reset":
      return said({ branch: a.branch ?? "HEAD" });
    default:
      return said();
  }
}

interface Ctx {
  root: string;
  op: AgentOp;
  args: Args;
  st: CallState;
  /** L'utilisateur a confirmé l'action. */
  confirmed: boolean;
}

/** Revérifié juste avant d'agir : pendant la question ou l'attente dans la file, l'accès a pu être
 *  coupé, le niveau baissé, ou le commit à refaire poussé. Rejette avec le refus. */
async function stillAllowed(c: Ctx) {
  const gate = await api.agentCheck(rules(), c.op.tool, c.args);
  if (gate.state === "refused") throw gate.error;
  if (gate.state === "ask" || gate.root !== c.root) throw "repo_refused";
  if (gate.confirm && !c.confirmed) throw "confirm_again";
}

/** Action préparée par le backend : montrée si elle est à confirmer, puis lancée telle quelle. */
type Prepared = { ci: AgentCiPlan } | { write: AgentWritePlan } | null;

/** Actions que l'interface mène elle-même : la pile d'annulation est la sienne, et une PR /
 *  MR enchaîne un push et la forge. */
const OWN = ["undo", "create_pull"];

async function prepare(tool: string, root: string, args: Args): Promise<Prepared> {
  if (OWN.includes(tool)) return null;
  if (tool.startsWith("ci_")) return { ci: await api.agentCiPlan(root, tool, args) };
  const prefs = {
    autoStash: autoStash(root),
    noVerify: noVerify(root),
    pullStrategy: settings().pullStrategy,
    pushAfterCommit: !!useApp.getState().repoUi[root]?.pushAfterCommit,
    profile: profileOf(root),
  };
  return { write: await api.agentWritePlan(root, tool, args, prefs) };
}

/** Profil du dépôt, tel qu'un commit le dit à l'agent. */
function profileOf(root: string) {
  const p = activeProfile(root);
  return p && { name: p.name, signing: p.signing || "git config" };
}

/** Place d'une écriture dans la file du dépôt : son nom, et son libellé si elle s'annule. */
function queueOf(a: AgentWrite): OpName | [OpName, string] {
  switch (a.do) {
    case "commit":
      return ["work", a.amend ? "amend" : "commit"];
    case "fetch":
      return "fetch";
    case "pull":
      return ["pull", "pull"];
    case "push":
    case "pushTag":
      return "push";
    case "checkout":
      return ["checkout", "checkout"];
    case "createBranch":
      return ["branch", "newBranch"];
    case "createTag":
      return "branch";
    case "deleteBranch":
      return a.remote ? "push" : ["branch", "deleteBranch"];
    case "stash":
    case "dropStash":
      return "stash";
    case "stashPop":
      return "pop";
    case "merge":
    case "rebase":
    case "reset":
    case "cherryPick":
      return ["operation", a.do];
    case "continueOperation":
    case "abortOperation":
      return "operation";
    default:
      return "work";
  }
}

/** Opérations qui passent par le réseau : l'annulation de l'agent les arrête. */
const NETWORK: OpName[] = ["fetch", "pull", "push"];

/** Fait une écriture dans la file du dépôt au nom de l'agent ; pas lancée si l'appel a été
 *  abandonné (annulé, ou répondu `timeout`) pendant qu'elle attendait son tour. Rejette avec le
 *  refus du backend. */
async function run(c: Ctx, action: AgentWrite): Promise<AgentWritten> {
  const { st, root } = c;
  if (st.cancelled) throw "cancelled";
  if (useOps.getState().running[root]) progress(st, "Waiting for another operation in this repository to finish.");
  const op = queueOf(action);
  const network = NETWORK.includes(Array.isArray(op) ? op[0] : op);
  const stop = () => void api.cancelNetwork(root).catch(() => {});
  let refusal: unknown;
  const out = await useOps.getState().forAgent(
    root,
    c.op,
    op,
    async () => {
      if (st.cancelled) throw "cancelled";
      if (Date.now() >= st.deadline) throw "timeout";
      progress(st, `Running ${c.op.tool} in GitGR.`);
      if (network) st.stops.add(stop);
      try {
        await stillAllowed(c);
        return await api.agentWriteRun(root, action);
      } catch (e) {
        // La file ne garde que le code : les précisions du refus sont pour l'agent.
        refusal = e;
        throw e;
      } finally {
        st.stops.delete(stop);
      }
    },
    // Commit annulé : ses modifications restent indexées.
    action.do === "commit",
  );
  if (!out.ok) throw refusal ?? out.error;
  return out.value;
}

/** Issue d'une erreur : refus du backend avec ses précisions (`AgentRefusal`), ou code. */
const asResult = (e: unknown): AgentRefusal => (e && typeof e === "object" && "error" in e ? (e as AgentRefusal) : fail(errorCode(e)));
const codeOf = (e: unknown) => asResult(e).error;

/** Une action sur la CI en mots : la confirmation (avec le dépôt de la forge où elle a lieu) et le
 *  message d'après (`said`). */
function ciWords({ action: a, forge }: AgentCiPlan): Words & { said: Record<string, unknown> } {
  const name = (s: string) => explicit(s, 120);
  const on = (text: string) => t("agents.do.ciOn", { text, repo: name(forge.repo), remote: name(forge.remote) });
  switch (a.do) {
    case "retryRun":
      return { text: on(`#${a.run}`), said: { what: `#${a.run}` } };
    case "retryJob": {
      const said = { what: a.name ? `${name(a.name)} #${a.job}` : `job ${a.job}` };
      return { text: on(t("agents.do.ciRetry", said)), said };
    }
    case "play": {
      const said = { job: name(a.name), run: t("ci.pipeline", { id: a.run }) };
      return { text: on(t("agents.do.ciPlay", said)), said };
    }
    case "cancel": {
      const run = a.name === null ? `#${a.run}` : runTitle(i18n.t, { id: a.run, name: name(a.name), number: a.number });
      const said = { run: a.branch ? `${run} (${name(a.branch)})` : run };
      return { text: on(t("agents.do.ciCancel", said)), said };
    }
    case "dispatch": {
      const what = a.workflow ? t("agents.do.ciWorkflow", { name: name(a.name) }) : t("agents.do.ciPipeline");
      // Le fichier aussi : le nom d'un workflow est un texte libre, deux peuvent avoir le même.
      const exact = a.workflow ? `${what} (.github/workflows/${name(a.workflow)})` : what;
      const branch = name(a.branch);
      return { text: on(t(a.params ? "agents.do.ciDispatchWith" : "agents.do.ciDispatch", { what: exact, branch })), list: a.params || undefined, said: { what, branch } };
    }
  }
}

/** Ouvre une PR / MR pour une branche du dépôt, poussée d'abord si besoin. */
async function createPull(c: Ctx): Promise<[AgentOutcome, string | null]> {
  const { root, args } = c;
  await stillAllowed(c);
  const plan = await api.agentPullPlan(root, args);
  const { push, forge, request } = plan;
  if (push) {
    if (!(await confirmIdentity(root, c.st))) return [fail("refused_by_user"), null];
    await run(c, { do: "push", ...push, current: false, force: false });
  }
  if (c.st.cancelled) return [fail("cancelled"), null];
  await stillAllowed(c);
  progress(c.st, "Creating the pull request.");
  const pull = await api.agentPullCreate(plan);
  void usePullList.getState().ensure(forge, true);
  const ref = forge.kind === "gitlab" ? `MR !${pull.number}` : `PR #${pull.number}`;
  return [ok(pull), pull.existing ? null : t("agents.did.create_pull", { ref, branch: request.sourceBranch, target: request.targetBranch })];
}

/** Annule la dernière action, si elle est d'un agent. */
async function undo(root: string): Promise<[AgentOutcome, string | null]> {
  await restoreAgentUndo(root);
  const entry = nextEntry(root, "undo");
  if (!entry?.agent) return [fail("nothing_to_undo"), null];
  useApp.setState({ error: null });
  // `replay` affiche son erreur dans l'app : l'agent en reçoit le code.
  if (!(await useOps.getState().replay(root, "undo"))) return [fail(useApp.getState().error ?? "undo_failed"), null];
  return [ok({ undone: entry.label }), t("agents.did.undo")];
}

/** Fait une action d'agent ; `[résultat, message]` (message : action réussie). */
async function act(tool: string, c: Ctx, prepared: Prepared): Promise<[AgentOutcome, string | null]> {
  const { root } = c;
  if (!prepared) {
    if (tool !== "undo") return createPull(c);
    await stillAllowed(c);
    return undo(root);
  }
  if ("ci" in prepared) {
    await stillAllowed(c);
    const data = await api.agentCiRun(prepared.ci);
    // Listes de CI de l'app relues, comme après un clic.
    useCiDispatch.getState().launched(root, prepared.ci.forge);
    return [ok(data), t(`agents.did.${tool}`, ciWords(prepared.ci).said)];
  }
  const { action, identity, then } = prepared.write;
  if (identity && !(await confirmIdentity(root, c.st))) return [fail("refused_by_user"), null];
  // Profil relu : le garde-fou a pu le changer.
  const done = await run(c, action.do === "commit" ? { ...action, profile: profileOf(root) } : action);
  if (then) {
    // La première écriture est faite : un push refusé ne la défait pas, l'agent sait pourquoi.
    const pushed = await run(c, then).then(
      () => ({ pushed: true }),
      (e) => ({ pushed: false, pushError: codeOf(e) }),
    );
    Object.assign(done.data, pushed);
  }
  return [ok(done.data), did(tool, action, done)];
}

/** Exécute un outil de lecture. */
async function read(tool: string, root: string, args: Args, st: CallState): Promise<AgentOutcome> {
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
async function ciWait(root: string, args: Args, st: CallState): Promise<AgentOutcome> {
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
async function showInGitgr(root: string, args: Args): Promise<AgentOutcome> {
  const commit = str(args, "commit");
  const path = str(args, "path");
  if (!commit && !path) return fail("missing_argument");
  if (path && !safeRelative(path)) return fail("invalid_path");
  const sha = commit ? await api.mcpRead(root, "resolve", { rev: commit }).then((r) => r.sha as string, () => null) : null;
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
    const done = await handleCall(call, st)
      .catch((e): Handled => ({ root: null, outcome: asResult(e) }))
      .finally(() => calls.delete(call.id));
    const entry = await api.mcpReply(call, done.root, done.outcome).catch(() => null);
    if (call.tool === "commit") useAgentReview.setState((s) => ({ noted: s.noted + 1 }));
    if (entry) set((s) => ({ log: s.log ? [...s.log, entry].slice(-500) : s.log }));
    return done.outcome;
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

/** Issue d'un appel, et son dépôt (`null` : pas trouvé) pour le journal. */
interface Handled {
  root: string | null;
  outcome: AgentOutcome;
}

/** Ce que l'appel peut faire, une fois le dépôt autorisé s'il ne l'était pas. */
async function admitted(call: McpCall, args: Args, st: CallState): Promise<Extract<AgentGate, { state: "refused" | "ready" }>> {
  // Revérifié après chaque réponse ; borné, pour ne jamais tourner sur un « oui » sans effet.
  for (let tries = 0; ; tries++) {
    const gate = await api.agentCheck(rules(), call.tool, args);
    if (gate.state !== "ask") return gate;
    if (tries === 3 || !(await authorize(call, gate, st))) return { state: "refused", root: gate.root, error: st.cancelled ? "cancelled" : "repo_refused" };
  }
}

/** Exécute un appel d'agent : vérifié et autorisé, confirmé s'il le faut, puis l'outil. */
async function handleCall(call: McpCall, st: CallState): Promise<Handled> {
  const args = call.args ?? {};
  if (call.tool === "activity") return { root: null, outcome: await api.agentsActivity(rules()).then(ok, asResult) };
  const gate = await admitted(call, args, st);
  if (gate.state === "refused") return { root: gate.root, outcome: fail(gate.error) };
  return { root: gate.root, outcome: await execute(call, args, gate, st).catch(asResult) };
}

/** Exécute un appel admis, après la confirmation qu'il demande. */
async function execute(call: McpCall, args: Args, gate: Extract<AgentGate, { state: "ready" }>, st: CallState): Promise<AgentOutcome> {
  const { root, via } = gate;
  if (via) {
    // Worktree autorisé à travers son dépôt principal, sans question : les écrans le savent aussi.
    useAgents.setState((s) => ({ mains: { ...s.mains, [root]: via } }));
    if (!(await remember(root))) return fail("repo_refused");
  }
  // Dépôt jamais ouvert ici (worktree créé par l'agent) : son profil, avant toute commande.
  await useProfiles.getState().adopt(root);
  // Faite telle que confirmée : la branche courante peut changer avant la réponse.
  const prepared = gate.read ? null : await prepare(call.tool, root, args);
  if (gate.confirm && prepared) {
    const action = "ci" in prepared ? ciWords(prepared.ci) : describe(prepared.write.action);
    if (!(await confirm(call.client, root, call.tool, action, st))) return fail(st.cancelled ? "cancelled" : "refused_by_user");
  }
  if (st.cancelled) return fail("cancelled");
  if (gate.read) return read(call.tool, root, args, st);
  // Écriture : bandeau du dépôt, pendant l'action et un moment après.
  useAgents.setState((s) => ({ active: { ...s.active, [root]: { agent: call.client, at: Date.now() } } }));
  clearTimeout(idleTimers.get(root));
  idleTimers.set(root, setTimeout(() => useAgents.getState().idle(root), ACTIVE_MS));
  // Pile relue avant l'action : ce qui y est déjà (fait GitGR fermé compris) n'est pas d'elle.
  await restoreAgentUndo(root);
  if (st.cancelled) return fail("cancelled");
  const last = nextEntry(root, "undo");
  const [outcome, message] = await act(call.tool, { root, args, st, op: { agent: call.client, tool: call.tool }, confirmed: gate.confirm }, prepared);
  const top = nextEntry(root, "undo");
  if (message) announce(root, call.client, message, call.tool !== "undo" && top?.agent && top !== last ? top : null, call.tool === "commit");
  return outcome;
}

/** Écoute les appels des agents (au démarrage de l'app) ; renvoie de quoi arrêter. */
export async function listenAgents(): Promise<() => void> {
  const stop = await api.onMcpCall((call) => void useAgents.getState().handle(call));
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
