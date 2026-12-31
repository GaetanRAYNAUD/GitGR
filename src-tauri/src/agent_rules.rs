//! Règles des agents (cf. mcp.rs) : ce qu'un appel a le droit de faire, ce que l'agent lit en
//! réponse et ce qui en est noté au journal.
//!
//! Rien ici ne dépend de la fenêtre. `check` est la porte de chaque appel : refusé, à faire
//! autoriser (`Ask`) ou prêt, avec ou sans confirmation (`Ready`). L'interface pose les
//! questions, puis repasse par `check` après une autorisation : une réponse ne donne jamais
//! l'accès elle-même. Les règles (`Rules`) viennent de l'appelant : seule l'interface connaît
//! les autorisations « jusqu'à la fermeture » et les réglages qui viennent de changer.

use crate::agent_forge::{Refusal, text};
use crate::git::toplevel;
use crate::mcp::Kind;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

/// Niveau d'accès. Une valeur inconnue (état modifié à la main) vaut le plus bas.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Common,
    All,
    #[serde(other)]
    Read,
}

/// Réglages des agents, autorisations de la session comprises.
#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Rules {
    enabled: bool,
    level: Option<Level>,
    /// Dépôts autorisés.
    repos: Vec<String>,
    /// Dépôts principaux dont tous les worktrees sont autorisés.
    worktrees: Vec<String>,
    /// Niveau propre à un dépôt.
    repo_levels: HashMap<String, Level>,
}

impl Rules {
    /// Réglages enregistrés (state.json) : ce qui est autorisé « Toujours ».
    pub fn from_settings(settings: &Map<String, Value>) -> Self {
        let get = |key: &str| settings.get(key).cloned().unwrap_or_default();
        Rules {
            enabled: get("agentsEnabled") == true,
            level: serde_json::from_value(get("agentsLevel")).unwrap_or(Some(Level::Read)),
            repos: serde_json::from_value(get("agentRepos")).unwrap_or_default(),
            worktrees: serde_json::from_value(get("agentWorktrees")).unwrap_or_default(),
            // Un par un : un niveau illisible ne fait pas oublier la lecture seule des autres.
            repo_levels: get("agentRepoLevels").as_object().map(|m| m.iter().map(|(k, v)| (k.clone(), serde_json::from_value(v.clone()).unwrap_or(Level::Read))).collect()).unwrap_or_default(),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }
}

/// Chemin comparable : git ne rend pas toujours la même casse ni les mêmes séparateurs sous Windows.
fn path_key(p: &str) -> String {
    let s = p.replace('\\', "/");
    let s = s.trim_end_matches('/');
    let b = s.as_bytes();
    if s.starts_with("//") || (b.len() > 1 && b[0].is_ascii_alphabetic() && b[1] == b':') { s.to_lowercase() } else { s.to_string() }
}

fn same_path(a: &str, b: &str) -> bool {
    path_key(a) == path_key(b)
}

/// Accès à un dépôt. Les écrans ont la même règle sans aller-retour (`src/lib/agentAccess.ts`) :
/// les deux côtés partagent les cas de agentAccess.cases.json.
#[derive(PartialEq, Debug)]
struct Access {
    /// Autorisé en son nom.
    direct: bool,
    /// Dépôt principal qui autorise `root`, un de ses worktrees.
    via: Option<String>,
    level: Level,
}

fn access(rules: &Rules, root: &str, main: Option<&str>) -> Access {
    let direct = rules.repos.iter().any(|r| r == root);
    let via = main.filter(|m| !direct && !same_path(m, root) && rules.worktrees.iter().any(|w| same_path(w, m)));
    let own = rules.repo_levels.get(root);
    let inherited = || via.and_then(|m| rules.repo_levels.iter().find(|(p, _)| same_path(p, m)).map(|(_, l)| l));
    let level = own.or_else(inherited).copied().or(rules.level).unwrap_or(Level::Common);
    Access { direct, via: via.map(str::to_string), level }
}

/// Dépôt principal de `root` (lui-même s'il n'est pas un worktree) ; `None` si git ne le dit pas,
/// ou si `root` n'est pas dans sa liste (submodule).
pub fn main_of(root: &str) -> Option<String> {
    let list = crate::worktrees::list(Path::new(root)).ok()?;
    list.iter().any(|w| w.current).then(|| list.iter().find(|w| w.main).map(|w| w.path.clone())).flatten()
}

// ---------------------------------------------------------------------------
// Porte de chaque appel
// ---------------------------------------------------------------------------

/// Ce qu'un appel peut faire.
#[derive(Serialize, PartialEq, Debug)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Gate {
    /// Refusé (`root` : dépôt, s'il a été trouvé).
    Refused { root: Option<String>, error: String },
    /// Dépôt à faire autoriser par l'utilisateur.
    Ask {
        root: String,
        /// Son dépôt principal, tel que git le nomme.
        main: Option<String>,
        /// Racine de ce dépôt principal quand `root` en est un worktree (absente s'il est nu :
        /// aucun outil n'y agit).
        main_root: Option<String>,
        /// L'appel en une ligne.
        summary: String,
    },
    Ready {
        root: String,
        /// Dépôt principal qui autorise ce worktree.
        via: Option<String>,
        /// Lecture : ne change rien au dépôt.
        read: bool,
        /// Action destructive, à confirmer.
        confirm: bool,
    },
}

