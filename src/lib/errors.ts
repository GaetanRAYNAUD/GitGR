import type { TFunction } from "i18next";
import i18n from "../i18n";

/** Message lisible pour une erreur du backend : un code connu (`not_a_repo`…) est traduit,
 *  tout autre texte (message brut de git) est affiché tel quel — jamais utilisé comme clé i18n,
 *  car `.` et `:` y sont des séparateurs. */
/** Codes suivis d'une autre erreur (`code:erreur`), traduite dans le message. */
const WITH_DETAIL = new Set(["review_comments_published", "token_rejected", "token_other_account", "autostash_kept", "fixup_ignored", "fixup_assumed"]);

export function errorMessage(t: TFunction, error: string): string {
  const key = `errors.${error}`;
  if (/^[a-z_]+$/.test(error)) return i18n.exists(key) ? t(key) : error;
  // `code:suite` : un code dont le message reprend une autre erreur (`{{detail}}`) ; seulement
  // ceux-là (`fatal: …` de git, `ci_dispatch_refused:` ont leur propre traitement).
  const m = /^([a-z_]+):([\s\S]*)$/.exec(error);
  if (m && WITH_DETAIL.has(m[1])) return t(`errors.${m[1]}`, { detail: errorMessage(t, m[2]) });
  return error;
}
