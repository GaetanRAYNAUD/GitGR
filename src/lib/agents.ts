// Serveur MCP des agents (cf. src-tauri/src/mcp.rs, docs/cadrage-mcp.md) : catégorie de chaque
// outil, résultats au format MCP, messages pour l'agent (en anglais) et pour le journal.

import i18n from "../i18n";
import { errorMessage } from "./errors";
import type { AgentLevel } from "./types";

/** Lecture, action courante, action destructive (confirmée au niveau « Actions courantes »). */
export type ToolKind = "read" | "write" | "destructive";

const READ = ["status", "log", "show_commit", "diff", "branches", "stashes", "tags", "remotes", "blame", "profile"];
const WRITE = [
  "stage",
  "unstage",
  "commit",
  "fetch",
  "pull",
  "push",
  "checkout",
  "create_branch",
  "create_tag",
  "stash",
  "stash_pop",
  "merge",
  "cherry_pick",
  "mark_resolved",
  "continue_operation",
  "abort_operation",
  "undo",
  "reset",
];
const DESTRUCTIVE = ["discard", "delete_branch", "drop_stash", "rebase"];

/** Tous les outils, dans l'ordre de `tools/list`. */
export const AGENT_TOOLS = [...READ, ...WRITE, ...DESTRUCTIVE];

/** Catégorie d'un appel : selon l'outil, et ses arguments pour ceux qui ne sont destructifs
 *  qu'en partie (`reset` hard, push `force_with_lease`) ; `null` : outil inconnu. L'amend d'un
 *  commit déjà poussé est vérifié à part (il faut lire le dépôt). */
export function toolKind(tool: string, args: Record<string, unknown>): ToolKind | null {
  if (READ.includes(tool)) return "read";
  if (DESTRUCTIVE.includes(tool)) return "destructive";
  if (tool === "reset" && args.mode === "hard") return "destructive";
  if (tool === "push" && args.force_with_lease === true) return "destructive";
  if (WRITE.includes(tool)) return "write";
  return null;
}

/** Ce que le niveau permet : faire, demander à l'utilisateur, ou refuser. */
export function decide(level: AgentLevel, kind: ToolKind): "run" | "confirm" | "deny" {
  if (kind === "read") return "run";
  if (level === "read") return "deny";
  if (kind === "destructive" && level === "common") return "confirm";
  return "run";
}

/** Résultat d'outil de MCP (`CallToolResult`). */
export interface ToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export function ok(data: Record<string, unknown>): ToolResult {
  // Texte de la réponse : le texte d'un diff tel quel (plus lisible), le reste en JSON.
  const text = typeof data.text === "string" && Object.keys(data).every((k) => ["text", "totalLines", "truncated", "nextOffset"].includes(k))
    ? data.text + (data.truncated ? `\n[truncated: ${data.totalLines} lines in all; call again with offset=${data.nextOffset} for more]` : "")
    : JSON.stringify(data, null, 1);
  return { content: [{ type: "text", text }], structuredContent: data };
}

/** Messages des refus et erreurs propres aux agents (ceux de git viennent de `errors.*`). */
const AGENT_ERRORS: Record<string, string> = {
  disabled: "Agents are disabled in GitGR: ask the user to enable them in Settings › Agents.",
  refused_by_user: "The user refused this action in GitGR.",
  repo_refused: "The user did not allow agents in this repository.",
  not_allowed: "GitGR's agent access level does not allow this action (read only). The user can change it in Settings › Agents.",
  missing_argument: "A required argument is missing or empty.",
  invalid_argument: "An argument is not valid.",
  unknown_tool: "Unknown tool.",
  unknown_ref: "No such branch or commit.",
  nothing_to_undo: "The last undoable action in this repository is not an agent's (or there is none).",
  not_conflicted: "These files are not in conflict.",
};

/** Résultat d'erreur : code de GitGR et phrase en anglais pour l'agent. */
export function fail(code: string, extra?: Record<string, unknown>): ToolResult {
  const message = AGENT_ERRORS[code] ?? englishError(code);
  return {
    content: [{ type: "text", text: message === code ? code : `${code}: ${message}` }],
    structuredContent: { error: code, message, ...extra },
    isError: true,
  };
}

function englishError(code: string): string {
  return errorMessage(i18n.getFixedT("en"), code);
}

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

/** Résumé d'un appel pour le journal et les messages : outil et arguments principaux, jamais un
 *  contenu de fichier (le message de commit, si : c'est ce qu'on veut retrouver). */
export function summarize(tool: string, args: Record<string, unknown>): string {
  const paths = strings(args, "paths") ?? strings(args, "commits");
  const parts = [
    str(args, "message")?.split("\n")[0],
    str(args, "target"),
    str(args, "branch"),
    str(args, "onto"),
    str(args, "name"),
    str(args, "rev"),
    str(args, "remote"),
    str(args, "stash"),
    str(args, "mode"),
    args.force_with_lease === true ? "--force-with-lease" : null,
    args.amend === true ? "--amend" : null,
    paths && (paths.length > 3 ? `${paths.slice(0, 3).join(", ")} (+${paths.length - 3})` : paths.join(", ")),
  ].filter(Boolean);
  return parts.length ? `${tool} ${parts.join(" ")}` : tool;
}
