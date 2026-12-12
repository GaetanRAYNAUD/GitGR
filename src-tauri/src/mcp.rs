//! Serveur MCP pour les agents (Claude Code, Cursor…) : outils Git qui passent par GitGR
//! (cf. docs/cadrage-mcp.md).
//!
//! - **Relais** : l'agent lance `GitGR.exe mcp` (cf. `run_if_requested`, appelé par `main`).
//!   Cette copie, sans fenêtre, parle JSON-RPC (MCP) sur son entrée / sa sortie standard. Elle
//!   répond elle-même à `initialize`, `ping` et `tools/list`, et passe chaque `tools/call` à
//!   GitGR ouvert. GitGR fermé : `app_not_running`, rien n'est lancé.
//! - **Canal** : un point d'entrée par utilisateur, qu'on trouve sans variable ni fichier de
//!   jeton : canal nommé sous Windows (`\\.\pipe\gitgr-mcp-<empreinte du dossier de config>`,
//!   clients distants refusés, écriture réservée à l'utilisateur par la DACL par défaut) ;
//!   socket Unix `mcp.sock` en `0600` dans le dossier de config ailleurs. Jamais de port TCP.
//!   Le nom dépend du dossier de configuration : deux GitGR lancés avec des `GITGR_CONFIG_DIR`
//!   différents (tests) ont chacun le leur.
//! - **App** : chaque appel devient l'évènement `mcp-call` pour l'interface, qui vérifie
//!   l'autorisation et le niveau, exécute l'outil (la lecture par `mcp_read`, l'écriture par
//!   la file d'opérations, comme un clic) et répond par `mcp_reply`.
//!
//! Sur le canal, une ligne JSON par appel : `{"client": "…", "tool": "…", "args": {…}}`, puis
//! `{"result": <CallToolResult>}`. Le relais attend la réponse avant de lire l'appel suivant :
//! un seul échange à la fois sur une connexion (un canal nommé synchrone ne lit et n'écrit pas
//! en même temps).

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

/// Catégorie d'un outil, pour le niveau d'accès (cf. l'interface, `lib/agents.ts`).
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
            "Push the current branch (sets its upstream if it has none). `force_with_lease` is destructive: confirmed by the user unless allowed. Never `--force`.",
            vec![("remote", s("Remote (default: the upstream's, else origin).")), ("force_with_lease", b("Push with --force-with-lease."))],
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
        ("abort_operation", Write, "Abort the merge, rebase, cherry-pick or revert in progress.", vec![], &[]),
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
    ]
}

