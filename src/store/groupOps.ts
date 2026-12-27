// Actions sur tous les dépôts d'un groupe : Fetch du groupe, Pull du groupe (avance rapide
// seulement), Push du groupe (branche courante), créer une branche du même nom dans les dépôts
// choisis, basculer les dépôts choisis sur une branche, tout indexer, commiter le même message dans
// les dépôts choisis. Un dépôt à la fois, ouvert ou non ; ceux
// qui échouent sont nommés à la fin.

import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import { validBranchName } from "../lib/branchName";
import { type BranchStep, createStep, missingRepo, repoBranches, type RepoBranches, suggestedSwitch, switchStep } from "../lib/groupBranch";
import { repoFree } from "../lib/repoFree";
import type { OpResult, WorkStatus } from "../lib/types";
import { useDialogs } from "./dialogs";
import { errorMessage } from "../lib/errors";
import { repoName, useApp } from "./app";
import { type OpName, useOps } from "./ops";
import { useProfiles } from "./profiles";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Groupes dont une action est en cours (pas deux à la fois). */
const running = new Set<string>();

/** Une action tourne déjà sur ce groupe : dit, plutôt qu'un clic qui ne fait rien. */
function isRunning(id: string, name: string): boolean {
  if (!running.has(id)) return false;
  useApp.getState().notify(t("groups.alreadyRunning", { name }), true);
  return true;
}

type Kind = "fetch" | "pull" | "push" | "branch" | "switch" | "stage" | "commit";

/** `repos` : les dépôts à traiter (tous ceux du groupe par défaut) ; `vars` : en plus du nom du
 *  groupe dans les messages (nom de la branche…) ; `op` : opération notée dans le dépôt, avec
 *  son libellé d'annulation s'il y en a un. */
async function eachRepo(
  id: string,
  kind: Kind,
  run: (path: string) => Promise<unknown>,
  opts: { repos?: string[]; vars?: Record<string, unknown>; op?: OpName | [OpName, string]; soft?: boolean } = {},
) {
  // Un dépôt ouvert passe par la file des opérations : indicateur « en cours », pas d'autre
  // commande git lancée dessus en même temps, relu après. Un dépôt pas encore ouvert : la
  // commande seule (son graphe n'est pas chargé pour autant).
  const queued = (p: string) =>
    useApp.getState().tabs.includes(p)
      ? useOps
          .getState()
          .quiet(p, opts.op ?? (kind as OpName), () => run(p), opts.soft)
          .then((out) => {
            if (!out.ok) throw out.error;
          })
      : repoFree(p).then(() => run(p));
  const app = useApp.getState();
  const g = app.groups.find((x) => x.id === id);
  if (!g || isRunning(g.id, g.name)) return;
  const repos = opts.repos ?? g.repos;
  if (repos.length === 0) return;
  running.add(id);
  const vars = { name: g.name, ...opts.vars };
  app.notify(t(`groups.${kind}Running`, { ...vars, count: repos.length }));
  const failed: string[] = [];
  try {
    for (const p of repos) {
      // Une commande tourne déjà dans ce dépôt (fetch automatique, pull en cours…) : on passe.
      if (useOps.getState().running[p]) {
        failed.push(t("groups.busyRepo", { repo: nameOf(p) }));
        continue;
      }
      try {
        await queued(p);
      } catch (e) {
        failed.push(t("groups.failedRepo", { repo: nameOf(p), why: errorMessage(i18n.t.bind(i18n), errorCode(e)) }));
      }
      void useApp.getState().refreshSummary(p);
    }
  } finally {
    running.delete(id);
  }
  if (failed.length) useApp.getState().notify(t(`groups.${kind}Partial`, { ...vars, count: failed.length, list: failed.join(" · ") }), true);
  else useApp.getState().notify(t(`groups.${kind}Done`, { ...vars, count: repos.length }));
}

function nameOf(p: string) {
  const r = useApp.getState().repos.find((x) => x.path === p);
  return r ? repoName(r) : (p.split(/[\\/]/).pop() ?? p);
}

export function fetchGroup(id: string) {
  return eachRepo(id, "fetch", (p) => api.fetch(p));
}