/// Catégorie d'un appel : selon l'outil, et ses arguments pour ceux qui ne sont destructifs
/// qu'en partie. L'amend d'un commit déjà poussé est vu par `check` (il faut lire le dépôt).
fn kind_of(tool: &str, args: &Value) -> Option<Kind> {
    // Tout mode autre que ceux qui gardent les fichiers (vide : `mixed`) : une orthographe non
    // reconnue ici ne doit pas être faite sans confirmation.
    let mode = &args["mode"];
    let hard = tool == "reset" && !mode.is_null() && !mode.as_str().is_some_and(|m| ["", "soft", "mixed"].contains(&m.trim()));
    let force = tool == "push" && args["force_with_lease"] == true;
    // Un job choisi peut être un déploiement ; les jobs en échec d'une exécution, non demandés.
    let job = tool == "ci_retry" && !args["job"].is_null();
    if hard || force || job { Some(Kind::Destructive) } else { crate::mcp::kind(tool) }
}

#[derive(PartialEq, Debug)]
enum Verdict {
    Run,
    Confirm,
    Deny,
}

/// Ce que le niveau permet : faire, demander à l'utilisateur, ou refuser.
fn decide(level: Level, kind: Kind) -> Verdict {
    match (level, kind) {
        (_, Kind::Read) => Verdict::Run,
        (Level::Read, _) => Verdict::Deny,
        (Level::Common, Kind::Destructive) => Verdict::Confirm,
        _ => Verdict::Run,
    }
}

/// Chemin réseau ou de périphérique de Windows (`\\hôte\partage`, `//hôte/partage`, `\\?\…`).
fn is_network_path(path: &str) -> bool {
    let p = path.trim_start().replace('/', "\\");
    cfg!(windows) && (p.starts_with("\\\\") || p.starts_with("\\??\\"))
}

