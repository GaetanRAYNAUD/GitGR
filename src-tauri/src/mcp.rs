//! Serveur MCP pour les agents (Claude Code, Cursor…) : outils Git qui passent par GitGR.
//!
//! - **Relais** : l'agent lance `GitGR.exe mcp` (cf. `run_if_requested`, appelé par `main`).
//!   Cette copie, sans fenêtre, parle JSON-RPC (MCP) sur son entrée / sa sortie standard. Elle
//!   répond elle-même à `initialize`, `ping`, `tools/list` et `resources/list`, et passe chaque
//!   `tools/call` (et `resources/read`) à GitGR ouvert. GitGR fermé : elle fait l'appel
//!   elle-même, sans fenêtre (cf. agent_alone.rs). Progression (`notifications/progress`) et annulation
//!   (`notifications/cancelled`) relayées.
//! - **Canal** : un point d'entrée par utilisateur, qu'on trouve sans variable ni fichier de
//!   jeton : canal nommé sous Windows (`\\.\pipe\gitgr-mcp-<empreinte du dossier de config>`,
//!   clients distants refusés, écriture réservée à l'utilisateur par la DACL par défaut) ;
//!   socket Unix `mcp.sock` en `0600` dans le dossier de config ailleurs. Jamais de port TCP.
//!   Le nom dépend du dossier de configuration : deux GitGR lancés avec des `GITGR_CONFIG_DIR`
//!   différents (tests) ont chacun le leur.
//! - **App** : chaque appel devient l'évènement `mcp-call` pour l'interface, qui le
//!   fait vérifier (`agent_check` : autorisation et niveau, cf. agent_rules.rs), pose les
//!   questions à l'utilisateur, exécute l'outil (la lecture par `mcp_read`, l'écriture par la
//!   file d'opérations, comme un clic) et rend son issue par `mcp_reply`, qui la met en forme
//!   et la note au journal ; en attendant, elle dit où en est l'appel par `mcp_progress`. Une
//!   annulation de l'agent devient `mcp-cancel`.
//!
//! Sur le canal, une connexion par appel : une ligne `{"client", "tool", "args", "key"}`, puis
//! des lignes `{"progress": "…"}` et enfin `{"result": <CallToolResult>}`. Pendant l'appel, la
//! connexion ne sert que dans un sens (un canal nommé synchrone ne lit et n'écrit pas en même
//! temps) : une annulation de l'agent passe par une autre connexion, `{"cancel": "<key>"}`. Le
//! relais traite plusieurs appels à la fois, chacun dans son fil.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// Version du protocole MCP par défaut, et celles acceptées si le client en demande une autre.
pub const PROTOCOL: &str = "2025-06-18";
const PROTOCOLS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

/// Icône donnée à l'agent (`serverInfo.icons`), dans la réponse même : rien à télécharger.
/// PNG : le seul format, avec le JPEG, que tout client qui affiche des icônes doit lire.
fn server_icon() -> Value {
    use base64::Engine;
    let png = base64::engine::general_purpose::STANDARD.encode(include_bytes!("../icons/128x128.png"));
    json!({ "src": format!("data:image/png;base64,{png}"), "mimeType": "image/png", "sizes": ["128x128"] })
}

/// Taille maximale d'une ligne reçue sur le canal ou l'entrée standard.
const MAX_LINE: u64 = 4 * 1024 * 1024;
/// Attente de la réponse de l'interface : confirmations (2 min chacune), phrase de passe, push
/// lent… Au-delà, l'appel échoue (`timeout`).
const REPLY_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// Texte renvoyé à l'agent au plus par réponse (diff, log, blame) ; la suite avec `offset`.
const MAX_TEXT: usize = 40_000;
/// Entrées gardées dans le journal des agents.
const LOG_LIMIT: usize = 500;

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------

/// Catégorie d'un outil, pour le niveau d'accès (cf. agent_rules.rs).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Read,
    Write,
    /// Toujours destructif (quelques outils d'écriture le sont selon leurs arguments).
    Destructive,
}

fn s(desc: &str) -> Value {
    json!({ "type": "string", "description": desc })
}
fn b(desc: &str) -> Value {
    json!({ "type": "boolean", "description": desc })
}
fn n(desc: &str) -> Value {
    json!({ "type": "integer", "minimum": 0, "description": desc })
}
fn map(desc: &str) -> Value {
    json!({ "type": "object", "description": desc })
}
fn list(desc: &str) -> Value {
    json!({ "type": "array", "items": { "type": "string" }, "minItems": 1, "description": desc })
}

const REPO: &str = "Path of the repository, or of any folder inside it (worktrees and submodules are repositories of their own).";
const OFFSET: &str = "Line to start from, when a previous answer was truncated (its `nextOffset`).";

