// Branches empilées (`main` ← A ← B ← C) : quand la branche courante est réécrite (amend, ajout à
// un commit, message, squash, rebase…), celles qui étaient dessus restent sur les anciens
// commits. GitGR propose de les rejouer. La pile est déduite du graphe, rien n'est enregistré.

import i18n from "../i18n";
import { remoteMarkOf } from "../components/RemoteMark";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { issueOfBranch, withCloses } from "../lib/issues";
import { draftText, pullRef } from "../lib/pulls";
import type { ProviderKind, StackPush } from "../lib/types";
import type { RefSnapshot } from "../lib/undo";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useGraph } from "./graph";
import { useOps } from "./ops";
import { useProfiles } from "./profiles";
import { usePullList } from "./pullList";

const t = i18n.t.bind(i18n);

/** Opérations (`undo.label.*`) qui peuvent réécrire la branche courante. */
const REWRITES = ["amend", "reword", "fixup", "squash", "rebase", "pull"];

/** Après une opération : propose de rejouer les branches restées sur l'ancien historique. */
export async function offerRestack(path: string, label: string, before: RefSnapshot, after: RefSnapshot) {
  const branch = after.headBranch;
  if (!REWRITES.includes(label) || !branch || before.headBranch !== branch) return;
  const [old, next] = [before.branches[branch], after.branches[branch]];
  if (!old || !next || old === next) return;
  const behind = await api.stackBehind(path, old, next).catch(() => []);
  const free = behind.filter((b) => !b.elsewhere).map((b) => b.name);
  if (free.length === 0) {
    if (behind.length === 0) return;
    // Rien à proposer, mais la pile est coupée : dit, après le message de l'opération elle-même.
    await new Promise((done) => setTimeout(done));
    useApp.getState().notify(t("stack.leftAway", { count: behind.length, branches: behind.map((b) => b.name).join(", "), branch }), true);
    return;
  }
  const answer = await useDialogs.getState().input({
    repo: path,
    // Un push enchaîné (« Pusher après le commit ») peut poser sa propre question.
    patient: true,
    title: t("stack.title"),
    subtitle: t("stack.body", { branch }),
    label: "",
    initial: "",
    noField: true,
    submit: t("stack.submit"),
    picks: {
      label: t("stack.pick"),
      items: behind.map((b) => ({ id: b.name, label: b.name })),
      checked: free,
      status: (id) => (free.includes(id) ? {} : { hint: t("stack.elsewhere"), disabled: true }),
    },
  });
  if (answer?.picked?.length) await useOps.getState().restack(path, branch, old, next, answer.picked);
}

/** Où créer les PR / MR de la pile, et vers quoi. */
interface StackPulls {
  remote: string;
  kind: ProviderKind;
  url: string;
  repo: string;
  account: string;
  /** Cible de la branche du bas. */
  trunk: string;
  /** Branches distantes qui ont déjà une PR / MR ouverte. */
  open: Set<string>;
}

/** Délai laissé à la forge avant d'ouvrir la fenêtre sans proposer les PR / MR. */
const FORGE_WAIT = 5000;

/** De quoi créer les PR / MR de la pile ; `null` : pas de compte, plusieurs remotes, forge
 *  injoignable, liste incomplète, ou fork (la cible d'une PR doit être dans le dépôt visé). */
async function stackPulls(path: string, stack: StackPush[]): Promise<StackPulls | null> {
  const remote = stack[0].remote;
  const info = useGraph.getState().graphs[path]?.refs?.remotes.find((r) => r.name === remote);
  const { profiles, repoProfiles } = useProfiles.getState();
  const mark = info && remoteMarkOf(profiles, repoProfiles[path], info);
  if (!mark?.url || !mark.account || stack.some((b) => b.remote !== remote)) return null;
  const { provider: kind, url, repo, account } = mark;
  const read = Promise.all([api.listPulls(kind, url, repo, account), api.repoParent(kind, url, repo, account), api.remoteDefaultBranch(kind, url, repo, account)]);
  const late = new Promise<null>((done) => setTimeout(() => done(null), FORGE_WAIT));
  const got = await Promise.race([read, late]).catch(() => null);
  if (!got || got[0].truncated || got[1]) return null;
  return { remote, kind, url, repo, account, trunk: got[2], open: new Set(got[0].pulls.filter((p) => !p.fork).map((p) => p.sourceBranch)) };
}

/** Description d'une PR / MR, avec « Closes #12 » si la branche traite une issue ouverte (comme
 *  la fenêtre de création). */
async function closing(forge: StackPulls, branch: string, body: string): Promise<string> {
  const issue = issueOfBranch(branch, useApp.getState().settings.issueBranchPrefix ?? "");
  const found = issue && (await api.issueDetail(forge.kind, forge.url, forge.account, forge.repo, issue).catch(() => null));
  return found && found.state === "open" ? withCloses(body, found.number) : body;
}

/** Dépôts dont une pile est en train d'être poussée (lecture de la forge comprise, sans fenêtre). */
const pushing = new Set<string>();

/** Pousse la pile de `branch` après une confirmation qui dit ce que demande chaque branche, et
 *  crée sur demande les PR / MR qui manquent, chacune vers la branche du dessous. */
export async function pushStack(path: string, branch: string): Promise<boolean> {
  if (pushing.has(path)) return false;
  pushing.add(path);
  return pushOnce(path, branch).finally(() => pushing.delete(path));
}