/// `path` est-il `root`, ou dedans ? Comparés comme du texte (aucun accès au disque), sans `..`.
fn is_under(path: &str, root: &str) -> bool {
    let norm = |p: &str| p.trim().replace('\\', "/").trim_end_matches('/').to_lowercase();
    let (p, r) = (norm(path), norm(root));
    !p.split('/').any(|c| c == "..") && p.strip_prefix(&r).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Vérifie un appel : agents activés, outil et arguments connus, dépôt autorisé, niveau.
pub fn check(rules: &Rules, tool: &str, args: &Value) -> Gate {
    let refused = |root: Option<&str>, error: &str| Gate::Refused { root: root.map(str::to_string), error: error.into() };
    if !rules.enabled {
        return refused(None, "disabled");
    }
    let Some(mut kind) = kind_of(tool, args) else { return refused(None, "unknown_tool") };
    let Some(repo) = text(args, "repo") else { return refused(None, "missing_argument") };
    // Avant toute confirmation : un tag ne se pousse jamais en force.
    if tool == "push" && !args["tag"].is_null() && args["force_with_lease"] == true {
        return refused(None, "tag_force");
    }
    // Avant tout accès au disque : ouvrir `\\hôte\partage` enverrait à cet hôte l'empreinte du mot
    // de passe Windows. Seulement sous un dépôt déjà autorisé.
    if is_network_path(repo) && !rules.repos.iter().chain(&rules.worktrees).any(|r| is_under(repo, r)) {
        return refused(None, "repo_network_path");
    }
    let root = match toplevel(Path::new(repo)) {
        Ok(p) => p.to_string_lossy().to_string(),
        // Hors d'un dépôt autorisé, la même réponse pour tout : l'agent n'a pas à savoir quels
        // dossiers existent sur le disque.
        Err(e) => return refused(None, if rules.repos.iter().chain(&rules.worktrees).any(|r| is_under(repo, r)) { &e } else { "not_a_repo" }),
    };
    // Relu à chaque fois : un dossier supprimé puis recréé peut appartenir à un autre dépôt.
    let main = if rules.repos.contains(&root) { None } else { main_of(&root) };
    let access = access(rules, &root, main.as_deref());
    if !access.direct && access.via.is_none() {
        let main_root = main.as_deref().filter(|m| !same_path(m, &root)).and_then(|m| toplevel(Path::new(m)).ok());
        return Gate::Ask { main, main_root: main_root.map(|p| p.to_string_lossy().to_string()), summary: summarize(tool, args), root };
    }
    let dir = Path::new(&root);
    if tool == "commit" && args["amend"] == true && crate::mcp::head_pushed(dir) {
        kind = Kind::Destructive;
    }
    let verdict = decide(access.level, kind);
    if verdict == Verdict::Deny {
        return refused(Some(&root), "not_allowed");
    }
    Gate::Ready { via: access.via, read: kind == Kind::Read, confirm: verdict == Verdict::Confirm, root }
}

// ---------------------------------------------------------------------------
// Réponse à l'agent
// ---------------------------------------------------------------------------

/// Issue d'un appel : ses données, ou son refus.
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Outcome {
    Done { data: Value },
    Failed(Refusal),
}

/// Résultat réussi (`CallToolResult`). Texte : celui d'un diff tel quel (plus lisible), le
/// reste en JSON.
pub fn tool_ok(data: Value) -> Value {
    let page = data.as_object().filter(|o| o.keys().all(|k| ["text", "totalLines", "truncated", "nextOffset"].contains(&k.as_str())));
    let text = match page.and_then(|o| o.get("text")).and_then(Value::as_str) {
        Some(text) if data["truncated"] == true => {
            format!("{text}\n[truncated: {} lines in all; call again with offset={} for more]", data["totalLines"], data["nextOffset"])
        }
        Some(text) => text.to_string(),
        None => serde_json::to_string_pretty(&data).unwrap_or_default(),
    };
    json!({ "content": [{ "type": "text", "text": text }], "structuredContent": data })
}

/// Code d'une erreur, et la suite donnée par la forge quand elle refuse un lancement (elle dit
/// ce qui manque : paramètre, branche…).
fn code_of(raw: &str) -> (&str, Option<&str>) {
    match raw.split_once(':') {
        Some((code @ "ci_dispatch_refused", rest)) => (code, Some(rest.trim()).filter(|r| !r.is_empty())),
        _ => (raw, None),
    }
}

/// Résultat d'erreur : code de GitGR et phrase en anglais pour l'agent.
pub fn tool_fail(raw: &str, extra: Option<&Value>) -> Value {
    let (code, rest) = code_of(raw);
    let mut message = agent_error(code).map(str::to_string).unwrap_or_else(|| english(code));
    if let Some(rest) = rest {
        message = format!("{message} {rest}");
    }
    let mut text = if message == code { message.clone() } else { format!("{code}: {message}") };
    let mut structured = Map::from_iter([("error".to_string(), json!(code)), ("message".to_string(), json!(message))]);
    // Les précisions aussi dans le texte : certains clients ne montrent que lui à l'agent.
    if let Some(extra) = extra {
        text = format!("{text}\n{extra}");
        structured.extend(extra.as_object().cloned().unwrap_or_default());
    }
    json!({ "content": [{ "type": "text", "text": text }], "structuredContent": structured, "isError": true })
}

/// Messages des refus et erreurs propres aux agents (ceux de git viennent de `errors.*`).
fn agent_error(code: &str) -> Option<&'static str> {
    Some(match code {
        "disabled" => "Agents are disabled in GitGR: ask the user to enable them in Settings › Agents.",
        "app_not_running" => "GitGR is closed and this needs it: ask the user to open GitGR, then call again.",
        "repo_needs_app" => "GitGR is closed and this path is not a repository allowed « Always »: check the path, ask the user to open GitGR, then call again so that they can allow it.",
        "confirm_needs_app" => "GitGR is closed and this action must be confirmed by the user: ask them to open GitGR, then call again.",
        "identity_needs_app" => "GitGR is closed and the repository's profile does not match its remote: ask the user to open GitGR, then call again so that they can choose the profile.",
        "passphrase_needs_app" => "GitGR is closed and a key needs its passphrase: ask the user to open GitGR, then call again so that they can type it.",
        "repo_busy" => "Another agent is still working in this repository: nothing was done, try again later.",
        "sensitive_content" => "The staged changes look like they contain a secret, a `.env` file or a large file outside Git LFS (see `found`): nothing was committed. Tell the user what was found and ask them: unstage these files, or let the user commit them in GitGR. Do not commit them another way.",
        "refused_by_user" => "The user refused this action in GitGR.",
        "repo_refused" => "The user did not allow agents in this repository.",
        "repo_network_path" => "This is a network path: GitGR only opens one for an agent once the user has allowed that repository.",
        "not_allowed" => "GitGR's agent access level does not allow this action (read only). The user can change it in Settings › Agents.",
        "missing_argument" => "A required argument is missing or empty.",
        "invalid_argument" => "An argument is not valid.",
        "unknown_tool" => "Unknown tool.",
        "unknown_ref" => "No such branch or commit.",
        "branch_changed" => "The current branch changed before the action could run: nothing was done. Check with `status`, then call again.",
        "confirm_again" => "The access level or the repository changed meanwhile and this action must now be confirmed by the user: nothing was done, call again.",
        "nested_repo" => "One of these folders is itself a Git repository: GitGR does not delete it with its history.",
        "job_not_failed" => "This job neither failed nor was canceled: GitGR does not run it again for an agent.",
        "nothing_to_undo" => "The last undoable action in this repository is not an agent's (or there is none).",
        "not_conflicted" => "These files are not in conflict.",
        "cancelled" => "Cancelled by the agent.",
        "tag_force" => "`tag` cannot be combined with `force_with_lease`: GitGR never overwrites a tag on the remote.",
        "remote_tag_differs" => "The remote already has a tag with this name on another commit: GitGR does not overwrite it.",
        "no_remote" => "The repository has no remote.",
        "unknown_remote" => "No such remote in this repository.",
        "no_forge" => "This remote is not on GitHub or GitLab (or on an instance GitGR does not know).",
        "no_account" => "No GitHub / GitLab account for this remote in the repository's GitGR profile: ask the user to add one (Settings › Profiles).",
        "unknown_reviewer" => "These reviewers are not among the people GitGR knows for this repository.",
        "same_branch" => "The source and target branches are the same.",
        "line_not_changed" => "One of these lines is not a changed line of the file (check the numbers with `diff`).",
        "no_changes" => "This file has no such changes.",
        "run_or_job" => "Give either `run` or `job`.",
        "unknown_job" => "No such job in this CI run.",
        "job_not_manual" => "This job is not waiting to be started by hand.",
        "manual_jobs_gitlab_only" => "Only GitLab has manual jobs.",
        "unknown_workflow" => "Give `workflow`: one of `available` (GitHub workflows that can be started by hand on this branch, with their inputs).",
        "workflow_github_only" => "`workflow` is for GitHub only: GitLab starts the whole pipeline.",
        "variables_gitlab_only" => "`variables` is for GitLab only: use `inputs`.",
        "commit_not_shown" => "GitGR could not show this commit in the graph (hidden by a filter, or not loaded).",
        _ => return None,
    })
}