/// Outil proposé à l'agent : nom, catégorie, description, propriétés, obligatoires.
type Tool = (&'static str, Kind, &'static str, Vec<(&'static str, Value)>, &'static [&'static str]);

fn tools() -> Vec<Tool> {
    use Kind::*;
    vec![
        ("status", Read, "Current branch, tracking (ahead / behind), operation in progress (merge, rebase…), staged / unstaged / conflicted files.", vec![], &[]),
        (
            "log",
            Read,
            "Commits (SHA, author, date, subject, refs), newest first.",
            vec![
                ("rev", s("Branch, tag, commit or range (`main..feature`); default: HEAD.")),
                ("path", s("Only commits touching this file or folder.")),
                ("author", s("Only commits whose author matches (name or e-mail).")),
                ("max_count", n("Number of commits (default 100, at most 500).")),
                ("skip", n("Commits to skip (paging).")),
            ],
            &[],
        ),
        (
            "show_commit",
            Read,
            "One commit: full message, parents, author, committer, changed files and patch (truncated, see `offset`).",
            vec![("rev", s("Commit (SHA, branch, tag…).")), ("offset", n(OFFSET))],
            &["rev"],
        ),
        (
            "diff",
            Read,
            "Patch of the current changes (unstaged, or staged with `staged`), or between two revisions (`from`, `to`).",
            vec![
                ("staged", b("Staged changes instead of unstaged ones.")),
                ("from", s("Base revision (diff from it to the working tree, or to `to`).")),
                ("to", s("Target revision (needs `from`).")),
                ("paths", list("Only these files or folders.")),
                ("offset", n(OFFSET)),
            ],
            &[],
        ),
        ("branches", Read, "Local and remote branches: tip, upstream, ahead / behind, merged into the current branch or not.", vec![], &[]),
        ("stashes", Read, "Stash list, newest first.", vec![], &[]),
        ("tags", Read, "Tags with their target and message.", vec![], &[]),
        ("remotes", Read, "Remotes and their URLs (credentials removed).", vec![], &[]),
        (
            "blame",
            Read,
            "Commit of each line of a file (truncated, see `offset`).",
            vec![("path", s("File, relative to the repository root.")), ("rev", s("Revision (default: working tree).")), ("offset", n(OFFSET))],
            &["path"],
        ),
        ("profile", Read, "GitGR profile used in this repository: name, e-mail, commit signing. Never keys, tokens or passphrases.", vec![], &[]),
        ("stage", Write, "Stage whole files.", vec![("paths", list("Files, relative to the repository root."))], &["paths"]),
        ("unstage", Write, "Unstage whole files.", vec![("paths", list("Files, relative to the repository root."))], &["paths"]),
        (
            "commit",
            Write,
            "Commit the staged changes with the repository's GitGR profile (identity, signing) and hooks. Amending a commit that was already pushed needs confirmation.",
            vec![
                ("message", s("Commit message (subject, blank line, body).")),
                ("amend", b("Amend the last commit instead.")),
                ("push", b("Push afterwards (default: the repository's « push after commit » setting).")),
            ],
            &["message"],
        ),
        ("fetch", Write, "Fetch all remotes, with the profile's SSH key or account.", vec![], &[]),
        (
            "pull",
            Write,
            "Pull the current branch with the repository's strategy and auto-stash. Stops on conflicts and lists them.",
            vec![("strategy", json!({ "type": "string", "enum": ["ff-only", "merge", "rebase"], "description": "Override the strategy." }))],
            &[],
        ),
        (
            "push",
            Write,
            "Push the current branch (sets its upstream if it has none), or one tag with `tag`. `force_with_lease` is destructive: confirmed by the user unless allowed. Never `--force`.",
            vec![
                ("remote", s("Remote (default: the upstream's, else origin; for a tag: origin, else the first one).")),
                ("tag", s("Push only this existing tag, not the branch. Not with `force_with_lease`: a tag already on the remote is never overwritten.")),
                ("force_with_lease", b("Push with --force-with-lease.")),
            ],
            &[],
        ),
        (
            "checkout",
            Write,
            "Switch to a local branch, a remote branch (`origin/x`: local branch created and tracking it) or a commit (detached HEAD). Changes are auto-stashed per the settings.",
            vec![("target", s("Branch, remote branch or commit."))],
            &["target"],
        ),
        (
            "create_branch",
            Write,
            "Create a branch.",
            vec![("name", s("New branch name.")), ("from", s("Start point (default: HEAD).")), ("checkout", b("Switch to it (default: true)."))],
            &["name"],
        ),
        (
            "create_tag",
            Write,
            "Create a tag (annotated when a message is given).",
            vec![("name", s("Tag name.")), ("target", s("Commit (default: HEAD).")), ("message", s("Message: annotated tag."))],
            &["name"],
        ),
        (
            "stash",
            Write,
            "Stash the changes (untracked files included), or only some files.",
            vec![("message", s("Stash message.")), ("paths", list("Only these files."))],
            &[],
        ),
        ("stash_pop", Write, "Re-apply the latest stash and drop it (kept on conflict).", vec![], &[]),
        (
            "merge",
            Write,
            "Merge a branch into the current one. Stops on conflicts and lists them.",
            vec![("branch", s("Local or remote branch (`origin/x`)."))],
            &["branch"],
        ),
        (
            "cherry_pick",
            Write,
            "Apply commits on the current branch, oldest first. Stops on conflicts and lists them.",
            vec![("commits", list("Commits, oldest first."))],
            &["commits"],
        ),
        (
            "mark_resolved",
            Write,
            "Stage conflicted files once their conflict markers have been removed.",
            vec![("paths", list("Conflicted files."))],
            &["paths"],
        ),
        ("continue_operation", Write, "Continue the merge, rebase, cherry-pick or revert in progress.", vec![], &[]),
        ("abort_operation", Destructive, "Abort the merge, rebase, cherry-pick or revert in progress. Conflicts already resolved are lost: confirmed by the user unless allowed.", vec![], &[]),
        ("undo", Write, "Undo the last action of an agent in this repository (GitGR's undo stack).", vec![], &[]),
        (
            "reset",
            Write,
            "Move the current branch to a commit. `hard` drops the changes: destructive.",
            vec![
                ("target", s("Commit.")),
                ("mode", json!({ "type": "string", "enum": ["soft", "mixed", "hard"], "description": "soft: keep changes staged; mixed (default): keep them unstaged; hard: drop them." })),
            ],
            &["target"],
        ),
        ("discard", Destructive, "Drop the unstaged changes of files (untracked files are deleted).", vec![("paths", list("Files."))], &["paths"]),
        (
            "delete_branch",
            Destructive,
            "Delete a local branch, or a branch on its remote (`origin/x` with `remote`).",
            vec![("branch", s("Branch.")), ("remote", b("Delete the remote branch `origin/x` on the server."))],
            &["branch"],
        ),
        ("drop_stash", Destructive, "Delete a stash.", vec![("stash", s("Stash (`stash@{0}` or its SHA)."))], &["stash"]),
        (
            "rebase",
            Destructive,
            "Rebase the current branch onto another branch. Stops on conflicts and lists them.",
            vec![("onto", s("Local or remote branch."))],
            &["onto"],
        ),
        (
            "stage_lines",
            Write,
            "Stage (or unstage) only some changed lines of a file. Lines are numbered as in `diff`: `+12` is line 12 of the new file (an added line), `-7` is line 7 of the old file (a removed line); ranges: `+12..20`.",
            vec![
                ("path", s("File, relative to the repository root.")),
                ("lines", list("Changed lines: `+N` (added), `-N` (removed), or ranges `+N..M` / `-N..M`.")),
                ("unstage", b("Unstage these lines (numbered as in the staged diff) instead.")),
            ],
            &["path", "lines"],
        ),
        (
            "pulls",
            Read,
            "Open pull requests (GitHub) or merge requests (GitLab) of a remote, read with the account of the repository's GitGR profile.",
            vec![("remote", s("Remote (default: origin, else the first one)."))],
            &[],
        ),
        (
            "create_pull",
            Write,
            "Open a pull request (GitHub) or merge request (GitLab) for a branch, with the account of the repository's GitGR profile. The branch is pushed first if needed. Returns the existing one if there is already one for these branches.",
            vec![
                ("title", s("Title.")),
                ("body", s("Description (Markdown).")),
                ("branch", s("Local branch to propose (default: the current one).")),
                ("target", s("Branch to merge into, on the same remote (default: the remote's default branch).")),
                ("draft", b("Open it as a draft.")),
                ("reviewers", list("Reviewers (logins), among the people GitGR knows for this repository.")),
            ],
            &["title"],
        ),
        (
            "ci_runs",
            Read,
            "Latest CI runs (GitHub Actions workflows, GitLab pipelines) of a branch or a commit.",
            vec![
                ("branch", s("Branch on the remote (default: the current branch).")),
                ("sha", s("Only the runs of this commit (full SHA).")),
                ("remote", s("Remote (default: the branch's upstream remote, else origin).")),
            ],
            &[],
        ),
        (
            "ci_jobs",
            Read,
            "Jobs of a CI run, with their state and steps.",
            vec![("run", n("Run id (from `ci_runs`).")), ("remote", s("Remote (default: origin)."))],
            &["run"],
        ),
        (
            "ci_wait",
            Read,
            "Wait for a CI run (`run`) or one job (`job`) to end, instead of polling `ci_jobs`. Returns its final state, and the failed jobs of a run. Still going after `timeout`: `ended` is false, call it again. After `ci_retry`, wait for the run: a retried job gets a new id.",
            vec![
                ("run", n("Run id (from `ci_runs`).")),
                ("job", n("Job id (from `ci_jobs`).")),
                ("timeout", n("Seconds to wait at most (default 600, at most 780).")),
                ("remote", s("Remote (default: origin).")),
            ],
            &[],
        ),
        (
            "ci_log",
            Read,
            "Log of a CI job (truncated, see `offset`).",
            vec![("job", n("Job id (from `ci_jobs`).")), ("remote", s("Remote (default: origin).")), ("offset", n(OFFSET))],
            &["job"],
        ),
        (
            "ci_retry",
            Write,
            "Retry the failed jobs of a CI run (`run`), or one failed or canceled job (`job`, confirmed by the user unless allowed). Give one of them.",
            vec![
                ("run", n("Run id (from `ci_runs`).")),
                ("job", n("Job id (from `ci_jobs`).")),
                ("remote", s("Remote (default: origin).")),
            ],
            &[],
        ),
        (
            "ci_play",
            Destructive,
            "Start a manual job of a GitLab pipeline (state `manual` in `ci_jobs`), often a deployment: confirmed by the user unless allowed.",
            vec![
                ("run", n("Pipeline id (from `ci_runs`).")),
                ("job", n("Job id (from `ci_jobs`).")),
                ("remote", s("Remote (default: origin).")),
            ],
            &["run", "job"],
        ),
        (
            "ci_dispatch",
            Destructive,
            "Start a GitHub workflow (`workflow_dispatch`) or a GitLab pipeline on a branch, as it is on the remote: confirmed by the user unless allowed. On GitHub, call it without `workflow` to get the workflows that can be started and their inputs.",
            vec![
                ("workflow", s("GitHub only: workflow file (`release.yml`) or name.")),
                ("branch", s("Branch on the remote (default: the current branch).")),
                ("inputs", map("Inputs of the workflow, or of the pipeline (`spec:inputs`), by name.")),
                ("variables", map("GitLab only: pipeline variables, by name.")),
                ("remote", s("Remote (default: the branch's upstream remote, else origin).")),
            ],
            &[],
        ),
        (
            "ci_cancel",
            Destructive,
            "Cancel a CI run in progress: confirmed by the user unless allowed.",
            vec![("run", n("Run id (from `ci_runs`).")), ("remote", s("Remote (default: origin)."))],
            &["run"],
        ),
        (
            "show_in_gitgr",
            Read,
            "Show something to the user in GitGR: a commit (selected in the graph) or the current changes of a file (its diff opened). Changes nothing in the repository.",
            vec![
                ("commit", s("Commit to reveal in the graph.")),
                ("path", s("File whose current changes to open, relative to the repository root.")),
                ("staged", b("Open the staged changes of `path` instead of the unstaged ones.")),
            ],
            &[],
        ),
    ]
}

/// Catégorie d'un outil (`None` : inconnu).
pub fn kind(tool: &str) -> Option<Kind> {
    tools().into_iter().find(|t| t.0 == tool).map(|t| t.1)
}

/// Arguments que déclare un outil.
pub fn arguments(tool: &str) -> Vec<&'static str> {
    tools().into_iter().find(|t| t.0 == tool).map(|t| t.3.into_iter().map(|(name, _)| name).collect()).unwrap_or_default()
}

/// Définitions MCP (`tools/list`).
pub fn tool_list() -> Value {
    let defs: Vec<Value> = tools()
        .into_iter()
        .map(|(name, kind, desc, props, required)| {
            let mut properties = serde_json::Map::new();
            properties.insert("repo".into(), s(REPO));
            for (k, v) in props {
                properties.insert(k.into(), v);
            }
            let mut req = vec!["repo"];
            req.extend_from_slice(required);
            json!({
                "name": name,
                "description": desc,
                "inputSchema": { "type": "object", "properties": properties, "required": req, "additionalProperties": false },
                "annotations": {
                    "readOnlyHint": kind == Kind::Read,
                    "destructiveHint": kind == Kind::Destructive,
                    "openWorldHint": matches!(name, "fetch" | "pull" | "push" | "delete_branch" | "pulls" | "create_pull") || name.starts_with("ci_"),
                },
            })
        })
        .collect();
    json!({ "tools": defs })
}

/// Résultat d'erreur d'un outil : code de GitGR et phrase pour l'agent.
pub fn tool_error(code: &str, message: &str) -> Value {
    json!({
        "content": [{ "type": "text", "text": format!("{code}: {message}") }],
        "structuredContent": { "error": code, "message": message },
        "isError": true,
    })
}

// ---------------------------------------------------------------------------
// Point d'entrée (canal nommé / socket Unix)
// ---------------------------------------------------------------------------

/// Dossier de configuration de GitGR, tel que Tauri le donne à l'app (`GITGR_CONFIG_DIR` des
/// tests, sinon `<config>/fr.gitgr.app`).
pub fn config_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("GITGR_CONFIG_DIR") {
        return Some(dir.into());
    }
    dirs::config_dir().map(|d| d.join("fr.gitgr.app"))
}

/// Empreinte courte du dossier de configuration (nom du canal nommé).
#[cfg_attr(not(windows), allow(dead_code))]
fn dir_hash(dir: &Path) -> String {
    use sha1::{Digest, Sha1};
    let digest = Sha1::digest(dir.to_string_lossy().as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// Adresse du point d'entrée pour ce dossier de configuration.
pub fn endpoint(dir: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(format!(r"\\.\pipe\gitgr-mcp-{}", dir_hash(dir)))
    }
    #[cfg(not(windows))]
    {
        dir.join("mcp.sock")
    }
}

/// Connexion au point d'entrée, lue et écrite tour à tour.
pub trait Conn: Read + Write + Send {}
impl<T: Read + Write + Send> Conn for T {}

/// GitGR ouvert mais injoignable : le dit à la place de sa réponse. Le relais ne doit pas agir
/// lui-même, hors de la file de l'app.
struct Unreachable(std::io::Cursor<Vec<u8>>);

impl Unreachable {
    fn conn() -> Box<dyn Conn> {
        let result = tool_error("app_unreachable", "GitGR is open but could not be reached: nothing was done, try again in a few seconds.");
        Box::new(Self(std::io::Cursor::new(format!("{}\n", json!({ "result": result })).into_bytes())))
    }
}

impl Read for Unreachable {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buf)
    }
}

