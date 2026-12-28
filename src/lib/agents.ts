// Outils des agents (serveur MCP) côté interface : issue d'un appel, lecture des arguments, noms
// des outils. Les règles, les messages pour l'agent et le journal sont dans le backend
// (src-tauri/src/agent_rules.rs).

import i18n from "../i18n";
import type { AgentOutcome, AgentRefusal } from "./types";

export const ok = (data: Record<string, unknown>): AgentOutcome => ({ data });

/** Refus ou erreur : un code (le backend en fait une phrase pour l'agent), et des précisions. */
export const fail = (error: string, extra?: Record<string, unknown>): AgentRefusal => ({ error, ...(extra ? { extra } : {}) });

/** Chaîne non vide d'un argument, ou `null`. */
export function str(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** Chemin relatif sûr (pas de `..`, pas absolu), avec des `/`. */
export function safeRelative(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return !p.startsWith("/") && !/^[a-zA-Z]:/.test(p) && !p.split("/").some((part) => part === ".." || part === "");
}

/** Texte venu d'un agent ou du dépôt, ses caractères invisibles ou qui changent le sens de lecture
 *  écrits (`\\u{202e}`) : une confirmation dit ce qui sera fait, pas ce qu'un nom veut faire lire.
 *  Coupé à `max` caractères s'il est donné. Même liste que `is_hidden` (agent_rules.rs). */
export function explicit(text: string, max?: number): string {
  const cut = max !== undefined && [...text].length > max ? `${[...text].slice(0, max).join("")}…` : text;
  return cut.replace(/[\p{Cc}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{e0000}-\u{e007f}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

/** Nom d'un outil pour les gens (« créer une branche », « push ») : jamais l'identifiant MCP brut. */
export function toolLabel(tool: string): string {
  return i18n.t(`agents.tools.${tool}`, { defaultValue: tool });
}

/** Une entrée du journal (résumé fait par le backend) : l'outil traduit, puis ses arguments (refs, chemins). */
export function actionText(tool: string, summary: string): { label: string; rest: string } {
  const own = summary === tool || summary.startsWith(`${tool} `);
  return { label: toolLabel(tool), rest: own ? summary.slice(tool.length).trim() : summary };
}
