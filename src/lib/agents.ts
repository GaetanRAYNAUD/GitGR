// Serveur MCP des agents (cf. src-tauri/src/mcp.rs) : catégorie de chaque
// outil, résultats au format MCP, messages pour l'agent (en anglais) et pour le journal.

import i18n from "../i18n";
import { errorMessage } from "./errors";
import type { AgentLevel } from "./types";

/** Lecture, action courante, action destructive (confirmée au niveau « Actions courantes »). */
export type ToolKind = "read" | "write" | "destructive";

/** `show_in_gitgr` ne change rien au dépôt (il montre un commit ou un diff) : permis en lecture seule. */
const READ = ["status", "log", "show_commit", "diff", "branches", "stashes", "tags", "remotes", "blame", "profile", "pulls", "ci_runs", "ci_jobs", "ci_wait", "ci_log", "show_in_gitgr"];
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
  "stage_lines",
  "create_pull",
  "ci_retry",
];
const DESTRUCTIVE = ["discard", "delete_branch", "drop_stash", "rebase", "ci_play", "ci_dispatch", "ci_cancel"];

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
  cancelled: "Cancelled by the agent.",
  tag_force: "`tag` cannot be combined with `force_with_lease`: GitGR never overwrites a tag on the remote.",
  remote_tag_differs: "The remote already has a tag with this name on another commit: GitGR does not overwrite it.",
  no_remote: "The repository has no remote.",
  unknown_remote: "No such remote in this repository.",
  no_forge: "This remote is not on GitHub or GitLab (or on an instance GitGR does not know).",
  no_account: "No GitHub / GitLab account for this remote in the repository's GitGR profile: ask the user to add one (Settings › Profiles).",
  unknown_reviewer: "These reviewers are not among the people GitGR knows for this repository.",
  same_branch: "The source and target branches are the same.",
  line_not_changed: "One of these lines is not a changed line of the file (check the numbers with `diff`).",
  no_changes: "This file has no such changes.",
  run_or_job: "Give either `run` or `job`.",
  unknown_job: "No such job in this CI run.",
  job_not_manual: "This job is not waiting to be started by hand.",
  manual_jobs_gitlab_only: "Only GitLab has manual jobs.",
  unknown_workflow: "Give `workflow`: one of `available` (GitHub workflows that can be started by hand on this branch, with their inputs).",
  workflow_github_only: "`workflow` is for GitHub only: GitLab starts the whole pipeline.",
  variables_gitlab_only: "`variables` is for GitLab only: use `inputs`.",
  commit_not_shown: "GitGR could not show this commit in the graph (hidden by a filter, or not loaded).",
};

/** Résultat d'erreur : code de GitGR et phrase en anglais pour l'agent. */
export function fail(raw: string, extra?: Record<string, unknown>): ToolResult {
  // Refus de la forge : son texte dit ce qui manque (paramètre, branche…).
  const refused = /^(ci_dispatch_refused):([\s\S]*)$/.exec(raw);
  const code = refused?.[1] ?? raw;
  const message = [AGENT_ERRORS[code] ?? englishError(code), refused?.[2]].filter(Boolean).join(" ");
  // Les précisions aussi dans le texte : certains clients ne montrent que lui à l'agent.
  const more = extra ? `\n${JSON.stringify(extra)}` : "";
  return {
    content: [{ type: "text", text: (message === code ? code : `${code}: ${message}`) + more }],
    structuredContent: { error: code, message, ...extra },
    isError: true,
  };
}

function englishError(code: string): string {
  return errorMessage(i18n.getFixedT("en"), code);
}

/** Texte long découpé par lignes, au plus `max` caractères à partir de la ligne `offset`
 *  (comme `page` de mcp.rs). */
export function pageText(text: string, offset: number, max = 40_000): { text: string; totalLines: number; truncated: boolean; nextOffset: number | null } {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  let out = "";
  let next: number | null = null;
  for (let i = offset; i < lines.length; i++) {
    if (out.length + lines[i].length + 1 > max && out) {
      next = i;
      break;
    }
    out += lines[i] + "\n";
  }
  return { text: out, totalLines: lines.length, truncated: next !== null, nextOffset: next };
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

/** Identifiant d'exécution ou de job (entier positif), ou `null`. */
export function idOf(args: Record<string, unknown>, key: string): number | null {
  const n = args[key];
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Objet « nom → valeur » d'un argument : vide s'il est absent, `null` s'il est mal formé. */
export function record(args: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const v = args[key] ?? {};
  return typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Valeur d'un paramètre de CI en texte. */
export const asText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/** Chemin relatif sûr (pas de `..`, pas absolu), avec des `/`. */
export function safeRelative(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return !p.startsWith("/") && !/^[a-zA-Z]:/.test(p) && !p.split("/").some((part) => part === ".." || part === "");
}

/** Nom d'un outil pour les gens (« créer une branche », « push ») : jamais l'identifiant MCP brut. */
export function toolLabel(tool: string): string {
  return i18n.t(`agents.tools.${tool}`, { defaultValue: tool });
}

/** Une entrée du journal (`summarize`) : l'outil traduit, puis ses arguments (refs, chemins). */
export function actionText(tool: string, summary: string): { label: string; rest: string } {
  const own = summary === tool || summary.startsWith(`${tool} `);
  return { label: toolLabel(tool), rest: own ? summary.slice(tool.length).trim() : summary };
}

/** Résumé d'un appel pour le journal et les messages : outil et arguments principaux, jamais un
 *  contenu de fichier (le message de commit, si : c'est ce qu'on veut retrouver). */
export function summarize(tool: string, args: Record<string, unknown>): string {
  const paths = strings(args, "paths") ?? strings(args, "commits") ?? strings(args, "lines");
  const parts = [
    str(args, "message")?.split("\n")[0],
    str(args, "title"),
    str(args, "path"),
    // Jamais les paramètres ni les variables d'un lancement : ils peuvent être secrets.
    str(args, "workflow"),
    idOf(args, "run") && `#${idOf(args, "run")}`,
    idOf(args, "job") && `job ${idOf(args, "job")}`,
    str(args, "commit"),
    str(args, "target"),
    str(args, "branch"),
    str(args, "onto"),
    str(args, "name"),
    str(args, "rev"),
    str(args, "tag"),
    str(args, "remote"),
    str(args, "stash"),
    str(args, "mode"),
    args.force_with_lease === true ? "--force-with-lease" : null,
    args.amend === true ? "--amend" : null,
    paths && (paths.length > 3 ? `${paths.slice(0, 3).join(", ")} (+${paths.length - 3})` : paths.join(", ")),
  ].filter(Boolean);
  return parts.length ? `${tool} ${parts.join(" ")}` : tool;
}