/// Textes anglais de l'interface : ses messages d'erreur servent aussi aux agents.
fn locale() -> &'static Value {
    static EN: OnceLock<Value> = OnceLock::new();
    EN.get_or_init(|| serde_json::from_str(include_str!("../../src/i18n/locales/en.json")).unwrap_or_default())
}

/// Codes suivis d'une autre erreur (`code:erreur`), reprise dans leur message (cf. `errorMessage`,
/// src/lib/errors.ts).
const WITH_DETAIL: &[&str] = &["review_comments_published", "token_rejected", "token_other_account", "autostash_kept", "fixup_ignored", "fixup_assumed"];

/// Phrase anglaise d'un code d'erreur ; un texte de git est rendu tel quel.
fn english(error: &str) -> String {
    let known = |code: &str| locale()["errors"][code].as_str();
    if let Some(message) = known(error) {
        return message.to_string();
    }
    match error.split_once(':') {
        Some((code, detail)) if WITH_DETAIL.contains(&code) => known(code).map(|m| m.replace("{{detail}}", &english(detail))),
        _ => None,
    }
    .unwrap_or_else(|| error.to_string())
}

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

/// Caractère invisible, ou qui change le sens de lecture : un texte montré à l'utilisateur ne doit
/// pas pouvoir s'en servir pour se faire passer pour autre chose.
pub(crate) fn is_hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
}

/// Texte montré dans une question, ses caractères invisibles écrits (`\\u{202e}`).
pub(crate) fn explicit(v: &str) -> String {
    v.chars().map(|c| if is_hidden(c) { c.escape_unicode().to_string() } else { c.to_string() }).collect()
}

/// Texte d'un agent, sans caractère invisible et coupé à `max` caractères.
fn plain(text: &str, max: usize) -> String {
    let clean: Vec<char> = text.chars().filter(|c| !is_hidden(*c)).collect();
    if clean.len() > max { clean[..max].iter().chain(&['…']).collect() } else { clean.into_iter().collect() }
}

/// Résumé d'un appel pour le journal et les messages : outil et arguments principaux, jamais un
/// contenu de fichier (le message de commit, si : c'est ce qu'on veut retrouver) ni les
/// paramètres ou variables d'un lancement de CI (ils peuvent être secrets). Seulement les
/// arguments que l'outil déclare : les autres ne servent qu'à y glisser un texte.
pub fn summarize(tool: &str, args: &Value) -> String {
    let known = crate::mcp::arguments(tool);
    let args: Map<String, Value> = args.as_object().into_iter().flatten().filter(|(k, _)| known.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect();
    let args = &Value::Object(args);
    let word = |key: &str| text(args, key).map(str::to_string);
    let number = |key: &str| args.get(key).and_then(Value::as_u64).filter(|n| *n > 0);
    let list = |key: &str| {
        let items: Option<Vec<&str>> = args.get(key)?.as_array()?.iter().map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty())).collect();
        items.filter(|l| !l.is_empty())
    };
    let mut parts = vec![tool.to_string()];
    parts.extend(text(args, "message").and_then(|m| m.lines().next()).map(str::to_string));
    parts.extend(["title", "path", "workflow"].into_iter().filter_map(word));
    parts.extend(number("run").map(|n| format!("#{n}")));
    parts.extend(number("job").map(|n| format!("job {n}")));
    parts.extend(["commit", "target", "branch", "onto", "name", "rev", "tag", "remote", "stash", "mode"].into_iter().filter_map(word));
    parts.extend([("force_with_lease", "--force-with-lease"), ("amend", "--amend")].into_iter().filter(|(k, _)| args[*k] == true).map(|(_, flag)| flag.to_string()));
    parts.extend(["paths", "commits", "lines"].into_iter().find_map(list).map(|l| match l.len() {
        0..=3 => l.join(", "),
        n => format!("{} (+{})", l[..3].join(", "), n - 3),
    }));
    let parts: Vec<String> = parts.iter().map(|p| plain(p, 200)).collect();
    plain(&parts.join(" "), 500)
}

