// Branches et réseau : checkout (avec auto-stash), création / renommage / suppression de
// branches, fetch, pull, push, stash / pop, et opérations en cours (merge, rebase…).
//
// Fetch lit tous les remotes ; push et pull peuvent viser un remote choisi (« Pousser vers… »,
// « Pousser vers tous les remotes », « Tirer depuis… »), chacun avec la clé de son profil.
//
// Les commandes git d'un même dépôt passent une par une (file d'attente par dépôt) ; les
// questions à l'utilisateur (confirmation, nom de branche) sont posées en dehors de la file.
// Après chaque commande, tout le dépôt est relu (résumé, graphe, copie de travail).

import { create } from "zustand";
import i18n from "../i18n";
import { api, type BisectVerdict, errorCode } from "../lib/api";
import { useBisect } from "./bisect";
import { BISECT_RESERVED, bisectAmbiguous, bisectFound, bisectRunBody } from "../lib/bisectWords";
import { nextTagName } from "../lib/releases";
import { useLostView, useConflictView } from "./range";
import { AUTOSTASH_PREFIX, validBranchName, validRemoteName } from "../lib/branchName";
import { errorMessage } from "../lib/errors";
import { fileName, patchName, patchSummary } from "../lib/patchFile";
import { remoteProfile } from "../lib/profiles";
import { repoFree } from "../lib/repoFree";
import { shortcutText } from "../lib/useShortcut";
import { goneBranches, splitRemoteBranch } from "../lib/refs";
import type { FixupTarget, GitRef, OpResult, PatchInfo, RebaseStep, Restacked, ProviderKind, PullStrategy, ResetMode } from "../lib/types";
import { type NoticeAction, useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useGraph, WIP } from "./graph";
import { useProfiles } from "./profiles";
import { useWork } from "./worktree";
import { matches, plan, snapshot, unchanged, type UndoEntry } from "../lib/undo";
import { clearToCommit } from "./precheck";
import { offerRestack } from "./stack";
import { nextEntry, restoreAgentUndo, useUndo } from "./undo";

export type OpName = "checkout" | "branch" | "fetch" | "pull" | "push" | "stash" | "pop" | "operation" | "remote" | "submodules" | "work";

/** Opération lancée par un agent (serveur MCP) : son nom et l'outil appelé. */
export interface AgentOp {
  agent: string;
  tool: string;
}

/** Options d'une opération : agent qui la lance, annulation par `reset --soft` (commit). */
interface ExecOpts {
  agent?: AgentOp;
  soft?: boolean;
}

/** Commandes qui parlent au remote : arrêtables (bouton Annuler, `api.cancelNetwork`). */
export const isNetworkOp = (op: OpName): op is "fetch" | "pull" | "push" | "submodules" => op === "fetch" || op === "pull" || op === "push" || op === "submodules";

export { AUTOSTASH_PREFIX };

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

interface OpsStore {
  /** Commande en cours par dépôt. */
  running: Record<string, OpName | undefined>;
  /** Commande en cours lancée par un agent, par dépôt (pastille « Claude Code : push »). */
  agentOps: Record<string, AgentOp | undefined>;

  checkout(path: string, branch: string): Promise<boolean>;
  /** Cherry-pick des commits donnés (du plus ancien au plus récent) sur la branche courante. */
  cherryPick(path: string, shas: string[]): Promise<boolean>;
  /** Applique un patch (`file` ; sans : demandé) après avoir montré ce qu'il contient. */
  importPatch(path: string, file?: string): Promise<boolean>;
  /** Exporte ces commits (du plus ancien au plus récent) dans un fichier `.patch`. */
  exportPatch(path: string, commits: { sha: string; subject: string }[]): Promise<boolean>;
  /** Annule les commits donnés (du plus récent au plus ancien) par de nouveaux commits. */
  revert(path: string, shas: string[]): Promise<boolean>;
  /** Squash d'une suite contiguë de commits (`ordered` : du plus récent au plus ancien), message demandé. */
  squash(path: string, ordered: { sha: string; subject: string }[]): Promise<boolean>;
  /** Recule la branche (« HEAD » : HEAD détachée) de `tip` à `base`, avant ses `count` derniers commits ; modifications en cours gardées. */
  dropCommits(path: string, branch: string, tip: string, base: string, count: number): Promise<boolean>;
  /** Change le message d'un commit de la branche courante ; confirmation s'il est déjà poussé.
   *  Renvoie son nouveau SHA (`null` : rien de changé). */
  reword(path: string, sha: string, message: string): Promise<string | null>;
  /** Ajoute ce qui est indexé au commit ; `false` : rien n'a changé (la raison est dite). */
  fixup(path: string, sha: string): Promise<boolean>;
  /** Propose le commit d'où viennent les lignes indexées, puis y ajoute l'indexé. */
  findFixup(path: string): Promise<boolean>;
  /** Branche distante (`origin/x`) : passe sur la locale du même nom, créée au besoin (elle suit
   *  alors la distante). Une locale qui existait déjà est ensuite mise à jour depuis la distante,
   *  comme le bouton Pull (même stratégie, auto-stash, arrêt sur les conflits). */
  checkoutRemote(path: string, branch: string): Promise<boolean>;
  checkoutDetached(path: string, sha: string): Promise<boolean>;
  /** Rebase interactif (`base` : commits après elle). `pushed` : des commits déjà poussés
   *  seront réécrits, à confirmer. */
  interactiveRebase(path: string, base: string | null, onto: boolean, steps: RebaseStep[], pushed: boolean): Promise<boolean>;
  /** Bisect : marque `sha` (le commit extrait si `null`) bon, mauvais ou à passer ; extrait le
   *  suivant à tester (auto-stash). Trouvé : le premier mauvais commit est sélectionné. */
  bisect(path: string, verdict: BisectVerdict, sha: string | null, terms?: [string, string]): Promise<boolean>;
  /** Commence un bisect avec des termes choisis (fenêtre), en marquant `sha` ancien ou nouveau. */
  bisectWithTerms(path: string, verdict: "good" | "bad", sha: string): Promise<boolean>;
  /** Arrête le bisect : retour à la branche de départ. */
  bisectReset(path: string): Promise<boolean>;
  /** Bisect automatique : demande une commande de test, la lance sur chaque commit à tester. */
  bisectRun(path: string): Promise<boolean>;
  /** Déplace la branche courante sur `sha`, mode demandé (soft / mixed / hard). */
  resetTo(path: string, sha: string, mode?: ResetMode): Promise<boolean>;
  /** Branche d'une PR / MR : la distante (même dépôt) ou `pr/<n>` / `mr/<n>` (fork). */
  checkoutPull(path: string, remote: string, kind: ProviderKind, number: number, branch: string, fork: boolean): Promise<boolean>;
  /** Demande un nom puis crée la branche sur `start` (HEAD si `null`) ; `startLabel` est affiché. */
  /** `initial` : nom proposé (branche pour une issue…). */
  newBranch(path: string, start: string | null, startLabel: string, initial?: string, checkout?: boolean): Promise<boolean>;
  renameBranch(path: string, branch: string): Promise<boolean>;
  /** Demande un nom (et un message facultatif : tag annoté) puis crée le tag sur `target`
   *  (HEAD si `null`) ; le pousse si la case est cochée. */
  newTag(path: string, target: string | null, targetLabel: string): Promise<boolean>;
  /** Pousse un tag vers `remote` (`origin` ou le premier si absent). */
  pushTag(path: string, name: string, remote?: string): Promise<boolean>;
  /** Supprime un tag, localement et / ou sur un remote (choix dans la confirmation). */
  deleteTag(path: string, name: string): Promise<boolean>;
  deleteBranch(path: string, branch: string): Promise<boolean>;
  /** Supprime les branches locales dont la branche suivie n'existe plus (`[gone]`), choisies
   *  dans une liste (toutes cochées) ; jamais la courante. */
  deleteGoneBranches(path: string): Promise<boolean>;
  deleteRemoteBranch(path: string, branch: string): Promise<boolean>;
  /** Supprime une branche locale et sa branche distante (`remoteBranch` : `origin/x`), une seule confirmation. */
  deleteBoth(path: string, branch: string, remoteBranch: string): Promise<boolean>;
  /** Avance rapide d'une branche qui n'est pas la courante depuis sa branche suivie (sans checkout). */
  fastForward(path: string, branch: string): Promise<boolean>;
  /** Pousse une branche locale qui n'est pas forcément la courante. */
  pushBranch(path: string, branch: string, force?: boolean): Promise<boolean>;
  /** Branche suivie par `branch` (`origin/x`, ou `null` : plus aucune). */
  setUpstream(path: string, branch: string, upstream: string | null): Promise<boolean>;
  /** Demande la branche distante à suivre (saisie), puis la règle. */
  chooseUpstream(path: string, branch: string): Promise<boolean>;
  /** Fusionne une branche (locale ou distante) dans la branche courante. */
  mergeInto(path: string, ref: GitRef): Promise<boolean>;
  /** Rebase la branche courante sur une branche (locale ou distante). */
  rebaseOnto(path: string, ref: GitRef): Promise<boolean>;
  /** Pousse ces branches dans l'ordre (`expected` : push forcé, si la distante a encore ce
   *  commit) ; celles en échec, ou `null` si tout s'est arrêté (dit, avec `retry` pour réessayer). */
  pushStack(path: string, branches: { name: string; expected: string | null }[], retry: () => unknown): Promise<{ name: string; error: string }[] | null>;
  /** Rejoue sur `onto` (`label` : son nom court) les branches au-dessus de `branch`, sans ses commits ;
   *  `push` : proposé ensuite, pour l'une des branches rejouées. Celles restées où elles étaient (la
   *  courante, arrêtée sur un conflit, n'en est pas), ou `null` si rien n'a été fait. */
  unstack(path: string, branch: string, onto: string, label: string, push: (moved: string) => void): Promise<string[] | null>;
  /** Rejoue `branches` sur la branche courante, réécrite de `old` à `next` (cf. store/stack.ts). */
  restack(path: string, branch: string, old: string, next: string, branches: string[]): Promise<boolean>;
  /** Déplace une branche qui n'est pas la courante sur un commit (confirmation). */
  moveBranch(path: string, branch: string, sha: string): Promise<boolean>;
  /** Cherry-pick de commits (du plus ancien au plus récent) sur une branche : checkout de
   *  celle-ci d'abord si ce n'est pas la courante (auto-stash). */
  cherryPickOnto(path: string, branch: string, shas: string[]): Promise<boolean>;
  /** Annule la dernière opération notée (Ctrl+Z) ou rétablit la dernière annulée (Ctrl+Y). */
  replay(path: string, dir: "undo" | "redo"): Promise<boolean>;
  /** `silent` (fetch automatique) : ni erreur ni message, et rien si une commande tourne déjà. */
  fetch(path: string, silent?: boolean): Promise<boolean>;
  /** Récupère l'historique qui manque à un clone léger. */
  unshallow(path: string): Promise<boolean>;
  /** Récupère un seul remote. */
  fetchRemote(path: string, remote: string): Promise<boolean>;
  /** Lance `fn` comme une opération du dépôt (indicateur « en cours », relecture après), sans
   *  message : le résultat est rendu à l'appelant (actions de groupe). `[nom, libellé]` : notée
   *  pour l'annuler, comme les autres opérations (`soft` : un commit). */
  quiet<T>(path: string, op: OpName | [OpName, string], fn: () => Promise<T>, soft?: boolean): Promise<Outcome<T>>;
  /** Comme `quiet`, pour un agent : sa pastille, et l'opération notée à son nom pour
   *  l'annuler (`[nom, libellé]`, `soft` : un commit). */
  forAgent<T>(path: string, agent: AgentOp, op: OpName | [OpName, string], fn: () => Promise<T>, soft?: boolean): Promise<Outcome<T>>;
  /** `strategy` absente : celle des réglages. */
  pull(path: string, strategy?: PullStrategy): Promise<boolean>;
  /** Tire la branche courante depuis un autre remote (« Tirer depuis… ») : la branche du même
   *  nom, ou `branch`. La branche suivie ne change pas. */
  pullFrom(path: string, remote: string, branch?: string, strategy?: PullStrategy): Promise<boolean>;
  /** `remote` : destination choisie (« Pousser vers… ») ; absente : celle de la branche suivie. */
  push(path: string, force?: boolean, remote?: string): Promise<boolean>;
  /** Pousse la branche courante vers chaque remote, chacun avec la clé de son profil. */
  pushAll(path: string): Promise<boolean>;
  /** Demande un nom et une URL, ajoute le remote, puis le récupère si la case est cochée. */
  addRemote(path: string): Promise<boolean>;
  /** Dépôt distant tout juste créé (fenêtre « Publier ») : ajoute le remote `remote`, lui donne
   *  le profil `profile` (celui du compte) si le choix automatique en désigne un autre, puis, si
   *  `push`, pousse la branche courante en configurant son suivi. */
  publish(path: string, remote: string, url: string, profile: string | null, push: boolean): Promise<boolean>;
  renameRemote(path: string, remote: string): Promise<boolean>;
  editRemoteUrl(path: string, remote: string): Promise<boolean>;
  /** Après confirmation : ses branches distantes disparaissent, rien n'est touché sur le serveur. */
  removeRemote(path: string, remote: string): Promise<boolean>;
  stash(path: string): Promise<boolean>;
  pop(path: string): Promise<boolean>;
  /** Réapplique un stash de la pile ; `drop` : le retire aussi (pop). */
  applyStash(path: string, sha: string, drop: boolean): Promise<boolean>;
  /** Supprime un stash, après confirmation. */
  dropStash(path: string, sha: string, label: string): Promise<boolean>;
  /** Remet un fichier dans sa version du stash ; demande d'abord s'il a des modifications. */
  restoreFromStash(path: string, sha: string, file: string, untracked: boolean): Promise<boolean>;
  /** Renomme un stash (nouveau message demandé). */
  renameStash(path: string, sha: string, label: string): Promise<boolean>;
  /** Nouvelle branche depuis un stash (`git stash branch`), nom demandé. */
  /** `lost` : stash retiré de la pile, remis d'abord dedans (il y reste si la branche échoue). */
  stashBranch(path: string, sha: string, label: string, lost?: boolean): Promise<boolean>;
  /** Remet dans la pile un stash qui en a été retiré. */
  recoverStash(path: string, sha: string, label: string): Promise<boolean>;
  abortOperation(path: string): Promise<boolean>;
  continueOperation(path: string): Promise<boolean>;
}

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** File d'attente par dépôt. */
const queues: Record<string, Promise<unknown>> = {};