async function pushOnce(path: string, branch: string): Promise<boolean> {
  const app = useApp.getState();
  const stack = await api.stack(path, branch).catch((e) => errorCode(e));
  if (typeof stack === "string") {
    useApp.setState({ error: stack, errorActions: null });
    return false;
  }
  if (stack.length < 2) {
    app.notify(t("stack.alone", { branch }));
    return false;
  }
  if (!(await useProfiles.getState().confirmIdentity(path))) return false;
  const forge = await stackPulls(path, stack);
  const term = forge?.kind === "gitlab" ? "mr" : "pr";
  const of = (name: string | null) => stack.find((b) => b.name === name);
  const target = (b: StackPush) => of(b.below)?.remoteBranch ?? forge?.trunk ?? "";
  const locked = (b: StackPush) => b.state === "behind" || b.state === "other";
  const forced = (b: StackPush) => b.state === "force" || b.state === "diverged";
  const missing = (b: StackPush) => !!forge && !locked(b) && of(b.below)?.state !== "other" && !forge.open.has(b.remoteBranch) && target(b) !== b.remoteBranch;
  const count = stack.filter(missing).length;
  const answer = await useDialogs.getState().input({
    repo: path,
    // Ouverte après la lecture de la forge : une fenêtre ouverte entre-temps n'est pas annulée.
    patient: true,
    title: t("stack.pushTitle"),
    subtitle: t(stack.some(forced) ? "stack.pushBodyForce" : "stack.pushBody"),
    label: "",
    initial: "",
    noField: true,
    submit: t("stack.pushSubmit"),
    picks: {
      label: t("stack.pushPick"),
      items: stack.map((b) => ({ id: b.name, label: b.remoteBranch === b.name ? b.name : `${b.name} → ${b.remote}/${b.remoteBranch}` })),
      // Pas d'office : écraser des commits jamais repris, ou recréer une branche supprimée du
      // serveur (souvent après le merge de sa PR / MR). Ni la branche par défaut de la forge,
      // inconnue de git quand le remote a été ajouté à la main.
      checked: stack.filter((b) => !locked(b) && b.state !== "diverged" && b.state !== "gone" && b.remoteBranch !== forge?.trunk).map((b) => b.name),
      status: (id, _value, pulls) => {
        const b = of(id)!;
        const state = t(`stack.state.${b.state}`);
        if (locked(b)) return { hint: state, disabled: true };
        return pulls && missing(b) ? { hint: t(`stack.pullTo_${term}`, { state }), ref: target(b) } : { hint: state };
      },
    },
    ...(count ? { checkbox: { label: t(`stack.createPulls_${term}`, { count }), checked: false } } : {}),
  });
  const picked = stack.filter((b) => answer?.picked?.includes(b.name));
  if (picked.length === 0) return false;

  const todo = picked.filter((b) => b.state !== "upToDate");
  // « Réessayer » repart de la fenêtre : les branches déjà poussées y sont à jour, et les PR / MR
  // demandées ne sont pas oubliées en silence.
  const retry = () => void pushStack(path, branch);
  const failed = todo.length ? await useOps.getState().pushStack(path, todo.map((b) => ({ name: b.name, expected: forced(b) ? b.remoteSha : null })), retry) : [];
  if (!failed) return false;
  const errors = failed.map((f) => `${f.name} : ${errorMessage(t, f.error)}`);
  const onServer = (b: StackPush) => !failed.some((f) => f.name === b.name) && (b.state === "upToDate" || b.state === "behind" || picked.includes(b));
  const created: string[] = [];
  if (forge && answer?.checked) {
    // De bas en haut : la cible de chacune est déjà sur le serveur.
    for (const b of picked.filter((x) => missing(x) && onServer(x))) {
      const below = of(b.below);
      const base = target(b);
      try {
        // Pas de branche du dessous sur le serveur : rien à viser.
        if (below && !onServer(below) && (below.state === "new" || below.state === "gone")) throw "pull_branch_not_found";
        const draft = await api.pullDraft(path, b.name, `${forge.remote}/${base}`, forge.kind);
        const text = draftText(draft.commits, b.name, draft.template);
        const pull = await api.createPull(forge.kind, forge.url, forge.account, {
          sourceRepo: forge.repo,
          sourceBranch: b.remoteBranch,
          targetRepo: forge.repo,
          targetBranch: base,
          title: text.title,
          body: await closing(forge, b.name, text.body),
          draft: false,
          assignees: [],
          reviewers: [],
          labels: [],
        });
        created.push(pullRef(forge.kind, pull.number));
      } catch (e) {
        errors.push(`${b.name} : ${errorMessage(t, errorCode(e))}`);
      }
    }
    if (created.length) void usePullList.getState().ensure(forge, true);
  }
  const pushed = todo.filter((b) => !failed.some((f) => f.name === b.name)).map((b) => b.name);
  const said = [
    pushed.length ? t("stack.pushed", { count: pushed.length, branches: pushed.join(", ") }) : "",
    created.length ? t(`stack.created_${term}`, { count: created.length, pulls: created.join(", ") }) : "",
  ].filter(Boolean);
  if (errors.length) useApp.setState({ error: [...said, ...errors].join(" "), errorActions: null });
  else app.notify(said.join(" ") || t("stack.nothingToPush"));
  return errors.length === 0;
}