/** Pull de la branche courante de chaque dépôt, en avance rapide seulement (rien n'est
 *  fusionné ni rejoué sans qu'on le voie) ; l'auto-stash du dépôt s'applique. */
export function pullGroup(id: string) {
  return eachRepo(id, "pull", (p) => {
    const app = useApp.getState();
    const own = app.repoUi[p]?.autoStash;
    return api.pull(p, "ff-only", own ?? app.settings.autoStash ?? true);
  });
}

/** Push de la branche courante de chaque dépôt, vers la branche qu'elle suit (sinon créée et
 *  suivie sur `origin`), sans forcer. Un dépôt en HEAD détachée n'est pas poussé ; le garde-fou
 *  d'identité (profil qui ne correspond pas au remote) est demandé dépôt par dépôt. */
export function pushGroup(id: string) {
  return eachRepo(id, "push", async (p) => {
    // Le garde-fou lit le remote dans le résumé du dépôt : lu d'abord s'il ne l'est pas encore
    // (dépôt du groupe jamais affiché).
    if (!useApp.getState().summaries[p]?.data) await useApp.getState().refreshSummary(p);
    if (!(await useProfiles.getState().confirmIdentity(p))) throw "push_identity_refused";
    return api.push(p, false, null);
  });
}

const autoStashOf = (p: string) => {
  const app = useApp.getState();
  return app.repoUi[p]?.autoStash ?? app.settings.autoStash ?? true;
};

/** Branches de chaque dépôt du groupe, lues en parallèle ; un dépôt illisible : introuvable. */
async function readRepos(paths: string[]): Promise<RepoBranches[]> {
  return Promise.all(paths.map((p) => api.repoRefs(p).then((refs) => repoBranches(p, refs), () => missingRepo(p))));
}

/** Précision d'un dépôt dans la liste : ce qui sera fait, ou pourquoi il est laissé ; `ref` :
 *  le nom Git qui la suit (en chasse fixe). */
function stepHint(r: RepoBranches, step: BranchStep, name: string): { hint: string; ref?: string } {
  switch (step.kind) {
    case "create":
      return r.head ? { hint: t("groupBranch.from"), ref: r.head } : { hint: t("groupBranch.fromDetached") };
    case "switch":
      return { hint: t("groupBranch.switchLocal") };
    case "track":
      return { hint: t("groupBranch.from"), ref: `${step.remote}/${name}` };
    case "skip":
      return { hint: t(`groupBranch.skip.${step.why}`) };
  }
}

/** Lance la commande d'une étape (création, bascule, suivi d'une branche distante). */
function runStep(p: string, step: BranchStep, name: string, checkout: boolean): Promise<OpResult> {
  const stash = autoStashOf(p);
  if (step.kind === "create") return api.createBranch(p, name, null, checkout, stash);
  if (step.kind === "switch") return api.checkout(p, name, stash);
  if (step.kind === "track") return api.checkoutRemote(p, `${step.remote}/${name}`, stash).then(([out]) => out);
  return Promise.reject("invalid_argument");
}

/** Liste des dépôts de la fenêtre : nom à gauche, ce qui sera fait à droite. */
function repoPicks(repos: RepoBranches[], stepOf: (r: RepoBranches, name: string, checked: boolean) => BranchStep, whereWhenEmpty = false) {
  const byPath = new Map(repos.map((r) => [r.path, r]));
  return {
    label: t("groupBranch.repos"),
    items: repos.map((r) => ({ id: r.path, label: nameOf(r.path) })),
    checked: repos.map((r) => r.path),
    status: (id: string, value: string, checked: boolean) => {
      const r = byPath.get(id)!;
      // Basculer, rien de saisi : la branche où est chaque dépôt.
      if (whereWhenEmpty && !value && !r.missing) return r.head ? { hint: t("groupBranch.on"), ref: r.head } : { hint: t("groupBranch.detached") };
      const step = stepOf(r, value, checked);
      return { ...stepHint(r, step, value), disabled: step.kind === "skip" };
    },
  };
}

