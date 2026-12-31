//! Écritures Git des agents (cf. mcp.rs) : commit, push, pull, merge…
//!
//! Rien ici ne dépend de la fenêtre. Comme pour la CI (agent_forge.rs), une écriture se fait en
//! deux temps : un plan (`plan`), arguments vérifiés et révisions résolues, que l'interface montre
//! s'il faut le confirmer, puis son exécution (`run`), à son tour dans la file du dépôt. `undo`
//! reste à l'interface : la pile d'annulation est la sienne.

use crate::agent_forge::{Refusal, refuse, text};
use crate::branches::{self, OpResult};
use crate::git::run as git;
use crate::worktree;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::path::Path;

type Res<T> = Result<T, Refusal>;

/// Préférences du dépôt dont une écriture dépend, données par l'appelant (cf. `Rules`).
#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    pub auto_stash: bool,
    /// Sauter les hooks.
    pub no_verify: bool,
    pub pull_strategy: Option<String>,
    pub push_after_commit: bool,
    /// Profil du dépôt, rendu tel quel à l'agent après un commit.
    pub profile: Option<Value>,
}

/// Écriture vérifiée, avec tout ce qu'il faut pour la montrer et la faire.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Write {
    Stage { paths: Vec<String> },
    Unstage { paths: Vec<String> },
    MarkResolved { paths: Vec<String> },
    /// Lignes données comme dans un diff (`+12`, `-7..9`).
    StageLines { path: String, lines: Vec<String>, unstage: bool },
    /// `replaced` : commit que remplace un amend.
    Commit { message: String, amend: bool, no_verify: bool, profile: Option<Value>, replaced: Option<Replaced> },
    Fetch,
    Pull { strategy: String, auto_stash: bool, no_verify: bool, branch: Option<String> },
    /// `current` : la branche courante, qui doit l'être encore ; `remote` : celui demandé, sinon
    /// celui de la branche suivie. `forced` : ce qu'un push forcé écrase, et par quoi.
    Push { branch: String, current: bool, remote: Option<String>, force: bool, forced: Option<Forced> },
    PushTag { tag: String, remote: Option<String> },
    Checkout { target: String, auto_stash: bool },
    CreateBranch { name: String, from: Option<String>, checkout: bool, auto_stash: bool },
    CreateTag { name: String, target: Option<String>, message: Option<String> },
    /// `paths` absent : toutes les modifications.
    Stash { paths: Option<Vec<String>>, message: String },
    StashPop,
    /// `full` : nom complet de la branche `name`.
    Merge { name: String, full: String, branch: String, auto_stash: bool, no_verify: bool },
    /// `sha` : commit de `full`, celui montré.
    Rebase { name: String, full: String, sha: String, branch: String, auto_stash: bool },
    CherryPick { commits: Vec<String>, shas: Vec<String>, auto_stash: bool },
    ContinueOperation,
    AbortOperation,
    Reset { target: String, sha: String, mode: String, branch: Option<String> },
    /// Fichiers trouvés sous les chemins demandés : `files` reviennent à l'index, `deleted` (non
    /// suivis) sont supprimés pour de bon.
    Discard { files: Vec<String>, deleted: Vec<String> },
    /// `sha` : bout de la branche ; `unmerged` : ses commits absents de HEAD.
    DeleteBranch { branch: String, remote: bool, sha: String, unmerged: u64 },
    DropStash { name: String, sha: String, message: String },
}

/// Commit que remplace un amend, et la branche où il est : ceux montrés à l'utilisateur.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Replaced {
    pub sha: String,
    pub subject: String,
    pub branch: Option<String>,
}

/// Push forcé : le commit envoyé et la branche distante écrasée (`origin/main`).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Forced {
    pub sha: String,
    pub to: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct WritePlan {
    pub action: Write,
    /// Le garde-fou du profil passe avant (commit, push).
    pub identity: bool,
    /// Écriture à enchaîner si la première réussit (push après commit).
    pub then: Option<Write>,
}

/// Écriture faite.
#[derive(Serialize, Debug)]
pub struct Written {
    /// Réponse à l'agent.
    pub data: Value,
    /// Lignes touchées par `StageLines` (une plage en compte plusieurs).
    pub lines: Option<usize>,
}

// ---------------------------------------------------------------------------
// Arguments de l'agent
// ---------------------------------------------------------------------------

/// Liste de chaînes non vides ; `None` si absente. Mal formée : une erreur, jamais « absente »
/// (un stash de `paths: []` emporterait tout).
fn list(args: &Value, key: &str) -> Res<Option<Vec<String>>> {
    if args[key].is_null() {
        return Ok(None);
    }
    let items: Option<Vec<String>> = args[key].as_array().and_then(|l| l.iter().map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)).collect());
    items.filter(|l| !l.is_empty()).map(Some).ok_or_else(|| "invalid_argument".into())
}

fn paths(args: &Value) -> Res<Option<Vec<String>>> {
    let paths = list(args, "paths")?;
    for p in paths.iter().flatten() {
        worktree::check_relative(p)?;
    }
    Ok(paths)
}

/// Nom ou révision, jamais pris pour une option de git ; vide : absent (des agents remplissent
/// ainsi un argument facultatif).
fn word(args: &Value, key: &str) -> Res<Option<String>> {
    match &args[key] {
        Value::Null => Ok(None),
        Value::String(_) => match text(args, key) {
            Some(v) if v.starts_with('-') => Err("invalid_argument".into()),
            v => Ok(v.map(str::to_string)),
        },
        _ => Err("invalid_argument".into()),
    }
}

fn needed<T>(v: Option<T>) -> Res<T> {
    v.ok_or_else(|| "missing_argument".into())
}

/// Commit désigné par une révision (`HEAD~1`, `main`, SHA court).
fn resolve(root: &Path, rev: &str) -> Res<String> {
    crate::mcp::resolve(root, rev).map_err(|_| "unknown_ref".into())
}

