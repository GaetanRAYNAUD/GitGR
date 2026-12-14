// Alerte de compte dans l'en-tête d'une section qui lit la forge (PR / MR, Issues, CI,
// Releases), visible même section repliée : token refusé (expiré, révoqué, absent du
// trousseau), ou aucun compte connecté pour les remotes. Un clic ouvre « Profils et comptes »
// sur les comptes du profil du remote concerné.

import { useTranslation } from "react-i18next";
import { errorMessage } from "../../lib/errors";
import { remoteProfile } from "../../lib/profiles";
import { PROVIDER_NAMES } from "../../lib/providers";
import { useGraph } from "../../store/graph";
import { useProfiles } from "../../store/profiles";
import type { PullContext } from "../../store/pullList";
import { Icon } from "../Icon";

/** Erreurs qui disent que le token du compte ne vaut plus rien : à reconnecter. */
const AUTH_ERRORS = new Set(["token_invalid", "token_missing", "token_unreadable"]);

/** Aussi les refus détaillés de la vérification d'un compte (`token_rejected:…`, `token_other_account:…`). */
export const isAuthError = (error: string | null | undefined) =>
  !!error && (AUTH_ERRORS.has(error) || error.startsWith("token_rejected:") || error.startsWith("token_other_account:"));

/** Ouvre « Profils et comptes » sur les comptes du profil qui sert pour ce remote (sinon la
 *  page telle quelle ; sans aucun profil, la création d'un profil). */
export function openRemoteAccounts(path: string, ctx: Pick<PullContext, "remote">) {
  const st = useProfiles.getState();
  const url = useGraph.getState().graphs[path]?.refs?.remotes.find((r) => r.name === ctx.remote)?.url ?? "";
  const profile = remoteProfile(st.profiles, st.repoProfiles[path], { name: ctx.remote, url }).profile;
  if (profile) useProfiles.setState({ pageSection: "accounts" });
  st.openPage(profile?.id ?? (st.profiles.length ? null : "new"));
}

/** `errors[i]` : dernière erreur de lecture pour `contexts[i]` (absente : rien à signaler). */
export function AccountAlert({ path, contexts, errors }: { path: string; contexts: PullContext[]; errors: (string | null | undefined)[] }) {
  const { t } = useTranslation();
  const expired = contexts.findIndex((c, i) => c.account && isAuthError(errors[i]));
  if (expired >= 0) {
    const ctx = contexts[expired];
    const label = `${errorMessage(t, errors[expired]!)} ${t("sidebar.accountReconnect", { provider: PROVIDER_NAMES[ctx.kind], remote: ctx.remote })}`;
    return (
      <button className="icon-btn account-alert danger-text" aria-label={label} title={label} onClick={() => openRemoteAccounts(path, ctx)}>
        <Icon name="alert" size={13} />
      </button>
    );
  }
  if (contexts.length && contexts.every((c) => !c.account)) {
    const label = t("sidebar.accountConnect", { provider: [...new Set(contexts.map((c) => PROVIDER_NAMES[c.kind]))].join(" / ") });
    return (
      <button className="icon-btn account-alert" aria-label={label} title={label} onClick={() => openRemoteAccounts(path, contexts[0])}>
        <Icon name="link" size={13} />
      </button>
    );
  }
  return null;
}
