// Libellés d'un bisect : « bon » / « mauvais », ou les termes choisis au début (`--term-old` /
// `--term-new`, pour chercher un changement qui n'est pas un bug : une correction…).

import type { TFunction } from "i18next";
import type { BisectTerms } from "./types";

/** Noms que git refuse comme termes (ses sous-commandes de bisect). */
export const BISECT_RESERVED = ["help", "start", "skip", "next", "reset", "visualize", "view", "replay", "log", "run", "terms"];

const short = (sha: string) => sha.slice(0, 7);

/** Libellé d'un verdict (bouton du bandeau). */
export function verdictLabel(t: TFunction, terms: BisectTerms | null, verdict: "good" | "bad"): string {
  if (!terms) return t(verdict === "good" ? "bisect.good" : "bisect.bad");
  return verdict === "good" ? terms.old : terms.new;
}

/** Infobulle d'un verdict sur le commit à tester. */
export function verdictHint(t: TFunction, terms: BisectTerms | null, verdict: "good" | "bad", sha: string): string {
  if (!terms) return t(verdict === "good" ? "bisect.goodHint" : "bisect.badHint", { sha });
  return t("bisect.terms.hint", { sha, term: verdictLabel(t, terms, verdict) });
}

/** Entrée du menu d'un commit. */
export function verdictMenu(t: TFunction, terms: BisectTerms | null, verdict: "good" | "bad"): string {
  if (!terms) return t(verdict === "good" ? "bisect.markGood" : "bisect.markBad");
  return t("bisect.terms.mark", { term: verdictLabel(t, terms, verdict) });
}

/** Commande de la palette sur le commit à tester. */
export function verdictPalette(t: TFunction, terms: BisectTerms | null, verdict: "good" | "bad", sha: string): string {
  if (!terms) return t(verdict === "good" ? "palette.bisectGood" : "palette.bisectBad", { sha });
  return t("bisect.terms.palette", { sha, term: verdictLabel(t, terms, verdict) });
}

/** Marque d'un commit dans le graphe. */
export function markLabel(t: TFunction, terms: BisectTerms | null, mark: string): string {
  if (!terms || mark === "current" || mark === "skipped") return t(`bisect.mark.${mark}`);
  if (mark === "firstBad") return t("bisect.terms.firstMark", { term: terms.new });
  return mark === "good" ? terms.old : terms.new;
}

/** Il manque un verdict pour commencer : un ancien (`hasBad`), ou un nouveau. */
export function needText(t: TFunction, terms: BisectTerms | null, hasBad: boolean): string {
  if (!terms) return t(hasBad ? "bisect.needGood" : "bisect.needBad");
  return t(hasBad ? "bisect.terms.needOld" : "bisect.terms.needNew", { term: hasBad ? terms.old : terms.new });
}

export function bisectFound(t: TFunction, terms: BisectTerms | null, sha: string): string {
  return terms ? t("bisect.terms.found", { sha: short(sha), term: terms.new }) : t("bisect.found", { sha: short(sha) });
}

export function bisectAmbiguous(t: TFunction, terms: BisectTerms | null, list: string[]): string {
  const l = list.map(short).join(", ");
  return terms ? t("bisect.terms.ambiguous", { list: l, term: terms.new }) : t("bisect.ambiguous", { list: l });
}

export function bisectRunBody(t: TFunction, terms: BisectTerms | null): string {
  return terms ? t("bisect.terms.runBody", { old: terms.old, new: terms.new }) : t("bisect.runBody");
}

export function bisectRunHint(t: TFunction, terms: BisectTerms | null): string {
  return terms ? t("bisect.terms.runHint", { term: terms.new }) : t("bisect.runHint");
}