/// Commit d'une ref donnée par son nom complet. Lu dans la liste des refs : sous Windows, un
/// fichier de ref répond aussi avec une autre casse.
fn tip(root: &Path, full: &str) -> Option<String> {
    let out = git(Some(root), &["for-each-ref", "--format=%(objectname) %(refname)", full]).ok()?;
    out.lines().find_map(|l| l.split_once(' ').filter(|(_, name)| *name == full).map(|(sha, _)| sha.to_string()))
}

/// Nom complet d'une branche locale ou distante (`main`, `origin/main`).
pub(crate) fn branch_ref(root: &Path, name: &str) -> Option<String> {
    ["refs/heads/", "refs/remotes/"].into_iter().map(|prefix| format!("{prefix}{name}")).find(|full| !full.ends_with("/HEAD") && tip(root, full).is_some())
}

/// Commits de `sha` absents de HEAD (0 si on ne sait pas : dépôt sans commit).
fn unmerged(root: &Path, sha: &str) -> u64 {
    git(Some(root), &["rev-list", "--count", &format!("HEAD..{sha}"), "--"]).ok().and_then(|n| n.parse().ok()).unwrap_or(0)
}

/// Fichiers modifiés sous ces chemins (fichiers ou dossiers) : suivis, puis non suivis.
fn discarded(root: &Path, paths: &[String]) -> Res<(Vec<String>, Vec<String>)> {
    let wanted: Vec<String> = paths.iter().map(|p| p.replace('\\', "/").trim_end_matches('/').to_string()).collect();
    let under = |f: &str| wanted.iter().any(|w| f.trim_end_matches('/').strip_prefix(w.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')));
    let (deleted, files): (Vec<_>, Vec<_>) = worktree::status(root).map_err(raw)?.unstaged.into_iter().filter(|f| under(&f.path)).partition(|f| f.status == "?");
    let names = |l: Vec<crate::worktree::StatusFile>| l.into_iter().map(|f| f.path).collect::<Vec<_>>();
    let (files, deleted) = (names(files), names(deleted));
    if files.is_empty() && deleted.is_empty() {
        return Err("no_changes".into());
    }
    // Un dépôt imbriqué partirait avec tout son historique.
    if deleted.iter().any(|f| std::fs::symlink_metadata(root.join(f).join(".git")).is_ok()) {
        return Err("nested_repo".into());
    }
    Ok((files, deleted))
}

/// Bout de la branche à supprimer, locale ou distante.
fn branch_tip(root: &Path, branch: &str, remote: bool) -> Res<String> {
    let full = format!("{}{branch}", if remote { "refs/remotes/" } else { "refs/heads/" });
    tip(root, &full).ok_or_else(|| "branch_not_found".into())
}

/// Ce que ferait maintenant un push forcé de `branch`.
fn forced(root: &Path, branch: &str, remote: Option<&str>) -> Res<Forced> {
    let sha = tip(root, &format!("refs/heads/{branch}")).ok_or("branch_not_found")?;
    let target = branches::push_target(root, branch, remote)?;
    Ok(Forced { sha, to: format!("{}/{}", target.remote, target.branch.strip_prefix("refs/heads/").unwrap_or(&target.branch)) })
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/// Un agent ne commite ni secret ni gros fichier : à l'utilisateur de décider. Contrôle impossible :
/// refusé aussi, avec l'erreur.
fn nothing_sensitive(root: &Path) -> Res<()> {
    match crate::precheck::scan(root).map_err(raw)? {
        found if found.is_empty() => Ok(()),
        found => Err(refuse("sensitive_content", json!({ "found": found }))),
    }
}

/// Écriture que ferait l'outil `tool`, vérifiée sans rien changer.
pub fn plan(root: &Path, tool: &str, args: &Value, prefs: &Prefs) -> Res<WritePlan> {
    let auto_stash = prefs.auto_stash;
    let no_verify = prefs.no_verify;
    let branch = branches::current_branch(root);
    let mut identity = false;
    let mut then = None;
    let action = match tool {
        "stage" => Write::Stage { paths: needed(paths(args)?)? },
        "unstage" => Write::Unstage { paths: needed(paths(args)?)? },
        "mark_resolved" => Write::MarkResolved { paths: needed(paths(args)?)? },
        "stage_lines" => {
            let path = needed(text(args, "path"))?.to_string();
            worktree::check_relative(&path)?;
            crate::mcp::line_specs(&args["lines"])?;
            Write::StageLines { path, lines: needed(list(args, "lines")?)?, unstage: args["unstage"] == true }
        }
        "commit" => {
            let message = needed(text(args, "message"))?.to_string();
            nothing_sensitive(root)?;
            identity = true;
            // Demandé par l'agent : tenté même HEAD détachée, l'agent en lit l'erreur.
            if args["push"].as_bool().unwrap_or(prefs.push_after_commit && branch.is_some()) {
                then = Some(Write::Push { branch: branch.clone().unwrap_or_default(), current: true, remote: None, force: false, forced: None });
            }
            let amend = args["amend"] == true;
            // Sans commit à remplacer, git le dira lui-même.
            let last = || git(Some(root), &["log", "-1", "--format=%H%x00%s", "HEAD", "--"]).ok();
            let last = if amend { last() } else { None };
            let replaced = last.as_deref().and_then(|l| l.split_once('\0')).map(|(sha, subject)| Replaced { sha: sha.into(), subject: subject.into(), branch });
            Write::Commit { message, amend, no_verify, profile: prefs.profile.clone(), replaced }
        }
        "fetch" => Write::Fetch,
        "pull" => {
            let asked = word(args, "strategy")?.or(prefs.pull_strategy.clone()).unwrap_or_else(|| "ff-only".into());
            if !["ff-only", "merge", "rebase"].contains(&asked.as_str()) {
                return Err("invalid_argument".into());
            }
            Write::Pull { strategy: asked, auto_stash, no_verify, branch }
        }
        "push" => {
            let force = args["force_with_lease"] == true;
            let remote = word(args, "remote")?;
            identity = true;
            match word(args, "tag")? {
                Some(_) if force => return Err("tag_force".into()),
                Some(tag) => Write::PushTag { tag, remote },
                // Un tag vide ne doit pas faire pousser la branche à sa place.
                None if !args["tag"].is_null() => return Err("invalid_argument".into()),
                None => {
                    let branch = branch.ok_or("detached_head")?;
                    let forced = if force { Some(forced(root, &branch, remote.as_deref())?) } else { None };
                    Write::Push { branch, current: true, remote, force, forced }
                }
            }
        }
        "checkout" => Write::Checkout { target: needed(word(args, "target")?)?, auto_stash },
        "create_branch" => {
            let name = needed(text(args, "name"))?.to_string();
            branches::check_branch_name(root, &name).map_err(|_| "invalid_argument")?;
            // Résolu ici : un tag du même nom passerait avant la branche. HEAD peut ne pas exister encore.
            let from = word(args, "from")?.filter(|f| f != "HEAD").map(|f| resolve(root, &f)).transpose()?;
            Write::CreateBranch { name, from, checkout: args["checkout"] != false, auto_stash }
        }
        "create_tag" => Write::CreateTag { name: needed(word(args, "name")?)?, target: word(args, "target")?.map(|t| resolve(root, &t)).transpose()?, message: text(args, "message").map(str::to_string) },
        "stash" => Write::Stash { paths: paths(args)?, message: text(args, "message").unwrap_or_default().into() },
        "stash_pop" => Write::StashPop,
        "merge" | "rebase" => {
            let name = needed(word(args, if tool == "merge" { "branch" } else { "onto" })?)?;
            let branch = branch.ok_or("detached_head")?;
            let full = branch_ref(root, &name).ok_or("unknown_ref")?;
            if tool == "merge" { Write::Merge { name, full, branch, auto_stash, no_verify } } else { Write::Rebase { name, sha: tip(root, &full).ok_or("unknown_ref")?, full, branch, auto_stash } }
        }
        "cherry_pick" => {
            let commits = needed(list(args, "commits")?)?;
            if commits.iter().any(|c| c.starts_with('-')) {
                return Err("invalid_argument".into());
            }
            let shas = commits.iter().map(|c| resolve(root, c)).collect::<Res<_>>()?;
            Write::CherryPick { commits, shas, auto_stash }
        }
        "continue_operation" => Write::ContinueOperation,
        "abort_operation" => Write::AbortOperation,
        "reset" => {
            let target = needed(word(args, "target")?)?;
            let mode = word(args, "mode")?.unwrap_or_else(|| "mixed".into());
            if !["soft", "mixed", "hard"].contains(&mode.as_str()) {
                return Err("invalid_argument".into());
            }
            Write::Reset { sha: resolve(root, &target)?, target, mode, branch }
        }
        "discard" => {
            let (files, deleted) = discarded(root, &needed(paths(args)?)?)?;
            Write::Discard { files, deleted }
        }
        "delete_branch" => {
            let branch = needed(word(args, "branch")?)?;
            let remote = args["remote"] == true;
            let sha = branch_tip(root, &branch, remote)?;
            if !remote && branches::current_branch(root).as_deref() == Some(&branch) {
                return Err("branch_is_current".into());
            }
            Write::DeleteBranch { unmerged: if remote { 0 } else { unmerged(root, &sha) }, branch, remote, sha }
        }
        "drop_stash" => {
            let name = needed(text(args, "stash"))?.to_string();
            let stashes = branches::list_stashes(root)?;
            let index = name.strip_prefix("stash@{").and_then(|r| r.strip_suffix('}'));
            // Retrouvé avant la question : `stash@{0}` peut en désigner un autre après.
            let entry = match index {
                Some(i) => i.parse::<usize>().ok().and_then(|i| stashes.into_iter().nth(i)),
                None => stashes.into_iter().find(|s| s.sha == name || (name.len() >= 7 && s.sha.starts_with(&name))),
            };
            let entry = entry.ok_or("stash_not_found")?;
            Write::DropStash { name, sha: entry.sha, message: entry.message }
        }
        _ => return Err("unknown_tool".into()),
    };
    Ok(WritePlan { action, identity, then })
}

// ---------------------------------------------------------------------------
// Exécution
// ---------------------------------------------------------------------------

/// La branche courante est encore celle du plan, celle montrée à l'utilisateur : elle a pu changer
/// pendant la question, ou par une écriture passée avant dans la file.
fn still_on(root: &Path, branch: Option<&str>) -> Res<()> {
    if branches::current_branch(root).as_deref() == branch { Ok(()) } else { Err("branch_changed".into()) }
}

/// Ce que l'utilisateur a vu n'a pas bougé depuis.
fn unmoved(same: bool) -> Res<()> {
    if same { Ok(()) } else { Err("branch_changed".into()) }
}

/// Fichiers en conflit et état après une opération qui peut s'arrêter en route.
fn after(root: &Path, r: Option<&OpResult>) -> Map<String, Value> {
    let st = worktree::status(root).unwrap_or_default();
    let conflicts: Vec<String> = st.conflicted.into_iter().map(|f| f.path).collect();
    let mut out = Map::new();
    if let Some(r) = r {
        out.insert("autoStashed".into(), json!(r.stashed));
        out.insert("stashKept".into(), json!(r.stash_kept));
    }
    out.insert("operation".into(), json!(st.operation));
    if !conflicts.is_empty() {
        out.insert("next".into(), json!("Resolve the conflicts (edit the files), call mark_resolved, then continue_operation (or abort_operation)."));
    }
    out.insert("conflicts".into(), json!(conflicts));
    out
}

/// `data`, et l'état du dépôt après.
fn with_state(root: &Path, r: Option<&OpResult>, mut data: Value) -> Value {
    if let Some(o) = data.as_object_mut() {
        o.extend(after(root, r));
    }
    data
}

/// Erreurs de `worktree`, pas encore classées (comme les commandes de l'interface).
fn raw(e: String) -> Refusal {
    crate::git::classify_error(&e).map(str::to_string).unwrap_or(e).into()
}

fn classified(e: String) -> Refusal {
    branches::classify(&e).into()
}

/// Fait l'écriture d'un plan, et rend la réponse à l'agent.
pub fn run(root: &Path, action: &Write) -> Res<Written> {
    let state = |r: &OpResult, data: Value| with_state(root, Some(r), data);
    let mut lines_done = None;
    let data = match action {
        Write::Stage { paths } => {
            worktree::stage_files(root, paths).map_err(raw)?;
            json!({ "staged": paths })
        }
        Write::Unstage { paths } => {
            worktree::unstage_files(root, paths).map_err(raw)?;
            json!({ "unstaged": paths })
        }
        Write::MarkResolved { paths } => {
            let conflicted: HashSet<String> = worktree::status(root).map_err(raw)?.conflicted.into_iter().map(|f| f.path).collect();
            // Git nomme ses fichiers avec des `/`.
            if !paths.iter().all(|p| conflicted.contains(&p.replace('\\', "/")) || conflicted.contains(p)) {
                return Err("not_conflicted".into());
            }
            worktree::stage_files(root, paths).map_err(raw)?;
            with_state(root, None, json!({ "staged": paths }))
        }
        Write::StageLines { path, lines, unstage } => {
            // Lignes cherchées ici : le diff est celui qui sera modifié.
            let specs = crate::mcp::line_specs(&json!(lines))?;
            let (refs, fingerprint) = worktree::line_refs(root, path, &specs, *unstage).map_err(raw)?;
            worktree::stage_lines(root, path, None, &refs, &fingerprint, *unstage).map_err(raw)?;
            lines_done = Some(refs.len());
            json!({ if *unstage { "unstaged" } else { "staged" }: { "path": path, "lines": lines } })
        }
        Write::Commit { message, amend, no_verify, profile, replaced } => {
            if let Some(r) = replaced {
                still_on(root, r.branch.as_deref())?;
                unmoved(resolve(root, "HEAD")? == r.sha)?;
            }
            // L'index a pu changer depuis la demande.
            nothing_sensitive(root)?;
            let sha = worktree::commit(root, message, *amend, *no_verify).map_err(raw)?;
            json!({ "sha": sha, "branch": branches::current_branch(root), "amended": amend, "profile": profile })
        }
        Write::Fetch => {
            branches::fetch(root)?;
            json!({ "fetched": true })
        }
        Write::Pull { strategy, auto_stash, no_verify, .. } => {
            let r = branches::pull_with(root, strategy, *auto_stash, *no_verify).map_err(|e| match e.as_str() {
                "not_fast_forward" => refuse(&e, json!({ "hint": "The branches have diverged: pull again with strategy `merge` or `rebase`." })),
                _ => e.into(),
            })?;
            state(&r, json!({ "strategy": strategy }))
        }
        Write::Push { branch, current, remote, force, forced: shown } => {
            if branch.is_empty() {
                return Err("detached_head".into());
            }
            if *current {
                still_on(root, Some(branch))?;
            }
            if *force {
                unmoved(Some(forced(root, branch, remote.as_deref())?) == *shown)?;
            }
            branches::push_branch(root, branch, *force, remote.as_deref())?;
            json!({ "pushed": branch, "remote": remote.as_deref().unwrap_or("upstream"), "forceWithLease": force })
        }
        Write::PushTag { tag, remote } => {
            let remote = branches::push_tag(root, tag, remote.as_deref()).map_err(|e| if e == "push_rejected" { "remote_tag_differs".into() } else { e })?;
            json!({ "pushedTag": tag, "remote": remote })
        }
        Write::Checkout { target, auto_stash } => {
            let r = match branch_ref(root, target) {
                Some(full) if full.starts_with("refs/heads/") => branches::checkout(root, target, *auto_stash)?,
                Some(_) => branches::checkout_remote(root, target, *auto_stash)?.0,
                None => branches::checkout_detached(root, target, *auto_stash)?,
            };
            let branch = branches::current_branch(root);
            let head = git(Some(root), &["rev-parse", "-q", "--verify", "HEAD"]).ok();
            state(&r, json!({ "detached": branch.is_none(), "branch": branch, "head": head }))
        }
        Write::CreateBranch { name, from, checkout, auto_stash } => {
            let r = branches::create_branch(root, name, from.as_deref(), *checkout, *auto_stash)?;
            state(&r, json!({ "created": name, "checkedOut": checkout }))
        }
        Write::CreateTag { name, target, message } => {
            branches::create_tag(root, name, target.as_deref(), message.as_deref())?;
            json!({ "created": name, "annotated": message.is_some() })
        }
        Write::Stash { paths: Some(paths), message } => {
            worktree::stash_files(root, message, paths).map_err(raw)?;
            json!({ "stashed": paths })
        }
        Write::Stash { paths: None, message } => {
            worktree::stash_all(root, message).map_err(raw)?;
            json!({ "stashed": "all" })
        }
        Write::StashPop => {
            let r = branches::stash_pop(root)?;
            state(&r, json!({ "popped": true }))
        }
        Write::Merge { name, full, branch, auto_stash, no_verify } => {
            still_on(root, Some(branch))?;
            let r = branches::merge_branch_with(root, full, *auto_stash, *no_verify)?;
            state(&r, json!({ "merged": name, "into": branch }))
        }
        Write::Rebase { name, full, sha, branch, auto_stash } => {
            still_on(root, Some(branch))?;
            unmoved(tip(root, full).as_ref() == Some(sha))?;
            let r = branches::rebase_onto(root, full, *auto_stash)?;
            state(&r, json!({ "rebasedOnto": name, "into": branch }))
        }
        Write::CherryPick { commits, shas, auto_stash } => {
            let r = branches::cherry_pick(root, shas, *auto_stash)?;
            state(&r, json!({ "picked": commits }))
        }
        Write::ContinueOperation => {
            let r = branches::continue_operation(root)?;
            state(&r, json!({ "continued": true }))
        }
        Write::AbortOperation => {
            branches::abort_operation(root).map_err(classified)?;
            json!({ "aborted": true })
        }
        Write::Reset { target, sha, mode, branch } => {
            still_on(root, branch.as_deref())?;
            branches::reset_to(root, sha, mode)?;
            json!({ "reset": branch.as_deref().unwrap_or("HEAD"), "to": target, "mode": mode })
        }
        Write::Discard { files, deleted } => {
            // Seulement ce qui a été montré, et qui est encore à abandonner.
            let all: Vec<String> = files.iter().chain(deleted).cloned().collect();
            let (tracked, untracked) = discarded(root, &all)?;
            let tracked: Vec<String> = tracked.into_iter().filter(|f| files.contains(f)).collect();
            let untracked: Vec<String> = untracked.into_iter().filter(|f| deleted.contains(f)).collect();
            worktree::discard_files(root, &tracked, &untracked).map_err(raw)?;
            json!({ "discarded": tracked, "deleted": untracked })
        }
        Write::DeleteBranch { branch, remote, sha, unmerged: shown } => {
            // HEAD a pu bouger : des commits montrés comme fusionnés ne le seraient plus.
            unmoved(branch_tip(root, branch, *remote)? == *sha && (*remote || unmerged(root, sha) <= *shown))?;
            if *remote { branches::delete_remote_branch(root, branch)? } else { branches::delete_branch(root, branch, true)? }
            json!({ "deleted": branch, "remote": remote })
        }
        Write::DropStash { sha, message, .. } => {
            branches::stash_drop(root, sha).map_err(classified)?;
            json!({ "dropped": sha, "message": message })
        }
    };
    Ok(Written { data, lines: lines_done })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};

    fn g(p: &Path, args: &[&str]) -> String {
        git(Some(p), args).unwrap()
    }

    /// Lit le remote, un dépôt nu : `--git-dir`, accepté même avec `safe.bareRepository = explicit`.
    fn bare(p: &Path, args: &[&str]) -> String {
        let dir = p.to_string_lossy();
        git(None, &[&["--git-dir", &*dir], args].concat()).unwrap()
    }

    fn planned(p: &Path, tool: &str, args: Value) -> Res<WritePlan> {
        plan(p, tool, &args, &Prefs { auto_stash: true, ..Prefs::default() })
    }

    /// Plan puis exécution, le plan passé par l'interface (JSON) entre les deux.
    fn act(p: &Path, tool: &str, args: Value) -> Res<Value> {
        let action = serde_json::to_value(planned(p, tool, args)?.action).unwrap();
        run(p, &serde_json::from_value(action).unwrap()).map(|w| w.data)
    }

    fn error<T: std::fmt::Debug>(r: Res<T>) -> String {
        r.unwrap_err().error
    }

    /// Dépôt avec un commit sur `main`, et son remote `origin` (vide).
    fn repo() -> (tempfile::TempDir, tempfile::TempDir) {
        let remote = tempfile::tempdir().unwrap();
        g(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
        let a = temp_repo();
        g(a.path(), &["remote", "add", "origin", &remote.path().to_string_lossy()]);
        commit_file(a.path(), "a.txt", "1\n2\n3\n");
        (a, remote)
    }

    #[test]
    fn arguments_are_checked_before_anything_is_done() {
        let (a, _r) = repo();
        let p = a.path();
        for (tool, args, code) in [
            ("stage", json!({}), "missing_argument"),
            ("stage", json!({ "paths": ["../secret"] }), "invalid_path"),
            ("stage", json!({ "paths": [1] }), "invalid_argument"),
            // Une liste vide n'est pas « tout ».
            ("stash", json!({ "paths": [] }), "invalid_argument"),
            ("stash", json!({ "paths": ["/etc/x"] }), "invalid_path"),
            ("stage_lines", json!({ "path": "a.txt", "lines": ["3"] }), "invalid_argument"),
            ("stage_lines", json!({ "path": "../x", "lines": ["+1"] }), "invalid_path"),
            ("commit", json!({ "message": "  " }), "missing_argument"),
            ("pull", json!({ "strategy": "octopus" }), "invalid_argument"),
            ("push", json!({ "tag": "" }), "invalid_argument"),
            ("push", json!({ "tag": "--all" }), "invalid_argument"),
            ("push", json!({ "tag": "v1", "force_with_lease": true }), "tag_force"),
            ("push", json!({ "remote": "--mirror" }), "invalid_argument"),
            ("checkout", json!({ "target": "-f" }), "invalid_argument"),
            ("create_branch", json!({ "name": "a..b" }), "invalid_argument"),
            ("create_branch", json!({ "name": "x", "from": "--orphan" }), "invalid_argument"),
            ("create_tag", json!({}), "missing_argument"),
            ("merge", json!({ "branch": "absente" }), "unknown_ref"),
            ("rebase", json!({}), "missing_argument"),
            ("cherry_pick", json!({ "commits": ["--abort"] }), "invalid_argument"),
            ("cherry_pick", json!({ "commits": ["main", "absente"] }), "unknown_ref"),
            ("reset", json!({ "target": "absente" }), "unknown_ref"),
            ("reset", json!({ "target": "main", "mode": "HARD" }), "invalid_argument"),
            ("reset", json!({ "target": "main", "mode": 1 }), "invalid_argument"),
            ("drop_stash", json!({ "stash": "stash@{0}" }), "stash_not_found"),
            ("undo", json!({}), "unknown_tool"),
        ] {
            assert_eq!(error(planned(p, tool, args.clone())), code, "{tool} {args}");
        }
    }

    #[test]
    fn an_empty_optional_argument_counts_as_absent() {
        let (a, _r) = repo();
        let p = a.path();
        let action = |tool: &str, args: Value| planned(p, tool, args).unwrap().action;
        assert!(matches!(action("push", json!({ "remote": "" })), Write::Push { remote: None, .. }));
        assert!(matches!(action("create_branch", json!({ "name": "x", "from": " " })), Write::CreateBranch { from: None, .. }));
        assert!(matches!(action("pull", json!({ "strategy": "" })), Write::Pull { strategy, .. } if strategy == "ff-only"));
        assert!(matches!(action("reset", json!({ "target": "main", "mode": "" })), Write::Reset { mode, .. } if mode == "mixed"));
        assert_eq!(error(planned(p, "checkout", json!({ "target": "" }))), "missing_argument");
    }

    #[test]
    fn stage_commit_and_push_afterwards() {
        let (a, remote) = repo();
        let p = a.path();
        std::fs::write(p.join("b.txt"), "b\n").unwrap();
        assert_eq!(act(p, "stage", json!({ "paths": ["b.txt"] })).unwrap(), json!({ "staged": ["b.txt"] }));
        act(p, "unstage", json!({ "paths": ["b.txt"] })).unwrap();
        assert_eq!(g(p, &["diff", "--cached", "--name-only"]), "");
        act(p, "stage", json!({ "paths": ["b.txt"] })).unwrap();

        let prefs = Prefs { push_after_commit: true, profile: Some(json!({ "name": "Boulot" })), ..Prefs::default() };
        let plan_with = |args: Value| plan(p, "commit", &args, &prefs).unwrap();
        // L'agent décide ; sinon la préférence du dépôt.
        assert!(plan_with(json!({ "message": "x", "push": false })).then.is_none());
        let both = plan_with(json!({ "message": "ajout\n\ndétail" }));
        assert!(both.identity);
        let done = run(p, &both.action).unwrap().data;
        assert_eq!(done, json!({ "sha": g(p, &["rev-parse", "HEAD"]), "branch": "main", "amended": false, "profile": { "name": "Boulot" } }));
        let pushed = run(p, &both.then.unwrap()).unwrap().data;
        assert_eq!(pushed, json!({ "pushed": "main", "remote": "upstream", "forceWithLease": false }));
        assert_eq!(bare(remote.path(), &["log", "-1", "--format=%s", "main"]), "ajout");

        // HEAD détachée : la préférence ne pousse rien, une demande est tentée et dit pourquoi.
        g(p, &["checkout", "-q", "--detach"]);
        assert!(plan_with(json!({ "message": "x" })).then.is_none());
        assert_eq!(error(run(p, &plan_with(json!({ "message": "x", "push": true })).then.unwrap())), "detached_head");
        assert_eq!(error(planned(p, "push", json!({}))), "detached_head");
    }

    #[test]
    fn an_agent_cannot_commit_a_secret() {
        let (a, _remote) = repo();
        let p = a.path();
        std::fs::write(p.join(".env"), "A=1\n").unwrap();
        g(p, &["add", ".env"]);
        let refused = planned(p, "commit", json!({ "message": "x" })).unwrap_err();
        assert_eq!(refused.error, "sensitive_content");
        assert_eq!(refused.extra.unwrap()["found"], json!([{ "file": ".env", "kind": "env" }]));
        // Indexé après l'accord : refusé aussi.
        g(p, &["reset", "-q"]);
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        g(p, &["add", "n.txt"]);
        let ok = planned(p, "commit", json!({ "message": "x" })).unwrap().action;
        g(p, &["add", ".env"]);
        assert_eq!(error(run(p, &ok)), "sensitive_content");
        g(p, &["reset", "-q", ".env"]);
        run(p, &ok).unwrap();
    }

    #[test]
    fn the_branch_shown_is_the_one_that_moves() {
        let (a, remote) = repo();
        let p = a.path();
        act(p, "push", json!({})).unwrap();
        commit_file(p, "a.txt", "deux\n");
        g(p, &["commit", "-q", "--amend", "-m", "réécrit"]);
        let main = g(p, &["rev-parse", "main"]);
        let force = planned(p, "push", json!({ "force_with_lease": true })).unwrap();
        assert!(force.identity);
        assert!(matches!(&force.action, Write::Push { forced: Some(f), .. } if *f == Forced { sha: main.clone(), to: "origin/main".into() }));
        let reset = planned(p, "reset", json!({ "target": "HEAD~1", "mode": "hard" })).unwrap();
        g(p, &["switch", "-q", "-c", "autre"]);
        let rebase = planned(p, "rebase", json!({ "onto": "main" })).unwrap();
        // L'utilisateur a changé de branche entre la question et la réponse.
        assert_eq!(error(run(p, &reset.action)), "branch_changed");
        assert_eq!(error(run(p, &force.action)), "branch_changed");
        g(p, &["switch", "-q", "main"]);
        run(p, &force.action).unwrap();
        assert_eq!(bare(remote.path(), &["for-each-ref", "--format=%(refname) %(objectname)"]), format!("refs/heads/main {main}"));
        assert_eq!(error(run(p, &rebase.action)), "branch_changed");
        assert_eq!(run(p, &reset.action).unwrap().data, json!({ "reset": "main", "to": "HEAD~1", "mode": "hard" }));
        assert_ne!(g(p, &["rev-parse", "HEAD"]), main);
    }

    #[test]
    fn a_tag_goes_alone_and_never_overwrites() {
        let (a, remote) = repo();
        let p = a.path();
        assert_eq!(act(p, "create_tag", json!({ "name": "v1", "message": "un" })).unwrap(), json!({ "created": "v1", "annotated": true }));
        assert_eq!(act(p, "push", json!({ "tag": "v1" })).unwrap(), json!({ "pushedTag": "v1", "remote": "origin" }));
        assert_eq!(bare(remote.path(), &["for-each-ref", "--format=%(refname)"]), "refs/tags/v1");
        commit_file(p, "a.txt", "x\n");
        g(p, &["tag", "-f", "v1"]);
        assert_eq!(error(act(p, "push", json!({ "tag": "v1" }))), "remote_tag_differs");
    }

    #[test]
    fn checkout_a_local_a_remote_branch_or_a_commit() {
        let (a, _r) = repo();
        let p = a.path();
        let made = act(p, "create_branch", json!({ "name": "sujet", "checkout": false })).unwrap();
        assert_eq!((made["created"].as_str(), made["checkedOut"].as_bool()), (Some("sujet"), Some(false)));
        let on = |target: &str| {
            let d = act(p, "checkout", json!({ "target": target })).unwrap();
            (d["branch"].as_str().map(str::to_string), d["detached"].as_bool().unwrap())
        };
        assert_eq!(on("sujet"), (Some("sujet".into()), false));
        act(p, "push", json!({})).unwrap();
        g(p, &["switch", "-q", "main"]);
        g(p, &["branch", "-q", "-D", "sujet"]);
        assert_eq!(on("origin/sujet"), (Some("sujet".into()), false));
        assert_eq!(on("main~0"), (None, true));
        assert_eq!(branch_ref(p, "origin/sujet").as_deref(), Some("refs/remotes/origin/sujet"));
        assert_eq!((branch_ref(p, "Main"), branch_ref(p, "origin")), (None, None));
    }

    #[test]
    fn a_conflicting_merge_says_what_to_do_next() {
        let (a, _r) = repo();
        let p = a.path();
        g(p, &["switch", "-q", "-c", "sujet"]);
        commit_file(p, "a.txt", "sujet\n");
        g(p, &["switch", "-q", "main"]);
        commit_file(p, "a.txt", "main\n");
        let d = act(p, "merge", json!({ "branch": "sujet" })).unwrap();
        assert_eq!((&d["merged"], &d["into"], &d["operation"], &d["conflicts"]), (&json!("sujet"), &json!("main"), &json!("merge"), &json!(["a.txt"])));
        assert!(d["next"].as_str().unwrap().contains("mark_resolved"));
        assert_eq!(error(act(p, "mark_resolved", json!({ "paths": ["b.txt"] }))), "not_conflicted");
        std::fs::write(p.join("a.txt"), "les deux\n").unwrap();
        let d = act(p, "mark_resolved", json!({ "paths": ["a.txt"] })).unwrap();
        assert_eq!((&d["conflicts"], d.get("next")), (&json!([]), None));
        assert_eq!(act(p, "abort_operation", json!({})).unwrap(), json!({ "aborted": true }));
        // Rebase arrêté sur le même conflit, résolu puis poursuivi.
        act(p, "rebase", json!({ "onto": "sujet" })).unwrap();
        std::fs::write(p.join("a.txt"), "les deux\n").unwrap();
        act(p, "mark_resolved", json!({ "paths": ["a.txt"] })).unwrap();
        assert_eq!(act(p, "continue_operation", json!({})).unwrap()["operation"], Value::Null);
        assert_eq!(g(p, &["rev-parse", "HEAD~1"]), g(p, &["rev-parse", "sujet"]));
    }

    #[test]
    fn a_diverged_pull_tells_the_agent_how_to_go_on() {
        let (a, remote) = repo();
        let p = a.path();
        act(p, "push", json!({})).unwrap();
        let other = tempfile::tempdir().unwrap();
        g(other.path(), &["clone", "-q", &remote.path().to_string_lossy(), "."]);
        g(other.path(), &["-c", "user.name=B", "-c", "user.email=b@b", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "ailleurs"]);
        g(other.path(), &["push", "-q"]);
        commit_file(p, "b.txt", "b\n");
        assert_eq!(act(p, "fetch", json!({})).unwrap(), json!({ "fetched": true }));
        let e = act(p, "pull", json!({})).unwrap_err();
        assert_eq!(e.error, "not_fast_forward");
        assert!(e.extra.unwrap()["hint"].as_str().unwrap().contains("`rebase`"));
        assert_eq!(act(p, "pull", json!({ "strategy": "rebase" })).unwrap()["strategy"], "rebase");
        assert_eq!(g(p, &["log", "--format=%s", "-2"]), "test\nailleurs");
        // La préférence du dépôt sert quand l'agent ne choisit pas.
        let prefs = Prefs { pull_strategy: Some("merge".into()), ..Prefs::default() };
        assert!(matches!(plan(p, "pull", &json!({}), &prefs).unwrap().action, Write::Pull { strategy, .. } if strategy == "merge"));
    }

    #[test]
    fn only_the_given_lines_are_staged() {
        let (a, _r) = repo();
        let p = a.path();
        std::fs::write(p.join("a.txt"), "1\nx\ny\n2\n3\nz\n").unwrap();
        let w = run(p, &planned(p, "stage_lines", json!({ "path": "a.txt", "lines": ["+2..3"] })).unwrap().action).unwrap();
        assert_eq!((w.data, w.lines), (json!({ "staged": { "path": "a.txt", "lines": ["+2..3"] } }), Some(2)));
        assert_eq!(g(p, &["show", ":a.txt"]), "1\nx\ny\n2\n3");
        assert_eq!(error(act(p, "stage_lines", json!({ "path": "a.txt", "lines": ["+1"] }))), "line_not_changed");
    }

    #[test]
    fn stashes_are_found_before_the_question() {
        let (a, _r) = repo();
        let p = a.path();
        std::fs::write(p.join("a.txt"), "un\n").unwrap();
        std::fs::write(p.join("b.txt"), "b\n").unwrap();
        assert_eq!(act(p, "stash", json!({ "paths": ["b.txt"], "message": "b seul" })).unwrap(), json!({ "stashed": ["b.txt"] }));
        assert_eq!(std::fs::read_to_string(p.join("a.txt")).unwrap(), "un\n");
        let drop = planned(p, "drop_stash", json!({ "stash": "stash@{0}" })).unwrap();
        assert_eq!(act(p, "stash", json!({})).unwrap(), json!({ "stashed": "all" }));
        // Un autre stash est passé en tête depuis : c'est bien le premier qui part.
        assert!(run(p, &drop.action).unwrap().data["message"].as_str().unwrap().contains("b seul"));
        assert_eq!(act(p, "stash_pop", json!({})).unwrap()["popped"], true);
        assert_eq!(std::fs::read_to_string(p.join("a.txt")).unwrap(), "un\n");
    }

    #[test]
    fn discard_and_delete_say_what_is_lost() {
        let (a, _r) = repo();
        let p = a.path();
        std::fs::create_dir(p.join("d")).unwrap();
        std::fs::write(p.join("a.txt"), "un\n").unwrap();
        std::fs::write(p.join("d/neuf.txt"), "n\n").unwrap();
        act(p, "discard", json!({ "paths": ["a.txt", "d/neuf.txt"] })).unwrap();
        assert_eq!(g(p, &["status", "--porcelain"]), "");
        g(p, &["switch", "-q", "-c", "sujet"]);
        commit_file(p, "s.txt", "s\n");
        let sha = g(p, &["rev-parse", "HEAD"]);
        g(p, &["switch", "-q", "main"]);
        // Autre parent : pické sur le même dans la même seconde, le commit aurait le même SHA.
        commit_file(p, "m.txt", "m\n");
        assert_eq!(act(p, "cherry_pick", json!({ "commits": [sha[..10].to_string()] })).unwrap()["picked"], json!([sha[..10].to_string()]));
        let del = planned(p, "delete_branch", json!({ "branch": "sujet" })).unwrap().action;
        assert_eq!(del, Write::DeleteBranch { branch: "sujet".into(), remote: false, sha: sha.clone(), unmerged: 1 });
        assert_eq!(run(p, &del).unwrap().data, json!({ "deleted": "sujet", "remote": false }));
        assert_eq!(error(act(p, "delete_branch", json!({ "branch": "sujet" }))), "branch_not_found");
        assert_eq!(error(planned(p, "delete_branch", json!({ "branch": "main" }))), "branch_is_current");
    }

    #[test]
    fn a_discard_lists_what_it_finds_and_spares_a_nested_repository() {
        let (a, _r) = repo();
        let p = a.path();
        std::fs::create_dir_all(p.join("d/e")).unwrap();
        commit_file(p, "d/suivi.txt", "1\n");
        std::fs::write(p.join("d/suivi.txt"), "2\n").unwrap();
        std::fs::write(p.join("d/e/neuf.txt"), "n\n").unwrap();
        std::fs::write(p.join("dd.txt"), "n\n").unwrap();
        let plan = planned(p, "discard", json!({ "paths": ["d/"] })).unwrap().action;
        assert_eq!(plan, Write::Discard { files: vec!["d/suivi.txt".into()], deleted: vec!["d/e/neuf.txt".into()] });
        // Modifié après la question : pas montré, pas touché.
        std::fs::write(p.join("d/apres.txt"), "n\n").unwrap();
        run(p, &plan).unwrap();
        assert_eq!(g(p, &["status", "--porcelain", "-uall"]), "?? d/apres.txt\n?? dd.txt");
        assert_eq!(error(planned(p, "discard", json!({ "paths": ["a.txt"] }))), "no_changes");
        g(p, &["init", "-q", "imbrique"]);
        std::fs::write(p.join("imbrique/x.txt"), "x\n").unwrap();
        assert_eq!(error(planned(p, "discard", json!({ "paths": ["imbrique"] }))), "nested_repo");
        assert!(p.join("imbrique/x.txt").exists());
    }

    #[test]
    fn what_was_shown_must_not_have_moved() {
        let (a, _r) = repo();
        let p = a.path();
        g(p, &["branch", "sujet"]);
        let amend = planned(p, "commit", json!({ "message": "autre", "amend": true })).unwrap().action;
        assert!(matches!(&amend, Write::Commit { replaced: Some(r), .. } if r.branch.as_deref() == Some("main") && r.sha == g(p, &["rev-parse", "HEAD"])));
        let delete = planned(p, "delete_branch", json!({ "branch": "sujet" })).unwrap().action;
        let rebase = planned(p, "rebase", json!({ "onto": "sujet" })).unwrap().action;
        commit_file(p, "b.txt", "b\n");
        assert_eq!(error(run(p, &amend)), "branch_changed");
        g(p, &["branch", "-f", "sujet", "HEAD"]);
        assert_eq!(error(run(p, &delete)), "branch_changed");
        assert_eq!(error(run(p, &rebase)), "branch_changed");
    }

    #[test]
    fn a_branch_wins_over_a_tag_of_the_same_name() {
        let (a, _r) = repo();
        let p = a.path();
        let first = g(p, &["rev-parse", "HEAD"]);
        g(p, &["tag", "sujet"]);
        commit_file(p, "b.txt", "b\n");
        g(p, &["branch", "sujet"]);
        let second = g(p, &["rev-parse", "HEAD"]);
        assert_ne!(first, second);
        assert!(matches!(planned(p, "reset", json!({ "target": "sujet" })).unwrap().action, Write::Reset { sha, .. } if sha == second));
        assert!(matches!(planned(p, "create_branch", json!({ "name": "x", "from": "sujet" })).unwrap().action, Write::CreateBranch { from: Some(sha), .. } if sha == second));
        assert!(matches!(planned(p, "create_tag", json!({ "name": "v", "target": "refs/tags/sujet" })).unwrap().action, Write::CreateTag { target: Some(sha), .. } if sha == first));
    }
}