/// Catégorie d'un outil (`None` : inconnu).
pub fn kind(tool: &str) -> Option<Kind> {
    tools().into_iter().find(|t| t.0 == tool).map(|t| t.1)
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
                    "openWorldHint": matches!(name, "fetch" | "pull" | "push" | "delete_branch"),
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

/// Se connecte à GitGR ouvert ; `None` s'il ne répond pas.
pub fn connect(endpoint: &Path) -> Option<Box<dyn Conn>> {
    #[cfg(unix)]
    {
        std::os::unix::net::UnixStream::connect(endpoint).ok().map(|s| Box::new(s) as Box<dyn Conn>)
    }
    #[cfg(windows)]
    {
        // Toutes les instances occupées (un autre agent se connecte au même instant) : l'app
        // en recrée une aussitôt, on réessaie un peu.
        for _ in 0..20 {
            match std::fs::OpenOptions::new().read(true).write(true).open(endpoint) {
                Ok(f) => return Some(Box::new(f)),
                Err(e) if e.raw_os_error() == Some(231) => std::thread::sleep(Duration::from_millis(50)),
                Err(_) => return None,
            }
        }
        None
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
}

#[derive(Serialize, Deserialize)]
struct Reply {
    result: Value,
}

type Handler = std::sync::Arc<dyn Fn(Call) -> Value + Send + Sync>;

/// Ouvre le point d'entrée (au démarrage de l'app) ; `handle` répond à chaque appel (il peut
/// attendre l'utilisateur : chaque connexion a son fil).
pub fn start(endpoint: &Path, handle: impl Fn(Call) -> Value + Send + Sync + 'static) -> std::io::Result<()> {
    let handle: Handler = std::sync::Arc::new(handle);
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
                let handle = handle.clone();
                std::thread::spawn(move || serve(stream, handle));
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
                    let handle = handle.clone();
                    std::thread::spawn(move || serve(file, handle));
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
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };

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

    /// Attend un client sur cette instance ; la connexion, en fichier.
    pub fn accept(pipe: Pipe) -> Option<File> {
        // SAFETY : handle valide, appel bloquant sans OVERLAPPED.
        let ok = unsafe { ConnectNamedPipe(pipe.0, std::ptr::null_mut()) } != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
        if ok {
            // SAFETY : le fichier prend possession du handle (fermé avec lui).
            Some(unsafe { File::from_raw_handle(pipe.0 as _) })
        } else {
            unsafe { CloseHandle(pipe.0) };
            None
        }
    }
}

/// Une connexion du relais : un appel, sa réponse, et ainsi de suite.
fn serve<S: Read + Write>(stream: S, handle: Handler) {
    let mut reader = BufReader::new(stream);
    loop {
        let mut line = String::new();
        match (&mut reader).take(MAX_LINE).read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        let result = match serde_json::from_str::<Call>(&line) {
            Ok(call) => handle(call),
            Err(_) => tool_error("bad_request", "Malformed call."),
        };
        let Ok(mut out) = serde_json::to_string(&Reply { result }) else { return };
        out.push('\n');
        let stream = reader.get_mut();
        if stream.write_all(out.as_bytes()).and_then(|_| stream.flush()).is_err() {
            return;
        }
    }
}

// ---------------------------------------------------------------------------
// Appels en attente de l'interface
// ---------------------------------------------------------------------------

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static PENDING: Mutex<Option<HashMap<u64, mpsc::Sender<Value>>>> = Mutex::new(None);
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

fn pending() -> std::sync::MutexGuard<'static, Option<HashMap<u64, mpsc::Sender<Value>>>> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Passe l'appel à l'interface par `emit(id, call)` et attend sa réponse (`deliver`).
pub fn ask_ui(call: Call, emit: impl FnOnce(u64, &Call) -> bool) -> Value {
    if !wait_ready(READY_WAIT) {
        return tool_error("app_not_ready", "GitGR is starting; try again in a few seconds.");
    }
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    pending().get_or_insert_with(HashMap::new).insert(id, tx);
    let result = if emit(id, &call) {
        rx.recv_timeout(REPLY_TIMEOUT).unwrap_or_else(|_| tool_error("timeout", "GitGR did not answer in time."))
    } else {
        tool_error("app_not_ready", "GitGR could not receive the call.")
    };
    pending().get_or_insert_with(HashMap::new).remove(&id);
    result
}

/// Réponse de l'interface à l'appel `id` ; `false` s'il n'est plus attendu.
pub fn deliver(id: u64, result: Value) -> bool {
    match pending().as_mut().and_then(|m| m.remove(&id)) {
        Some(tx) => tx.send(result).is_ok(),
        None => false,
    }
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
    let ep = endpoint(&dir);
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    relay(stdin.lock(), stdout.lock(), || connect(&ep));
    std::process::exit(0);
}

/// Boucle du relais : `input` (JSON-RPC, une ligne par message), `output`, et de quoi joindre
/// GitGR (`connect`, retenté à chaque appel tant qu'il ne répond pas).
pub fn relay(input: impl BufRead, mut output: impl Write, connect: impl Fn() -> Option<Box<dyn Conn>>) {
    let mut client = String::from("agent");
    let mut conn: Option<BufReader<Box<dyn Conn>>> = None;
    let mut input = input;
    loop {
        let mut line = String::new();
        match (&mut input).take(MAX_LINE).read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => answer(&msg, &mut client, &mut conn, &connect),
            Err(_) => Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })),
        };
        if let Some(reply) = reply {
            let Ok(mut out) = serde_json::to_string(&reply) else { continue };
            out.push('\n');
            if output.write_all(out.as_bytes()).and_then(|_| output.flush()).is_err() {
                return;
            }
        }
    }
}

/// Réponse à un message JSON-RPC (`None` : une notification, sans réponse).
fn answer(msg: &Value, client: &mut String, conn: &mut Option<BufReader<Box<dyn Conn>>>, connect: &impl Fn() -> Option<Box<dyn Conn>>) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let ok = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    let err = |code: i64, message: &str| Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }));
    match method {
        "initialize" => {
            let info = &params["clientInfo"];
            if let Some(name) = info["title"].as_str().or(info["name"].as_str()).filter(|n| !n.trim().is_empty()) {
                *client = client_name(name);
            }
            let asked = params["protocolVersion"].as_str().unwrap_or(PROTOCOL);
            let version = if PROTOCOLS.contains(&asked) { asked } else { PROTOCOL };
            ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "gitgr", "title": "GitGR", "version": env!("CARGO_PKG_VERSION") },
                "instructions": "Git tools that go through the GitGR desktop app: the repository's GitGR profile (identity, signing, SSH key, account), pull strategy and auto-stash apply, every action shows up in GitGR and can be undone there. GitGR must be open. The user authorises each repository and confirms destructive actions; a refusal returns `refused_by_user`.",
            }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(tool_list()),
        "tools/call" => {
            let tool = params["name"].as_str().unwrap_or("").to_string();
            if kind(&tool).is_none() {
                return err(-32602, &format!("Unknown tool: {tool}"));
            }
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            ok(forward(&Call { client: client.clone(), tool, args }, conn, connect))
        }
        _ => err(-32601, "Method not found"),
    }
}