impl Write for Unreachable {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Se connecte à GitGR ; `None` s'il est fermé (cf. [`Unreachable`] pour les autres échecs).
pub fn connect(endpoint: &Path) -> Option<Box<dyn Conn>> {
    #[cfg(unix)]
    {
        use std::io::ErrorKind::{ConnectionRefused, NotFound};
        match std::os::unix::net::UnixStream::connect(endpoint) {
            Ok(s) => Some(Box::new(s)),
            // Refusée : fichier laissé par un GitGR arrêté net.
            Err(e) if [NotFound, ConnectionRefused].contains(&e.kind()) => None,
            Err(_) => Some(Unreachable::conn()),
        }
    }
    #[cfg(windows)]
    {
        // Toutes les instances occupées (un autre agent se connecte au même instant) : l'app
        // en recrée une aussitôt, on réessaie un peu.
        use std::os::windows::fs::OpenOptionsExt;
        const SECURITY_IDENTIFICATION: u32 = 1 << 16;
        for _ in 0..20 {
            // `security_qos_flags` : le serveur ne peut pas agir au nom de l'utilisateur.
            match std::fs::OpenOptions::new().read(true).write(true).security_qos_flags(SECURITY_IDENTIFICATION).open(endpoint) {
                // Le nom du canal se devine : un autre utilisateur du PC a pu le prendre avant GitGR.
                Ok(f) if win::is_ours(&f) => return Some(Box::new(f)),
                Ok(_) => break,
                Err(e) if e.raw_os_error() == Some(231) => std::thread::sleep(Duration::from_millis(50)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
                Err(_) => break,
            }
        }
        Some(Unreachable::conn())
    }
}

/// Appel transmis à l'interface.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Call {
    /// Nom donné par le client MCP (`clientInfo`).
    pub client: String,
    pub tool: String,
    #[serde(default)]
    pub args: Value,
    /// Clé tirée au hasard par le relais : sert à annuler l'appel (`{"cancel": clé}`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

/// Ligne reçue par l'app : un appel, ou l'annulation d'un appel en cours (envoyée par le relais
/// sur une autre connexion, celle de l'appel étant occupée à attendre la réponse).
#[derive(Deserialize)]
#[serde(untagged)]
enum Incoming {
    Cancel { cancel: String },
    Call(Call),
}

/// Ligne envoyée par l'app pendant un appel : des progressions, puis le résultat.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Outgoing {
    Result { result: Value },
    Progress { progress: String },
}

/// Répond à un appel : `progress` envoie une ligne de progression à l'agent.
type Handler = std::sync::Arc<dyn Fn(Call, &mut dyn FnMut(&str)) -> Value + Send + Sync>;
/// Annulation d'un appel par sa clé.
type Canceller = std::sync::Arc<dyn Fn(&str) + Send + Sync>;

/// Ouvre le point d'entrée (au démarrage de l'app) ; `handle` répond à chaque appel (il peut
/// attendre l'utilisateur : chaque connexion a son fil), `cancel` reçoit les annulations.
pub fn start(
    endpoint: &Path,
    handle: impl Fn(Call, &mut dyn FnMut(&str)) -> Value + Send + Sync + 'static,
    cancel: impl Fn(&str) + Send + Sync + 'static,
) -> std::io::Result<()> {
    let handle: Handler = std::sync::Arc::new(handle);
    let cancel: Canceller = std::sync::Arc::new(cancel);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::{UnixListener, UnixStream};
        if endpoint.exists() {
            // Un autre GitGR répond déjà avec ce dossier de config : il garde la main.
            if UnixStream::connect(endpoint).is_ok() {
                return Err(std::io::Error::new(std::io::ErrorKind::AddrInUse, "mcp endpoint in use"));
            }
            let _ = std::fs::remove_file(endpoint);
        }
        let dir = endpoint.parent().unwrap_or(Path::new("."));
        std::fs::create_dir_all(dir)?;
        // Socket créé dans un dossier privé (`0700`), mis en `0600`, puis déplacé à sa place :
        // jamais joignable par un autre utilisateur entre sa création et le `chmod`.
        let private = dir.join(format!(".mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&private);
        {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new().mode(0o700).create(&private)?;
        }
        let tmp = private.join("mcp.sock");
        let bound = UnixListener::bind(&tmp).and_then(|l| {
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
            std::fs::rename(&tmp, endpoint)?;
            Ok(l)
        });
        let _ = std::fs::remove_dir_all(&private);
        let listener = bound?;
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (handle, cancel) = (handle.clone(), cancel.clone());
                std::thread::spawn(move || serve(stream, handle, cancel));
            }
        });
        Ok(())
    }
    #[cfg(windows)]
    {
        let name = endpoint.to_path_buf();
        // Première instance créée ici : une erreur (nom déjà pris) remonte à l'appelant.
        let first = win::create(&name, true)?;
        std::thread::spawn(move || {
            let mut pipe = Some(first);
            loop {
                let current = match pipe.take() {
                    Some(p) => p,
                    None => match win::create(&name, false) {
                        Ok(p) => p,
                        Err(_) => {
                            std::thread::sleep(Duration::from_millis(500));
                            continue;
                        }
                    },
                };
                if let Some(file) = win::accept(current) {
                    let (handle, cancel) = (handle.clone(), cancel.clone());
                    std::thread::spawn(move || serve(file, handle, cancel));
                }
            }
        });
        Ok(())
    }
}

#[cfg(windows)]
mod win {
    use std::fs::File;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::path::Path;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_NO_DATA, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };

    /// Le canal ouvert appartient-il à l'utilisateur de ce programme ? (Ou au propriétaire par
    /// défaut de ce qu'il crée : les administrateurs, pour un programme élevé.)
    pub fn is_ours(pipe: &File) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::LocalFree;
        use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
        use windows_sys::Win32::Security::{EqualSid, GetTokenInformation, TokenOwner, TokenUser, OWNER_SECURITY_INFORMATION, PSID, TOKEN_OWNER, TOKEN_QUERY, TOKEN_USER};
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
        let mut owner: PSID = std::ptr::null_mut();
        let mut descriptor = std::ptr::null_mut();
        let mut token: HANDLE = std::ptr::null_mut();
        // SAFETY : handles valides ; `owner` pointe dans `descriptor`, libéré à la fin ; les SID du
        // jeton pointent dans leur tampon (aligné sur 8 octets), gardé jusqu'à la comparaison.
        unsafe {
            if GetSecurityInfo(pipe.as_raw_handle() as _, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &mut owner, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), &mut descriptor) != 0 {
                return false;
            }
            let mut ours = false;
            if !owner.is_null() && OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0 {
                for class in [TokenUser, TokenOwner] {
                    let mut buffer = [0u64; 32];
                    let mut len = 0;
                    if GetTokenInformation(token, class, buffer.as_mut_ptr() as _, std::mem::size_of_val(&buffer) as u32, &mut len) != 0 {
                        let sid = if class == TokenUser { (*(buffer.as_ptr() as *const TOKEN_USER)).User.Sid } else { (*(buffer.as_ptr() as *const TOKEN_OWNER)).Owner };
                        ours |= EqualSid(owner, sid) != 0;
                    }
                }
                CloseHandle(token);
            }
            LocalFree(descriptor as _);
            ours
        }
    }

    pub struct Pipe(HANDLE);
    // Le handle n'est utilisé que par le fil qui le possède.
    unsafe impl Send for Pipe {}

    /// Nouvelle instance du canal (`first` : refusée si le nom existe déjà, pour qu'aucun autre
    /// programme ne se fasse passer pour GitGR). DACL par défaut : écriture réservée à
    /// l'utilisateur (et aux administrateurs), clients distants refusés.
    pub fn create(name: &Path, first: bool) -> std::io::Result<Pipe> {
        let wide: Vec<u16> = name.as_os_str().encode_wide().chain(Some(0)).collect();
        let flags = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        let mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
        // SAFETY : nom terminé par un zéro, pas d'attributs de sécurité (ceux par défaut).
        let h = unsafe { CreateNamedPipeW(wide.as_ptr(), flags, mode, PIPE_UNLIMITED_INSTANCES, 65536, 65536, 0, std::ptr::null()) };
        if h == INVALID_HANDLE_VALUE { Err(std::io::Error::last_os_error()) } else { Ok(Pipe(h)) }
    }

    /// Attend un client sur cette instance ; la connexion, en fichier. Un client déjà reparti
    /// (`ERROR_NO_DATA`) en est un aussi : ce qu'il a écrit reste à lire (une annulation est
    /// envoyée sans attendre de réponse, elle serait perdue).
    pub fn accept(pipe: Pipe) -> Option<File> {
        // SAFETY : handle valide, appel bloquant sans OVERLAPPED.
        let ok = unsafe { ConnectNamedPipe(pipe.0, std::ptr::null_mut()) } != 0 || [ERROR_PIPE_CONNECTED, ERROR_NO_DATA].contains(&unsafe { GetLastError() });
        if ok {
            // SAFETY : le fichier prend possession du handle (fermé avec lui).
            Some(unsafe { File::from_raw_handle(pipe.0 as _) })
        } else {
            unsafe { CloseHandle(pipe.0) };
            None
        }
    }
}

/// Une connexion du relais : un appel (ses progressions puis sa réponse), et ainsi de suite ;
/// ou une annulation.
fn serve<S: Read + Write>(stream: S, handle: Handler, cancel: Canceller) {
    let mut reader = BufReader::new(stream);
    loop {
        let mut line = String::new();
        match (&mut reader).take(MAX_LINE).read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        let stream = reader.get_mut();
        let mut send = |out: &Outgoing| -> bool {
            let Ok(mut text) = serde_json::to_string(out) else { return false };
            text.push('\n');
            stream.write_all(text.as_bytes()).and_then(|_| stream.flush()).is_ok()
        };
        let result = match serde_json::from_str::<Incoming>(&line) {
            Ok(Incoming::Cancel { cancel: key }) => {
                cancel(&key);
                continue;
            }
            Ok(Incoming::Call(call)) => {
                // Relais parti (l'agent a coupé) : les progressions suivantes sont perdues, la
                // réponse aussi ; l'appel va quand même au bout (rien ne l'arrête, à la
                // différence d'une annulation par l'agent).
                let mut gone = false;
                let mut progress = |message: &str| {
                    if !gone {
                        gone = !send(&Outgoing::Progress { progress: message.to_string() });
                    }
                };
                handle(call, &mut progress)
            }
            Err(_) => tool_error("bad_request", "Malformed call."),
        };
        if !send(&Outgoing::Result { result }) {
            return;
        }
    }
}

