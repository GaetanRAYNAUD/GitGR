// Actions sur tous les dépôts d'un groupe : Fetch du groupe, Pull du groupe (avance rapide
// seulement), Push du groupe (branche courante). Un dépôt à la fois, ouvert ou non ; ceux qui échouent sont nommés à la fin.

import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { repoName, useApp } from "./app";
import { useOps } from "./ops";
import { useProfiles } from "./profiles";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Groupes dont une action est en cours (pas deux à la fois). */
const running = new Set<string>();

async function eachRepo(id: string, kind: "fetch" | "pull" | "push", run: (path: string) => Promise<unknown>) {
  // Un dépôt ouvert passe par la file des opérations : indicateur « en cours », pas d'autre
  // commande git lancée dessus en même temps, relu après. Un dépôt pas encore ouvert : la
  // commande seule (son graphe n'est pas chargé pour autant).
  const queued = (p: string) =>
    useApp.getState().tabs.includes(p)
      ? useOps
          .getState()
          .quiet(p, kind, () => run(p))
          .then((out) => {
            if (!out.ok) throw out.error;
          })
      : run(p);
  const app = useApp.getState();
  const g = app.groups.find((x) => x.id === id);
  if (!g || running.has(id)) return;
  running.add(id);
  const nameOf = (p: string) => {
    const r = useApp.getState().repos.find((x) => x.path === p);
    return r ? repoName(r) : (p.split(/[\\/]/).pop() ?? p);
  };
  app.notify(t(`groups.${kind}Running`, { name: g.name, count: g.repos.length }));
  const failed: string[] = [];
  try {
    for (const p of g.repos) {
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
  if (failed.length) useApp.getState().notify(t(`groups.${kind}Partial`, { name: g.name, count: failed.length, list: failed.join(" · ") }), true);
  else useApp.getState().notify(t(`groups.${kind}Done`, { name: g.name }));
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