/// Nom d'agent affiché dans GitGR : court, sans caractères de contrôle.
fn client_name(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control()).take(60).collect();
    match clean.trim() {
        "claude-code" => "Claude Code".to_string(),
        other => other.to_string(),
    }
}

/// Passe l'appel à GitGR ; GitGR fermé : `app_not_running`, fermé pendant l'appel : `app_closed`.
fn forward(call: &Call, conn: &mut Option<BufReader<Box<dyn Conn>>>, connect: &impl Fn() -> Option<Box<dyn Conn>>) -> Value {
    let not_running = || tool_error("app_not_running", "Open GitGR so that the agent can use it (GitGR is not running). Ask the user to open it.");
    if conn.is_none() {
        *conn = connect().map(BufReader::new);
    }
    let Some(c) = conn.as_mut() else { return not_running() };
    let Ok(mut line) = serde_json::to_string(call) else { return tool_error("bad_request", "Malformed call.") };
    line.push('\n');
    let sent = {
        let w = c.get_mut();
        w.write_all(line.as_bytes()).and_then(|_| w.flush())
    };
    if sent.is_err() {
        // Connexion d'un GitGR fermé depuis : une nouvelle tentative, sur un GitGR rouvert.
        *conn = connect().map(BufReader::new);
        let Some(c) = conn.as_mut() else { return not_running() };
        let w = c.get_mut();
        if w.write_all(line.as_bytes()).and_then(|_| w.flush()).is_err() {
            *conn = None;
            return not_running();
        }
    }
    let mut reply = String::new();
    let c = conn.as_mut().expect("connexion ouverte");
    match c.take(MAX_LINE).read_line(&mut reply) {
        Ok(n) if n > 0 => match serde_json::from_str::<Reply>(&reply) {
            Ok(r) => r.result,
            Err(_) => tool_error("bad_reply", "GitGR sent a malformed answer."),
        },
        _ => {
            *conn = None;
            tool_error("app_closed", "GitGR was closed during the call; the action may or may not have completed. Check with `status`.")
        }
    }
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

const SEP: char = '\u{1f}';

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
            let format = format!("--format=%H{SEP}%P{SEP}%an <%ae>{SEP}%aI{SEP}%D{SEP}%s");
            let max_arg = format!("--max-count={max}");
            let skip_arg = format!("--skip={skip}");
            let author_arg;
            let mut cmd: Vec<&str> = vec!["log", &format, &max_arg, &skip_arg];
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
            let out = run_raw(Some(root), &["show", "--format=fuller", "--stat", "--patch", "--no-color", "--end-of-options", rev, "--"])?;
            Ok(page(&out, offset))
        }
        "diff" => {
            let mut cmd: Vec<String> = vec!["diff".into(), "--no-color".into(), "--no-ext-diff".into()];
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
                check_rev(r)?;
                cmd.push(r.into());
            }
            cmd.push("--".into());
            cmd.extend(arg_paths(args)?);
            let refs: Vec<&str> = cmd.iter().map(String::as_str).collect();
            Ok(page(&run_raw(Some(root), &refs)?, offset))
        }
        "branches" => {
            let format = format!("--format=%(refname){SEP}%(objectname){SEP}%(upstream:short){SEP}%(upstream:track,nobracket){SEP}%(HEAD){SEP}%(committerdate:iso-strict){SEP}%(contents:subject)");
            let out = run(Some(root), &["for-each-ref", &format, "refs/heads", "refs/remotes"])?;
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
            let out = run(Some(root), &["stash", "list", &format!("--format=%gd{SEP}%H{SEP}%cI{SEP}%gs")]).unwrap_or_default();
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
            let format = format!("--format=%(refname:short){SEP}%(objecttype){SEP}%(objectname){SEP}%(*objectname){SEP}%(contents:subject)");
            let out = run(Some(root), &["for-each-ref", "--sort=-creatordate", &format, "refs/tags"])?;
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
            let mut cmd = vec!["blame", "--date=short", "-s"];
            let rev = arg_str(args, "rev");
            if let Some(r) = rev {
                check_rev(r)?;
                cmd.push(r);
            }
            cmd.extend(["--", file]);
            Ok(page(&run_raw(Some(root), &cmd)?, offset))
        }
        // Pour les confirmations de l'interface : commits de `branch` absents de HEAD, et si
        // HEAD est déjà sur un remote (amend d'un commit poussé).
        "branch_unmerged" => {
            let branch = arg_str(args, "branch").ok_or("missing_argument")?;
            check_rev(branch)?;
            let count = run(Some(root), &["rev-list", "--count", &format!("HEAD..{branch}"), "--"])?;
            Ok(json!({ "count": count.trim().parse::<u64>().unwrap_or(0) }))
        }
        // Commit désigné par une révision (`HEAD~1`, `main`, SHA court) : reset et cherry-pick
        // n'acceptent qu'un SHA.
        "resolve" => {
            let rev = arg_str(args, "rev").ok_or("missing_argument")?;
            check_rev(rev)?;
            let sha = run(Some(root), &["rev-parse", "-q", "--verify", &format!("{rev}^{{commit}}")]).map_err(|_| "unknown_ref".to_string())?;
            Ok(json!({ "sha": sha.trim() }))
        }
        "head_pushed" => {
            let out = run(Some(root), &["branch", "-r", "--contains", "HEAD"]).unwrap_or_default();
            Ok(json!({ "pushed": out.lines().any(|l| !l.trim().is_empty()) }))
        }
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
    read_entries(path)
}