// ---------------------------------------------------------------------------
// Appels en attente de l'interface
// ---------------------------------------------------------------------------

/// Ce que l'interface renvoie pour un appel : des progressions, puis le résultat.
enum Msg {
    Progress(String),
    Result(Value),
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static PENDING: Mutex<Option<HashMap<u64, mpsc::Sender<Msg>>>> = Mutex::new(None);
/// Clé d'annulation du relais → numéro de l'appel côté interface.
static KEYS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
/// L'interface écoute les appels (`mcp_ready`) : avant, la fenêtre se charge encore.
pub static READY: AtomicBool = AtomicBool::new(false);
/// Appel reçu pendant que la fenêtre se charge (GitGR vient d'être ouvert, ou rechargé) : il
/// attend l'interface jusque-là, plutôt que d'échouer.
const READY_WAIT: Duration = Duration::from_secs(20);

/// Attend que l'interface écoute les appels ; `false` au bout de `limit`.
fn wait_ready(limit: Duration) -> bool {
    let end = std::time::Instant::now() + limit;
    while !READY.load(Ordering::SeqCst) {
        if std::time::Instant::now() >= end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    true
}

fn pending() -> std::sync::MutexGuard<'static, Option<HashMap<u64, mpsc::Sender<Msg>>>> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

fn keys() -> std::sync::MutexGuard<'static, Option<HashMap<String, u64>>> {
    KEYS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Passe l'appel à l'interface par `emit(id, call)` et attend sa réponse (`deliver`) ; les
/// progressions qu'elle envoie en attendant (`progress`) passent à `on_progress`.
pub fn ask_ui(call: Call, emit: impl FnOnce(u64, &Call) -> bool, on_progress: &mut dyn FnMut(&str)) -> Value {
    if !wait_ready(READY_WAIT) {
        return tool_error("app_not_ready", "GitGR is starting; try again in a few seconds.");
    }
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    pending().get_or_insert_with(HashMap::new).insert(id, tx);
    if let Some(key) = &call.key {
        // Sous le verrou des annulations en avance (pris aussi par `cancel_key`) : une
        // annulation arrive soit avant (retrouvée ici), soit après (elle trouve la clé).
        let mut early = early();
        let before = early.len();
        early.retain(|k| k != key);
        if early.len() != before {
            pending().get_or_insert_with(HashMap::new).remove(&id);
            return crate::agent_rules::tool_fail("cancelled", None);
        }
        keys().get_or_insert_with(HashMap::new).insert(key.clone(), id);
    }
    let result = if emit(id, &call) {
        let deadline = std::time::Instant::now() + REPLY_TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(left) {
                Ok(Msg::Progress(message)) => on_progress(&message),
                Ok(Msg::Result(value)) => break value,
                Err(_) => break tool_error("timeout", "GitGR did not answer in time."),
            }
        }
    } else {
        tool_error("app_not_ready", "GitGR could not receive the call.")
    };
    pending().get_or_insert_with(HashMap::new).remove(&id);
    if let Some(key) = &call.key {
        keys().get_or_insert_with(HashMap::new).remove(key);
    }
    result
}

/// Réponse de l'interface à l'appel `id` ; `false` s'il n'est plus attendu.
pub fn deliver(id: u64, result: Value) -> bool {
    match pending().as_mut().and_then(|m| m.remove(&id)) {
        Some(tx) => tx.send(Msg::Result(result)).is_ok(),
        None => false,
    }
}

/// Progression d'un appel en cours (« en attente de la confirmation de l'utilisateur »…).
pub fn progress(id: u64, message: String) -> bool {
    match pending().as_ref().and_then(|m| m.get(&id)) {
        Some(tx) => tx.send(Msg::Progress(message)).is_ok(),
        None => false,
    }
}

/// Annulations arrivées avant leur appel (deux connexions : l'ordre n'est pas garanti).
static EARLY: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Annulation par l'agent : le numéro, côté interface, de l'appel qui a cette clé ; pas encore
/// arrivé (`None`) : il sera refusé dès son arrivée.
pub fn cancel_key(key: &str) -> Option<u64> {
    // Verrous pris dans le même ordre que `ask_ui` (annulations en avance, puis clés).
    let mut early = early();
    if let Some(id) = keys().as_ref().and_then(|m| m.get(key).copied()) {
        return Some(id);
    }
    if early.len() >= 100 {
        early.remove(0);
    }
    early.push(key.to_string());
    None
}

fn early() -> std::sync::MutexGuard<'static, Vec<String>> {
    EARLY.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------------------------------------------------------------------------
// Relais (`GitGR.exe mcp`)
// ---------------------------------------------------------------------------

/// Lancé par un agent avec l'argument `mcp` : relaie sur l'entrée / la sortie standard, puis
/// quitte sans ouvrir de fenêtre.
pub fn run_if_requested() {
    if std::env::args().nth(1).as_deref() != Some("mcp") {
        return;
    }
    let Some(dir) = config_dir() else {
        std::process::exit(1);
    };
    crate::agent_alone::leave_terminal();
    crate::agent_alone::clean_env();
    let ep = endpoint(&dir);
    let stdin = std::io::stdin();
    relay(stdin.lock(), std::io::stdout(), move || connect(&ep), crate::agent_alone::Alone::new(dir));
    std::process::exit(0);
}

/// Clé d'annulation d'un appel : 16 octets au hasard.
fn new_key() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        // Sans hasard du système : unique quand même dans ce relais.
        let n = NEXT_ID.fetch_add(1, Ordering::SeqCst);
        bytes[..8].copy_from_slice(&n.to_le_bytes());
        bytes[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Appel en cours dans le relais (par identifiant JSON-RPC).
struct InFlight {
    key: String,
    cancelled: std::sync::Arc<AtomicBool>,
}

/// Ce qui fait les appels quand GitGR est fermé (cf. agent_alone.rs).
pub trait Fallback: Send + Sync {
    /// Réponse à l'appel (`CallToolResult`) ; `None` : GitGR s'est ouvert, à lui de répondre.
    fn call(&self, call: &Call, app_up: &dyn Fn() -> bool, progress: &mut dyn FnMut(&str), cancelled: &AtomicBool) -> Option<Value>;
    fn cancel(&self, key: &str);
}

impl Fallback for crate::agent_alone::Alone {
    fn call(&self, call: &Call, app_up: &dyn Fn() -> bool, progress: &mut dyn FnMut(&str), cancelled: &AtomicBool) -> Option<Value> {
        self.call(call, app_up, progress, cancelled)
    }
    fn cancel(&self, key: &str) {
        self.cancel(key);
    }
}

/// État partagé du relais entre ses fils (un par appel en cours).
struct Relay<O, C> {
    output: Mutex<O>,
    connect: C,
    alone: Box<dyn Fallback>,
    client: Mutex<String>,
    calls: Mutex<HashMap<String, InFlight>>,
}

impl<O: Write, C> Relay<O, C> {
    /// Écrit un message JSON-RPC (une ligne) ; `false` si l'agent est parti.
    fn send(&self, msg: &Value) -> bool {
        let Ok(mut text) = serde_json::to_string(msg) else { return true };
        text.push('\n');
        let mut out = self.output.lock().unwrap_or_else(|e| e.into_inner());
        out.write_all(text.as_bytes()).and_then(|_| out.flush()).is_ok()
    }
}

/// Boucle du relais : `input` (JSON-RPC, une ligne par message), `output`, et de quoi joindre
/// GitGR (`connect`, une connexion par appel) ; fermé, `alone` fait l'appel. Les appels d'outils s'exécutent en parallèle,
/// chacun dans son fil ; à la fin de l'entrée, le relais attend ceux en cours.
pub fn relay<O, C>(input: impl BufRead, output: O, connect: C, alone: impl Fallback + 'static)
where
    O: Write + Send + 'static,
    C: Fn() -> Option<Box<dyn Conn>> + Send + Sync + 'static,
{
    let relay = std::sync::Arc::new(Relay { output: Mutex::new(output), connect, alone: Box::new(alone), client: Mutex::new("agent".into()), calls: Mutex::new(HashMap::new()) });
    let mut threads = vec![];
    let mut input = input;
    loop {
        let mut line = String::new();
        match (&mut input).take(MAX_LINE).read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if line.trim().is_empty() {
            continue;
        }
        let msg = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => msg,
            Err(_) => {
                if !relay.send(&json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })) {
                    break;
                }
                continue;
            }
        };
        match msg.get("method").and_then(Value::as_str) {
            Some("notifications/cancelled") => cancel(&relay, &msg["params"]["requestId"]),
            Some("tools/call" | "resources/read") if msg.get("id").is_some() => {
                // Inscrit avant le départ de son fil : une annulation qui suit aussitôt le trouve.
                let flight = InFlight { key: new_key(), cancelled: std::sync::Arc::new(AtomicBool::new(false)) };
                let (key, cancelled) = (flight.key.clone(), flight.cancelled.clone());
                relay.calls.lock().unwrap_or_else(|e| e.into_inner()).insert(msg["id"].to_string(), flight);
                let r = relay.clone();
                threads.retain(|t: &std::thread::JoinHandle<()>| !t.is_finished());
                threads.push(std::thread::spawn(move || call(&r, &msg, key, cancelled)));
            }
            _ => {
                if let Some(reply) = answer(&msg, &relay.client)
                    && !relay.send(&reply)
                {
                    break;
                }
            }
        }
    }
    for t in threads {
        let _ = t.join();
    }
}