const busy = (p: string) => !!useOps.getState().running[p];
const nameError = (v: string) => (validBranchName(v) ? null : t("branch.invalid"));

/** « Créer une branche… » d'un groupe : un nom, les dépôts à cocher (tous d'office), depuis la
 *  branche courante de chacun ; « Basculer sur la branche » cochée d'office. Une branche qui
 *  existe déjà n'est pas recréée : on y bascule seulement. */
export async function branchGroup(id: string) {
  const g = useApp.getState().groups.find((x) => x.id === id);
  if (!g || isRunning(g.id, g.name)) return;
  const repos = await readRepos(g.repos);
  const answer = await useDialogs.getState().input({
    title: t("groupBranch.createTitle", { group: g.name }),
    subtitle: t("groupBranch.createSubtitle"),
    label: t("branch.name"),
    mono: true,
    initial: "",
    submit: t("branch.create"),
    submitFor: (count) => t("groupBranch.createSubmit", { count }),
    checkbox: { label: t("groupBranch.checkout"), checked: true },
    validate: nameError,
    picks: repoPicks(repos, (r, name, checked) => createStep(r, name, checked, busy(r.path))),
  });
  if (!answer?.picked?.length) return;
  const name = answer.value;
  const steps = new Map(repos.map((r) => [r.path, createStep(r, name, answer.checked, false)]));
  await eachRepo(
    id,
    "branch",
    async (p) => {
      // Relu au moment de passer : la branche a pu apparaître depuis la fenêtre.
      const step = await api.repoRefs(p).then((refs) => createStep(repoBranches(p, refs), name, answer.checked, false), () => steps.get(p)!);
      // Déjà dessus : rien à faire. Sinon (branche apparue entre-temps, case décochée…) : nommé
      // parmi les échecs plutôt que compté comme créé.
      if (step.kind === "skip") {
        if (step.why === "current") return;
        throw step.why === "exists" ? "branch_exists" : step.why === "missing" ? "path_not_found" : "invalid_argument";
      }
      await runStep(p, step, name, answer.checked);
    },
    { repos: answer.picked, vars: { branch: name }, op: ["branch", "newBranch"] },
  );
}

/** « Basculer sur une branche… » d'un groupe : le même nom dans les dépôts cochés — la branche
 *  locale, sinon celle d'un remote (locale créée qui la suit) ; auto-stash de chaque dépôt. */
export async function switchGroup(id: string) {
  const g = useApp.getState().groups.find((x) => x.id === id);
  if (!g || isRunning(g.id, g.name)) return;
  const repos = await readRepos(g.repos);
  const answer = await useDialogs.getState().input({
    title: t("groupBranch.switchTitle", { group: g.name }),
    subtitle: t("groupBranch.switchSubtitle"),
    label: t("branch.name"),
    mono: true,
    initial: suggestedSwitch(repos, useApp.getState().active),
    submit: t("groupBranch.switch"),
    submitFor: (count) => t("groupBranch.switchSubmit", { count }),
    validate: nameError,
    picks: repoPicks(repos, (r, name) => switchStep(r, name, busy(r.path)), true),
  });
  if (!answer?.picked?.length) return;
  const name = answer.value;
  await eachRepo(
    id,
    "switch",
    async (p) => {
      const step = await api.repoRefs(p).then((refs) => switchStep(repoBranches(p, refs), name, false), (): BranchStep => ({ kind: "skip", why: "missing" }));
      if (step.kind === "skip") {
        if (step.why === "current") return;
        throw step.why === "absent" ? "branch_not_found" : "path_not_found";
      }
      await runStep(p, step, name, true);
    },
    { repos: answer.picked, vars: { branch: name }, op: ["checkout", "checkout"] },
  );
}

/** Ce qu'il y a à commiter dans chaque dépôt, lu avant d'ouvrir la fenêtre. */
interface RepoWork {
  path: string;
  status: WorkStatus | null;
}

const distinct = (files: { path: string }[]) => new Set(files.map((f) => f.path)).size;

/** Pourquoi on ne peut ni indexer tout ni commiter dans ce dépôt (`null` : on peut). Des
 *  conflits ou une opération en cours (merge, rebase…) se terminent dans le dépôt lui-même : tout
 *  indexer marquerait les conflits résolus. */
