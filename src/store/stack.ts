// Branches empilées (`main` ← A ← B ← C) : quand la branche courante est réécrite (amend, ajout à
// un commit, message, squash, rebase…), celles qui étaient dessus restent sur les anciens
// commits. GitGR propose de les rejouer. La pile est déduite du graphe, rien n'est enregistré.

import i18n from "../i18n";
import { api } from "../lib/api";
import type { RefSnapshot } from "../lib/undo";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useOps } from "./ops";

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