fn read_entries(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

/// Ajoute une entrée ; seules les `LOG_LIMIT` dernières sont gardées.
pub fn append_log(entry: Value) -> Result<(), String> {
    let Some(path) = LOG_FILE.get() else { return Ok(()) };
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    append_to(path, entry)
}

fn append_to(path: &Path, entry: Value) -> Result<(), String> {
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

    fn rpc(lines: &[Value], connect: impl Fn() -> Option<Box<dyn Conn>>) -> Vec<Value> {
        let input: String = lines.iter().map(|l| l.to_string() + "\n").collect();
        let mut out = Vec::new();
        relay(Cursor::new(input), &mut out, connect);
        String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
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
        let tools = out[1]["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["name"] == "commit"));
        assert!(tools.iter().all(|t| t["inputSchema"]["required"][0] == "repo"));
        // GitGR fermé : l'outil le dit, sans rien lancer.
        assert_eq!(out[2]["result"]["isError"], true);
        assert_eq!(out[2]["result"]["structuredContent"]["error"], "app_not_running");
        assert_eq!(out[3]["error"]["code"], -32601);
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
        start(&ep, |call: Call| json!({ "content": [], "structuredContent": { "client": call.client, "tool": call.tool, "args": call.args } })).unwrap();
        // Socket réservé à l'utilisateur.
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&ep).unwrap().permissions().mode() & 0o777, 0o600);
        // Un deuxième GitGR avec le même dossier ne prend pas la place du premier.
        assert!(start(&ep, |_| json!({})).is_err());
        let out = rpc(
            &[
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"claude-code"}}}),
                json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"push","arguments":{"repo":"/r","remote":"origin"}}}),
                json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"fetch","arguments":{"repo":"/r"}}}),
                json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"rm_rf","arguments":{"repo":"/r"}}}),
            ],
            || connect(&ep),
        );
        let first = &out[1]["result"]["structuredContent"];
        assert_eq!(first["client"], "Claude Code");
        assert_eq!(first["tool"], "push");
        assert_eq!(first["args"]["remote"], "origin");
        assert_eq!(out[2]["result"]["structuredContent"]["tool"], "fetch");
        // Outil inconnu : refusé par le relais, jamais transmis.
        assert_eq!(out[3]["error"]["code"], -32602);
    }

    #[test]
    fn a_reply_reaches_the_waiting_call_only_once() {
        READY.store(true, Ordering::SeqCst);
        let (id_tx, id_rx) = mpsc::channel();
        let waiting = std::thread::spawn(move || {
            ask_ui(Call { client: "a".into(), tool: "status".into(), args: json!({}) }, |id, _| id_tx.send(id).is_ok())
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
        assert_eq!(read_tool(p, "diff", &json!({ "to": "HEAD" })).unwrap_err(), "missing_argument");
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
        assert_eq!(kind("shell"), None);
    }
}