function workBlocked(st: WorkStatus | null): string | null {
  if (!st) return "path_not_found";
  if (st.conflicted.length) return "group_conflicts";
  if (st.operation) return "group_operation";
  return null;
}

/** « Tout indexer » d'un groupe : toutes les modifications de chaque dépôt (non suivis compris),
 *  sauf un dépôt en conflit ou au milieu d'une opération, nommé à la fin. */
export function stageGroup(id: string) {
  return eachRepo(
    id,
    "stage",
    async (p) => {
      const st = await api.workStatus(p).catch(() => null);
      const why = workBlocked(st);
      if (why) throw why;
      if (st!.unstaged.length) await api.stageAll(p);
    },
    { op: "work" },
  );
}

/** « Commiter… » d'un groupe : un message pour les dépôts cochés — ceux qui ont des fichiers
 *  indexés, ou des modifications si « Tout indexer d'abord » est cochée (cochée d'office quand
 *  aucun dépôt n'a rien d'indexé). Garde-fou d'identité dépôt par dépôt, hooks selon le réglage
 *  de chaque dépôt ; noté pour l'annuler dans un dépôt ouvert. */
export async function commitGroup(id: string) {
  const g = useApp.getState().groups.find((x) => x.id === id);
  if (!g || isRunning(g.id, g.name)) return;
  const works: RepoWork[] = await Promise.all(g.repos.map(async (p) => ({ path: p, status: await api.workStatus(p).catch(() => null) })));
  const byPath = new Map(works.map((w) => [w.path, w]));
  const anyStaged = works.some((w) => w.status && distinct(w.status.staged) > 0);
  const answer = await useDialogs.getState().input({
    title: t("groupCommit.title", { group: g.name }),
    label: t("groupCommit.summary"),
    initial: "",
    second: { label: t("groupCommit.body"), initial: "", optional: true },
    submit: t("groupCommit.submit"),
    submitFor: (count) => t("groupCommit.submitCount", { count }),
    checkbox: { label: t("groupCommit.stageFirst"), checked: !anyStaged },
    picks: {
      label: t("groupBranch.repos"),
      items: works.map((w) => ({ id: w.path, label: nameOf(w.path) })),
      checked: works.map((w) => w.path),
      status: (rid, _value, stageFirst) => {
        const st = byPath.get(rid)!.status;
        const why = workBlocked(st);
        if (why) return { hint: t(`groupCommit.skip.${why}`), disabled: true };
        if (busy(rid)) return { hint: t("groupBranch.skip.busy"), disabled: true };
        const staged = distinct(st!.staged);
        const all = distinct([...st!.staged, ...st!.unstaged]);
        if (stageFirst && all > 0) return { hint: t("groupCommit.files", { count: all }) };
        if (staged > 0) return { hint: t("groupCommit.staged", { count: staged }) };
        return { hint: t(all > 0 ? "groupCommit.nothingStaged" : "groupCommit.nothing"), disabled: true };
      },
    },
  });
  if (!answer?.picked?.length) return;
  const body = answer.second?.trim() ?? "";
  const message = body ? `${answer.value}\n\n${body}` : answer.value;
  const stageFirst = answer.checked;
  await eachRepo(
    id,
    "commit",
    async (p) => {
      // Relu au moment de passer : un conflit ou une opération a pu commencer entre-temps.
      const st = await api.workStatus(p).catch(() => null);
      const why = workBlocked(st);
      if (why) throw why;
      if (stageFirst && st!.unstaged.length) await api.stageAll(p);
      else if (!st!.staged.length) throw "nothing_to_commit";
      if (!useApp.getState().summaries[p]?.data) await useApp.getState().refreshSummary(p);
      if (!(await useProfiles.getState().confirmIdentity(p))) throw "commit_identity_refused";
      await api.commit(p, message, false, !!useApp.getState().repoUi[p]?.skipHooks);
    },
    { repos: answer.picked, vars: { summary: answer.value }, op: ["work", "commit"], soft: true },
  );
}
