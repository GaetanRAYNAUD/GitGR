// Ouverture d'un dépôt jamais vu : si sa configuration lancerait des commandes (archive ou
// dossier reçu avec son `.git`), l'utilisateur décide avant que Git n'y soit exécuté.

import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import type { RepoEntry } from "../lib/types";
import { useDialogs } from "./dialogs";

const UNTRUSTED = "repo_untrusted:";

/** Comme `api.openRepo`, avec la question de confiance ; `null` : l'utilisateur n'ouvre pas. */
export async function openRepoAsking(path: string): Promise<RepoEntry | null> {
  try {
    return await api.openRepo(path);
  } catch (e) {
    const code = errorCode(e);
    if (!code.startsWith(UNTRUSTED)) throw e;
    const t = i18n.t.bind(i18n);
    const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
    const pick = await useDialogs.getState().choose({
      title: t("trust.title", { name }),
      body: t("trust.body"),
      code: path,
      output: code.slice(UNTRUSTED.length),
      choices: [{ id: "trust", label: t("trust.open"), danger: true }],
    });
    return pick === "trust" ? await api.openRepo(path, true) : null;
  }
}