const settings = () => useApp.getState().settings;
/** Auto-stash du dépôt : son propre choix (menu de l'onglet), sinon celui des réglages. */
const autoStash = (path: string) => useApp.getState().repoUi[path]?.autoStash ?? settings().autoStash ?? true;
/** « Ignorer les hooks » de la zone de commit : vaut aussi pour les commits de merge. */
const noVerify = (path: string) => !!useApp.getState().repoUi[path]?.skipHooks;
const currentBranch = (path: string) =>
  useGraph.getState().graphs[path]?.refs?.headBranch ?? useApp.getState().summaries[path]?.data?.branch ?? null;

/** Remote par défaut pour un tag : `origin` s'il existe, sinon le premier (comme côté Rust). */
export function defaultRemote(remotes: string[]): string | null {
  return remotes.includes("origin") ? "origin" : (remotes[0] ?? null);
}

/** Nom de tag refusé par git (`check-ref-format`, règles courantes), message traduit. */
function tagNameError(v: string): string | null {
  return !v || v.startsWith("-") || /[\s~^:?*[\\]|\.\.|@\{|\/\/|^\/|\/$|\.$|\.lock$/.test(v) ? t("tag.invalid") : null;
}

/** Message d'information (auto-stash gardé, conflits…), affiché par l'app. */
function notify(text: string, sticky = false) {
  useApp.getState().notify(text, sticky);
}

/** Avant de réappliquer un stash (le dernier si `sha` est `null`) : s'il entrerait en conflit
 *  avec l'état actuel, le dire et demander. Vrai pour continuer (aussi quand la vérification
 *  échoue : la réapplication dira elle-même ce qui coince). */
async function stashRiskOk(path: string, sha: string | null): Promise<boolean> {
  const files = await api.stashConflicts(path, sha).catch(() => [] as string[]);
  if (!files.length) return true;
  const shown = files.slice(0, 5).join(", ") + (files.length > 5 ? ` (+${files.length - 5})` : "");
  const ok = await useDialogs.getState().choose({
    repo: path,
    title: t("stashes.conflictTitle"),
    body: t("stashes.conflictBody", { count: files.length, files: shown }),
    choices: [{ id: "apply", label: t("stashes.conflictApply") }],
  });
  return ok === "apply";
}

/** Message d'une opération faite sans confirmation parce qu'elle s'annule : avec « Annuler ». */
function undoable(path: string, text: string) {
  useApp.getState().notify(text, false, [{ label: t("undo.undoKeys", { keys: shortcutText("undo") }), onClick: () => void useOps.getState().replay(path, "undo") }]);
}

/** Conséquences d'une commande passée par l'auto-stash : stash gardé, conflits (vide : rien). */
function reportText(r: OpResult, label: string): string {
  // Arrêté sur des conflits avec un auto-stash : les deux messages, sinon les modifications
  // mises de côté passeraient inaperçues.
  // Tant qu'elle est arrêtée, le stash n'a pas été réappliqué : surtout ne pas dire de le supprimer.
  const parts = [
    r.conflicts && t("notice.conflicts"),
    r.stopped && t("notice.rebaseStopped"),
    r.stashKept && t(r.stopped || r.conflicts ? "notice.stashWaiting" : "notice.stashKept", { label: AUTOSTASH_PREFIX + label }),
  ].filter(Boolean);
  return parts.join(" ");
}

function report(r: OpResult, label: string) {
  const text = reportText(r, label);
  if (text) notify(text, true);
}

/** Après un changement de HEAD sans modifications en cours : le nouveau commit courant est sélectionné. */
async function selectHead(path: string) {
  const g = useGraph.getState();
  const head = g.graphs[path]?.refs?.head;
  const changes = useWork.getState().repos[path]?.status;
  const dirty = !!changes && changes.staged.length + changes.unstaged.length + changes.conflicted.length > 0;
  if (head && !dirty) await g.reveal(path, head);
}

const nameError = (name: string) => (validBranchName(name) ? null : t("branch.invalid"));
const remoteNameError = (name: string) => (validRemoteName(name) ? null : t("remotes.invalidName"));
const remotesOf = (path: string) => useGraph.getState().graphs[path]?.refs?.remotes ?? [];

/** La branche courante suit-elle une branche de ce remote ? */
function tracksOn(path: string, remote: string): boolean {
  const refs = useGraph.getState().graphs[path]?.refs;
  const local = refs?.refs.find((r) => r.kind === "local" && r.short === refs.headBranch);
  return !!local?.upstream?.startsWith(`${remote}/`);
}

/** Préférences de la section d'un remote (repliée, masquée, dossiers repliés) : renommées avec
 *  lui (`next`), ou retirées s'il est supprimé (`null`). */
function moveRemoteUi(path: string, old: string, next: string | null) {
  const app = useApp.getState();
  const ui = app.repoUi[path];
  if (!ui) return;
  const prefix = `remote:${old}`;
  const mine = (key: string) => key === prefix || key.startsWith(`${prefix}/`);
  const move = (keys: string[]) => keys.flatMap((k) => (!mine(k) ? [k] : next === null ? [] : [`remote:${next}${k.slice(prefix.length)}`]));
  if (ui.collapsed.some(mine) || ui.hidden.some(mine)) app.setRepoUi(path, { ...ui, collapsed: move(ui.collapsed), hidden: move(ui.hidden) });
}

/** Libellé d'une opération à annuler : « commit », ou « commit de Claude Code » pour un agent. */
export function undoLabel(entry: UndoEntry): string {
  const label = t(`undo.label.${entry.label}`);
  return entry.agent ? t("undo.byAgent", { label, agent: entry.agent }) : label;
}

/** Dernière commande de bisect automatique, par dépôt (le temps de la session). */
const lastBisectCommand = new Map<string, string>();

export const useOps = create<OpsStore>((set, get) => {
  /** Lance `fn` à son tour dans la file du dépôt, puis relit le dépôt. `[nom, libellé]` :
   *  opération notée pour l'annuler (libellé `undo.label.*`) si elle a déplacé des branches
   *  locales ou HEAD ; un nom seul : jamais notée. */
  const exec = <T>(path: string, op: OpName | [OpName, string], fn: () => Promise<T>, opts: ExecOpts = {}): Promise<Outcome<T>> => {
    const [name, label] = Array.isArray(op) ? op : [op, null];
    const run = async (): Promise<Outcome<T>> => {
      set((s) => ({ running: { ...s.running, [path]: name }, agentOps: { ...s.agentOps, [path]: opts.agent } }));
      await repoFree(path);
      await restoreAgentUndo(path);
      // État avant, relu à l'instant (pas celui de l'interface, qui peut dater).
      const before = label ? await api.repoRefs(path).then(snapshot, () => null) : null;
      const opBefore = useWork.getState().repos[path]?.status?.operation ?? null;
      let out: Outcome<T>;
      try {
        out = { ok: true, value: await fn() };
      } catch (e) {
        out = { ok: false, error: errorCode(e) };
      }
      try {
        await useApp.getState().refreshRepo(path);
        const refs = useGraph.getState().graphs[path]?.refs;
        // Arrêtée sur des conflits (rebase en cours…) : rien de stable à annuler.
        const status = useWork.getState().repos[path]?.status;
        const pending = !!status?.operation;
        // Vient de s'arrêter sur des conflits (merge, rebase, cherry-pick…) : la résolution du
        // premier fichier s'ouvre d'office.
        if (!opBefore && pending && status?.conflicted.length && !useConflictView.getState().open[path]) {
          useGraph.getState().closeDiff(path);
          useWork.getState().closeDiff(path);
          useConflictView.getState().show(path, status.conflicted[0].path);
        }
        // Terminée ou annulée : plus de conflit à montrer, le graphe revient.
        if (opBefore && status && !pending) useConflictView.getState().close(path);
        if (label && before && refs && !pending) {
          const after = snapshot(refs);
          if (!unchanged(before, after)) {
            useUndo.getState().record(path, { label, before, after, soft: !!opts.soft, agent: opts.agent?.agent });
            // Sans attendre : la question, puis son opération, passent après celle-ci.
            if (out.ok && !opts.agent) void offerRestack(path, label, before, after);
          }
        }
      } finally {
        set((s) => ({ running: { ...s.running, [path]: undefined }, agentOps: { ...s.agentOps, [path]: undefined } }));
      }
      return out;
    };
    const next = (queues[path] ?? Promise.resolve()).then(run, run);
    queues[path] = next.catch(() => {});
    return next;
  };

  /** Erreur affichée en bas ; `actions` : ce qu'on peut faire tout de suite (Réessayer…). */
  const fail = (error: string, actions?: NoticeAction[]) => {
    // Arrêtée par l'utilisateur (bouton Annuler) : pas une erreur à lui montrer.
    if (error === "cancelled") {
      useApp.getState().notify(t("repo.netCancelled"));
      return false;
    }
    useApp.setState({ error, errorActions: actions?.length ? { for: error, actions } : null });
    return false;
  };

  /** Actions d'une erreur réseau : refaire l'opération, et pour un refus d'authentification,
   *  ouvrir les profils (comptes, clés). */
  const netActions = (error: string, retry: () => unknown): NoticeAction[] => [
    { label: t("errors.retry"), onClick: () => void retry() },
    ...(error === "auth_failed" || error === "wrong_passphrase" || error === "push_workflow_scope" ? [{ label: t("errors.openProfiles"), onClick: () => useProfiles.getState().openPage() }] : []),
  ];
  const isNet = (error: string) => ["auth_failed", "network_unreachable", "host_key_unknown", "wrong_passphrase", "push_workflow_scope"].includes(error);

  /** Dit quelles branches de la pile ont été rejouées sur `onto`, et celles qu'un conflit a
   *  laissées où elles étaient (texte `conflict`). `said` : à dire dans le même message, qui
   *  remplacerait sinon le précédent. */
  const restacked = (all: Restacked[], onto: string, conflict: string, vars: Record<string, string> = {}, said = "", actions?: (done: string[]) => NoticeAction[]): boolean => {
    const done = all.filter((r) => !r.conflict).map((r) => r.branch);
    const stuck = all.filter((r) => r.conflict);
    const text = done.length ? t("stack.done", { count: done.length, branches: done.join(", "), branch: onto }) : "";
    if (said || text) useApp.getState().notify([said, text].filter(Boolean).join(" "), !!said, done.length ? actions?.(done) : undefined);
    if (stuck.length === 0) return true;
    const c = stuck[0].conflict!;
    return fail(
      t(conflict, {
        ...vars,
        count: stuck.length,
        branches: stuck.map((r) => r.branch).join(", "),
        sha: c.sha.slice(0, 7),
        subject: c.subject,
        files: c.files.slice(0, 5).join(", ") + (c.files.length > 5 ? "…" : ""),
      }),
    );
  };

  /** Checkout générique : auto-stash, compte rendu, sélection du nouveau HEAD. Renvoie le
   *  résultat de la commande (`null` : échec, erreur affichée). */
  const switchWith = async (path: string, call: (stash: boolean) => Promise<OpResult>, branch?: string) => {
    const label = currentBranch(path) ?? "HEAD";
    const out = await exec(path, ["checkout", "checkout"], () => call(autoStash(path)));
    if (!out.ok) {
      // Branche déjà extraite dans un autre worktree : git refuse ; on propose de l'ouvrir.
      if (out.error === "branch_in_worktree" && branch) {
        const w = (await api.listWorktrees(path).catch(() => [])).find((x) => x.branch === branch && !x.current);
        if (w) return fail(out.error, [{ label: t("worktrees.openTab"), onClick: () => void useApp.getState().openPath(w.path) }]) && null;
      }
      return fail(out.error) && null;
    }
    report(out.value, label);
    await selectHead(path);
    return out.value;
  };
  const switchTo = async (path: string, call: (stash: boolean) => Promise<OpResult>, branch?: string) => !!(await switchWith(path, call, branch));

  return {
    running: {},
    agentOps: {},

    checkout: (path, branch) => switchTo(path, (stash) => api.checkout(path, branch, stash), branch),

    async checkoutRemote(path, branch) {
      const before = useGraph.getState().graphs[path]?.refs;
      const split = splitRemoteBranch((before?.remotes ?? []).map((r) => r.name), branch);
      const existed = !!split && !!before?.refs.some((r) => r.kind === "local" && r.short === split.local);
      let local = "";
      const r = await switchWith(path, async (stash) => {
        const [res, l] = await api.checkoutRemote(path, branch, stash);
        local = l;
        return res;
      });
      if (!r) return false;
      // Locale créée à l'instant : déjà à jour. Conflits ou stash gardé : à régler d'abord.
      if (!existed || !split || r.conflicts || r.stashKept || currentBranch(path) !== local) return true;
      const upstream = useGraph.getState().graphs[path]?.refs?.refs.find((x) => x.kind === "local" && x.short === local)?.upstream;
      // Elle suit cette distante : le Pull habituel ; sinon, tirée depuis celle-ci sans changer son suivi.
      return upstream === branch ? get().pull(path) : get().pullFrom(path, split.remote, local);
    },

    checkoutDetached: (path, sha) => switchTo(path, (stash) => api.checkoutDetached(path, sha, stash)),

    async bisect(path, verdict, sha, terms) {
      const out = await exec(path, "checkout", () => api.bisectMark(path, verdict, sha, autoStash(path), terms ?? null));
      if (!out.ok) {
        void useBisect.getState().load(path);
        return fail(out.error);
      }
      const [res, state] = out.value;
      useBisect.getState().set(path, state);
      report(res, "bisect");
      if (state.firstBad) {
        notify(bisectFound(i18n.t, state.terms, state.firstBad), true);
        await useGraph.getState().reveal(path, state.firstBad);
      } else if (state.possible.length) notify(bisectAmbiguous(i18n.t, state.terms, state.possible), true);
      else await selectHead(path);
      return true;
    },

    async bisectWithTerms(path, verdict, sha) {
      const check = (reserved: string[]) => (v: string) => {
        const x = v.trim();
        if (!x || /\s/.test(x) || x.startsWith("-")) return t("bisect.terms.invalid");
        if (reserved.includes(x)) return t("bisect.terms.reserved", { term: x });
        // Les termes deviennent des libellés de boutons et de marques : courts.
        if (x.length > 24) return t("bisect.terms.tooLong", { max: 24 });
        return null;
      };
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("bisect.terms.title"),
        subtitle: t(verdict === "good" ? "bisect.terms.bodyOld" : "bisect.terms.bodyNew", { sha: sha.slice(0, 7) }),
        label: t("bisect.terms.old"),
        initial: t("bisect.terms.oldDefault"),
        mono: true,
        submit: t("bisect.terms.submit"),
        validate: check([...BISECT_RESERVED, "bad", "new"]),
        second: { label: t("bisect.terms.new"), initial: t("bisect.terms.newDefault"), validate: (v, first) => check([...BISECT_RESERVED, "good", "old"])(v) ?? (v.trim() === first.trim() ? t("errors.bisect_same_terms") : null) },
      });
      if (!answer) return false;
      const terms: [string, string] = [answer.value.trim(), (answer.second ?? "").trim()];
      if (terms[0] === terms[1]) return fail("bisect_same_terms");
      return get().bisect(path, verdict, sha, terms);
    },

    async bisectRun(path) {
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("bisect.runTitle"),
        subtitle: bisectRunBody(i18n.t, useBisect.getState().states[path]?.terms ?? null),
        label: t("bisect.runCommand"),
        mono: true,
        initial: lastBisectCommand.get(path) ?? "",
        submit: t("bisect.runSubmit"),
        validate: (v) => (v.trim() ? null : t("bisect.runEmpty")),
      });
      if (!answer) return false;
      const command = answer.value.trim();
      lastBisectCommand.set(path, command);
      const bisect = useBisect.getState();
      bisect.startRun(path, command);
      const unlisten = await api.onBisectOutput((p) => p.path === path && useBisect.getState().addLines(path, p.lines));
      const out = await exec(path, "checkout", () => api.bisectRun(path, command, autoStash(path))).finally(() => {
        unlisten();
        useBisect.getState().endRun(path);
      });
      void useBisect.getState().load(path);
      if (!out.ok && out.error === "cancelled") {
        notify(t("bisect.runCancelled"));
        return false;
      }
      if (!out.ok) {
        const failed = /^bisect_run_failed:([\s\S]*)$/.exec(out.error);
        if (!failed) return fail(out.error);
        await useDialogs.getState().choose({
          repo: path,
          title: t("bisect.runFailedTitle"),
          body: t("bisect.runFailedBody", { command }),
          output: failed[1],
          choices: [{ id: "ok", label: t("bisect.runClose") }],
        });
        return false;
      }
      const [res, state] = out.value;
      useBisect.getState().set(path, state);
      report(res, "bisect");
      if (state.firstBad) {
        notify(bisectFound(i18n.t, state.terms, state.firstBad), true);
        await useGraph.getState().reveal(path, state.firstBad);
      } else if (state.possible.length) notify(bisectAmbiguous(i18n.t, state.terms, state.possible), true);
      return true;
    },

    async bisectReset(path) {
      const out = await exec(path, "checkout", () => api.bisectReset(path, autoStash(path)));
      void useBisect.getState().load(path);
      if (!out.ok) return fail(out.error);
      report(out.value, "bisect");
      await selectHead(path);
      return true;
    },

    checkoutPull: (path, remote, kind, number, branch, fork) =>
      switchTo(path, async (stash) => (await api.checkoutPull(path, remote, kind, number, branch, fork, stash))[0]),

    async resetTo(path, sha, chosen) {
      const branch = currentBranch(path) ?? "HEAD";
      const title = t("reset.title", { branch, sha: sha.slice(0, 7) });
      // Un seul chemin, d'où qu'on vienne : le mode se choisit dans la fenêtre, expliqué
      // (mixed proposé) ; le bouton dit ce qui va se passer, rouge pour hard.
      const mode = await useDialogs.getState().choose({
        repo: path,
        title,
        body: t("reset.intro", { branch, sha: sha.slice(0, 7) }),
        choices: [],
        radio: {
          label: t("reset.mode"),
          initial: chosen ?? "mixed",
          options: (["soft", "mixed", "hard"] as const).map((m) => ({
            id: m,
            label: t(`reset.${m}`),
            hint: t(`reset.${m}Hint`),
            submit: t(`reset.${m}Submit`),
            danger: m === "hard",
          })),
        },
      });
      if (mode !== "soft" && mode !== "mixed" && mode !== "hard") return false;
      const out = await exec(path, ["operation", "reset"], () => api.resetTo(path, sha, mode));
      if (!out.ok) return fail(out.error);
      notify(t("reset.done", { branch, sha: sha.slice(0, 7) }));
      return true;
    },

    async newBranch(path, start, startLabel, initial = "", checkout = true) {
      const existing = new Set(
        (useGraph.getState().graphs[path]?.refs?.refs ?? []).filter((r) => r.kind === "local").map((r) => r.short),
      );
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("branch.newTitle"),
        subtitle: t("branch.newFrom", { start: startLabel }),
        label: t("branch.name"),
        mono: true,
        initial,
        submit: t("branch.create"),
        checkbox: { label: t("branch.checkout"), checked: checkout },
        validate: (v) => nameError(v) ?? (existing.has(v) ? t("branch.exists") : null),
      });
      if (!answer) return false;
      const label = currentBranch(path) ?? "HEAD";
      const out = await exec(path, ["branch", "newBranch"], () => api.createBranch(path, answer.value, start, answer.checked, autoStash(path)));
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (answer.checked) await selectHead(path);
      return true;
    },

    async newTag(path, target, targetLabel) {
      const refs = useGraph.getState().graphs[path]?.refs;
      const existing = new Set((refs?.refs ?? []).filter((r) => r.kind === "tag").map((r) => r.short));
      const remote = defaultRemote(refs?.remotes.map((r) => r.name) ?? []);
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("tag.newTitle"),
        subtitle: t("tag.newOn", { target: targetLabel }),
        label: t("tag.name"),
        mono: true,
        // Version suivante (patch) du tag le plus récent en numéro, s'il y en a un ; minor et
        // major d'un clic.
        initial: nextTagName([...existing]) ?? "",
        suggestions: {
          label: t("tag.nextVersion"),
          items: (["patch", "minor", "major"] as const).flatMap((level) => {
            const value = nextTagName([...existing], level);
            return value ? [{ label: t(`tag.level.${level}`), value }] : [];
          }),
        },
        submit: t("tag.create"),
        second: { label: t("tag.message"), initial: "", placeholder: t("tag.messageHint"), optional: true },
        ...(remote ? { checkbox: { label: t("tag.pushTo", { remote }), checked: false } } : {}),
        validate: (v) => tagNameError(v) ?? (existing.has(v) ? t("tag.exists") : null),
      });
      if (!answer) return false;
      const out = await exec(path, "branch", () => api.createTag(path, answer.value, target, answer.second || null));
      if (!out.ok) return fail(out.error);
      if (remote && answer.checked) return get().pushTag(path, answer.value, remote);
      notify(t("tag.created", { tag: answer.value }));
      return true;
    },

    async pushTag(path, name, remote) {
      const out = await exec(path, "push", () => api.pushTag(path, name, remote ?? null));
      if (!out.ok) return fail(out.error);
      notify(t("tag.pushed", { tag: name, remote: out.value }));
      return true;
    },

    async deleteTag(path, name) {
      const remotes = useGraph.getState().graphs[path]?.refs?.remotes.map((r) => r.name) ?? [];
      const remote = defaultRemote(remotes);
      const choice = await useDialogs.getState().choose({
        repo: path,
        title: t("tag.deleteTitle", { tag: name }),
        body: remote ? t("tag.deleteBodyRemote", { remote }) : t("tag.deleteBody"),
        choices: [
          ...(remote ? [{ id: "remote", label: t("tag.deleteRemote", { remote }), danger: true }] : []),
          ...(remote ? [{ id: "both", label: t("tag.deleteBoth", { remote }), danger: true }] : []),
          { id: "local", label: t("tag.deleteLocal"), danger: true },
        ],
      });
      if (!choice) return false;
      if (choice !== "local") {
        const out = await exec(path, "push", () => api.deleteRemoteTag(path, name, remote));
        if (!out.ok) return fail(out.error);
        if (choice === "remote") {
          notify(t("tag.deletedRemote", { tag: name, remote: out.value }));
          return true;
        }
      }
      const out = await exec(path, "branch", () => api.deleteTag(path, name));
      return out.ok || fail(out.error);
    },

    async renameBranch(path, branch) {
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("branch.renameTitle", { branch }),
        label: t("branch.name"),
        mono: true,
        initial: branch,
        submit: t("branch.rename"),
        validate: nameError,
      });
      if (!answer || answer.value === branch) return false;
      const out = await exec(path, ["branch", "rename"], () => api.renameBranch(path, branch, answer.value));
      return out.ok || fail(out.error);
    },

    // Branche locale : pas de confirmation, la suppression s'annule (message « Annuler »,
    // Ctrl+Z). Une branche non fusionnée le dit quand même avant de la supprimer.
    async deleteBranch(path, branch) {
      const dialogs = useDialogs.getState();
      let out = await exec(path, ["branch", "deleteBranch"], () => api.deleteBranch(path, branch, false));
      if (!out.ok && out.error === "branch_not_merged") {
        const force = await dialogs.choose({
          repo: path,
          title: t("branch.notMergedTitle", { branch }),
          body: t("branch.notMergedBody"),
          choices: [{ id: "force", label: t("branch.forceDelete"), danger: true }],
        });
        if (!force) return false;
        out = await exec(path, ["branch", "deleteBranch"], () => api.deleteBranch(path, branch, true));
      }
      if (!out.ok) return fail(out.error);
      undoable(path, t("branch.deleted", { branch }));
      return true;
    },

    async deleteGoneBranches(path) {
      const refs = useGraph.getState().graphs[path]?.refs;
      const gone = goneBranches(refs ?? null);
      if (gone.length === 0) {
        notify(t("branch.goneNone"));
        return false;
      }
      const dialogs = useDialogs.getState();
      const answer = await dialogs.input({
        repo: path,
        title: t("branch.goneTitle"),
        subtitle: t("branch.goneBody"),
        label: "",
        initial: "",
        noField: true,
        danger: true,
        submit: t("branch.goneSubmit"),
        picks: {
          label: t("branch.gonePick"),
          items: gone.map((r) => ({ id: r.short, label: r.short, hint: r.upstream ?? undefined })),
          checked: gone.map((r) => r.short),
        },
      });
      const chosen = answer?.picked ?? [];
      if (chosen.length === 0) return false;
      // Une seule opération, donc une seule entrée d'annulation (Ctrl+Z rend toutes les
      // branches) : les fusionnées d'abord, puis, sur confirmation demandée pendant
      // l'opération, celles dont les commits ne sont dans aucune autre branche.
      const out = await exec(path, ["branch", "deleteBranch"], async () => {
        const notMerged: string[] = [];
        const failed: string[] = [];
        for (const b of chosen) {
          try {
            await api.deleteBranch(path, b, false);
          } catch (e) {
            (errorCode(e) === "branch_not_merged" ? notMerged : failed).push(b);
          }
        }
        let deleted = chosen.length - notMerged.length - failed.length;
        if (notMerged.length) {
          const force = await dialogs.choose({
            repo: path,
            title: t("branch.goneNotMergedTitle", { count: notMerged.length }),
            body: t("branch.goneNotMergedBody", { branches: notMerged.join(", ") }),
            choices: [
              { id: "keep", label: t("branch.goneKeep") },
              { id: "force", label: t("branch.forceDelete"), danger: true },
            ],
          });
          if (force === "force") {
            for (const b of notMerged) {
              try {
                await api.deleteBranch(path, b, true);
                deleted++;
              } catch {
                failed.push(b);
              }
            }
          }
        }
        return { deleted, failed };
      });
      if (!out.ok) return fail(out.error);
      const { deleted, failed } = out.value;
      if (failed.length) notify(t("branch.goneFailed", { branches: failed.join(", ") }), true);
      if (deleted > 0) undoable(path, t("branch.goneDeleted", { count: deleted }));
      return deleted > 0;
    },

    async deleteRemoteBranch(path, branch) {
      const ok = await useDialogs.getState().choose({
        repo: path,
        title: t("branch.deleteRemoteTitle", { branch }),
        body: t("branch.deleteRemoteBody"),
        choices: [{ id: "delete", label: t("branch.deleteRemote"), danger: true }],
      });
      if (!ok) return false;
      const out = await exec(path, "push", () => api.deleteRemoteBranch(path, branch));
      return out.ok || fail(out.error);
    },

    async deleteBoth(path, branch, remoteBranch) {
      const dialogs = useDialogs.getState();
      const ok = await dialogs.choose({
        repo: path,
        title: t("branch.deleteBothTitle", { branch, remote: remoteBranch }),
        body: t("branch.deleteBothBody"),
        choices: [{ id: "delete", label: t("branch.deleteBoth"), danger: true }],
      });
      if (!ok) return false;
      let out = await exec(path, ["branch", "deleteBranch"], () => api.deleteBranch(path, branch, false));
      if (!out.ok && out.error === "branch_not_merged") {
        const force = await dialogs.choose({
          repo: path,
          title: t("branch.notMergedTitle", { branch }),
          body: t("branch.notMergedBody"),
          choices: [{ id: "force", label: t("branch.forceDelete"), danger: true }],
        });
        if (!force) return false;
        out = await exec(path, ["branch", "deleteBranch"], () => api.deleteBranch(path, branch, true));
      }
      if (!out.ok) return fail(out.error);
      const remote = await exec(path, "push", () => api.deleteRemoteBranch(path, remoteBranch));
      return remote.ok || fail(remote.error);
    },

    async fastForward(path, branch) {
      const out = await exec(path, ["pull", "pull"], () => api.fastForwardBranch(path, branch));
      if (!out.ok) return fail(out.error === "not_fast_forward" ? "ff_branch_diverged" : out.error);
      notify(t(out.value ? "notice.fastForwarded" : "notice.upToDate", { branch }));
      return true;
    },

    async pushBranch(path, branch, force = false) {
      if (branch === currentBranch(path)) return get().push(path, force);
      if (!force && !(await useProfiles.getState().confirmIdentity(path))) return false;
      const out = await exec(path, "push", () => api.pushBranch(path, branch, force, null));
      if (!out.ok && out.error === "push_rejected" && !force) {
        const pick = await useDialogs.getState().choose({
          repo: path,
          title: t("push.rejectedTitle"),
          body: t("push.rejectedOtherBody", { branch }),
          choices: [{ id: "force", label: t("push.force"), danger: true }],
        });
        return pick === "force" ? get().pushBranch(path, branch, true) : false;
      }
      if (!out.ok) return fail(out.error);
      notify(t("notice.pushed", { branch }));
      return true;
    },

    async setUpstream(path, branch, upstream) {
      const out = await exec(path, "branch", () => api.setUpstream(path, branch, upstream));
      if (!out.ok) return fail(out.error);
      notify(upstream ? t("notice.upstreamSet", { branch, upstream }) : t("notice.upstreamUnset", { branch }));
      return true;
    },

    async chooseUpstream(path, branch) {
      const refs = useGraph.getState().graphs[path]?.refs;
      const remote = new Set((refs?.refs ?? []).filter((r) => r.kind === "remote").map((r) => r.short));
      const current = refs?.refs.find((r) => r.kind === "local" && r.short === branch)?.upstream ?? "";
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("upstream.title", { branch }),
        label: t("upstream.label"),
        mono: true,
        initial: current,
        submit: t("upstream.submit"),
        validate: (v) => (remote.has(v) ? null : t("upstream.unknown")),
      });
      if (!answer || answer.value === current) return false;
      return get().setUpstream(path, branch, answer.value);
    },

    async mergeInto(path, ref) {
      const label = currentBranch(path);
      if (!label) return fail("detached_head");
      const out = await exec(path, ["operation", "merge"], () => api.mergeBranch(path, ref.name, autoStash(path), noVerify(path)));
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (!out.value.conflicts) {
        notify(t("notice.merged", { source: ref.short, branch: label }));
        await selectHead(path);
      }
      return true;
    },

    async interactiveRebase(path, base, onto, steps, pushed) {
      const label = currentBranch(path);
      if (!label) return fail("detached_head");
      if (pushed) {
        const go = await useDialogs.getState().choose({
          repo: path,
          title: t("rebase.pushedTitle"),
          body: t("rebase.pushedBody"),
          choices: [{ id: "go", label: t("rebase.pushedGo"), danger: true }],
        });
        if (go !== "go") return false;
      }
      const out = await exec(path, ["operation", "rebase"], () => api.interactiveRebase(path, base, onto, steps, autoStash(path)));
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (!out.value.conflicts && !out.value.stopped) {
        notify(t("rebase.done", { branch: label }));
        await selectHead(path);
      }
      // Arrêté pour modifier un commit : le panneau des modifications (Continuer, commit).
      if (out.value.stopped) useGraph.getState().select(path, WIP);
      return true;
    },

    async rebaseOnto(path, ref) {
      const label = currentBranch(path);
      if (!label) return fail("detached_head");
      // Pile : les branches du dessous suivent, sauf si la case est décochée.
      const below = await api.stackBelow(path, ref.name).catch(() => []);
      const names = below.filter((b) => !b.elsewhere).map((b) => b.name);
      let updateRefs: boolean | undefined;
      // Aussi quand aucune ne peut suivre : dit avant, la pile sera coupée.
      if (below.length) {
        const away = below.filter((b) => b.elsewhere).map((b) => b.name);
        const answer = await useDialogs.getState().chooseWith({
          repo: path,
          title: t("stack.rebaseTitle", { branch: label, onto: ref.short }),
          body: [t("stack.rebaseBody", { branch: label }), away.length && t("stack.rebaseAway", { count: away.length, branches: away.join(", ") })].filter(Boolean).join(" "),
          choices: [{ id: "go", label: t("stack.rebaseGo") }],
          checks: names.length ? [{ id: "refs", label: t("stack.rebaseCheck", { count: names.length, branches: names.join(", ") }), hint: t("stack.rebaseCheckHint"), checked: true }] : [],
        });
        if (!answer) return false;
        if (names.length) updateRefs = answer.checks.includes("refs");
      }
      const out = await exec(path, ["operation", "rebase"], () => api.rebaseOnto(path, ref.name, autoStash(path), updateRefs));
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (!out.value.conflicts) {
        notify(t("notice.rebased", { branch: label, onto: ref.short }));
        await selectHead(path);
      }
      return true;
    },

    async pushStack(path, branches, retry) {
      // Une seule commande pour l'interface ; une branche refusée n'empêche pas les suivantes.
      const out = await exec(path, "push", async () => {
        const failed: { name: string; error: string }[] = [];
        for (const b of branches) {
          try {
            await api.pushBranch(path, b.name, b.expected !== null, null, b.expected);
          } catch (e) {
            // Annulé, ou serveur injoignable : pas les suivantes.
            if (["cancelled", "network_stalled"].includes(errorCode(e)) || isNet(errorCode(e))) throw e;
            failed.push({ name: b.name, error: errorCode(e) });
          }
        }
        return failed;
      });
      if (out.ok) return out.value;
      fail(out.error, netActions(out.error, retry));
      return null;
    },

    async restack(path, branch, old, next, branches) {
      const out = await exec(path, ["operation", "restack"], () => api.restack(path, old, next, branches));
      if (!out.ok) return fail(out.error);
      return restacked(out.value, branch, "stack.conflict");
    },

    async unstack(path, branch, onto, label, push) {
      // Lu avant : pendant un rebase arrêté, HEAD est détachée.
      const current = currentBranch(path) ?? "HEAD";
      const out = await exec(path, ["operation", "unstack"], () => api.unstack(path, branch, onto, autoStash(path)));
      if (!out.ok) {
        fail(out.error);
        return null;
      }
      const { result, branches, left } = out.value;
      const vars = { count: left.length, branches: left.join(", "), leaving: branch };
      const said = [reportText(result, current), result.conflicts && left.length > 0 && t("stack.leaveLater", vars)].filter(Boolean).join(" ");
      restacked(branches, label, "stack.leaveConflict", { leaving: branch }, said, (done) => [{ label: t("stack.menu"), onClick: () => push(done[0]) }]);
      if (left.length && !result.conflicts) fail(t("stack.leaveLeft", vars));
      if (!result.conflicts) await selectHead(path);
      return [...branches.filter((b) => b.conflict).map((b) => b.branch), ...left];
    },

    async replay(path, dir) {
      const entry = nextEntry(path, dir);
      if (!entry) return false;
      const [from, to] = dir === "undo" ? [entry.after, entry.before] : [entry.before, entry.after];
      const label = undoLabel(entry);
      let done = 0;
      const out = await exec(path, "operation", async () => {
        if (!matches(snapshot(await api.repoRefs(path)), from, to)) throw "undo_stale";
        let res: OpResult | null = null;
        for (const step of plan(from, to, entry.soft)) {
          if (step.kind === "checkout") {
            res = step.branch ? await api.checkout(path, step.branch, autoStash(path)) : await api.checkoutDetached(path, step.sha, autoStash(path));
          } else {
            await api.setBranchTip(path, step.branch, step.expected, step.target, step.mode);
          }
          done++;
        }
        return res;
      });
      if (!out.ok) {
        // Le dépôt a changé, ou l'opération s'est arrêtée en route : plus rien n'est fiable.
        if (out.error === "undo_stale" || done > 0) useUndo.getState().clear(path);
        return fail(out.error === "undo_stale" ? "undo_stale" : out.error);
      }
      useUndo.getState().moved(path, dir);
      if (out.value) report(out.value, from.headBranch ?? "HEAD");
      notify(t(dir === "undo" ? "undo.undone" : "undo.redone", { label }));
      await selectHead(path);
      return true;
    },

    // Sans confirmation : le déplacement s'annule (message « Annuler », Ctrl+Z).
    async moveBranch(path, branch, sha) {
      const out = await exec(path, ["branch", "move"], () => api.moveBranch(path, branch, sha));
      if (!out.ok) return fail(out.error);
      undoable(path, t("reset.done", { branch, sha: sha.slice(0, 7) }));
      return true;
    },

    async cherryPickOnto(path, branch, shas) {
      // Autre branche : d'abord sans la checkout (copie de travail intacte) ; sinon (conflit,
      // merge…), checkout puis cherry-pick comme avant.
      if (branch !== currentBranch(path)) {
        const out = await exec(path, ["operation", "cherryPick"], () => api.cherryPickToBranch(path, branch, shas));
        if (out.ok) {
          notify(out.value ? t("notice.cherryPickedAway", { count: out.value, branch }) : t("notice.cherryPickedNothing", { branch }));
          return true;
        }
        if (out.error !== "needs_checkout") return fail(out.error);
      }
      if (branch !== currentBranch(path) && !(await get().checkout(path, branch))) return false;
      // Checkout arrêté (stash gardé en conflit) : la branche n'est peut-être pas celle visée.
      if (currentBranch(path) !== branch) return false;
      return get().cherryPick(path, shas);
    },

    quiet: (path, op, fn, soft) => exec(path, op, fn, { soft }),
    forAgent: (path, agent, op, fn, soft) => exec(path, op, fn, { agent, soft }),

    async fetch(path, silent = false) {
      if (silent && get().running[path]) return false;
      const out = await exec(path, "fetch", () => api.fetch(path));
      if (silent) return out.ok;
      if (!out.ok) return fail(out.error, isNet(out.error) ? netActions(out.error, () => get().fetch(path)) : undefined);
      notify(t("notice.fetched"));
      return true;
    },

    async unshallow(path) {
      const out = await exec(path, "fetch", () => api.unshallow(path));
      if (!out.ok) return fail(out.error, isNet(out.error) ? netActions(out.error, () => get().unshallow(path)) : undefined);
      notify(t("shallow.done"));
      return true;
    },

    async fetchRemote(path, remote) {
      const out = await exec(path, "fetch", () => api.fetchRemote(path, remote));
      if (!out.ok) return fail(out.error, isNet(out.error) ? netActions(out.error, () => get().fetchRemote(path, remote)) : undefined);
      notify(t("notice.fetchedRemote", { remote }));
      return true;
    },

    async pull(path, strategy) {
      const mode = strategy ?? settings().pullStrategy ?? "ff-only";
      const branch = currentBranch(path) ?? "HEAD";
      const out = await exec(path, ["pull", "pull"], () => api.pull(path, mode, autoStash(path), noVerify(path)));
      if (!out.ok && out.error === "not_fast_forward") {
        const pick = await useDialogs.getState().choose({
          repo: path,
          title: t("pull.divergedTitle"),
          body: t("pull.divergedBody", { branch }),
          choices: [
            { id: "merge", label: t("pull.merge") },
            { id: "rebase", label: t("pull.rebase") },
          ],
        });
        return pick ? get().pull(path, pick as PullStrategy) : false;
      }
      if (!out.ok) return fail(out.error, isNet(out.error) ? netActions(out.error, () => get().pull(path, strategy)) : undefined);
      report(out.value, branch);
      return true;
    },

    async pullFrom(path, remote, branch, strategy) {
      const mode = strategy ?? settings().pullStrategy ?? "ff-only";
      const current = currentBranch(path);
      const source = branch ?? current;
      if (!source) return fail("detached_head");
      const out = await exec(path, ["pull", "pull"], () => api.pullFrom(path, remote, source, mode, autoStash(path), noVerify(path)));
      if (!out.ok && out.error === "not_fast_forward") {
        const pick = await useDialogs.getState().choose({
          repo: path,
          title: t("pull.divergedTitle"),
          body: t("pull.divergedFromBody", { branch: current ?? "HEAD", source: `${remote}/${source}` }),
          choices: [
            { id: "merge", label: t("pull.merge") },
            { id: "rebase", label: t("pull.rebase") },
          ],
        });
        return pick ? get().pullFrom(path, remote, source, pick as PullStrategy) : false;
      }
      if (!out.ok) return fail(out.error);
      report(out.value, current ?? "HEAD");
      // Conflits ou stash gardé : l'avertissement posé par `report` reste affiché.
      if (!out.value.conflicts && !out.value.stashKept) notify(t("notice.pulledFrom", { source: `${remote}/${source}` }));
      return true;
    },

    async push(path, force = false, remote) {
      // Garde-fou : profil actif qui ne correspond pas au remote (une seule fois par session).
      if (!force && !(await useProfiles.getState().confirmIdentity(path))) return false;
      const out = await exec(path, "push", () => api.push(path, force, remote ?? null));
      if (!out.ok && out.error === "push_rejected" && !force) {
        const pick = await useDialogs.getState().choose({
          repo: path,
          title: t("push.rejectedTitle"),
          body: t("push.rejectedBody"),
          choices: [
            { id: "force", label: t("push.force"), danger: true },
            { id: "pull", label: t("push.pullFirst") },
          ],
        });
        // « Pull » : depuis le remote qui a refusé. Si c'est celui de la branche suivie, c'est elle
        // qui a reçu le push (son nom peut différer) ; sinon, la branche du même nom.
        if (pick === "pull") return remote && !tracksOn(path, remote) ? get().pullFrom(path, remote) : get().pull(path);
        return pick === "force" ? get().push(path, true, remote) : false;
      }
      if (!out.ok) return fail(out.error, isNet(out.error) ? netActions(out.error, () => get().push(path, force, remote)) : undefined);
      // Lu après le push : le dépôt vient d'être relu (au démarrage, il pouvait ne pas l'être encore).
      const branch = currentBranch(path) ?? "HEAD";
      notify(remote ? t("notice.pushedTo", { branch, remote }) : t("notice.pushed", { branch }));
      return true;
    },

    async pushAll(path) {
      if (!(await useProfiles.getState().confirmIdentity(path))) return false;
      // `origin` d'abord : une branche qui ne suit rien suit le premier remote qui la reçoit.
      const remotes = remotesOf(path)
        .map((r) => r.name)
        .sort((a, b) => Number(b === "origin") - Number(a === "origin"));
      if (remotes.length === 0) return fail("no_remote");
      // Une seule commande pour l'interface ; un remote en échec n'empêche pas les suivants.
      const out = await exec(path, "push", async () => {
        const failed: { remote: string; error: string }[] = [];
        for (const remote of remotes) {
          try {
            await api.push(path, false, remote);
          } catch (e) {
            // Arrêté par l'utilisateur (Annuler) : pas les remotes suivants.
            if (errorCode(e) === "cancelled") throw e;
            failed.push({ remote, error: errorCode(e) });
          }
        }
        return failed;
      });
      if (!out.ok) return fail(out.error);
      const failed = out.value;
      const done = remotes.filter((r) => !failed.some((f) => f.remote === r));
      const branch = currentBranch(path) ?? "HEAD";
      if (done.length) notify(t("notice.pushedTo", { branch, remote: done.join(", ") }), failed.length > 0);
      if (failed.length === 0) return true;
      const details = failed.map((f) => t("push.remoteFailed", { remote: f.remote, error: errorMessage(i18n.t, f.error) }));
      // Un remote a des commits qu'on n'a pas : « Pull puis push » ; sinon, réessayer.
      const rejected = failed.find((f) => f.error === "push_rejected");
      const actions: NoticeAction[] = rejected
        ? [
            {
              label: t("push.pullThenPush"),
              onClick: () =>
                void (async () => {
                  const pulled = tracksOn(path, rejected.remote) ? await get().pull(path) : await get().pullFrom(path, rejected.remote);
                  if (pulled) await get().pushAll(path);
                })(),
            },
          ]
        : [{ label: t("errors.retry"), onClick: () => void get().pushAll(path) }];
      return fail(details.join("\n"), actions);
    },

    async addRemote(path) {
      const taken = new Set(remotesOf(path).map((r) => r.name));
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("remotes.addTitle"),
        label: t("remotes.name"),
        mono: true,
        // Le premier remote d'un dépôt s'appelle « origin » par convention.
        initial: taken.size === 0 ? "origin" : "",
        submit: t("remotes.add"),
        second: { label: t("remotes.url"), initial: "", placeholder: "git@github.com:mon-org/depot.git" },
        checkbox: { label: t("remotes.fetchNow"), checked: true },
        validate: (v) => remoteNameError(v) ?? (taken.has(v) ? t("remotes.exists") : null),
      });
      if (!answer) return false;
      const out = await exec(path, "remote", () => api.addRemote(path, answer.value, answer.second ?? ""));
      if (!out.ok) return fail(out.error);
      if (answer.checked) return get().fetch(path);
      notify(t("remotes.added", { remote: answer.value }));
      return true;
    },

    async publish(path, remote, url, profile, push) {
      const out = await exec(path, "remote", () => api.addRemote(path, remote, url));
      if (!out.ok) return fail(out.error);
      // La clé SSH et le compte du remote : ceux du profil du compte qui vient de créer le dépôt.
      const store = useProfiles.getState();
      if (profile && remoteProfile(store.profiles, store.repoProfiles[path], { name: remote, url }).profile?.id !== profile) {
        await store.setRemoteProfile(path, remote, profile);
      }
      if (!push) return true;
      // Sans suivi, `push` pousse vers la branche du même nom et la fait suivre (`-u`).
      return get().push(path, false, remote);
    },

    async renameRemote(path, remote) {
      const taken = new Set(remotesOf(path).map((r) => r.name));
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("remotes.renameTitle", { remote }),
        label: t("remotes.name"),
        mono: true,
        initial: remote,
        submit: t("branch.rename"),
        validate: (v) => remoteNameError(v) ?? (v !== remote && taken.has(v) ? t("remotes.exists") : null),
      });
      if (!answer || answer.value === remote) return false;
      const out = await exec(path, "remote", () => api.renameRemote(path, remote, answer.value));
      if (!out.ok) return fail(out.error);
      // Le profil choisi pour ce remote et les préférences de sa section le suivent.
      moveRemoteUi(path, remote, answer.value);
      await useProfiles.getState().moveRemoteProfile(path, remote, answer.value);
      return true;
    },

    async editRemoteUrl(path, remote) {
      const current = remotesOf(path).find((r) => r.name === remote)?.url ?? "";
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("remotes.urlTitle", { remote }),
        label: t("remotes.url"),
        mono: true,
        initial: current,
        submit: t("remotes.save"),
      });
      if (!answer || answer.value === current) return false;
      const out = await exec(path, "remote", () => api.setRemoteUrl(path, remote, answer.value));
      return out.ok || fail(out.error);
    },

    async removeRemote(path, remote) {
      const ok = await useDialogs.getState().choose({
        repo: path,
        title: t("remotes.removeTitle", { remote }),
        body: t("remotes.removeBody"),
        choices: [{ id: "remove", label: t("remotes.removeConfirm"), danger: true }],
      });
      if (!ok) return false;
      const out = await exec(path, "remote", () => api.removeRemote(path, remote));
      if (!out.ok) return fail(out.error);
      // Un remote ajouté plus tard sous ce nom ne reprend ni son profil ni sa section masquée.
      moveRemoteUi(path, remote, null);
      await useProfiles.getState().moveRemoteProfile(path, remote, null);
      return true;
    },

    async cherryPick(path, shas) {
      const label = currentBranch(path) ?? "HEAD";
      const out = await exec(path, ["operation", "cherryPick"], () => api.cherryPick(path, shas, autoStash(path)));
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (!out.value.conflicts) {
        notify(t("notice.cherryPicked", { count: shas.length, branch: label }));
        await selectHead(path);
      }
      return true;
    },

    async importPatch(path, given) {
      const file = given ?? (await api.pickPatch(t("patchFile.pick")));
      if (!file) return false;
      let info: PatchInfo;
      try {
        info = await api.inspectPatch(path, file);
      } catch (e) {
        return fail(errorCode(e));
      }
      const label = currentBranch(path) ?? "HEAD";
      const files = t("patchFile.files", { count: info.files.length });
      const pick = await useDialogs.getState().choose({
        repo: path,
        title: t("patchFile.title", { name: fileName(file) }),
        body: info.total ? t("patchFile.bodyCommits", { commits: t("patchFile.commits", { count: info.total }), files, branch: label }) : t("patchFile.bodyDiff", { files }),
        output: patchSummary(info, (count) => t("patchFile.more", { count })),
        outputLabel: t("patchFile.content"),
        choices: [
          { id: "files", label: t(info.total ? "patchFile.filesOnly" : "patchFile.apply") },
          ...(info.total ? [{ id: "commits", label: t("patchFile.create", { count: info.total }) }] : []),
        ],
      });
      if (!pick) return false;
      const commits = pick === "commits";
      const out = await exec(path, commits ? ["operation", "patch"] : "operation", () => api.applyPatch(path, file, commits, autoStash(path)));
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (out.value.conflicts) return true;
      if (commits) {
        // Stash gardé : l'avertissement posé par `report` reste affiché.
        if (!out.value.stashKept) notify(t("patchFile.created", { count: info.total, branch: label }));
        await selectHead(path);
      } else {
        notify(t("patchFile.applied", { files }));
        useGraph.getState().select(path, WIP);
      }
      return true;
    },

    async exportPatch(path, commits) {
      const name = commits.length === 1 ? patchName(commits[0].subject) : t("patchFile.manyName", { count: commits.length });
      const dest = await api.savePatchAs(t("patchFile.save"), `${name}.patch`);
      if (!dest) return false;
      let cut: number;
      try {
        cut = await api.exportPatch(path, commits.map((c) => c.sha), dest);
      } catch (e) {
        return fail(errorCode(e));
      }
      const done = t("patchFile.exported", { count: commits.length, name: fileName(dest) });
      if (cut) notify(`${done} ${commits.length === 1 ? t("patchFile.cutOne") : t("patchFile.cut", { count: cut })}`, true);
      else notify(done);
      return true;
    },

    async squash(path, ordered) {
      const oldest = ordered[ordered.length - 1];
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("squash.title", { count: ordered.length }),
        subtitle: t("squash.subtitle"),
        label: t("squash.message"),
        initial: oldest?.subject ?? "",
        submit: t("squash.submit"),
        validate: (v) => (v.trim() ? null : t("errors.empty_message")),
      });
      if (!answer) return false;
      // Résumé choisi, puis les sujets réunis (du plus ancien au plus récent), comme git.
      const message = [answer.value.trim(), "", ...[...ordered].reverse().map((c) => `* ${c.subject}`)].join("\n");
      const shas = ordered.map((c) => c.sha);
      const label = currentBranch(path) ?? "HEAD";
      let out = await exec(path, ["operation", "squash"], () => api.squash(path, shas, message, false, autoStash(path)));
      if (!out.ok && out.error === "squash_pushed") {
        const go = await useDialogs.getState().choose({
          repo: path,
          title: t("squash.pushedTitle"),
          body: t("squash.pushedBody"),
          choices: [{ id: "go", label: t("squash.pushedGo"), danger: true }],
        });
        if (go !== "go") return false;
        out = await exec(path, ["operation", "squash"], () => api.squash(path, shas, message, true, autoStash(path)));
      }
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (!out.value.conflicts) {
        notify(t("notice.squashed", { count: shas.length }));
        await selectHead(path);
      }
      return true;
    },

    // Sans confirmation : s'annule (message « Annuler », Ctrl+Z).
    async dropCommits(path, branch, tip, base, count) {
      const out = await exec(path, ["operation", "reset"], () => api.setBranchTip(path, branch === "HEAD" ? null : branch, tip, base, "keep"));
      if (!out.ok) return fail(out.error);
      undoable(path, t("agentReview.dropped", { count, branch }));
      await selectHead(path);
      return true;
    },

    async reword(path, sha, message) {
      const run = (allowPushed: boolean) => exec(path, ["operation", "reword"], () => api.reword(path, sha, message, allowPushed), { soft: true });
      let out = await run(false);
      if (!out.ok && out.error === "reword_pushed") {
        const go = await useDialogs.getState().choose({
          repo: path,
          title: t("reword.pushedTitle"),
          body: t("reword.pushedBody"),
          choices: [{ id: "go", label: t("reword.pushedGo"), danger: true }],
        });
        if (go !== "go") return null;
        out = await run(true);
      }
      if (!out.ok) {
        fail(out.error);
        return null;
      }
      notify(t("reword.done"));
      return out.value;
    },

    async fixup(path, sha) {
      if (!(await clearToCommit(path))) return false;
      let pushed = false;
      const run = (allowPushed: boolean) => {
        pushed = allowPushed;
        return exec(path, ["operation", "fixup"], () => api.fixup(path, sha, allowPushed), { soft: true });
      };
      let out = await run(false);
      if (!out.ok && out.error === "fixup_pushed") {
        const go = await useDialogs.getState().choose({
          repo: path,
          title: t("fixup.pushedTitle"),
          body: t("fixup.pushedBody"),
          choices: [{ id: "go", label: t("fixup.pushedGo"), danger: true }],
        });
        if (go !== "go") return false;
        out = await run(true);
      }
      if (!out.ok) return fail(out.error);
      const { conflict, sha: next } = out.value;
      if (conflict) {
        const files = conflict.files.slice(0, 5).join(", ") + (conflict.files.length > 5 ? "…" : "");
        const key = !files ? "fixup.conflictNoFile" : conflict.sha === sha ? "fixup.conflictTarget" : "fixup.conflict";
        const go = await useDialogs.getState().choose({
          repo: path,
          title: t("fixup.conflictTitle"),
          body: `${t(key, { sha: conflict.sha.slice(0, 7), subject: conflict.subject, files })} ${t("fixup.conflictBody")}`,
          choices: [{ id: "go", label: t("fixup.conflictGo") }],
        });
        if (go !== "go") return false;
        const label = currentBranch(path) ?? "HEAD";
        const started = await exec(path, ["operation", "fixup"], () => api.fixupRebase(path, sha, pushed, autoStash(path)), { soft: true });
        if (!started.ok) return fail(started.error);
        report(started.value, label);
        // Continuer et Annuler sont dans le panneau des modifications, caché par le commit choisi.
        if (started.value.conflicts) useGraph.getState().select(path, WIP);
        else await selectHead(path);
        return true;
      }
      notify(t("fixup.done", { sha: next!.slice(0, 7) }));
      await useGraph.getState().reveal(path, next!);
      return true;
    },

    async findFixup(path) {
      // À son tour dans la file, dépôt dit occupé : avec beaucoup de fichiers, la recherche prend
      // quelques secondes, et pendant un rebase elle lirait un HEAD de passage.
      const out = await exec(path, "operation", () => api.fixupTargets(path));
      if (!out.ok) return fail(out.error);
      const targets = out.value;
      if (!targets.length) {
        notify(t("fixup.findNone"));
        return false;
      }
      const hint = (c: FixupTarget) => {
        const files = c.files.slice(0, 3).join(", ") + (c.files.length > 3 ? "…" : "");
        return [c.sha.slice(0, 7), t("fixup.findLines", { count: c.lines, files }), c.pushed && t("fixup.findPushed")].filter(Boolean).join(" · ");
      };
      const sha = await useDialogs.getState().choose({
        repo: path,
        title: t("fixup.findTitle"),
        body: t("fixup.findBody"),
        choices: [],
        radio: {
          label: t("fixup.findLabel"),
          initial: targets[0].sha,
          options: targets.map((c) => ({ id: c.sha, label: c.subject || c.sha.slice(0, 7), hint: hint(c), submit: t("fixup.findGo") })),
        },
      });
      return sha ? get().fixup(path, sha) : false;
    },

    async revert(path, shas) {
      const label = currentBranch(path) ?? "HEAD";
      const out = await exec(path, ["operation", "revert"], () => api.revert(path, shas, autoStash(path)));
      if (!out.ok) return fail(out.error);
      report(out.value, label);
      if (!out.value.conflicts) {
        notify(t("notice.reverted", { count: shas.length, branch: label }));
        await selectHead(path);
      }
      return true;
    },

    async stash(path) {
      const message = t("repo.stashMessage", { branch: currentBranch(path) ?? "HEAD" });
      const out = await exec(path, "stash", () => api.stashAll(path, message));
      return out.ok || fail(out.error);
    },

    async pop(path) {
      if (!(await stashRiskOk(path, null))) return false;
      const out = await exec(path, "pop", () => api.stashPop(path));
      if (!out.ok) return fail(out.error);
      if (out.value.stashKept) notify(t("notice.popConflict"), true);
      // Les modifications réappliquées sont ce qu'on veut voir.
      useGraph.getState().select(path, WIP);
      return true;
    },

    async applyStash(path, sha, drop) {
      if (!(await stashRiskOk(path, sha))) return false;
      const out = await exec(path, "pop", () => api.stashApply(path, sha, drop));
      if (!out.ok) return fail(out.error);
      if (out.value.stashKept) notify(t("notice.popConflict"), true);
      useGraph.getState().select(path, WIP);
      return true;
    },

    async recoverStash(path, sha, label) {
      const out = await exec(path, "stash", () => api.stashStore(path, sha));
      if (!out.ok) return fail(out.error);
      notify(t("lost.stashBack", { name: label }));
      return true;
    },

    async stashBranch(path, sha, label, lost = false) {
      const existing = new Set(
        (useGraph.getState().graphs[path]?.refs?.refs ?? []).filter((r) => r.kind === "local").map((r) => r.short),
      );
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("branch.newTitle"),
        subtitle: t("stashes.branchFrom", { name: label }),
        label: t("branch.name"),
        mono: true,
        initial: "",
        submit: t("branch.create"),
        validate: (v) => nameError(v) ?? (existing.has(v) ? t("branch.exists") : null),
      });
      if (!answer) return false;
      const out = await exec(path, ["branch", "newBranch"], async () => {
        if (lost) await api.stashStore(path, sha);
        await api.stashBranch(path, sha, answer.value);
      });
      if (!out.ok) return fail(out.error);
      // Les modifications réappliquées sur la nouvelle branche.
      useGraph.getState().select(path, WIP);
      return true;
    },

    async renameStash(path, sha, label) {
      const answer = await useDialogs.getState().input({
        repo: path,
        title: t("stashes.renameTitle"),
        subtitle: t("stashes.renameHint"),
        label: t("stashes.renameLabel"),
        initial: label,
        submit: t("stashes.rename"),
        validate: (v) => (v.trim() ? null : t("staging.stashFileEmpty")),
      });
      if (!answer || answer.value.trim() === label) return false;
      const out = await exec(path, "stash", () => api.stashRename(path, sha, answer.value.trim()));
      return out.ok || fail(out.error);
    },

    async dropStash(path, sha, label) {
      const ok = await useDialogs.getState().choose({
        repo: path,
        title: t("stashes.dropTitle"),
        body: t("stashes.dropBody", { name: label }),
        choices: [{ id: "drop", label: t("stashes.drop"), danger: true }],
      });
      if (ok !== "drop") return false;
      const out = await exec(path, "stash", () => api.stashDrop(path, sha));
      if (!out.ok) return fail(out.error);
      // La section Stashes disparaît avec le dernier : le chemin du retour est donné ici.
      useApp.getState().notify(t("lost.dropDone", { name: label }), false, [{ label: t("lost.title"), onClick: () => useLostView.getState().show(path) }]);
      return true;
    },

    async restoreFromStash(path, sha, file, untracked) {
      const st = useWork.getState().repos[path]?.status;
      const dirty = !!st && [...st.staged, ...st.unstaged].some((f) => f.path === file);
      if (dirty) {
        const ok = await useDialogs.getState().choose({
          repo: path,
          title: t("stashes.restoreTitle"),
          body: t("stashes.restoreBody", { file }),
          choices: [{ id: "restore", label: t("stashes.restoreFile"), danger: true }],
        });
        if (ok !== "restore") return false;
      }
      const out = await exec(path, "stash", () => api.stashRestoreFile(path, sha, file, untracked));
      if (!out.ok) return fail(out.error);
      notify(t("stashes.restored", { file }));
      return true;
    },

    async abortOperation(path) {
      const ok = await useDialogs.getState().choose({
        repo: path,
        title: t("op.abortTitle"),
        body: t("op.abortBody"),
        choices: [{ id: "abort", label: t("op.abort"), danger: true }],
      });
      if (!ok) return false;
      const out = await exec(path, "operation", () => api.abortOperation(path));
      // Annulée : le message qui demande de résoudre ses conflits n'a plus lieu d'être.
      if (useApp.getState().notice?.text.includes(t("notice.conflicts"))) useApp.getState().dismissNotice();
      return out.ok || fail(out.error);
    },

    async continueOperation(path) {
      const out = await exec(path, "operation", () => api.continueOperation(path));
      if (!out.ok) return fail(out.error);
      report(out.value, currentBranch(path) ?? "HEAD");
      if (out.value.stopped) useGraph.getState().select(path, WIP);
      return true;
    },
  };
});
