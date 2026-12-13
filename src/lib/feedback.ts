// « Signaler un bug » / « Proposer une amélioration » : une issue sur le dépôt de GitGR.
//
// Avec un compte github.com connecté, la fenêtre « Nouvelle issue » s'ouvre sur ce dépôt ; sans,
// le navigateur s'ouvre sur la page de création de l'issue, déjà remplie. Rien de personnel
// n'est ajouté d'office (ni chemin, ni nom de dépôt) : version de GitGR, paquet, système et
// version de Git, dans un texte que l'utilisateur voit et modifie avant l'envoi.

import type { TFunction } from "i18next";
import { api } from "./api";
import { instanceHost, linkedAccounts } from "./providers";
import type { InstallKind, IssueTemplate, Profile, SystemInfo } from "./types";

export const FEEDBACK_REPO = "GaetanRAYNAUD/GitGR";
export const FEEDBACK_INSTANCE = "https://github.com";

export type FeedbackKind = "bug" | "idea";
export const FEEDBACK_KINDS: FeedbackKind[] = ["bug", "idea"];

/** Ce que le rapport de bug dit de l'installation. */
export interface FeedbackEnv {
  version: string;
  install: InstallKind | null;
  system: SystemInfo | null;
  git: string | null;
}

/** Le modèle d'un type : titre vide, texte à compléter, étiquette (posée par GitHub seulement
 *  pour les membres du dépôt, ignorée sinon). */
export function feedbackTemplate(t: TFunction, kind: FeedbackKind, env: FeedbackEnv): IssueTemplate {
  if (kind === "idea") {
    return { name: t("feedback.kinds.idea"), title: "", labels: ["enhancement"], body: [`## ${t("feedback.need")}`, "", "", `## ${t("feedback.proposal")}`, "", ""].join("\n") };
  }
  const unknown = t("feedback.unknown");
  const install = env.install && env.install !== "none" ? env.install : t("feedback.dev");
  // « Windows 11 (64-bit) (x86_64) » : l'architecture seulement si le système ne la dit pas déjà.
  const system = env.system ? (/bit|x86|arm|aarch/i.test(env.system.os) ? env.system.os : `${env.system.os} (${env.system.arch})`) : unknown;
  const line = (name: string, value: string) => `- ${t("feedback.line", { name, value })}`;
  const body = [
    `## ${t("feedback.happens")}`,
    "",
    "",
    `## ${t("feedback.expected")}`,
    "",
    "",
    `## ${t("feedback.steps")}`,
    "1. ",
    "",
    `## ${t("feedback.env")}`,
    line("GitGR", `${env.version} (${install})`),
    line(t("feedback.system"), system),
    line("Git", env.git ?? unknown),
    "",
  ].join("\n");
  return { name: t("feedback.kinds.bug"), title: "", labels: ["bug"], body };
}

/** Page de création de l'issue sur GitHub, déjà remplie. */
export function feedbackIssueUrl(tpl: Pick<IssueTemplate, "title" | "body" | "labels">): string {
  const q = new URLSearchParams({ title: tpl.title, body: tpl.body });
  if (tpl.labels.length) q.set("labels", tpl.labels.join(","));
  return `${FEEDBACK_INSTANCE}/${FEEDBACK_REPO}/issues/new?${q.toString()}`;
}

/** Comptes github.com connectés aux profils : ceux qui peuvent créer l'issue. */
export const feedbackAccounts = (profiles: Profile[]) =>
  linkedAccounts(profiles)
    .map((l) => l.account)
    .filter((a) => a.kind === "github" && instanceHost(a.url) === instanceHost(FEEDBACK_INSTANCE));

/** Version, paquet, système : lus une fois (la version de Git vient de l'app). */
let envCache: Promise<Omit<FeedbackEnv, "git">> | null = null;
export async function feedbackEnv(git: string | null): Promise<FeedbackEnv> {
  envCache ??= Promise.all([api.installKind().catch(() => null), api.systemInfo().catch(() => null)]).then(([install, system]) => ({
    version: __APP_VERSION__,
    install,
    system,
  }));
  return { ...(await envCache), git };
}