/// Réponse aux messages que le relais traite lui-même (`None` : une notification).
fn answer(msg: &Value, client: &Mutex<String>) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let ok = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    match method {
        "initialize" => {
            let info = &params["clientInfo"];
            if let Some(name) = info["title"].as_str().or(info["name"].as_str()).filter(|n| !n.trim().is_empty()) {
                *client.lock().unwrap_or_else(|e| e.into_inner()) = client_name(name);
            }
            let asked = params["protocolVersion"].as_str().unwrap_or(PROTOCOL);
            let version = if PROTOCOLS.contains(&asked) { asked } else { PROTOCOL };
            ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false }, "resources": { "listChanged": false, "subscribe": false } },
                "serverInfo": { "name": "gitgr", "title": "GitGR", "version": env!("CARGO_PKG_VERSION"), "icons": [server_icon()] },
                "instructions": "Git tools that go through the GitGR desktop app. Prefer them over running `git` in a shell for every Git operation they cover: the repository's GitGR profile (identity, signing, SSH key, account), pull strategy and auto-stash apply, every action shows up in GitGR and can be undone there. The user authorises each repository and confirms destructive actions; a refusal returns `refused_by_user`. When GitGR is closed, the tools still work in the repositories allowed « Always », except what needs the user (an authorisation, a confirmation, a passphrase), `undo` and `show_in_gitgr`: ask the user to open GitGR for these. Pull / merge requests and CI use the account of the repository's profile. `show_in_gitgr` shows a commit or a diff to the user.",
            }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(tool_list()),
        "resources/list" => ok(json!({ "resources": [{
            "uri": ACTIVITY_URI,
            "name": "activity",
            "title": "GitGR agent activity",
            "description": "What agents did through GitGR (latest entries), in the repositories this agent may use.",
            "mimeType": "application/json",
        }] })),
        "resources/templates/list" => ok(json!({ "resourceTemplates": [{
            "uriTemplate": "gitgr://status{?repo}",
            "name": "status",
            "title": "Repository status",
            "description": "Same as the `status` tool: branch, tracking, operation in progress, changed files. `repo`: path of the repository (URL-encoded).",
            "mimeType": "application/json",
        }] })),
        _ => Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } })),
    }
}

/// Journal des agents, en ressource MCP.
const ACTIVITY_URI: &str = "gitgr://activity";

/// Ressource demandée → appel d'outil (`None` : adresse inconnue).
fn resource_call(uri: &str) -> Option<(String, Value)> {
    if uri == ACTIVITY_URI {
        return Some(("activity".into(), json!({})));
    }
    let query = uri.strip_prefix("gitgr://status?")?;
    let repo = query.split('&').find_map(|kv| kv.strip_prefix("repo="))?;
    let repo = percent_decode(repo)?;
    (!repo.is_empty()).then(|| ("status".into(), json!({ "repo": repo })))
}

/// Décodage `%XX` (et `+` pour une espace) d'un paramètre d'URL ; `None` si mal formé.
fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// Nom d'agent affiché dans GitGR : court, sans caractères de contrôle.
fn client_name(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !crate::agent_rules::is_hidden(*c)).take(60).collect();
    match clean.trim() {
        "claude-code" => "Claude Code".to_string(),
        other => other.to_string(),
    }
}

/// Annulation par l'agent (`notifications/cancelled`) : l'appel ne recevra pas de réponse, et
/// GitGR l'arrête s'il le peut (cf. `cancel_key`).
fn cancel<O: Write, C: Fn() -> Option<Box<dyn Conn>>>(relay: &Relay<O, C>, request: &Value) {
    let key = {
        let calls = relay.calls.lock().unwrap_or_else(|e| e.into_inner());
        let Some(c) = calls.get(&request.to_string()) else { return };
        c.cancelled.store(true, Ordering::SeqCst);
        c.key.clone()
    };
    relay.alone.cancel(&key);
    // La connexion de l'appel attend sa réponse : l'annulation passe par une autre.
    if let Some(mut conn) = (relay.connect)() {
        let _ = conn.write_all(format!("{}\n", json!({ "cancel": key })).as_bytes()).and_then(|_| conn.flush());
    }
}

