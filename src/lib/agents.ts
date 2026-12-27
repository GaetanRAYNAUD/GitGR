// Outils des agents (serveur MCP) côté interface : issue d'un appel, lecture des arguments, noms
// des outils. Les règles, les messages pour l'agent et le journal sont dans le backend
// (src-tauri/src/agent_rules.rs).

import i18n from "../i18n";
import type { AgentOutcome } from "./types";

export const ok = (data: Record<string, unknown>): AgentOutcome => ({ data });

/** Refus ou erreur : un code (le backend en fait une phrase pour l'agent), et des précisions. */
export const fail = (error: string, extra?: Record<string, unknown>): AgentOutcome => ({ error, ...(extra ? { extra } : {}) });

/** Chaîne non vide d'un argument, ou `null`. */
export function str(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** Liste de chaînes non vides d'un argument (`null` : absente, vide ou mal formée). */
export function strings(args: Record<string, unknown>, key: string): string[] | null {
  const v = args[key];
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === "string" && x.trim() !== "")) return null;
  return v.map((x: string) => x.trim());
}

/** Chemin relatif sûr (pas de `..`, pas absolu), avec des `/`. */
export function safeRelative(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return !p.startsWith("/") && !/^[a-zA-Z]:/.test(p) && !p.split("/").some((part) => part === ".." || part === "");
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