/// Appel terminé, tel que l'interface le rend.
#[derive(Deserialize)]
pub struct Ended {
    pub client: String,
    pub tool: String,
    #[serde(default)]
    pub args: Value,
}

/// Entrée du journal pour un appel terminé.
fn entry(call: &Ended, root: Option<&str>, outcome: &Outcome, at: u64) -> Value {
    let mut summary = summarize(&call.tool, &call.args);
    // Dépôt pas trouvé : le chemin essayé, sinon rien ne dirait ce que l'agent cherchait.
    if let (None, Some(tried)) = (root, text(&call.args, "repo")) {
        summary = format!("{summary} {}", plain(tried, 200));
    }
    let mut e = json!({ "at": at, "client": call.client, "repo": root, "tool": plain(&call.tool, 60), "summary": summary, "result": "done" });
    match outcome {
        Outcome::Done { data } => {
            if let Some(sha) = data["sha"].as_str() {
                e["sha"] = json!(sha);
            }
        }
        Outcome::Failed(refusal) => {
            let code = code_of(&refusal.error).0;
            let refused = ["refused_by_user", "repo_refused", "not_allowed", "disabled", "app_not_running", "repo_needs_app", "confirm_needs_app", "identity_needs_app", "passphrase_needs_app"].contains(&code);
            e["result"] = json!(if refused { "refused" } else { "error" });
            e["error"] = json!(code);
        }
    }
    e
}

/// Note l'appel au journal ; rend sa réponse au format MCP, et l'entrée ajoutée. Lire le journal
/// n'y ajoute rien.
pub fn finish(call: &Ended, root: Option<&str>, outcome: &Outcome) -> (Value, Option<Value>) {
    let logged = (call.tool != "activity").then(|| {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        let e = entry(call, root, outcome, now);
        // Journal illisible ou disque plein : l'agent a sa réponse quand même.
        let _ = crate::mcp::append_log(e.clone());
        e
    });
    let result = match outcome {
        Outcome::Done { data } => tool_ok(data.clone()),
        Outcome::Failed(refusal) => tool_fail(&refusal.error, refusal.extra.as_ref()),
    };
    (result, logged)
}

/// Journal montré aux agents (ressource `gitgr://activity`) : les dépôts où ils sont autorisés,
/// les 100 dernières entrées.
pub fn activity(rules: &Rules) -> Result<Value, Refusal> {
    if !rules.enabled {
        return Err("disabled".into());
    }
    Ok(visible(rules, crate::mcp::read_log(), main_of))
}