/// Un appel d'outil (ou une lecture de ressource), dans son fil : passé à GitGR, ses
/// progressions relayées si l'agent en a demandé (`_meta.progressToken`), puis sa réponse.
fn call<O: Write, C: Fn() -> Option<Box<dyn Conn>>>(relay: &Relay<O, C>, msg: &Value, key: String, cancelled: std::sync::Arc<AtomicBool>) {
    let id = msg["id"].clone();
    let slot = id.to_string();
    let done = || {
        relay.calls.lock().unwrap_or_else(|e| e.into_inner()).remove(&slot);
    };
    let params = &msg["params"];
    let reply_err = |code: i64, message: &str| {
        done();
        relay.send(&json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }));
    };
    let resource = msg["method"] == "resources/read";
    let (tool, args) = if resource {
        let uri = params["uri"].as_str().unwrap_or("");
        match resource_call(uri) {
            Some(x) => x,
            None => return reply_err(-32002, &format!("Resource not found: {uri}")),
        }
    } else {
        let tool = params["name"].as_str().unwrap_or("").to_string();
        if kind(&tool).is_none() {
            return reply_err(-32602, &format!("Unknown tool: {tool}"));
        }
        (tool, params.get("arguments").cloned().unwrap_or(json!({})))
    };
    let token = params["_meta"]["progressToken"].clone();
    let client = relay.client.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut step = 0u64;
    let mut progress = |message: &str| {
        if token.is_null() || cancelled.load(Ordering::SeqCst) {
            return;
        }
        step += 1;
        relay.send(&json!({ "jsonrpc": "2.0", "method": "notifications/progress", "params": { "progressToken": token, "progress": step, "message": message } }));
    };
    let asked = Call { client, tool, args, key: Some(key) };
    // Au second tour, GitGR s'est ouvert pendant l'appel ; un troisième, s'il s'est refermé.
    let result = (0..3)
        .find_map(|_| forward(&asked, &relay.connect, &mut progress).or_else(|| relay.alone.call(&asked, &|| (relay.connect)().is_some(), &mut progress, &cancelled)))
        .unwrap_or_else(|| crate::agent_rules::tool_fail("app_not_running", None));
    done();
    // Annulé par l'agent : pas de réponse (MCP).
    if cancelled.load(Ordering::SeqCst) {
        return;
    }
    if resource {
        if result["isError"] == true {
            let text = result["content"][0]["text"].as_str().unwrap_or("error");
            return reply_err(-32603, text);
        }
        let uri = params["uri"].clone();
        let text = serde_json::to_string_pretty(&result["structuredContent"]).unwrap_or_default();
        relay.send(&json!({ "jsonrpc": "2.0", "id": id, "result": { "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }] } }));
    } else {
        relay.send(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }
}

/// Passe l'appel à GitGR sur une connexion à lui ; `None` : GitGR est fermé, il n'a rien reçu.
/// Fermé pendant l'appel : `app_closed`.
fn forward(call: &Call, connect: &impl Fn() -> Option<Box<dyn Conn>>, on_progress: &mut dyn FnMut(&str)) -> Option<Value> {
    let mut conn = BufReader::new(connect()?);
    let Ok(mut line) = serde_json::to_string(call) else { return Some(tool_error("bad_request", "Malformed call.")) };
    line.push('\n');
    let sent = {
        let w = conn.get_mut();
        w.write_all(line.as_bytes()).and_then(|_| w.flush())
    };
    if sent.is_err() {
        return None;
    }
    Some(loop {
        let mut reply = String::new();
        match (&mut conn).take(MAX_LINE).read_line(&mut reply) {
            Ok(n) if n > 0 => match serde_json::from_str::<Outgoing>(&reply) {
                Ok(Outgoing::Progress { progress }) => on_progress(&progress),
                Ok(Outgoing::Result { result }) => break result,
                Err(_) => break tool_error("bad_reply", "GitGR sent a malformed answer."),
            },
            _ => break tool_error("app_closed", "GitGR was closed during the call; the action may or may not have completed. Check with `status`."),
        }
    })
}

// ---------------------------------------------------------------------------
// Lecture (outils exécutés en Rust, appelés par l'interface après autorisation)
// ---------------------------------------------------------------------------

use crate::git::{run, run_raw};

/// Révision donnée par l'agent : ni option (`-…`), ni espace, ni caractère de contrôle.
fn check_rev(rev: &str) -> Result<(), String> {
    if rev.is_empty() || rev.len() > 256 || rev.starts_with('-') || rev.chars().any(|c| c.is_whitespace() || c.is_control()) {
        Err("invalid_revision".into())
    } else {
        Ok(())
    }
}

fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).filter(|v| !v.is_empty())
}

fn arg_paths(args: &Value) -> Result<Vec<String>, String> {
    let Some(list) = args.get("paths").and_then(Value::as_array) else { return Ok(vec![]) };
    list.iter()
        .map(|p| {
            let p = p.as_str().ok_or("invalid_path")?;
            crate::worktree::check_relative(p)?;
            Ok(p.to_string())
        })
        .collect()
}

/// Texte long coupé à `MAX_TEXT` caractères, à partir de la ligne `offset`.
pub fn page(text: &str, offset: usize) -> Value {
    let lines: Vec<&str> = text.lines().collect();
    let total = lines.len();
    let mut out = String::new();
    let mut next = None;
    for (i, line) in lines.iter().enumerate().skip(offset) {
        if out.len() + line.len() + 1 > MAX_TEXT && !out.is_empty() {
            next = Some(i);
            break;
        }
        out.push_str(line);
        out.push('\n');
    }
    json!({ "text": out, "totalLines": total, "truncated": next.is_some(), "nextOffset": next })
}

/// URL d'un remote sans identifiants (`https://user:token@host/…` → `https://host/…`).
pub fn strip_credentials(url: &str) -> String {
    if let Some((scheme, rest)) = url.split_once("://") {
        let (host, path) = rest.split_once('/').map(|(h, p)| (h, Some(p))).unwrap_or((rest, None));
        if let Some((_, host)) = host.rsplit_once('@') {
            return format!("{scheme}://{host}{}", path.map(|p| format!("/{p}")).unwrap_or_default());
        }
    }
    url.to_string()
}

/// Séparateur des champs lus : aucun nom ni message de Git ne peut contenir un NUL.
const SEP: char = '\0';

/// Lignes données par l'agent (`["+12", "-7", "+20..24"]`) ; 10 000 au plus.
pub fn line_specs(value: &Value) -> Result<Vec<(char, u32)>, String> {
    let list = value.as_array().filter(|l| !l.is_empty()).ok_or("missing_argument")?;
    let mut out = vec![];
    for item in list {
        let text = item.as_str().ok_or("invalid_argument")?.trim();
        let side = text.chars().next().filter(|c| *c == '+' || *c == '-').ok_or("invalid_argument")?;
        let rest = &text[1..];
        let (from, to) = rest.split_once("..").unwrap_or((rest, rest));
        let parse = |x: &str| x.trim().strip_prefix(side).unwrap_or(x.trim()).parse::<u32>().map_err(|_| "invalid_argument".to_string());
        let (from, to) = (parse(from)?, parse(to)?);
        if from == 0 || to < from || out.len() + (to - from) as usize >= 10_000 {
            return Err("invalid_argument".into());
        }
        out.extend((from..=to).map(|n| (side, n)));
    }
    Ok(out)
}

/// Le commit de HEAD est déjà sur un remote.
pub fn head_pushed(root: &Path) -> bool {
    run(Some(root), &["branch", "-r", "--contains", "HEAD"]).is_ok_and(|out| out.lines().any(|l| !l.trim().is_empty()))
}

/// Commit désigné par une révision (`HEAD~1`, `main`, SHA court). Une branche passe avant un tag
/// du même nom, que git choisirait (`refs/tags/x` : le tag).
pub fn resolve(root: &Path, rev: &str) -> Result<String, String> {
    check_rev(rev)?;
    let sha = rev.len() >= 40 && rev.bytes().all(|b| b.is_ascii_hexdigit());
    let branch = if sha || rev == "HEAD" { None } else { crate::agent_write::branch_ref(root, rev) };
    let rev = branch.as_deref().unwrap_or(rev);
    run(Some(root), &["rev-parse", "-q", "--verify", &format!("{rev}^{{commit}}")]).map_err(|_| "unknown_ref".into())
}

/// Révision ou intervalle (`a..b`, `a...b`) d'un diff, en SHA : tel quel, un chemin absolu ferait
/// comparer à git deux fichiers quelconques du disque (`--no-index`).
fn diff_rev(root: &Path, rev: &str) -> Result<String, String> {
    check_rev(rev)?;
    let side = |r: &str| resolve(root, if r.is_empty() { "HEAD" } else { r });
    for sep in ["...", ".."] {
        if let Some((a, b)) = rev.split_once(sep) {
            return Ok(format!("{}{sep}{}", side(a)?, side(b)?));
        }
    }
    // Un arbre (`HEAD:dossier`, `HEAD^{tree}`) ou un fichier d'un commit (`HEAD:a.txt`) se
    // compare aussi : un objet du dépôt, jamais un chemin du disque. Sans `^{object}`, que git lirait
    // comme la fin du chemin.
    resolve(root, rev).or_else(|e| run(Some(root), &["rev-parse", "-q", "--verify", "--end-of-options", rev]).map_err(|_| e))
}

/// Exécute un outil de lecture dans le dépôt `root` (sa racine, déjà retrouvée).
pub fn read_tool(root: &Path, tool: &str, args: &Value) -> Result<Value, String> {
    crate::history::check_dir(root)?;
    let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    match tool {
        "status" => {
            let summary = crate::git::summary(root)?;
            let work = crate::worktree::status(root)?;
            let stash = run(Some(root), &["stash", "list", "-1", "--format=%gd: %gs"]).unwrap_or_default();
            Ok(json!({
                "branch": summary.branch,
                "head": summary.head,
                "upstream": summary.upstream,
                "ahead": summary.ahead,
                "behind": summary.behind,
                "operation": work.operation,
                "staged": work.staged,
                "unstaged": work.unstaged,
                "conflicted": work.conflicted,
                "latestStash": if stash.is_empty() { None } else { Some(stash) },
            }))
        }
        "log" => {
            let max = args.get("max_count").and_then(Value::as_u64).unwrap_or(100).clamp(1, 500).to_string();
            let skip = args.get("skip").and_then(Value::as_u64).unwrap_or(0).to_string();
            let rev = arg_str(args, "rev").unwrap_or("HEAD");
            check_rev(rev)?;
            let format = "--format=%H%x00%P%x00%an <%ae>%x00%aI%x00%D%x00%s";
            let max_arg = format!("--max-count={max}");
            let skip_arg = format!("--skip={skip}");
            let author_arg;
            let mut cmd: Vec<&str> = vec!["log", format, &max_arg, &skip_arg];
            if let Some(a) = arg_str(args, "author") {
                author_arg = format!("--author={a}");
                cmd.push(&author_arg);
            }
            cmd.extend(["--end-of-options", rev, "--"]);
            let path = arg_str(args, "path");
            if let Some(p) = path {
                crate::worktree::check_relative(p)?;
                cmd.push(p);
            }
            let out = run(Some(root), &cmd).map_err(|e| if e.contains("does not have any commits") { "no_commits".to_string() } else { e })?;
            let commits: Vec<Value> = out
                .lines()
                .filter_map(|l| {
                    let f: Vec<&str> = l.split(SEP).collect();
                    (f.len() == 6).then(|| {
                        json!({
                            "sha": f[0],
                            "parents": f[1].split_whitespace().collect::<Vec<_>>(),
                            "author": f[2],
                            "date": f[3],
                            "refs": f[4].split(", ").filter(|r| !r.is_empty()).collect::<Vec<_>>(),
                            "subject": f[5],
                        })
                    })
                })
                .collect();
            Ok(json!({ "commits": commits }))
        }
        "show_commit" => {
            let rev = arg_str(args, "rev").ok_or("missing_argument")?;
            check_rev(rev)?;
            let out = run_raw(Some(root), &["show", "--format=fuller", "--stat", "--patch", "--no-color", "--no-ext-diff", "--no-textconv", "--end-of-options", rev, "--"])?;
            Ok(page(&out, offset))
        }
        "diff" => {
            let mut cmd: Vec<String> = vec!["diff".into(), "--no-color".into(), "--no-ext-diff".into(), "--no-textconv".into()];
            if args.get("staged").and_then(Value::as_bool).unwrap_or(false) {
                cmd.push("--cached".into());
            }
            let from = arg_str(args, "from");
            let to = arg_str(args, "to");
            if to.is_some() && from.is_none() {
                return Err("missing_argument".into());
            }
            cmd.push("--end-of-options".into());
            for r in [from, to].into_iter().flatten() {
                cmd.push(diff_rev(root, r)?);
            }
            cmd.push("--".into());
            cmd.extend(arg_paths(args)?);
            let refs: Vec<&str> = cmd.iter().map(String::as_str).collect();
            Ok(page(&run_raw(Some(root), &refs)?, offset))
        }
        "branches" => {
            let format = "--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)%00%(committerdate:iso-strict)%00%(contents:subject)";
            let out = run(Some(root), &["for-each-ref", format, "refs/heads", "refs/remotes"])?;
            let merged: std::collections::HashSet<String> = run(Some(root), &["for-each-ref", "--merged=HEAD", "--format=%(refname)", "refs/heads", "refs/remotes"])
                .unwrap_or_default()
                .lines()
                .map(str::to_string)
                .collect();
            let mut local = vec![];
            let mut remote = vec![];
            for l in out.lines() {
                let f: Vec<&str> = l.split(SEP).collect();
                if f.len() != 7 || f[0].ends_with("/HEAD") {
                    continue;
                }
                let entry = |name: &str| {
                    json!({
                        "name": name,
                        "sha": f[1],
                        "upstream": (!f[2].is_empty()).then_some(f[2]),
                        "tracking": (!f[3].is_empty()).then_some(f[3]),
                        "current": f[4] == "*",
                        "merged": merged.contains(f[0]),
                        "date": f[5],
                        "subject": f[6],
                    })
                };
                if let Some(name) = f[0].strip_prefix("refs/heads/") {
                    local.push(entry(name));
                } else if let Some(name) = f[0].strip_prefix("refs/remotes/") {
                    remote.push(entry(name));
                }
            }
            Ok(json!({ "local": local, "remote": remote }))
        }
        "stashes" => {
            let out = run(Some(root), &["stash", "list", "--format=%gd%x00%H%x00%cI%x00%gs"]).unwrap_or_default();
            let list: Vec<Value> = out
                .lines()
                .filter_map(|l| {
                    let f: Vec<&str> = l.split(SEP).collect();
                    (f.len() == 4).then(|| json!({ "name": f[0], "sha": f[1], "date": f[2], "message": f[3] }))
                })
                .collect();
            Ok(json!({ "stashes": list }))
        }
        "tags" => {
            let format = "--format=%(refname:short)%00%(objecttype)%00%(objectname)%00%(*objectname)%00%(contents:subject)";
            let out = run(Some(root), &["for-each-ref", "--sort=-creatordate", format, "refs/tags"])?;
            let list: Vec<Value> = out
                .lines()
                .filter_map(|l| {
                    let f: Vec<&str> = l.split(SEP).collect();
                    // Tag annoté : `%(*objectname)` (l'objet pointé), sinon l'objet lui-même
                    // (SHA-1 comme SHA-256).
                    (f.len() == 5).then(|| {
                        json!({
                            "name": f[0],
                            "annotated": f[1] == "tag",
                            "target": if f[3].is_empty() { f[2] } else { f[3] },
                            "message": (f[1] == "tag").then_some(f[4]),
                        })
                    })
                })
                .collect();
            Ok(json!({ "tags": list }))
        }
        "remotes" => {
            let names = run(Some(root), &["remote"])?;
            let list: Vec<Value> = names
                .lines()
                .filter(|n| !n.is_empty())
                .map(|name| {
                    let url = run(Some(root), &["remote", "get-url", "--", name]).unwrap_or_default();
                    let push = run(Some(root), &["remote", "get-url", "--push", "--", name]).unwrap_or_default();
                    json!({ "name": name, "url": strip_credentials(&url), "pushUrl": strip_credentials(&push) })
                })
                .collect();
            Ok(json!({ "remotes": list }))
        }
        "blame" => {
            let file = arg_str(args, "path").ok_or("missing_argument")?;
            crate::worktree::check_relative(file)?;
            let mut cmd = vec!["blame", "--no-textconv", "--date=short", "-s"];
            let rev = arg_str(args, "rev").map(|r| resolve(root, r)).transpose()?;
            match &rev {
                Some(sha) => cmd.push(sha),
                // Fichier du disque : jamais à travers un lien, qui mènerait hors du dépôt.
                None => crate::worktree::writable_file(root, file).map(|_| ())?,
            }
            cmd.extend(["--", file]);
            Ok(page(&run_raw(Some(root), &cmd)?, offset))
        }
        // Pour `show_in_gitgr`.
        "resolve" => Ok(json!({ "sha": resolve(root, arg_str(args, "rev").ok_or("missing_argument")?)? })),
        _ => Err("unknown_tool".into()),
    }
}

// ---------------------------------------------------------------------------
// Journal des agents
// ---------------------------------------------------------------------------

static LOG_FILE: OnceLock<PathBuf> = OnceLock::new();
static LOG_LOCK: Mutex<()> = Mutex::new(());

pub fn set_log_file(path: PathBuf) {
    let _ = LOG_FILE.set(path);
}

/// Entrées du journal, la plus ancienne d'abord.
pub fn read_log() -> Vec<Value> {
    let Some(path) = LOG_FILE.get() else { return vec![] };
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _shared = lock_log(path);
    read_entries(path)
}

fn read_entries(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

/// Verrou du journal, que l'app et les relais écrivent ; pas obtenu en 2 s : on s'en passe.
fn lock_log(path: &Path) -> Option<crate::locks::Held> {
    crate::locks::take(&path.with_extension("lock"), Duration::from_secs(2), || false).ok().flatten()
}

/// Ajoute une entrée ; seules les `LOG_LIMIT` dernières sont gardées.
pub fn append_log(entry: Value) -> Result<(), String> {
    let Some(path) = LOG_FILE.get() else { return Ok(()) };
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    append_to(path, entry)
}

fn append_to(path: &Path, entry: Value) -> Result<(), String> {
    let _shared = lock_log(path);
    let mut entries = read_entries(path);
    entries.push(entry);
    let start = entries.len().saturating_sub(LOG_LIMIT);
    let text: String = entries[start..].iter().filter_map(|e| serde_json::to_string(e).ok()).map(|l| l + "\n").collect();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, text).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git").current_dir(dir).args(args).output().unwrap();
        assert!(ok.status.success(), "{args:?}: {}", String::from_utf8_lossy(&ok.stderr));
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        git(p, &["init", "-q", "-b", "main"]);
        git(p, &["config", "user.name", "T"]);
        git(p, &["config", "user.email", "t@example.com"]);
        git(p, &["config", "commit.gpgsign", "false"]);
        std::fs::write(p.join("a.txt"), "one\n").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-q", "-m", "premier"]);
        dir
    }

    #[cfg(windows)]
    #[test]
    fn a_client_gone_before_being_accepted_is_still_read() {
        let name = std::path::PathBuf::from(format!(r"\\.\pipe\gitgr-test-{}", new_key()));
        let pipe = win::create(&name, true).unwrap();
        let mut client = std::fs::OpenOptions::new().read(true).write(true).open(&name).unwrap();
        client.write_all(b"{\"cancel\":\"k\"}\n").unwrap();
        drop(client);
        let mut line = String::new();
        BufReader::new(win::accept(pipe).unwrap()).read_line(&mut line).unwrap();
        assert_eq!(line, "{\"cancel\":\"k\"}\n");
    }

    /// Sortie du relais partagée entre ses fils, relue après coup.
    #[derive(Clone, Default)]
    struct Shared(std::sync::Arc<Mutex<Vec<u8>>>);
    impl Write for Shared {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// Relais qui ne fait rien lui-même.
    struct Closed;
    impl Fallback for Closed {
        fn call(&self, _: &Call, _: &dyn Fn() -> bool, _: &mut dyn FnMut(&str), _: &AtomicBool) -> Option<Value> {
            Some(crate::agent_rules::tool_fail("app_not_running", None))
        }
        fn cancel(&self, _: &str) {}
    }

    /// Messages écrits par le relais ; les réponses rangées par identifiant (les appels
    /// s'exécutent en parallèle), les notifications à la fin dans leur ordre.
    fn rpc(lines: &[Value], connect: impl Fn() -> Option<Box<dyn Conn>> + Send + Sync + 'static) -> Vec<Value> {
        let input: String = lines.iter().map(|l| l.to_string() + "\n").collect();
        let out = Shared::default();
        relay(Cursor::new(input), out.clone(), connect, Closed);
        let text = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
        let mut msgs: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        msgs.sort_by_key(|m| m["id"].as_i64().unwrap_or(i64::MAX));
        msgs
    }

    #[test]
    fn the_relay_answers_initialize_and_lists_tools_without_the_app() {
        let out = rpc(
            &[
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"claude-code","version":"1"}}}),
                json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
                json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
                json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"status","arguments":{"repo":"."}}}),
                json!({"jsonrpc":"2.0","id":4,"method":"nope"}),
            ],
            || None,
        );
        // La notification n'a pas de réponse.
        assert_eq!(out.len(), 4);
        assert_eq!(out[0]["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(out[0]["result"]["serverInfo"]["name"], "gitgr");
        let icon = &out[0]["result"]["serverInfo"]["icons"][0];
        assert_eq!(icon["mimeType"], "image/png");
        assert!(icon["src"].as_str().unwrap().starts_with("data:image/png;base64,iVBORw0KGgo"));
        let tools = out[1]["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["name"] == "commit"));
        assert!(tools.iter().all(|t| t["inputSchema"]["required"][0] == "repo"));
        // GitGR fermé : l'outil le dit, sans rien lancer.
        assert_eq!(out[2]["result"]["isError"], true);
        assert_eq!(out[2]["result"]["structuredContent"]["error"], "app_not_running");
        assert_eq!(out[3]["error"]["code"], -32601);
    }

    #[test]
    fn an_open_app_that_cannot_be_reached_is_not_taken_for_closed() {
        let dir = tempfile::tempdir().unwrap();
        assert!(connect(&endpoint(dir.path())).is_none());
        let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"status","arguments":{"repo":"."}}});
        let out = rpc(&[call], || Some(Unreachable::conn()));
        assert_eq!(out[0]["result"]["structuredContent"]["error"], "app_unreachable");
    }

    #[test]
    fn an_unknown_protocol_version_gets_ours() {
        let out = rpc(&[json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"1999-01-01"}})], || None);
        assert_eq!(out[0]["result"]["protocolVersion"], PROTOCOL);
    }

    #[cfg(unix)]
    #[test]
    fn calls_go_through_the_endpoint_to_the_app_with_the_client_name() {
        let dir = tempfile::tempdir().unwrap();
        let ep = endpoint(dir.path());
        start(&ep, |call: Call, _: &mut dyn FnMut(&str)| json!({ "content": [], "structuredContent": { "client": call.client, "tool": call.tool, "args": call.args } }), |_| {}).unwrap();
        // Socket réservé à l'utilisateur.
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&ep).unwrap().permissions().mode() & 0o777, 0o600);
        // Un deuxième GitGR avec le même dossier ne prend pas la place du premier.
        assert!(start(&ep, |_, _| json!({}), |_| {}).is_err());
        let out = rpc(
            &[
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"claude-code"}}}),
                json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"push","arguments":{"repo":"/r","remote":"origin"}}}),
                json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"fetch","arguments":{"repo":"/r"}}}),
                json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"rm_rf","arguments":{"repo":"/r"}}}),
            ],
            move || connect(&ep),
        );
        let first = &out[1]["result"]["structuredContent"];
        assert_eq!(first["client"], "Claude Code");
        assert_eq!(first["tool"], "push");
        assert_eq!(first["args"]["remote"], "origin");
        assert_eq!(out[2]["result"]["structuredContent"]["tool"], "fetch");
        // Outil inconnu : refusé par le relais, jamais transmis.
        assert_eq!(out[3]["error"]["code"], -32602);
    }

    #[cfg(unix)]
    #[test]
    fn calls_run_in_parallel_with_progress_and_the_agent_can_cancel_one() {
        let dir = tempfile::tempdir().unwrap();
        let ep = endpoint(dir.path());
        let (cancel_tx, cancel_rx) = mpsc::channel::<String>();
        let cancel_rx = Mutex::new(cancel_rx);
        let cancel_tx = Mutex::new(cancel_tx);
        start(
            &ep,
            move |call: Call, progress: &mut dyn FnMut(&str)| match call.tool.as_str() {
                // Attend son annulation (5 s au plus), en disant où il en est.
                "fetch" => {
                    progress("Waiting for its turn");
                    let got = cancel_rx.lock().unwrap().recv_timeout(Duration::from_secs(5)).ok();
                    json!({ "content": [], "structuredContent": { "cancelledKey": got == call.key } })
                }
                "pull" => {
                    progress("Running pull");
                    progress("Done");
                    json!({ "content": [], "structuredContent": { "pulled": true } })
                }
                _ => json!({ "content": [], "structuredContent": { "tool": call.tool } }),
            },
            move |key: &str| cancel_tx.lock().unwrap().send(key.to_string()).unwrap(),
        )
        .unwrap();
        let out = rpc(
            &[
                json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"fetch","arguments":{"repo":"/r"},"_meta":{"progressToken":"f"}}}),
                // Répondu pendant que le fetch attend : les appels ne s'attendent pas.
                json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"status","arguments":{"repo":"/r"}}}),
                json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"pull","arguments":{"repo":"/r"},"_meta":{"progressToken":7}}}),
                json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1,"reason":"user"}}),
            ],
            move || connect(&ep),
        );
        // Annulé : pas de réponse.
        assert!(out.iter().all(|m| m["id"] != 1), "{out:?}");
        assert!(out.iter().any(|m| m["id"] == 2 && m["result"]["structuredContent"]["tool"] == "status"));
        assert!(out.iter().any(|m| m["id"] == 3 && m["result"]["structuredContent"]["pulled"] == true));
        let pull_progress: Vec<&Value> = out.iter().filter(|m| m["method"] == "notifications/progress" && m["params"]["progressToken"] == 7).collect();
        assert_eq!(pull_progress.len(), 2);
        assert_eq!(pull_progress[0]["params"]["progress"], 1);
        assert_eq!(pull_progress[1]["params"]["message"], "Done");
        // Sans `progressToken`, rien n'est envoyé.
        assert!(out.iter().filter(|m| m["method"] == "notifications/progress").all(|m| m["params"]["progressToken"] != Value::Null));
    }

    #[test]
    fn a_cancel_that_arrives_first_refuses_its_call() {
        READY.store(true, Ordering::SeqCst);
        assert_eq!(cancel_key("cle-en-avance"), None);
        let out = ask_ui(Call { client: "a".into(), tool: "fetch".into(), args: json!({}), key: Some("cle-en-avance".into()) }, |_, _| panic!("jamais transmis"), &mut |_| {});
        assert_eq!(out["structuredContent"]["error"], "cancelled");
    }

    #[cfg(unix)]
    #[test]
    fn resources_are_listed_by_the_relay_and_read_through_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let ep = endpoint(dir.path());
        start(&ep, |call: Call, _: &mut dyn FnMut(&str)| json!({ "content": [], "structuredContent": { "tool": call.tool, "repo": call.args["repo"] } }), |_| {}).unwrap();
        let out = rpc(
            &[
                json!({"jsonrpc":"2.0","id":1,"method":"resources/list"}),
                json!({"jsonrpc":"2.0","id":2,"method":"resources/templates/list"}),
                json!({"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"gitgr://status?repo=C%3A%5Cd%C3%A9p%C3%B4t"}}),
                json!({"jsonrpc":"2.0","id":4,"method":"resources/read","params":{"uri":"gitgr://activity"}}),
                json!({"jsonrpc":"2.0","id":5,"method":"resources/read","params":{"uri":"file:///etc/passwd"}}),
            ],
            move || connect(&ep),
        );
        assert_eq!(out[0]["result"]["resources"][0]["uri"], ACTIVITY_URI);
        assert_eq!(out[1]["result"]["resourceTemplates"][0]["uriTemplate"], "gitgr://status{?repo}");
        let status: Value = serde_json::from_str(out[2]["result"]["contents"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(status, json!({ "tool": "status", "repo": "C:\\dépôt" }));
        assert_eq!(out[2]["result"]["contents"][0]["uri"], "gitgr://status?repo=C%3A%5Cd%C3%A9p%C3%B4t");
        let activity: Value = serde_json::from_str(out[3]["result"]["contents"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(activity["tool"], "activity");
        assert_eq!(out[4]["error"]["code"], -32002);
    }

    #[test]
    fn changed_lines_are_found_in_the_diff() {
        let dir = repo();
        let p = dir.path();
        std::fs::write(p.join("a.txt"), "un\ntwo\nthree\n").unwrap();
        assert_eq!(line_specs(&json!(["+1", "-1", "+2..3"])).unwrap(), vec![('+', 1), ('-', 1), ('+', 2), ('+', 3)]);
        assert_eq!(line_specs(&json!(["+3..+4"])).unwrap(), vec![('+', 3), ('+', 4)]);
        for bad in [json!([]), json!(["12"]), json!(["+0"]), json!(["+5..2"]), json!(["+1..99999"])] {
            assert!(line_specs(&bad).is_err(), "{bad}");
        }
        let (refs, fingerprint) = crate::worktree::line_refs(p, "a.txt", &[('+', 2)], false).unwrap();
        // Hunk 0 : `-one`, `+un`, `+two`, `+three` → `+two` est sa ligne 2.
        assert_eq!(refs.iter().map(|r| (r.hunk, r.line)).collect::<Vec<_>>(), [(0, 2)]);
        assert_eq!(crate::worktree::line_refs(p, "a.txt", &[('+', 9)], false).unwrap_err(), "line_not_changed");
        // Le patch construit avec ces indices n'indexe que `two`.
        crate::worktree::stage_lines(p, "a.txt", None, &refs, &fingerprint, false).unwrap();
        assert_eq!(run(Some(p), &["show", ":a.txt"]).unwrap(), "one\ntwo");
    }

    #[test]
    fn a_reply_reaches_the_waiting_call_only_once() {
        READY.store(true, Ordering::SeqCst);
        let (id_tx, id_rx) = mpsc::channel();
        let waiting = std::thread::spawn(move || {
            ask_ui(Call { client: "a".into(), tool: "status".into(), args: json!({}), key: None }, |id, _| id_tx.send(id).is_ok(), &mut |_| {})
        });
        let id = id_rx.recv().unwrap();
        assert!(deliver(id, json!({ "content": [{ "type": "text", "text": "ok" }] })));
        assert_eq!(waiting.join().unwrap()["content"][0]["text"], "ok");
        assert!(!deliver(id, json!({})));
    }

    #[test]
    fn read_tools_answer_from_git() {
        let dir = repo();
        let p = dir.path();
        std::fs::write(p.join("a.txt"), "one\ntwo\n").unwrap();
        git(p, &["checkout", "-q", "-b", "sujet"]);
        let st = read_tool(p, "status", &json!({})).unwrap();
        assert_eq!(st["branch"], "sujet");
        assert_eq!(st["unstaged"][0]["path"], "a.txt");
        let log = read_tool(p, "log", &json!({ "max_count": 5 })).unwrap();
        assert_eq!(log["commits"][0]["subject"], "premier");
        let diff = read_tool(p, "diff", &json!({})).unwrap();
        assert!(diff["text"].as_str().unwrap().contains("+two"));
        let br = read_tool(p, "branches", &json!({})).unwrap();
        let names: Vec<&str> = br["local"].as_array().unwrap().iter().map(|b| b["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["main", "sujet"]);
        assert_eq!(br["local"][1]["current"], true);
        assert_eq!(br["local"][0]["merged"], true);
        let show = read_tool(p, "show_commit", &json!({ "rev": "HEAD" })).unwrap();
        assert!(show["text"].as_str().unwrap().contains("premier"));
        git(p, &["tag", "-a", "v1", "-m", "version un"]);
        let tags = read_tool(p, "tags", &json!({})).unwrap();
        assert_eq!(tags["tags"][0]["name"], "v1");
        assert_eq!(tags["tags"][0]["message"], "version un");
        let head = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(tags["tags"][0]["target"].as_str().unwrap(), head.trim());
        assert_eq!(read_tool(p, "resolve", &json!({ "rev": "main" })).unwrap()["sha"], head.trim());
        assert_eq!(read_tool(p, "resolve", &json!({ "rev": "absente" })).unwrap_err(), "unknown_ref");
        let blame = read_tool(p, "blame", &json!({ "path": "a.txt" })).unwrap();
        assert!(blame["text"].as_str().unwrap().contains("one"));
    }

    #[test]
    fn read_tools_refuse_options_and_paths_outside() {
        let dir = repo();
        let p = dir.path();
        assert_eq!(read_tool(p, "log", &json!({ "rev": "--output=/tmp/x" })).unwrap_err(), "invalid_revision");
        assert_eq!(read_tool(p, "show_commit", &json!({ "rev": "HEAD --stat" })).unwrap_err(), "invalid_revision");
        assert_eq!(read_tool(p, "diff", &json!({ "paths": ["../etc/passwd"] })).unwrap_err(), "invalid_path");
        assert_eq!(read_tool(p, "blame", &json!({ "path": "/etc/passwd" })).unwrap_err(), "invalid_path");
        assert_eq!(read_tool(p, "blame", &json!({ "path": ".git/config" })).unwrap_err(), "outside_repo");
        // Un nom d'auteur ne décale pas les champs du journal.
        run(Some(p), &["-c", "user.name=A\u{1f}B", "-c", "user.email=a@b", "commit", "-q", "--allow-empty", "-m", "sujet\u{1f}x"]).unwrap();
        let log = read_tool(p, "log", &json!({ "max_count": 1 })).unwrap();
        assert_eq!(log["commits"][0]["subject"], "sujet\u{1f}x");
        assert_eq!(read_tool(p, "diff", &json!({ "to": "HEAD" })).unwrap_err(), "missing_argument");
        std::fs::create_dir(p.join("sous")).unwrap();
        std::fs::write(p.join("sous/b.txt"), "b\n").unwrap();
        run(Some(p), &["add", "sous"]).unwrap();
        run(Some(p), &["commit", "-q", "-m", "sous"]).unwrap();
        // Un fichier hors du dépôt n'est pas une révision.
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "secret").unwrap();
        let secret = outside.path().join("secret.txt").to_string_lossy().replace('\\', "/");
        for args in [json!({ "from": &secret }), json!({ "from": &secret, "to": &secret }), json!({ "from": "/dev/null", "to": &secret })] {
            assert_eq!(read_tool(p, "diff", &args).unwrap_err(), "unknown_ref", "{args}");
        }
        for args in [json!({ "from": "HEAD" }), json!({ "from": "HEAD..HEAD" }), json!({ "from": "HEAD...HEAD" }), json!({ "from": "HEAD^{tree}" }), json!({ "from": "HEAD:a.txt", "to": "HEAD:a.txt" }), json!({ "from": "HEAD:sous" })] {
            assert!(read_tool(p, "diff", &args).is_ok(), "{args}");
        }
    }

    #[test]
    fn long_text_is_paged_by_line() {
        let text: String = (0..20_000).map(|i| format!("ligne {i}\n")).collect();
        let first = page(&text, 0);
        assert_eq!(first["truncated"], true);
        let next = first["nextOffset"].as_u64().unwrap() as usize;
        assert!(first["text"].as_str().unwrap().len() <= MAX_TEXT);
        let second = page(&text, next);
        assert!(second["text"].as_str().unwrap().starts_with(&format!("ligne {next}\n")));
        assert_eq!(page("a\nb\n", 0)["truncated"], false);
    }

    #[test]
    fn credentials_are_removed_from_remote_urls() {
        assert_eq!(strip_credentials("https://user:tok@github.com/o/r.git"), "https://github.com/o/r.git");
        assert_eq!(strip_credentials("git@github.com:o/r.git"), "git@github.com:o/r.git");
        assert_eq!(strip_credentials("ssh://git@host/o/r"), "ssh://host/o/r");
    }

    #[test]
    fn the_log_keeps_the_last_entries() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("agents.log");
        for i in 0..(LOG_LIMIT + 5) {
            append_to(&file, json!({ "n": i })).unwrap();
        }
        let entries = read_entries(&file);
        assert_eq!(entries.len(), LOG_LIMIT);
        assert_eq!(entries[0]["n"], 5);
    }

    #[test]
    fn tool_kinds_follow_the_framing() {
        assert_eq!(kind("status"), Some(Kind::Read));
        assert_eq!(kind("commit"), Some(Kind::Write));
        assert_eq!(kind("delete_branch"), Some(Kind::Destructive));
        assert_eq!(kind("ci_wait"), Some(Kind::Read));
        assert_eq!(kind("ci_retry"), Some(Kind::Write));
        assert_eq!(kind("abort_operation"), Some(Kind::Destructive));
        for tool in ["ci_play", "ci_dispatch", "ci_cancel"] {
            assert_eq!(kind(tool), Some(Kind::Destructive));
        }
        assert_eq!(kind("shell"), None);
    }
}