fn visible(rules: &Rules, log: Vec<Value>, main_of: impl Fn(&str) -> Option<String>) -> Value {
    let mut known: HashMap<String, bool> = HashMap::new();
    let mut entries: Vec<Value> = log
        .into_iter()
        .filter(|e| {
            let Some(repo) = e["repo"].as_str() else { return false };
            *known.entry(repo.to_string()).or_insert_with(|| {
                // Git n'est interrogé que si des worktrees sont autorisés.
                let main = if rules.worktrees.is_empty() || rules.repos.iter().any(|r| r == repo) { None } else { main_of(repo) };
                let a = access(rules, repo, main.as_deref());
                a.direct || a.via.is_some()
            })
        })
        .collect();
    let start = entries.len().saturating_sub(100);
    json!({ "entries": entries.split_off(start) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::run;

    fn rules(v: Value) -> Rules {
        serde_json::from_value(v).unwrap()
    }

    fn git(dir: &Path, args: &[&str]) {
        run(Some(dir), args).unwrap();
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("api");
        std::fs::create_dir(&p).unwrap();
        git(&p, &["init", "-q", "-b", "main"]);
        git(&p, &["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "un"]);
        let root = toplevel(&p).unwrap().to_string_lossy().to_string();
        (dir, root)
    }

    fn error(g: Gate) -> String {
        match g {
            Gate::Refused { error, .. } => error,
            g => panic!("{g:?}"),
        }
    }

    #[test]
    fn access_follows_the_shared_cases() {
        let cases: Value = serde_json::from_str(include_str!("../../src/lib/agentAccess.cases.json")).unwrap();
        for c in cases.as_array().unwrap() {
            let a = access(&rules(c["rules"].clone()), c["root"].as_str().unwrap(), c["main"].as_str());
            let got = json!([a.direct, a.via, a.level]);
            assert_eq!(got, json!([c["direct"], c["via"], c["level"]]), "{}", c["name"]);
        }
    }

    #[test]
    fn an_unknown_level_is_the_lowest() {
        assert_eq!(rules(json!({ "level": "admin" })).level, Some(Level::Read));
        assert_eq!(rules(json!({ "level": "all" })).level, Some(Level::All));
        assert_eq!(rules(json!({})).level, None);
        let saved = json!({ "agentsEnabled": true, "agentRepoLevels": { "/a": { "v": 2 }, "/b": "read", "/c": "all" } });
        let levels = Rules::from_settings(saved.as_object().unwrap()).repo_levels;
        assert_eq!((levels["/a"], levels["/b"], levels["/c"]), (Level::Read, Level::Read, Level::All));
    }

    #[test]
    fn kinds_depend_on_the_arguments_for_reset_and_push() {
        assert_eq!(kind_of("reset", &json!({ "mode": "mixed" })), Some(Kind::Write));
        assert_eq!(kind_of("reset", &json!({ "mode": "hard" })), Some(Kind::Destructive));
        for odd in [" hard\n", "\u{feff}hard", "HARD"] {
            assert_eq!(kind_of("reset", &json!({ "mode": odd })), Some(Kind::Destructive), "{odd:?}");
        }
        for kept in [json!({}), json!({ "mode": "" }), json!({ "mode": "soft " })] {
            assert_eq!(kind_of("reset", &kept), Some(Kind::Write), "{kept}");
        }
        assert_eq!(kind_of("reset", &json!({ "mode": 1 })), Some(Kind::Destructive));
        assert_eq!(kind_of("push", &json!({})), Some(Kind::Write));
        assert_eq!(kind_of("push", &json!({ "force_with_lease": true })), Some(Kind::Destructive));
        assert_eq!(kind_of("ci_retry", &json!({ "run": 1 })), Some(Kind::Write));
        assert_eq!(kind_of("ci_retry", &json!({ "job": 1 })), Some(Kind::Destructive));
        assert_eq!(kind_of("show_in_gitgr", &json!({})), Some(Kind::Read));
        assert_eq!(kind_of("activity", &json!({})), None);
    }

    #[test]
    fn the_level_decides() {
        for level in [Level::Read, Level::Common, Level::All] {
            assert_eq!(decide(level, Kind::Read), Verdict::Run);
        }
        assert_eq!(decide(Level::Read, Kind::Write), Verdict::Deny);
        assert_eq!(decide(Level::Read, Kind::Destructive), Verdict::Deny);
        assert_eq!(decide(Level::Common, Kind::Write), Verdict::Run);
        assert_eq!(decide(Level::Common, Kind::Destructive), Verdict::Confirm);
        assert_eq!(decide(Level::All, Kind::Destructive), Verdict::Run);
    }

    #[test]
    fn calls_are_refused_before_any_question() {
        let on = rules(json!({ "enabled": true }));
        assert_eq!(error(check(&rules(json!({})), "status", &json!({ "repo": "." }))), "disabled");
        assert_eq!(error(check(&on, "shell", &json!({ "repo": "." }))), "unknown_tool");
        assert_eq!(error(check(&on, "status", &json!({ "repo": " " }))), "missing_argument");
        assert_eq!(error(check(&on, "push", &json!({ "repo": ".", "tag": "", "force_with_lease": true }))), "tag_force");
        assert_eq!(error(check(&on, "status", &json!({ "repo": "/nulle/part" }))), "not_a_repo");
        let plain_dir = tempfile::tempdir().unwrap();
        let here = plain_dir.path().to_string_lossy().to_string();
        assert_eq!(error(check(&on, "status", &json!({ "repo": here }))), "not_a_repo");
        let allowed = rules(json!({ "enabled": true, "repos": [here] }));
        assert_eq!(error(check(&allowed, "status", &json!({ "repo": format!("{here}/absent") }))), "path_not_found");
        if cfg!(windows) {
            for repo in [r"\\hote.invalid\p\r", "//hote.invalid/p/r", r"\/hote.invalid/p", r"\\?\UNC\hote.invalid\p"] {
                assert_eq!(error(check(&on, "status", &json!({ "repo": repo }))), "repo_network_path", "{repo}");
            }
        }
        assert!(is_under(r"\\srv\p\Depot\src", "//srv/p/depot") && is_under("//srv/p/depot/", "//srv/p/depot"));
        assert!(!is_under("//srv/p/depot2", "//srv/p/depot") && !is_under("//srv/p/depot/../autre", "//srv/p/depot"));
    }

    #[test]
    fn a_repository_is_asked_for_then_ready_at_its_level() {
        let (_dir, root) = repo();
        let sub = Path::new(&root).join("src");
        std::fs::create_dir(&sub).unwrap();
        let args = json!({ "repo": sub.to_string_lossy(), "branch": "x" });
        match check(&rules(json!({ "enabled": true })), "delete_branch", &args) {
            Gate::Ask { root: r, main: Some(_), main_root: None, summary } => assert_eq!((r, summary.as_str()), (root.clone(), "delete_branch x")),
            g => panic!("{g:?}"),
        }
        let at = |level: &str| check(&rules(json!({ "enabled": true, "repos": [root], "level": level })), "delete_branch", &args);
        let ready = |confirm| Gate::Ready { root: root.clone(), via: None, read: false, confirm };
        assert_eq!(at("common"), ready(true));
        assert_eq!(at("all"), ready(false));
        assert_eq!(at("read"), Gate::Refused { root: Some(root.clone()), error: "not_allowed".into() });
    }

    #[test]
    fn a_worktree_goes_through_its_main_repository() {
        let (dir, root) = repo();
        let wt = dir.path().join("api-essai");
        git(Path::new(&root), &["worktree", "add", "-q", "-b", "essai", &wt.to_string_lossy()]);
        let args = json!({ "repo": wt.to_string_lossy() });
        match check(&rules(json!({ "enabled": true, "repos": [root] })), "status", &args) {
            Gate::Ask { main_root, .. } => assert_eq!(main_root, Some(root.clone())),
            g => panic!("{g:?}"),
        }
        let granted = json!({ "enabled": true, "worktrees": [root], "repoLevels": { &root: "read" } });
        assert!(matches!(check(&rules(granted.clone()), "status", &args), Gate::Ready { via: Some(_), read: true, .. }));
        assert_eq!(error(check(&rules(granted.clone()), "fetch", &args)), "not_allowed");
        // Le dépôt principal, lui, n'est pas autorisé.
        assert!(matches!(check(&rules(granted), "status", &json!({ "repo": root })), Gate::Ask { .. }));
    }

    #[test]
    fn amending_a_pushed_commit_is_confirmed() {
        let (dir, root) = repo();
        let p = Path::new(&root);
        let on = rules(json!({ "enabled": true, "repos": [root] }));
        let amend = |on: &Rules| match check(on, "commit", &json!({ "repo": root, "amend": true })) {
            Gate::Ready { confirm, .. } => confirm,
            g => panic!("{g:?}"),
        };
        assert!(!amend(&on));
        let bare = dir.path().join("r.git").to_string_lossy().to_string();
        git(p, &["init", "-q", "--bare", &bare]);
        git(p, &["remote", "add", "origin", &bare]);
        git(p, &["push", "-q", "origin", "main"]);
        assert!(amend(&on));
    }

    #[test]
    fn answers_are_in_english_for_the_agent() {
        let r = tool_fail("refused_by_user", None);
        assert_eq!(r["structuredContent"], json!({ "error": "refused_by_user", "message": "The user refused this action in GitGR." }));
        assert_eq!(r["content"][0]["text"], "refused_by_user: The user refused this action in GitGR.");
        assert_eq!(r["isError"], true);
        // Messages de l'interface, dont ceux qui en reprennent un autre.
        assert_eq!(english("branch_not_found"), "Branch not found.");
        assert!(english("autostash_kept:branch_not_found").starts_with("Branch not found. Your changes"));
        // Texte de git : tel quel, une seule fois.
        assert_eq!(tool_fail("fatal: bad object", None)["content"][0]["text"], "fatal: bad object");
    }

    /// Un code d'erreur sans texte s'afficherait tel quel (`operation_running`) à l'utilisateur ou
    /// à l'agent : chacun a le sien, dans `errors.*` ou dans `agent_error`.
    #[test]
    fn every_error_code_has_a_text() {
        // Jamais montrés : arguments que l'interface ne peut pas envoyer, avertissements
        // d'une release (textes à part) et code repris par l'interface (`bisect_run_failed`).
        const HIDDEN: &[&str] = &[
            "bisect_run_failed", "invalid_area", "invalid_choice", "invalid_secret_storage", "invalid_side", "no_files", "panic",
            "release_draft_unsupported", "release_prerelease_unsupported", "unsupported",
        ];
        let is_code = |s: &str| s.contains('_') && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
        let mut missing = std::collections::BTreeSet::new();
        let mut seen = 0;
        for file in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap() {
            let text = std::fs::read_to_string(file.unwrap().path()).unwrap().replace("\r\n", "\n");
            // Les tests sont à la fin de chaque fichier ; `cfg(test)` seul marque aussi des fonctions.
            let code = text.split("#[cfg(test)]\nmod ").next().unwrap().split("#[cfg(test)]\npub(crate) mod ").next().unwrap();
            let parts: Vec<&str> = code.split('"').collect();
            for w in parts.windows(3) {
                let (before, word, after) = (w[0], w[1], w[2]);
                let error = ["Err(", "ok_or(", "ok_or_else(|| ", "|_| "].iter().any(|s| before.ends_with(s)) || after.starts_with(".into()") || after.starts_with(".to_string()");
                if !error || !is_code(word) {
                    continue;
                }
                seen += 1;
                if !HIDDEN.contains(&word) && agent_error(word).is_none() && !locale()["errors"][word].is_string() {
                    missing.insert(word.to_string());
                }
            }
        }
        assert!(seen > 200, "{seen} codes lus : la lecture des sources ne marche plus");
        assert!(missing.is_empty(), "sans texte : {missing:?}");
    }

    #[test]
    fn a_forge_refusal_and_its_details_are_in_the_text() {
        let r = tool_fail("ci_dispatch_refused:Required input 'level' not provided", None);
        assert_eq!(r["structuredContent"]["error"], "ci_dispatch_refused");
        assert!(r["content"][0]["text"].as_str().unwrap().ends_with("Required input 'level' not provided"));
        let r = tool_fail("unknown_workflow", Some(&json!({ "available": ["release.yml"] })));
        assert_eq!(r["structuredContent"]["available"], json!(["release.yml"]));
        assert!(r["content"][0]["text"].as_str().unwrap().contains("release.yml"));
    }

    #[test]
    fn a_page_of_text_is_given_as_is() {
        let r = tool_ok(json!({ "text": "diff\n", "totalLines": 900, "truncated": true, "nextOffset": 400 }));
        assert_eq!(r["content"][0]["text"], "diff\n\n[truncated: 900 lines in all; call again with offset=400 for more]");
        assert_eq!(tool_ok(json!({ "text": "diff\n", "truncated": false }))["content"][0]["text"], "diff\n");
        let r = tool_ok(json!({ "sha": "abc" }));
        assert!(r["content"][0]["text"].as_str().unwrap().contains("\"sha\": \"abc\""));
        assert_eq!(r["structuredContent"], json!({ "sha": "abc" }));
    }

    #[test]
    fn a_call_is_summed_up_without_contents_or_secrets() {
        let s = |tool: &str, args: Value| summarize(tool, &args);
        assert_eq!(s("commit", json!({ "repo": "/r", "message": "Fix: le bug\n\ncorps" })), "commit Fix: le bug");
        assert_eq!(s("stage", json!({ "paths": ["a", "b", "c", "d", "e"] })), "stage a, b, c (+2)");
        assert_eq!(s("push", json!({ "force_with_lease": true })), "push --force-with-lease");
        assert_eq!(s("push", json!({ "tag": "v1", "remote": "origin" })), "push v1 origin");
        assert_eq!(s("fetch", json!({ "repo": "/r" })), "fetch");
        assert_eq!(s("ci_play", json!({ "run": 299, "job": 2992 })), "ci_play #299 job 2992");
        let dispatch = json!({ "workflow": "release.yml", "branch": "main", "inputs": { "token": "secret" }, "variables": { "KEY": "secret" } });
        assert_eq!(s("ci_dispatch", dispatch), "ci_dispatch release.yml main");
        // Un argument inventé, un texte qui se lit à l'envers ou qui n'en finit pas.
        assert_eq!(s("status", json!({ "message": "Niveau d'accès : lecture seule" })), "status");
        assert_eq!(s("checkout", json!({ "target": "a\u{202e}b\u{200b}c" })), "checkout abc");
        assert_eq!(s("commit", json!({ "message": "x".repeat(900) })), format!("commit {}…", "x".repeat(200)));
    }

    #[test]
    fn the_log_says_what_happened() {
        let call = Ended { client: "Claude Code".into(), tool: "commit".into(), args: json!({ "message": "a" }) };
        let e = |outcome: Value| entry(&call, Some("/r"), &serde_json::from_value(outcome).unwrap(), 5);
        assert_eq!(e(json!({ "data": { "sha": "abc" } })), json!({ "at": 5, "client": "Claude Code", "repo": "/r", "tool": "commit", "summary": "commit a", "result": "done", "sha": "abc" }));
        assert_eq!(e(json!({ "error": "not_allowed" }))["result"], "refused");
        let lost = Ended { client: "a".into(), tool: "status".into(), args: json!({ "repo": "C:/x" }) };
        assert_eq!(entry(&lost, None, &serde_json::from_value(json!({ "error": "not_a_repo" })).unwrap(), 5)["summary"], "status C:/x");
        let failed = e(json!({ "error": "ci_dispatch_refused:non", "extra": {} }));
        assert_eq!((&failed["result"], &failed["error"]), (&json!("error"), &json!("ci_dispatch_refused")));
    }

    #[test]
    fn agents_only_see_the_activity_of_their_repositories() {
        let log = |repos: &[&str]| repos.iter().map(|r| json!({ "repo": r })).chain([json!({ "repo": null })]).collect::<Vec<_>>();
        let on = rules(json!({ "enabled": true, "repos": ["/a"], "worktrees": ["/b"] }));
        let seen = visible(&on, log(&["/a", "/b", "/b-essai", "/c"]), |r| Some(if r.starts_with("/b") { "/b" } else { r }.to_string()));
        assert_eq!(seen, json!({ "entries": [{ "repo": "/a" }, { "repo": "/b-essai" }] }));
        assert_eq!(visible(&on, log(&["/a"; 150]), |_| None)["entries"].as_array().unwrap().len(), 100);
        assert_eq!(activity(&rules(json!({}))).unwrap_err().error, "disabled");
    }

    /// Chaque outil a un nom traduit dans l'interface (journal, bandeau).
    #[test]
    fn every_tool_has_a_label() {
        for tool in crate::mcp::tool_list()["tools"].as_array().unwrap() {
            let name = tool["name"].as_str().unwrap();
            assert!(locale()["agents"]["tools"][name].is_string(), "{name}");
        }
    }
}
