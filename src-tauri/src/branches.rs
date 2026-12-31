//! Branches et réseau : checkout (avec auto-stash), création / renommage / suppression de
//! branches, fetch, pull, push, stash pop, et opérations en cours (merge, rebase…).
//!
//! **Auto-stash** (cf. notes §2.2) : si la copie de travail est sale, les modifications sont
//! mises de côté (`stash push -u`), l'opération est faite, puis le stash est réappliqué. Si la
//! réapplication donne des conflits, le stash est **gardé** : rien n'est jamais perdu.
//!
//! Les erreurs connues sont renvoyées sous forme de codes (`branch_not_merged`,
//! `push_rejected`, `auth_failed`…), traduits côté interface.

use crate::git::{run, run_env, run_input, run_raw};
use crate::history::{check_dir, check_sha};
use serde::Serialize;
use std::path::{Path, PathBuf};

/// Préfixe des messages de stash créés par l'auto-stash.
pub const AUTOSTASH_PREFIX: &str = "GitGR-autostash: ";

/// Résultat d'une opération qui peut passer par l'auto-stash.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OpResult {
    /// Des modifications ont été mises de côté puis réappliquées.
    pub stashed: bool,
    /// Le stash n'a pas pu être réappliqué proprement : il est conservé (conflits éventuels
    /// dans la copie de travail).
    pub stash_kept: bool,
    /// L'opération elle-même s'est arrêtée sur des conflits (merge / rebase en cours).
    pub conflicts: bool,
    /// Rebase interactif arrêté sur un commit à modifier (`edit`), sans conflit.
    pub stopped: bool,
}

// ---------------------------------------------------------------------------
// Vérifications
// ---------------------------------------------------------------------------

/// Nom de branche valide pour git (`check-ref-format --branch`), jamais pris pour une option.
pub(crate) fn check_branch_name(path: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.starts_with('-') || name.trim() != name {
        return Err("invalid_branch_name".into());
    }
    run(Some(path), &["check-ref-format", "--branch", name]).map(|_| ()).map_err(|_| "invalid_branch_name".into())
}

fn ref_exists(path: &Path, full: &str) -> bool {
    run(Some(path), &["rev-parse", "-q", "--verify", full]).is_ok()
}

fn local_exists(path: &Path, name: &str) -> bool {
    ref_exists(path, &format!("refs/heads/{name}"))
}

/// Branche courante (`None` si HEAD détachée). Un échec est vérifié par un second essai : git qui
/// n'a pas pu être lancé une fois ne doit pas passer pour une HEAD détachée.
pub(crate) fn current_branch(path: &Path) -> Option<String> {
    let read = || run(Some(path), &["symbolic-ref", "-q", "--short", "HEAD"]);
    read().or_else(|_| read()).ok()
}

/// Copie de travail sale (fichiers non suivis compris, ignorés exclus).
fn is_dirty(path: &Path) -> Result<bool, String> {
    Ok(!run(Some(path), &["status", "--porcelain", "--untracked-files=all"])?.is_empty())
}

pub(crate) fn has_conflicts(path: &Path) -> bool {
    run(Some(path), &["diff", "--name-only", "--diff-filter=U"]).map(|o| !o.is_empty()).unwrap_or(false)
}

/// Point de départ d'une branche : SHA ou nom de ref existant (jamais une option).
fn check_start(path: &Path, start: &str) -> Result<(), String> {
    if start.starts_with('-') || run(Some(path), &["rev-parse", "-q", "--verify", &format!("{start}^{{commit}}")]).is_err() {
        return Err("invalid_start_point".into());
    }
    Ok(())
}

/// Dossier `.git` du dépôt, gardé en mémoire : il ne change pas, et `status` le consulte à
/// chaque rafraîchissement (opération en cours). Relu s'il a disparu (dépôt déplacé…).
pub(crate) fn git_dir(path: &Path) -> Result<PathBuf, String> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, PathBuf>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(dir) = cache.lock().unwrap().get(path).filter(|d| d.is_dir()) {
        return Ok(dir.clone());
    }
    let dir = PathBuf::from(run(Some(path), &["rev-parse", "--absolute-git-dir"])?);
    cache.lock().unwrap().insert(path.to_path_buf(), dir.clone());
    Ok(dir)
}

// ---------------------------------------------------------------------------
// Opération en cours (merge, rebase, cherry-pick, revert)
// ---------------------------------------------------------------------------

/// Opération laissée en cours par git (conflits à résoudre) : "merge", "rebase",
/// "cherry-pick", "revert" ou "am" (commits d'un patch).
pub fn operation(path: &Path) -> Option<&'static str> {
    let dir = git_dir(path).ok()?;
    if dir.join("rebase-apply").join("applying").is_file() {
        Some("am")
    } else if dir.join("rebase-merge").is_dir() || dir.join("rebase-apply").is_dir() {
        Some("rebase")
    } else if dir.join("MERGE_HEAD").is_file() {
        Some("merge")
    } else if dir.join("CHERRY_PICK_HEAD").is_file() {
        Some("cherry-pick")
    } else if dir.join("REVERT_HEAD").is_file() {
        Some("revert")
    } else {
        None
    }
}

/// Rebase interactif arrêté pour modifier un commit (`edit`) : son SHA d'origine. Git note
/// `amend` à cet arrêt seulement (pas sur un conflit).
pub fn rebase_edit(path: &Path) -> Option<String> {
    let dir = git_dir(path).ok()?.join("rebase-merge");
    if !dir.join("amend").is_file() || has_conflicts(path) {
        return None;
    }
    let sha = std::fs::read_to_string(dir.join("stopped-sha")).ok()?;
    Some(sha.trim().to_string())
}

/// Message préparé par git pour terminer un merge (`MERGE_MSG`, sans les commentaires).
pub fn merge_message(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(git_dir(path).ok()?.join("MERGE_MSG")).ok()?;
    let msg: Vec<&str> = text.lines().filter(|l| !l.starts_with('#')).collect();
    let msg = msg.join("\n").trim().to_string();
    (!msg.is_empty()).then_some(msg)
}

/// Lance une commande qui peut créer des commits (merge, rebase, cherry-pick, revert,
/// `--continue`). Si git s'arrête parce que gpg-agent n'était pas prêt (cf.
/// `is_transient_gpg_error`), l'opération reste en cours, sans conflit : elle est poursuivie
/// (`--continue`) deux fois au plus, une seconde d'écart, avant de rendre l'erreur.
pub(crate) fn run_signing(path: &Path, args: &[&str], env: &[(&str, &str)]) -> Result<String, String> {
    let mut res = run_env(Some(path), args, env);
    for _ in 0..2 {
        match &res {
            Err(e) if crate::signing::is_transient_gpg_error(e) => {}
            _ => break,
        }
        let Some(op) = operation(path) else { break };
        if has_conflicts(path) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
        res = run_env(Some(path), &[op, "--continue"], &[("GIT_EDITOR", "true")]);
    }
    res
}

/// Les commits du dépôt sont-ils signés (profil ou configuration Git) ?
fn signs_commits(path: &Path) -> bool {
    run(Some(path), &["config", "--type=bool", "--get", "commit.gpgsign"]).is_ok_and(|v| v == "true")
}

/// Message des commits provisoires (sans parent, tenus par aucune ref) qui portent un arbre à
/// `merge-tree` : « Travail perdu » ne les montre pas.
pub(crate) const SCRATCH: &str = "GitGR: commit provisoire";

/// `git commit-tree` (`args` : l'arbre et les parents) avec `message` ; renvoie le SHA du commit.
/// Cette commande ignore `commit.gpgsign` : la signature est demandée par `sign`. gpg-agent pas
/// prêt : deux nouveaux essais au plus, comme `run_signing`.
fn commit_tree(path: &Path, sign: bool, args: &[&str], message: &str, author: &[(&str, &str)]) -> Result<String, String> {
    let mut all = vec!["-c", "i18n.commitEncoding=UTF-8", "commit-tree"];
    all.extend(args);
    if sign {
        all.push("-S");
    }
    all.extend(["-F", "-"]);
    let create = || crate::git::run_input_env(Some(path), &all, message, author);
    let mut new = create();
    for _ in 0..2 {
        if !matches!(&new, Err(e) if crate::signing::is_transient_gpg_error(e)) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
        new = create();
    }
    let new = new.map_err(|e| classify(&e))?;
    check_sha(&new)?;
    Ok(new)
}

/// Annule l'opération en cours (retour à l'état d'avant).
pub fn abort_operation(path: &Path) -> Result<(), String> {
    check_dir(path)?;
    let op = operation(path).ok_or("no_operation")?;
    let fixup = if op == "rebase" { fixup_start(path) } else { None };
    run(Some(path), &[op, "--abort"])?;
    // Ajout à un commit : le commit provisoire de l'ajout est défait, il redevient indexé, et ce
    // que l'auto-stash avait mis de côté revient.
    let Some(FixupStart { added, head, stash }) = fixup else { return Ok(()) };
    unwrap_fixup(path, &added, &head)?;
    let stashes = run(Some(path), &["stash", "list", "--format=%H"]).unwrap_or_default();
    match stash.and_then(|sha| stashes.lines().position(|l| l == sha)) {
        Some(n) if !unstash(path, &format!("stash@{{{n}}}"), true) => Err("autostash_kept:".into()),
        _ => Ok(()),
    }
}

/// Le commit du patch en cours était-il en conflit, réglé depuis ? L'index garde les versions
/// d'un conflit résolu (`--resolve-undo`), parfois celles d'un commit précédent : seules comptent
/// celles que cite le patch en cours.
fn am_conflict_resolved(path: &Path) -> bool {
    let Some(patch) = git_dir(path).ok().and_then(|d| std::fs::read(d.join("rebase-apply").join("patch")).ok()) else { return false };
    let undo = run(Some(path), &["ls-files", "--resolve-undo"]).unwrap_or_default();
    // « mode sha étape<tab>fichier » ; étape 1 : la version d'origine, 3 : celle du patch.
    let sides: Vec<(&str, &str)> = undo.lines().filter_map(|l| l.split_once('\t')?.0.split_once(' ')?.1.split_once(' ')).collect();
    let text = String::from_utf8_lossy(&patch);
    text.lines()
        .filter_map(|l| l.strip_prefix("index ")?.split_whitespace().next()?.split_once(".."))
        .any(|(old, new)| sides.iter().any(|(sha, stage)| (*stage == "1" && sha.starts_with(old)) || (*stage == "3" && sha.starts_with(new))))
}

/// Poursuit l'opération en cours une fois les conflits résolus et indexés (rebase,
/// cherry-pick, revert ; un merge se termine par un commit).
pub fn continue_operation(path: &Path) -> Result<OpResult, String> {
    check_dir(path)?;
    let op = operation(path).ok_or("no_operation")?;
    if op == "merge" {
        return Err("merge_needs_commit".into());
    }
    if has_conflicts(path) {
        return Err("unresolved_conflicts".into());
    }
    // Arrêt pour modifier un commit : `--continue` ajoute au commit ce qui est indexé, mais
    // refuse des modifications non indexées avec un message de conflit trompeur.
    if op == "rebase" && rebase_edit(path).is_some() && !run(Some(path), &["diff", "--name-only"]).unwrap_or_default().is_empty() {
        return Err("rebase_edit_unstaged".into());
    }
    // Pas d'éditeur : le message d'origine est repris tel quel.
    // Conflit d'un patch réglé en gardant notre version : `am --continue` refuserait un commit
    // vide. Sans conflit réglé, le commit n'a pas pu être appliqué : le sauter le perdrait.
    let nothing = || op == "am" && run(Some(path), &["diff", "--cached", "--quiet"]).is_ok();
    let skip = nothing();
    if skip && !am_conflict_resolved(path) {
        return Err("patch_commit_stuck".into());
    }
    let res = run_signing(path, &[op, if skip { "--skip" } else { "--continue" }], &[("GIT_EDITOR", "true")]);
    match res {
        // Arrêté sur le commit suivant à modifier.
        Ok(_) if op == "rebase" && rebase_edit(path).is_some() => Ok(OpResult { stopped: true, ..Default::default() }),
        Ok(_) => Ok(OpResult::default()),
        // Le commit suivant du rebase est lui aussi en conflit.
        Err(_) if operation(path).is_some() && has_conflicts(path) => Ok(OpResult { conflicts: true, ..Default::default() }),
        // Le commit suivant du patch ne s'applique pas, sans conflit à résoudre.
        Err(_) if operation(path) == Some("am") && nothing() => Err("patch_commit_stuck".into()),
        Err(e) => Err(classify(&e)),
    }
}

// ---------------------------------------------------------------------------
// Auto-stash
// ---------------------------------------------------------------------------

/// Réapplique le dernier stash, état de l'index compris si possible. Faux si le stash a dû
/// être gardé (conflits, fichier non suivi déjà présent…).
fn pop_stash(path: &Path) -> bool {
    unstash(path, "stash@{0}", true)
}

/// Réapplique un stash (`stash_ref` : `stash@{N}`), retiré de la pile si `drop` et sans
/// conflit. D'abord avec l'index tel qu'il était, sinon sans (cf. `pop_stash`).
fn unstash(path: &Path, stash_ref: &str, drop: bool) -> bool {
    let verb = if drop { "pop" } else { "apply" };
    let state = || run(Some(path), &["status", "--porcelain", "--untracked-files=all"]).ok();
    let before = state();
    if run(Some(path), &["stash", verb, "-q", "--index", stash_ref]).is_ok() {
        return true;
    }
    // `--index` échoue sans rien toucher quand l'index ne peut pas être restauré ; sans
    // lui, les modifications reviennent (non indexées). Si ce premier essai a changé la copie
    // de travail (conflits), on n'essaie pas une seconde fois.
    if before.is_none() || state() != before {
        return false;
    }
    run(Some(path), &["stash", verb, "-q", stash_ref]).is_ok()
}

/// Dernier stash de la pile (son SHA).
fn top_stash(path: &Path) -> Option<String> {
    run(Some(path), &["rev-parse", "-q", "--verify", "refs/stash"]).ok()
}

/// Lance `op` (déjà classée : renvoie des codes d'erreur). Le stash n'est fait **que si git
/// refuse** à cause des modifications locales (`local_changes_conflict`) : sinon git les
/// garde telles quelles, sans réécrire un seul fichier. Les fichiers ne restent ainsi
/// stashés que lorsque c'est indispensable — moins de risque de les « perdre de vue » si
/// l'app est interrompue entre-temps (cf. le bandeau de récupération côté interface).
/// Avec le stash : `op` est relancée, puis les modifications réappliquées ; si `op` échoue
/// encore, elles sont réappliquées tout de suite (HEAD n'a pas bougé).
pub(crate) fn with_autostash(
    path: &Path,
    auto_stash: bool,
    label: &str,
    op: impl Fn() -> Result<OpResult, String>,
) -> Result<OpResult, String> {
    if has_conflicts(path) {
        return Err("unresolved_conflicts".into());
    }
    match op() {
        Err(e) if e == "local_changes_conflict" && auto_stash && is_dirty(path)? => {}
        other => return other,
    }
    let message = format!("{AUTOSTASH_PREFIX}{label}");
    let before = top_stash(path);
    run(Some(path), &["stash", "push", "-q", "-u", "-m", &message])?;
    // Rien n'a été mis de côté (git n'a rien trouvé à stasher) : réappliquer « le dernier
    // stash » toucherait à un stash de l'utilisateur. Le refus de git est rendu tel quel.
    if top_stash(path) == before {
        return Err("local_changes_conflict".into());
    }
    match op() {
        // Échec : les modifications reviennent ; si elles ne le peuvent pas, elles restent dans
        // la pile et l'erreur le dit (`autostash_kept:` suivi de l'erreur de l'opération).
        Err(e) => Err(if pop_stash(path) { e } else { format!("autostash_kept:{e}") }),
        // L'opération attend la résolution de ses conflits (ou la modification d'un commit) :
        // le stash attendra aussi.
        Ok(r) if r.conflicts || r.stopped => Ok(OpResult { stashed: true, stash_kept: true, ..r }),
        Ok(_) => {
            let clean = pop_stash(path);
            Ok(OpResult { stashed: true, stash_kept: !clean, ..Default::default() })
        }
    }
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

fn switch(path: &Path, args: &[&str]) -> Result<OpResult, String> {
    let mut all = vec!["switch", "-q"];
    all.extend_from_slice(args);
    run(Some(path), &all).map(|_| OpResult::default()).map_err(|e| classify(&e))
}

/// Passe sur la branche locale `name`.
pub fn checkout(path: &Path, name: &str, auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    if name.starts_with('-') || !local_exists(path, name) {
        return Err("branch_not_found".into());
    }
    if current_branch(path).as_deref() == Some(name) {
        return Ok(OpResult::default());
    }
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());
    with_autostash(path, auto_stash, &label, || switch(path, &[name]))
}

/// Passe sur la branche distante `remote_branch` (`origin/feature/x`) : la branche locale du
/// même nom si elle existe, sinon une nouvelle branche locale qui la suit. Renvoie aussi le
/// nom de la branche locale.
pub fn checkout_remote(path: &Path, remote_branch: &str, auto_stash: bool) -> Result<(OpResult, String), String> {
    check_dir(path)?;
    if remote_branch.starts_with('-') || !ref_exists(path, &format!("refs/remotes/{remote_branch}")) {
        return Err("branch_not_found".into());
    }
    let local = local_name_of(path, remote_branch).ok_or("branch_not_found")?;
    if local_exists(path, &local) {
        return checkout(path, &local, auto_stash).map(|r| (r, local));
    }
    check_branch_name(path, &local)?;
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());
    let full = format!("refs/remotes/{remote_branch}");
    let r = with_autostash(path, auto_stash, &label, || switch(path, &["-c", &local, "--track", &full]))?;
    Ok((r, local))
}

/// Nom de la branche locale correspondant à une branche distante : `origin/feature/x` →
/// `feature/x` (le nom du remote, qui peut contenir des `/`, est retiré).
fn local_name_of(path: &Path, remote_branch: &str) -> Option<String> {
    let remotes = run(Some(path), &["remote"]).ok()?;
    // Le remote le plus long qui correspond (`origin` et `origin/miroir` peuvent coexister).
    remotes
        .lines()
        .filter_map(|r| Some((r.len(), remote_branch.strip_prefix(r)?.strip_prefix('/')?)))
        .filter(|(_, rest)| !rest.is_empty())
        .max_by_key(|(len, _)| *len)
        .map(|(_, rest)| rest.to_string())
}

/// Détache HEAD sur un commit.
pub fn checkout_detached(path: &Path, sha: &str, auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    check_start(path, sha)?;
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());
    with_autostash(path, auto_stash, &label, || switch(path, &["--detach", sha]))
}

// ---------------------------------------------------------------------------
// Créer, renommer, supprimer
// ---------------------------------------------------------------------------

/// Crée la branche `name` sur `start` (HEAD si absent), et passe dessus si `checkout`.
pub fn create_branch(path: &Path, name: &str, start: Option<&str>, checkout: bool, auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    check_branch_name(path, name)?;
    if local_exists(path, name) {
        return Err("branch_exists".into());
    }
    if let Some(s) = start {
        check_start(path, s)?;
    }
    let start = start.unwrap_or("HEAD");
    if !checkout {
        run(Some(path), &["branch", "--no-track", name, start]).map_err(|e| classify(&e))?;
        return Ok(OpResult::default());
    }
    // Depuis le commit courant, git garde les modifications telles quelles : pas de stash.
    let commit = |r: &str| run(Some(path), &["rev-parse", "-q", "--verify", &format!("{r}^{{commit}}")]).ok();
    // Dépôt sans commit : aucun point de départ à donner, la branche à naître change de nom.
    if start == "HEAD" && commit("HEAD").is_none() {
        return switch(path, &["--no-track", "-c", name]);
    }
    if commit(start) == commit("HEAD") {
        return switch(path, &["--no-track", "-c", name, start]);
    }
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());
    with_autostash(path, auto_stash, &label, || switch(path, &["--no-track", "-c", name, start]))
}

pub fn rename_branch(path: &Path, old: &str, new: &str) -> Result<(), String> {
    check_dir(path)?;
    if old.starts_with('-') || !local_exists(path, old) {
        return Err("branch_not_found".into());
    }
    check_branch_name(path, new)?;
    if old == new {
        return Ok(());
    }
    if local_exists(path, new) {
        return Err("branch_exists".into());
    }
    run(Some(path), &["branch", "-m", old, new]).map(|_| ()).map_err(|e| classify(&e))
}

/// Déplace une branche locale qui n'est pas la courante sur `sha` (`git branch -f`) ; les
/// commits qu'elle seule contenait restent dans son reflog.
pub fn move_branch(path: &Path, name: &str, sha: &str) -> Result<(), String> {
    check_dir(path)?;
    check_sha(sha)?;
    if name.starts_with('-') || !local_exists(path, name) {
        return Err("branch_not_found".into());
    }
    if current_branch(path).as_deref() == Some(name) {
        return Err("same_branch".into());
    }
    run(Some(path), &["branch", "-f", name, sha]).map(|_| ()).map_err(|e| {
        if e.contains("used by worktree") || e.contains("checked out at") { "branch_checked_out".into() } else { classify(&e) }
    })
}

/// Annuler / rétablir (cf. `store/undo.ts`) : remet la branche `branch` (`None` : HEAD
/// détachée) de `expected` à `target`, seulement si elle est toujours sur `expected`
/// (`undo_stale` sinon : le dépôt a changé depuis). `expected` absent : la branche ne doit pas
/// exister (elle est recréée) ; `target` absent : elle est supprimée. La branche courante (ou
/// HEAD) passe par `reset` : `mode` « soft » (annuler un commit : ses modifications restent
/// indexées) ou « keep » (les modifications en cours sont gardées ; refusé, sans rien toucher,
/// si elles touchent les mêmes fichiers : `undo_local_changes`).
pub fn set_branch_tip(path: &Path, branch: Option<&str>, expected: Option<&str>, target: Option<&str>, mode: &str) -> Result<(), String> {
    check_dir(path)?;
    for sha in expected.iter().chain(target.iter()) {
        check_sha(sha)?;
    }
    let flag = match mode {
        "soft" => "--soft",
        "keep" => "--keep",
        _ => return Err(format!("unknown mode: {mode}")),
    };
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    let tip = |r: &str| run(Some(path), &["rev-parse", "-q", "--verify", &format!("{r}^{{commit}}")]).ok();
    let current = current_branch(path);
    let reset = |expected: Option<&str>, target: Option<&str>, at: &str| -> Result<(), String> {
        let (Some(expected), Some(target)) = (expected, target) else { return Err("undo_stale".into()) };
        if tip(at).as_deref() != Some(expected) {
            return Err("undo_stale".into());
        }
        run(Some(path), &["reset", "-q", flag, target]).map(|_| ()).map_err(|e| {
            if e.contains("not uptodate") || e.contains("Cannot do a keep reset") { "undo_local_changes".into() } else { classify(&e) }
        })
    };
    let Some(branch) = branch else {
        if current.is_some() {
            return Err("undo_stale".into());
        }
        return reset(expected, target, "HEAD");
    };
    if branch.starts_with('-') {
        return Err("branch_not_found".into());
    }
    if current.as_deref() == Some(branch) {
        return reset(expected, target, "HEAD");
    }
    let full = format!("refs/heads/{branch}");
    if tip(&full).as_deref() != expected {
        return Err("undo_stale".into());
    }
    let msg = "GitGR: annuler / rétablir";
    let res = match (expected, target) {
        (_, Some(t)) => {
            check_branch_name(path, branch)?;
            // Ancienne valeur vide : la branche ne doit pas exister (recréée).
            run(Some(path), &["update-ref", "-m", msg, &full, t, expected.unwrap_or("")])
        }
        (Some(e), None) => run(Some(path), &["update-ref", "-m", msg, "-d", &full, e]),
        (None, None) => return Ok(()),
    };
    res.map(|_| ()).map_err(|e| classify(&e))
}

/// Supprime une branche locale ; sans `force`, refusé si elle n'est pas fusionnée.
pub fn delete_branch(path: &Path, name: &str, force: bool) -> Result<(), String> {
    check_dir(path)?;
    if name.starts_with('-') || !local_exists(path, name) {
        return Err("branch_not_found".into());
    }
    if current_branch(path).as_deref() == Some(name) {
        return Err("branch_is_current".into());
    }
    run(Some(path), &["branch", if force { "-D" } else { "-d" }, name]).map(|_| ()).map_err(|e| classify(&e))
}

/// Supprime une branche sur son remote (`origin/feature/x`).
pub fn delete_remote_branch(path: &Path, remote_branch: &str) -> Result<(), String> {
    check_dir(path)?;
    if remote_branch.starts_with('-') || !ref_exists(path, &format!("refs/remotes/{remote_branch}")) {
        return Err("branch_not_found".into());
    }
    let branch = local_name_of(path, remote_branch).ok_or("branch_not_found")?;
    let remote = &remote_branch[..remote_branch.len() - branch.len() - 1];
    run(Some(path), &["push", "-q", remote, "--delete", &format!("refs/heads/{branch}")])
        .map(|_| ())
        .map_err(|e| classify(&e))
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

fn check_tag_name(path: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.starts_with('-') || name.trim() != name {
        return Err("invalid_tag_name".into());
    }
    run(Some(path), &["check-ref-format", &format!("refs/tags/{name}")]).map(|_| ()).map_err(|_| "invalid_tag_name".into())
}

fn tag_exists(path: &Path, name: &str) -> bool {
    ref_exists(path, &format!("refs/tags/{name}"))
}

/// Remote choisi quand on n'en donne pas : `origin` s'il existe, sinon le premier.
fn default_remote(path: &Path, to: Option<&str>) -> Result<String, String> {
    let all = remotes(path);
    match to {
        Some(r) if all.iter().any(|x| x == r) => Ok(r.to_string()),
        Some(_) => Err("remote_not_found".into()),
        None if all.iter().any(|r| r == "origin") => Ok("origin".into()),
        None => all.first().cloned().ok_or_else(|| "no_remote".into()),
    }
}

/// Crée le tag `name` sur `target` (HEAD si absent) : annoté si `message` est donné (auteur :
/// l'identité du dépôt), léger sinon.
pub fn create_tag(path: &Path, name: &str, target: Option<&str>, message: Option<&str>) -> Result<(), String> {
    check_dir(path)?;
    check_tag_name(path, name)?;
    if tag_exists(path, name) {
        return Err("tag_exists".into());
    }
    let target = target.unwrap_or("HEAD");
    check_start(path, target)?;
    match message.map(str::trim).filter(|m| !m.is_empty()) {
        // Message sur l'entrée standard : il peut contenir n'importe quoi, plusieurs lignes comprises.
        Some(m) => run_input(Some(path), &["tag", "-a", "-F", "-", "--", name, target], m),
        // Tag léger : sans objet à signer ; `tag.gpgSign` (signature du profil) en ferait un tag
        // annoté et ouvrirait un éditeur.
        None => run(Some(path), &["-c", "tag.gpgSign=false", "tag", "--", name, target]),
    }
    .map(|_| ())
    .map_err(|e| classify(&e))
}

pub fn delete_tag(path: &Path, name: &str) -> Result<(), String> {
    check_dir(path)?;
    if name.starts_with('-') || !tag_exists(path, name) {
        return Err("tag_not_found".into());
    }
    run(Some(path), &["tag", "-d", "--", name]).map(|_| ()).map_err(|e| classify(&e))
}

/// Pousse le tag `name` vers `to` (`origin` ou le premier remote si absent) ; renvoie le remote.
pub fn push_tag(path: &Path, name: &str, to: Option<&str>) -> Result<String, String> {
    check_dir(path)?;
    if name.starts_with('-') || !tag_exists(path, name) {
        return Err("tag_not_found".into());
    }
    let remote = default_remote(path, to)?;
    let spec = format!("refs/tags/{name}:refs/tags/{name}");
    run(Some(path), &["push", "-q", &remote, &spec]).map_err(|e| classify(&e))?;
    Ok(remote)
}

/// Supprime le tag `name` sur `to` (`origin` ou le premier remote si absent) ; renvoie le remote.
pub fn delete_remote_tag(path: &Path, name: &str, to: Option<&str>) -> Result<String, String> {
    check_dir(path)?;
    check_tag_name(path, name).map_err(|_| "tag_not_found".to_string())?;
    let remote = default_remote(path, to)?;
    // Un tag absent du remote n'est pas une erreur pour git : la suppression est idempotente.
    run(Some(path), &["push", "-q", &remote, "--delete", &format!("refs/tags/{name}")]).map_err(|e| classify(&e))?;
    Ok(remote)
}

// ---------------------------------------------------------------------------
// Réseau
// ---------------------------------------------------------------------------

pub(crate) fn remotes(path: &Path) -> Vec<String> {
    run(Some(path), &["remote"]).map(|o| o.lines().map(str::to_string).collect()).unwrap_or_default()
}

/// Récupère toutes les remotes ; les branches distantes supprimées sont retirées.
pub fn fetch(path: &Path) -> Result<(), String> {
    check_dir(path)?;
    if remotes(path).is_empty() {
        return Err("no_remote".into());
    }
    run(Some(path), &["fetch", "-q", "--all", "--prune"]).map(|_| ()).map_err(|e| classify(&e))
}

/// Récupère un seul remote (`fetch --prune <remote>`), avec la clé de son profil.
pub fn fetch_remote(path: &Path, remote: &str) -> Result<(), String> {
    check_dir(path)?;
    if !remotes(path).iter().any(|r| r == remote) {
        return Err("remote_not_found".into());
    }
    run(Some(path), &["fetch", "-q", "--prune", remote]).map(|_| ()).map_err(|e| classify(&e))
}

/// Récupère l'historique qui manque à un clone léger (`fetch --unshallow`), depuis `origin` puis
/// les autres remotes tant qu'il en manque ; ni les branches locales ni les fichiers ne changent.
/// `history_incomplete` si les remotes n'ont pas tout.
pub fn unshallow(path: &Path) -> Result<(), String> {
    check_dir(path)?;
    let first = default_remote(path, None)?;
    let others = remotes(path).into_iter().filter(|r| *r != first);
    for remote in std::iter::once(first.clone()).chain(others) {
        if crate::history::shallow(path).is_none() {
            return Ok(());
        }
        run(Some(path), &["fetch", "-q", "--unshallow", &remote]).map_err(|e| classify(&e))?;
    }
    if crate::history::shallow(path).is_some() {
        return Err("history_incomplete".into());
    }
    Ok(())
}

/// Remote et branche distante suivies par `branch` (`branch.<b>.remote` / `.merge`).
fn upstream_of(path: &Path, branch: &str) -> Option<(String, String)> {
    let remote = run(Some(path), &["config", "--get", &format!("branch.{branch}.remote")]).ok()?;
    let merge = run(Some(path), &["config", "--get", &format!("branch.{branch}.merge")]).ok()?;
    Some((remote, merge))
}

/// Tire la branche courante depuis sa branche distante. `strategy` : "ff-only" (avance
/// rapide uniquement, `not_fast_forward` si les branches ont divergé), "merge" ou "rebase".
#[cfg(test)]
pub fn pull(path: &Path, strategy: &str, auto_stash: bool) -> Result<OpResult, String> {
    pull_source(path, strategy, auto_stash, None, false)
}

/// Comme [`pull`] ; `no_verify` : commit de merge sans les hooks pre-merge-commit et
/// commit-msg (« Ignorer les hooks » de la zone de commit).
pub fn pull_with(path: &Path, strategy: &str, auto_stash: bool, no_verify: bool) -> Result<OpResult, String> {
    pull_source(path, strategy, auto_stash, None, no_verify)
}

/// Tire la branche `branch` du remote `remote` dans la branche courante (« Tirer depuis… »),
/// sans toucher à la branche distante suivie.
#[cfg(test)]
pub fn pull_from(path: &Path, remote: &str, branch: &str, strategy: &str, auto_stash: bool) -> Result<OpResult, String> {
    pull_from_with(path, remote, branch, strategy, auto_stash, false)
}

/// Comme [`pull_from`], avec `no_verify` (cf. [`pull_with`]).
pub fn pull_from_with(path: &Path, remote: &str, branch: &str, strategy: &str, auto_stash: bool, no_verify: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    if !remotes(path).iter().any(|r| r == remote) {
        return Err("remote_not_found".into());
    }
    check_branch_name(path, branch)?;
    pull_source(path, strategy, auto_stash, Some((remote, &format!("refs/heads/{branch}"))), no_verify)
}

/// `source` : remote et ref à tirer ; absente : la branche distante suivie.
fn pull_source(path: &Path, strategy: &str, auto_stash: bool, source: Option<(&str, &str)>, no_verify: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    let mode = match strategy {
        "ff-only" => "--ff-only",
        "merge" => "--no-rebase",
        "rebase" => "--rebase",
        _ => return Err("invalid_strategy".into()),
    };
    let branch = current_branch(path).ok_or("detached_head")?;
    let remote = match source {
        Some((remote, _)) => remote.to_string(),
        None => upstream_of(path, &branch).ok_or("no_upstream")?.0,
    };
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    let mut pull_args = vec!["pull", "-q", mode, "--no-edit"];
    // Seul le merge crée un commit qui passe par les hooks (le rebase les saute déjà).
    if no_verify && mode == "--no-rebase" {
        pull_args.push("--no-verify");
    }
    let mut fetch_args = vec!["fetch", "-q", remote.as_str()];
    if let Some((remote, source_ref)) = source {
        pull_args.extend([remote, source_ref]);
        fetch_args.push(source_ref);
    }
    // Ce qui est tiré, une fois récupéré : la branche suivie, ou ce que le fetch vient de lire.
    let pulled = if source.is_some() { "FETCH_HEAD" } else { "@{u}" };
    with_autostash(path, auto_stash, &branch, || {
        match run_env(Some(path), &pull_args, &[("GIT_EDITOR", "true")]) {
            Ok(_) => Ok(OpResult::default()),
            Err(_) if operation(path).is_some() && has_conflicts(path) => Ok(OpResult { conflicts: true, ..Default::default() }),
            // Arrêt sans conflit (signature refusée, hook…) : il n'y a rien à résoudre. On revient
            // à l'état d'avant le pull et l'erreur de git est rendue ; si l'annulation échoue,
            // l'opération reste en cours, à poursuivre ou annuler depuis l'interface.
            Err(e) if operation(path).is_some() => match abort_operation(path) {
                Ok(()) => Err(classify(&e)),
                Err(_) => Ok(OpResult { conflicts: true, ..Default::default() }),
            },
            Err(e) => match classify(&e) {
                // `pull --rebase` refuse une copie sale même sans rien à tirer, et avant d'avoir
                // récupéré la distante : on la récupère, pour ne pas conclure « déjà à jour »
                // sur un état périmé. Contenue dans HEAD : rien à faire.
                code if code == "local_changes_conflict" => {
                    if mode == "--rebase" && remote != "." {
                        run(Some(path), &fetch_args).map_err(|e| classify(&e))?;
                    }
                    if contains(path, pulled) { Ok(OpResult::default()) } else { Err(code) }
                }
                code => Err(code),
            },
        }
    })
}

/// HEAD contient déjà ce commit (rien à tirer).
fn contains(path: &Path, commit: &str) -> bool {
    run(Some(path), &["merge-base", "--is-ancestor", commit, "HEAD"]).is_ok()
}

/// Met à jour une branche locale qui n'est pas la courante depuis sa branche suivie, sans
/// checkout : `git fetch <remote> <merge>:refs/heads/<branch>`, en avance rapide seulement
/// (`not_fast_forward` si elles ont divergé). Remote « . » : la branche locale suivie.
/// Renvoie faux si la branche était déjà à jour (ou en avance : rien à tirer).
pub fn fast_forward_branch(path: &Path, branch: &str) -> Result<bool, String> {
    check_dir(path)?;
    if branch.starts_with('-') || !local_exists(path, branch) {
        return Err("branch_not_found".into());
    }
    if current_branch(path).as_deref() == Some(branch) {
        return Err("same_branch".into());
    }
    let (remote, merge) = upstream_of(path, branch).ok_or("no_upstream")?;
    let local = format!("refs/heads/{branch}");
    let before = run(Some(path), &["rev-parse", &local])?;
    let refspec = format!("{merge}:{local}");
    // Sans `-q` : git ne dirait pas pourquoi il refuse.
    match run(Some(path), &["fetch", &remote, &refspec]) {
        Ok(_) => Ok(run(Some(path), &["rev-parse", &local])? != before),
        Err(e) if e.contains("[rejected]") || e.contains("non-fast-forward") => {
            // Refusé aussi quand la branche est en avance (git la ferait reculer) : rien à tirer.
            run(Some(path), &["fetch", "-q", &remote, &merge]).map_err(|e| classify(&e))?;
            let ahead = run(Some(path), &["merge-base", "--is-ancestor", "FETCH_HEAD", &local]).is_ok();
            if ahead { Ok(false) } else { Err("not_fast_forward".into()) }
        }
        Err(e) if e.contains("checked out") || e.contains("refusing to fetch into") => Err("branch_checked_out".into()),
        Err(e) => Err(classify(&e)),
    }
}

/// Branche suivie par `branch` : `upstream` = branche distante (`origin/x`) ; `None` : ne plus
/// rien suivre.
pub fn set_upstream(path: &Path, branch: &str, upstream: Option<&str>) -> Result<(), String> {
    check_dir(path)?;
    if branch.starts_with('-') || !local_exists(path, branch) {
        return Err("branch_not_found".into());
    }
    match upstream {
        Some(u) => {
            if u.starts_with('-') || !ref_exists(path, &format!("refs/remotes/{u}")) {
                return Err("branch_not_found".into());
            }
            let arg = format!("--set-upstream-to=refs/remotes/{u}");
            run(Some(path), &["branch", "-q", &arg, branch]).map(|_| ()).map_err(|e| classify(&e))
        }
        None if upstream_of(path, branch).is_none() => Ok(()),
        None => run(Some(path), &["branch", "-q", "--unset-upstream", branch]).map(|_| ()).map_err(|e| classify(&e)),
    }
}

/// Branche à fusionner ou sur laquelle rebaser : nom complet d'une branche locale ou distante.
fn check_branch_ref(path: &Path, full: &str) -> Result<(), String> {
    let kind_ok = full.starts_with("refs/heads/") || full.starts_with("refs/remotes/");
    if !kind_ok || !ref_exists(path, full) {
        return Err("branch_not_found".into());
    }
    Ok(())
}

/// Lance une commande qui peut s'arrêter sur des conflits (merge, rebase). Conflits : l'opération
/// reste en cours. Arrêt sans conflit (signature refusée, hook…) : annulée, erreur de git rendue
/// (comme pour le pull).
fn run_stoppable(path: &Path, args: &[&str]) -> Result<OpResult, String> {
    match run_signing(path, args, &[("GIT_EDITOR", "true")]) {
        Ok(_) => Ok(OpResult::default()),
        Err(_) if operation(path).is_some() && has_conflicts(path) => Ok(OpResult { conflicts: true, ..Default::default() }),
        Err(e) if operation(path).is_some() => match abort_operation(path) {
            Ok(()) => Err(classify(&e)),
            Err(_) => Ok(OpResult { conflicts: true, ..Default::default() }),
        },
        Err(e) => Err(classify(&e)),
    }
}

/// Fusionne la branche `full` (`refs/heads/x` ou `refs/remotes/origin/x`) dans la branche
/// courante, avec l'auto-stash ; avance rapide quand c'est possible, sinon commit de merge.
#[cfg(test)]
pub fn merge_branch(path: &Path, full: &str, auto_stash: bool) -> Result<OpResult, String> {
    merge_branch_with(path, full, auto_stash, false)
}

/// Comme [`merge_branch`] ; `no_verify` : sans les hooks pre-merge-commit et commit-msg.
pub fn merge_branch_with(path: &Path, full: &str, auto_stash: bool, no_verify: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    check_branch_ref(path, full)?;
    let branch = current_branch(path).ok_or("detached_head")?;
    if full == format!("refs/heads/{branch}") {
        return Err("same_branch".into());
    }
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    let mut args = vec!["merge", "--no-edit"];
    if no_verify {
        args.push("--no-verify");
    }
    args.push(full);
    with_autostash(path, auto_stash, &branch, || run_stoppable(path, &args))
}

/// Rejoue les commits de la branche courante sur la branche `full`, avec l'auto-stash.
pub fn rebase_onto(path: &Path, full: &str, auto_stash: bool) -> Result<OpResult, String> {
    rebase_onto_with(path, full, auto_stash, None)
}

/// Comme [`rebase_onto`] ; `update_refs` : déplacer aussi les branches de la pile en dessous
/// (cf. [`stack_below`]), ou pas ; absent : au choix de la config de git (`rebase.updateRefs`).
pub fn rebase_onto_with(path: &Path, full: &str, auto_stash: bool, update_refs: Option<bool>) -> Result<OpResult, String> {
    check_dir(path)?;
    check_branch_ref(path, full)?;
    let branch = current_branch(path).ok_or("detached_head")?;
    if full == format!("refs/heads/{branch}") {
        return Err("same_branch".into());
    }
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    // Déjà à jour : rien à rejouer, et git refuserait une copie sale sans raison.
    if contains(path, full) {
        return Ok(OpResult::default());
    }
    let mut args = vec!["rebase"];
    args.extend(update_refs.map(|on| if on { "--update-refs" } else { "--no-update-refs" }));
    args.push(full);
    with_autostash(path, auto_stash, &branch, || run_stoppable(path, &args))
}

/// Pousse la branche courante. `to` : remote choisi (« Pousser vers… ») ; absent : celui de la
/// branche distante suivie, sinon `origin` (ou le premier remote). Sur le remote de la branche
/// suivie, elle va vers celle-ci ; ailleurs, vers la branche du même nom. Une branche qui n'en
/// suit aucune suit celle qui est créée (`-u`). `force` : `--force-with-lease` (refusé si la
/// distante a bougé depuis le dernier fetch).
pub fn push(path: &Path, force: bool, to: Option<&str>) -> Result<(), String> {
    check_dir(path)?;
    let branch = current_branch(path).ok_or("detached_head")?;
    push_branch(path, &branch, force, to)
}

/// Où part une branche poussée.
pub struct PushTarget {
    pub remote: String,
    /// Branche distante, par son nom complet (`refs/heads/main`).
    pub branch: String,
    /// À suivre ensuite (`-u`).
    track: bool,
}

/// Destination du push de la branche locale `branch` : `to`, sinon le remote qu'elle suit.
pub fn push_target(path: &Path, branch: &str, to: Option<&str>) -> Result<PushTarget, String> {
    check_dir(path)?;
    if branch.starts_with('-') || !local_exists(path, branch) {
        return Err("branch_not_found".into());
    }
    let all = remotes(path);
    if to.is_some_and(|r| !all.iter().any(|x| x == r)) {
        return Err("remote_not_found".into());
    }
    // Branche qui suit une branche locale (remote « . ») : ce n'est pas une destination de
    // push — on y écraserait l'autre branche. Elle part vers le remote, sans changer ce suivi.
    let upstream = upstream_of(path, branch);
    let tracks_local = upstream.as_ref().is_some_and(|(r, _)| r == ".");
    let upstream = upstream.filter(|_| !tracks_local);
    let remote = match (to, &upstream) {
        (Some(r), _) => r.to_string(),
        (None, Some((r, _))) => r.clone(),
        (None, None) if all.iter().any(|r| r == "origin") => "origin".to_string(),
        (None, None) => all.first().cloned().ok_or("no_remote")?,
    };
    let track = upstream.is_none() && !tracks_local;
    let branch = match upstream {
        Some((r, merge)) if r == remote => merge,
        _ => format!("refs/heads/{branch}"),
    };
    Ok(PushTarget { remote, branch, track })
}

/// Pousse la branche locale `branch`, courante ou non, avec les mêmes règles que `push`.
pub fn push_branch(path: &Path, branch: &str, force: bool, to: Option<&str>) -> Result<(), String> {
    push_branch_with(path, branch, force, to, None)
}

/// Comme [`push_branch`] ; `expected` : commit que la branche distante doit encore avoir pour un
/// push forcé, au lieu de celui du dernier fetch (un fetch a pu passer depuis la confirmation).
pub fn push_branch_with(path: &Path, branch: &str, force: bool, to: Option<&str>, expected: Option<&str>) -> Result<(), String> {
    let target = push_target(path, branch, to)?;
    let mut lease = "--force-with-lease".to_string();
    if let Some(sha) = expected {
        check_sha(sha)?;
        lease = format!("{lease}={}:{sha}", target.branch);
    }
    let mut args = vec!["push", "-q"];
    if force {
        args.push(&lease);
    }
    if target.track {
        args.push("-u");
    }
    let refspec = format!("refs/heads/{branch}:{}", target.branch);
    args.extend([target.remote.as_str(), &refspec]);
    run(Some(path), &args).map(|_| ()).map_err(|e| classify(&e))
}

// ---------------------------------------------------------------------------
// Stash
// ---------------------------------------------------------------------------

/// Dernier stash quand il vient de l'auto-stash : des modifications mises de côté par GitGR
/// et pas encore réappliquées (conflits, ou app interrompue entre le stash et la
/// réapplication). L'interface propose alors de le réappliquer.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutoStash {
    pub sha: String,
    /// Message du stash (`GitGR-autostash: main`).
    pub message: String,
}

/// Pile de stash : nombre d'entrées, et le dernier stash s'il vient de l'auto-stash. Un
/// seul appel à git (lu à chaque rafraîchissement des refs).
pub fn stash_info(path: &Path) -> (u32, Option<AutoStash>) {
    // `%gs` : « On main: GitGR-autostash: main » (ou « WIP on … » pour un stash sans message).
    let out = run(Some(path), &["stash", "list", "--format=%H%x1f%gs"]).unwrap_or_default();
    let mut lines = out.lines().filter(|l| !l.is_empty());
    let autostash = lines.next().and_then(|top| {
        let (sha, subject) = top.split_once('\x1f')?;
        let start = subject.find(AUTOSTASH_PREFIX)?;
        Some(AutoStash { sha: sha.to_string(), message: subject[start..].to_string() })
    });
    let count = if out.is_empty() { 0 } else { 1 + lines.count() as u32 };
    (count, autostash)
}

/// Une entrée de la pile de stash, la plus récente d'abord.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub sha: String,
    /// Commit sur lequel le stash a été fait.
    pub base: String,
    /// `On main: message` ou `WIP on main: abc1234 sujet` (cf. `%gs`).
    pub message: String,
    pub time: i64,
}

pub fn list_stashes(path: &Path) -> Result<Vec<StashEntry>, String> {
    check_dir(path)?;
    let out = run(Some(path), &["stash", "list", "--format=%H%x1f%P%x1f%ct%x1f%gs"])?;
    Ok(out
        .lines()
        .filter_map(|l| {
            let mut it = l.splitn(4, '\x1f');
            let sha = it.next()?.to_string();
            let base = it.next()?.split(' ').next().unwrap_or_default().to_string();
            let time = it.next()?.parse().unwrap_or(0);
            Some(StashEntry { sha, base, message: it.next().unwrap_or_default().to_string(), time })
        })
        .collect())
}

/// `stash@{N}` du stash `sha` dans la pile actuelle (les numéros bougent : on part du SHA).
fn stash_ref(path: &Path, sha: &str) -> Result<String, String> {
    let out = run(Some(path), &["stash", "list", "--format=%H"])?;
    out.lines().position(|l| l == sha).map(|i| format!("stash@{{{i}}}")).ok_or_else(|| "stash_missing".to_string())
}

/// Réapplique un stash de la pile, et le retire (`drop`) s'il n'y a pas de conflit.
pub fn stash_apply(path: &Path, sha: &str, drop: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    let r = stash_ref(path, sha)?;
    if has_conflicts(path) {
        return Err("unresolved_conflicts".into());
    }
    let before = is_dirty(path)?;
    if unstash(path, &r, drop) {
        return Ok(OpResult::default());
    }
    if !has_conflicts(path) && is_dirty(path)? == before {
        return Err("stash_would_overwrite".into());
    }
    // Conflits : le stash reste dans la pile (toujours le cas avec `apply`).
    Ok(OpResult { stash_kept: true, ..Default::default() })
}

/// Fichiers qui entreraient en conflit si le stash `sha` (le dernier si `None`) était
/// réappliqué maintenant : fusion à blanc (`merge-tree`, git 2.40 et plus) de l'index actuel
/// et du stash depuis le commit d'où il part. Vide quand ça passe, ou quand git ne sait pas
/// faire ce calcul (trop ancien) : la réapplication dira alors elle-même ce qui coince.
pub fn stash_conflicts(path: &Path, sha: Option<&str>) -> Result<Vec<String>, String> {
    check_dir(path)?;
    let sha = match sha {
        Some(s) => {
            check_sha(s)?;
            s.to_string()
        }
        None => run(Some(path), &["rev-parse", "--verify", "-q", "refs/stash"]).map_err(|_| "no_stash".to_string())?,
    };
    if has_conflicts(path) {
        return Ok(vec![]);
    }
    // Ce que `stash apply` fusionne : l'index (les modifications non indexées qui gêneraient
    // sont refusées par git avant toute fusion).
    let Ok(ours) = run(Some(path), &["write-tree"]) else { return Ok(vec![]) };
    let base = format!("--merge-base={sha}^1");
    // Code 0 : pas de conflit. Code 1 : l'arbre puis les fichiers en conflit, sur la sortie
    // (sans message d'erreur : `run` renvoie alors la sortie). Autre erreur : git ancien.
    match run(Some(path), &["merge-tree", "--write-tree", "--name-only", "--no-messages", &base, &ours, &sha]) {
        Ok(_) => Ok(vec![]),
        Err(out) => {
            let mut lines = out.lines();
            if lines.next().is_some_and(|tree| check_sha(tree.trim()).is_ok()) {
                let mut files: Vec<String> = lines.map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect();
                files.dedup();
                Ok(files)
            } else {
                Ok(vec![])
            }
        }
    }
}

/// Ce que donnerait un merge ou un rebase, sans rien changer au dépôt.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Forecast {
    /// `clean`, `conflicts`, `upToDate` (rien à faire) ou `unknown` (pas vérifié).
    pub state: &'static str,
    /// Fichiers en conflit (d'un rebase : ceux du premier commit qui s'arrête). Peut être vide
    /// même en conflit (dossier renommé vers deux endroits).
    pub files: Vec<String>,
    /// Rebase en conflit : rang du commit qui s'arrête, sur `total` commits rejoués.
    pub step: usize,
    pub total: usize,
}

impl Forecast {
    fn of(state: &'static str) -> Self {
        Forecast { state, ..Default::default() }
    }
}

/// Au-delà, un rebase n'est pas simulé (un `merge-tree` par commit).
const FORECAST_MAX_COMMITS: usize = 50;

/// Réglages (`-c`) qui remplacent les outils de merge configurés (`merge.<nom>.driver`) par un
/// échec : `merge-tree` les lancerait, et certains écrivent dans la copie de travail (`%P`,
/// `npm install`…). Le message sur la sortie d'erreur fait échouer la lecture de l'arbre même
/// avec un git qui prendrait ce code pour un conflit. `None` : nom que `-c` ne sait pas porter.
pub(crate) fn disabled_drivers(path: &Path) -> Option<Vec<String>> {
    let names = run(Some(path), &["config", "--name-only", "-z", "--get-regexp", r"^merge\..*\.driver$"]).unwrap_or_default();
    let names = names.split('\0').filter(|n| !n.is_empty());
    names.map(|n| (!n.contains('=')).then(|| format!("{n}=echo merge driver >&2; exit 129"))).collect()
}

/// Fusion à blanc de deux commits (ou arbres) : `Ok(arbre)` sans conflit, sinon
/// `Err(fichiers en conflit)`. C'est le code de retour qui dit s'il y a conflit : la liste des
/// fichiers peut être vide (dossier renommé vers deux endroits).
/// `None` quand git ne sait pas la faire (trop ancien, historiques sans rapport…), ou quand un
/// fichier passe par un des outils de merge `drivers` (cf. [`disabled_drivers`]).
fn try_merge(path: &Path, drivers: &[String], base: Option<&str>, ours: &str, theirs: &str) -> Option<Result<String, Vec<String>>> {
    let (tree, conflicts) = merge_trees(path, drivers, base, ours, theirs)?;
    Some(match conflicts {
        None => Ok(tree),
        Some(files) => Err(files),
    })
}

/// Comme [`try_merge`], avec l'arbre même en conflit (ses fichiers portent alors les marqueurs).
pub(crate) fn merge_trees(path: &Path, drivers: &[String], base: Option<&str>, ours: &str, theirs: &str) -> Option<(String, Option<Vec<String>>)> {
    let base = base.map(|b| format!("--merge-base={b}"));
    let mut args: Vec<&str> = drivers.iter().flat_map(|d| ["-c", d.as_str()]).collect();
    args.extend(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z"]);
    args.extend(base.as_deref());
    args.extend([ours, theirs]);
    // Code 1 (conflits) : `run` rend la sortie, comme pour [`stash_conflicts`].
    let result = run(Some(path), &args);
    let clean = result.is_ok();
    let (Ok(out) | Err(out)) = result;
    let mut parts = out.split('\0');
    let tree = parts.next().filter(|t| check_sha(t).is_ok())?.to_string();
    if clean {
        return Some((tree, None));
    }
    let mut files: Vec<String> = parts.filter(|f| !f.is_empty()).map(str::to_string).collect();
    files.dedup();
    Some((tree, Some(files)))
}

/// Prévoit le merge de `theirs` dans `ours`, ou (`rebase`) le rebase de `ours` sur `theirs` :
/// noms complets de branches. Compare les commits seulement, pas les modifications en cours. Un
/// rebase est simulé commit par commit, jusqu'au premier conflit : la suite dépend de sa
/// résolution. Une plage avec des merges ou trop longue, un fichier confié à un outil de merge
/// configuré : pas vérifié (`unknown`).
pub fn forecast(path: &Path, rebase: bool, ours: &str, theirs: &str) -> Result<Forecast, String> {
    check_dir(path)?;
    check_branch_ref(path, ours)?;
    check_branch_ref(path, theirs)?;
    let within = |a: &str, b: &str| run(Some(path), &["merge-base", "--is-ancestor", a, b]).is_ok();
    if within(theirs, ours) {
        return Ok(Forecast::of("upToDate"));
    }
    // Avance rapide : rien à fusionner ni à rejouer.
    if within(ours, theirs) {
        return Ok(Forecast::of("clean"));
    }
    let Some(drivers) = disabled_drivers(path) else { return Ok(Forecast::of("unknown")) };
    if !rebase {
        return Ok(match try_merge(path, &drivers, None, ours, theirs) {
            None => Forecast::of("unknown"),
            Some(Ok(_)) => Forecast::of("clean"),
            Some(Err(files)) => Forecast { files, ..Forecast::of("conflicts") },
        });
    }
    let range = format!("{theirs}..{ours}");
    let max = (FORECAST_MAX_COMMITS + 1).to_string();
    let listed = run(Some(path), &["rev-list", "--parents", "-n", &max, &range])?;
    // Un seul parent par commit : ni merge, ni premier commit d'un historique.
    if listed.lines().count() > FORECAST_MAX_COMMITS || listed.lines().any(|l| l.split_whitespace().count() != 2) {
        return Ok(Forecast::of("unknown"));
    }
    // Comme `git rebase` : les commits déjà présents de l'autre côté sont sautés.
    let both = format!("{theirs}...{ours}");
    let picked = run(Some(path), &["rev-list", "--reverse", "--topo-order", "--right-only", "--cherry-pick", "--parents", &both])?;
    let commits: Vec<(&str, &str)> = picked.lines().filter_map(|l| l.split_once(' ')).collect();
    let mut tip = run(Some(path), &["rev-parse", &format!("{theirs}^{{tree}}")])?;
    for (i, (sha, parent)) in commits.iter().enumerate() {
        match try_merge(path, &drivers, Some(parent), &tip, sha) {
            None => return Ok(Forecast::of("unknown")),
            Some(Ok(tree)) => tip = tree,
            Some(Err(files)) => return Ok(Forecast { state: "conflicts", files, step: i + 1, total: commits.len() }),
        }
    }
    Ok(Forecast::of("clean"))
}

/// Remet dans la copie de travail la version d'un fichier gardée par le stash `sha` (son
/// troisième parent pour un fichier non suivi), sans toucher à l'index ni au reste du stash.
pub fn stash_restore_file(path: &Path, sha: &str, file: &str, untracked: bool) -> Result<(), String> {
    check_dir(path)?;
    check_sha(sha)?;
    crate::worktree::check_relative(file)?;
    stash_ref(path, sha)?;
    let source = if untracked { format!("{sha}^3") } else { sha.to_string() };
    run(Some(path), &["--literal-pathspecs", "restore", "--source", &source, "--worktree", "--", file]).map(|_| ())
}

/// Nouvelle branche `name` sur le commit d'où part le stash, extraite, avec le stash réappliqué
/// (et retiré de la pile s'il passe sans conflit) : `git stash branch`.
pub fn stash_branch(path: &Path, sha: &str, name: &str) -> Result<(), String> {
    check_dir(path)?;
    if name.is_empty() || name.starts_with('-') {
        return Err("invalid_branch_name".into());
    }
    let r = stash_ref(path, sha)?;
    run(Some(path), &["stash", "branch", name, &r]).map(|_| ())
}

/// Renomme un stash. Git n'a pas de commande pour ça : l'entrée est retirée puis le même
/// commit remis dans la pile avec le nouveau message (`stash store`). Il passe donc en haut
/// de la pile. Garde la branche d'origine dans le sujet (`On main: …`).
pub fn stash_rename(path: &Path, sha: &str, message: &str) -> Result<(), String> {
    check_dir(path)?;
    let message = message.trim();
    if message.is_empty() || message.contains('\n') {
        return Err("stash_message_invalid".into());
    }
    let entry = list_stashes(path)?.into_iter().find(|s| s.sha == sha).ok_or_else(|| "stash_missing".to_string())?;
    let branch = entry
        .message
        .strip_prefix("WIP on ")
        .or_else(|| entry.message.strip_prefix("On "))
        .and_then(|rest| rest.split_once(": "))
        .map(|(b, _)| b.to_string());
    let subject = match branch {
        Some(b) => format!("On {b}: {message}"),
        None => message.to_string(),
    };
    // `stash store` d'un commit déjà en haut de la pile n'ajoute rien au reflog : on retire
    // d'abord l'entrée, puis on la remet (le commit reste, rien n'est perdu entre les deux).
    let old = stash_ref(path, sha)?;
    run(Some(path), &["stash", "drop", "-q", &old])?;
    if let Err(e) = run(Some(path), &["stash", "store", "-q", "-m", &subject, sha]) {
        let _ = run(Some(path), &["stash", "store", "-q", "-m", &entry.message, sha]);
        return Err(e);
    }
    Ok(())
}

/// Supprime un stash de la pile.
pub fn stash_drop(path: &Path, sha: &str) -> Result<(), String> {
    check_dir(path)?;
    let r = stash_ref(path, sha)?;
    run(Some(path), &["stash", "drop", "-q", &r]).map(|_| ())
}

/// Nombre d'entrées dans la pile de stash.
pub fn stash_count(path: &Path) -> u32 {
    stash_info(path).0
}

/// Réapplique et retire le dernier stash. En cas de conflit, il est gardé (`stash_kept`).
pub fn stash_pop(path: &Path) -> Result<OpResult, String> {
    check_dir(path)?;
    if stash_count(path) == 0 {
        return Err("no_stash".into());
    }
    if has_conflicts(path) {
        return Err("unresolved_conflicts".into());
    }
    let before = is_dirty(path)?;
    if pop_stash(path) {
        return Ok(OpResult::default());
    }
    // Rien n'a bougé (fichiers locaux qui seraient écrasés) : une vraie erreur.
    if !has_conflicts(path) && is_dirty(path)? == before {
        return Err("stash_would_overwrite".into());
    }
    Ok(OpResult { stash_kept: true, ..Default::default() })
}

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

/// Déplace la branche courante (ou HEAD détachée) sur `sha` : `soft` garde l'index et la copie
/// de travail, `mixed` garde la copie de travail, `hard` les remet à l'état du commit.
pub fn reset_to(path: &Path, sha: &str, mode: &str) -> Result<(), String> {
    check_dir(path)?;
    check_sha(sha)?;
    let flag = match mode {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        _ => return Err(format!("unknown reset mode: {mode}")),
    };
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    run(Some(path), &["reset", "-q", flag, sha]).map(|_| ()).map_err(|e| classify(&e))
}

// ---------------------------------------------------------------------------
// Cherry-pick
// ---------------------------------------------------------------------------

/// Applique les commits donnés (du plus ancien au plus récent) sur la branche courante, avec
/// l'auto-stash. Un commit déjà présent sur la branche (vide une fois appliqué) est sauté ;
/// sur un conflit, le cherry-pick reste en cours (Continuer / Annuler). Les merges sont
/// refusés (il faudrait choisir le parent de référence).
pub fn cherry_pick(path: &Path, shas: &[String], auto_stash: bool) -> Result<OpResult, String> {
    apply_commits(path, "cherry-pick", shas, auto_stash)
}

/// Annule les commits donnés (du plus récent au plus ancien) par de nouveaux commits, avec
/// l'auto-stash ; mêmes règles que `cherry_pick` (déjà annulé : sauté ; conflit : en cours ;
/// merges refusés).
pub fn revert(path: &Path, shas: &[String], auto_stash: bool) -> Result<OpResult, String> {
    apply_commits(path, "revert", shas, auto_stash)
}

// ---------------------------------------------------------------------------
// Squash
// ---------------------------------------------------------------------------

/// Réunit en un seul commit une suite contiguë de commits de la branche courante (`shas` :
/// du plus récent au plus ancien, chacun premier parent du précédent, sans merge). Le nouveau
/// commit garde l'auteur et la date du plus ancien, l'arbre du plus récent, et `message` ; les
/// commits qui suivaient sont rejoués dessus (`rebase --onto`, auto-stash). Refusé si un merge
/// suit la plage, et, sans `allow_pushed`, si un de ces commits est déjà sur une branche
/// distante (`squash_pushed` : il faudrait forcer le push).
pub fn squash(path: &Path, shas: &[String], message: &str, allow_pushed: bool, auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    if shas.len() < 2 {
        return Err("no_commits".into());
    }
    for s in shas {
        check_sha(s)?;
    }
    let message = message.trim();
    if message.is_empty() {
        return Err("empty_message".into());
    }
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    let parents = |s: &str| -> Result<Vec<String>, String> {
        let line = run(Some(path), &["rev-list", "--parents", "-n", "1", s])?;
        Ok(line.split_whitespace().skip(1).map(str::to_string).collect())
    };
    for (i, s) in shas.iter().enumerate() {
        let p = parents(s)?;
        if p.len() > 1 {
            return Err("squash_merge".into());
        }
        if let Some(next) = shas.get(i + 1) {
            if p.first() != Some(next) {
                return Err("squash_not_contiguous".into());
            }
        }
    }
    let tip = &shas[0];
    let oldest = &shas[shas.len() - 1];
    let base = parents(oldest)?.into_iter().next().ok_or("squash_root")?;
    let head = run(Some(path), &["rev-parse", "HEAD"])?;
    if run(Some(path), &["merge-base", "--is-ancestor", tip, &head]).is_err() {
        return Err("squash_not_on_branch".into());
    }
    if !run(Some(path), &["rev-list", "--merges", &format!("{tip}..{head}")])?.is_empty() {
        return Err("squash_merges_after".into());
    }
    if !allow_pushed && !run(Some(path), &["branch", "-r", "--contains", oldest])?.is_empty() {
        return Err("squash_pushed".into());
    }
    // Auteur et date du plus ancien, comme `rebase -i` avec `squash`.
    let who = run(Some(path), &["log", "-1", "--format=%an%x1f%ae%x1f%ad", "--date=raw", oldest])?;
    let mut who = who.splitn(3, '\x1f');
    let (name, email, date) = (who.next().unwrap_or(""), who.next().unwrap_or(""), who.next().unwrap_or(""));
    let tree = format!("{tip}^{{tree}}");
    let new = commit_tree(
        path,
        signs_commits(path),
        &[&tree, "-p", &base],
        message,
        &[("GIT_AUTHOR_NAME", name), ("GIT_AUTHOR_EMAIL", email), ("GIT_AUTHOR_DATE", date)],
    )?;
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());
    if *tip == head {
        // Même arbre : l'index et la copie de travail ne bougent pas.
        let reason = format!("squash: {} commits", shas.len());
        return run_env(Some(path), &["reset", "-q", "--soft", &new], &[("GIT_REFLOG_ACTION", &reason)])
            .map(|_| OpResult::default())
            .map_err(|e| classify(&e));
    }
    with_autostash(path, auto_stash, &label, || match run_signing(path, &["rebase", "-q", "--onto", &new, tip], &[("GIT_EDITOR", "true")]) {
        Ok(_) => Ok(OpResult::default()),
        Err(_) if operation(path) == Some("rebase") && has_conflicts(path) => Ok(OpResult { conflicts: true, ..Default::default() }),
        Err(e) => Err(classify(&e)),
    })
}

/// Contrôles avant de recréer le commit `sha` et ceux qui le suivent sur la branche courante ;
/// renvoie les SHA complets du commit et de HEAD.
fn check_rewrite(path: &Path, sha: &str, allow_pushed: bool) -> Result<(String, String), String> {
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    let sha = run(Some(path), &["rev-parse", "--verify", &format!("{sha}^{{commit}}")])?;
    let head = run(Some(path), &["rev-parse", "HEAD"])?;
    if run(Some(path), &["merge-base", "--is-ancestor", &sha, &head]).is_err() {
        return Err("reword_not_on_branch".into());
    }
    // Clone léger : le plus ancien commit connu a des parents que git ne montre pas, le recréer
    // couperait l'historique.
    let shallow = run(Some(path), &["rev-parse", "--git-path", "shallow"])?;
    if std::fs::read_to_string(path.join(shallow)).unwrap_or_default().lines().any(|l| l.trim() == sha) {
        return Err("reword_shallow".into());
    }
    if !allow_pushed && !run(Some(path), &["branch", "-r", "--contains", &sha])?.is_empty() {
        return Err("reword_pushed".into());
    }
    Ok((sha, head))
}

/// Arbre, parents, auteur et message (`body` : son format) des commits à recréer, séparés par
/// %x1f ; un commit par enregistrement (NUL). Un texte qui n'est pas de l'UTF-8 (vieux commit en
/// Latin-1 sans le dire) serait abîmé en le recréant : refusé.
fn read_commits(path: &Path, body: &str, args: &[&str]) -> Result<String, String> {
    let format = format!("--format=%H%x1f%T%x1f%P%x1f%an%x1f%ae%x1f%ad%x1f{body}");
    let base = ["log", "-z", "--no-show-signature", "--encoding=UTF-8", "--date=raw", &format];
    let out = crate::git::run_bytes(Some(path), &[&base, args].concat())?;
    String::from_utf8(out).map_err(|_| "reword_encoding".to_string())
}

/// Commits lus par [`read_commits`] : SHA, parents, auteur, e-mail, date (`@…`), message.
fn parse_commits(log: &str) -> Result<Vec<(&str, &str, &str, &str, String, &str)>, String> {
    let entries = log.split('\0').filter(|e| !e.trim().is_empty());
    entries
        .map(|entry| {
            let fields: Vec<&str> = entry.splitn(7, '\x1f').collect();
            let [sha, _, parents, name, email, date, body] = fields[..] else {
                return Err("git_unexpected_output".to_string());
            };
            Ok((sha.trim(), parents, name, email, format!("@{date}"), body))
        })
        .collect()
}

/// Change le message d'un commit de la branche courante ; renvoie son nouveau SHA. Ni l'index
/// ni la copie de travail ne bougent : le commit et ceux qui en descendent sont recréés avec le
/// même arbre, le même auteur et la même forme (merges compris), puis HEAD avance d'un coup —
/// pas de rebase, donc ni conflit ni auto-stash. Les hooks ne sont pas lancés. Sans
/// `allow_pushed`, refusé si le commit est déjà sur une branche distante (`reword_pushed`).
pub fn reword(path: &Path, sha: &str, message: &str, allow_pushed: bool) -> Result<String, String> {
    check_dir(path)?;
    check_sha(sha)?;
    let message = message.trim();
    if message.is_empty() {
        return Err("empty_message".into());
    }
    let (sha, head) = check_rewrite(path, sha, allow_pushed)?;
    // Le message remplacé n'est pas lu.
    let mut log = read_commits(path, "", &["-1", &sha])?;
    if sha != head {
        log.push('\0');
        log.push_str(&read_commits(path, "%B", &["--reverse", "--topo-order", "--ancestry-path", &format!("{sha}..{head}")])?);
    }
    let sign = signs_commits(path);
    let mut renamed = std::collections::HashMap::<String, String>::new();
    for entry in log.split('\0').filter(|e| !e.trim().is_empty()) {
        let fields: Vec<&str> = entry.splitn(7, '\x1f').collect();
        let [old, tree, parents, name, email, date, body] = fields[..] else {
            return Err("git_unexpected_output".into());
        };
        let old = old.trim();
        let mut args = vec![tree];
        for p in parents.split_whitespace() {
            args.extend(["-p", renamed.get(p).map_or(p, String::as_str)]);
        }
        let text = if old == sha { message } else { body };
        let date = format!("@{date}");
        let new = commit_tree(path, sign, &args, text, &[("GIT_AUTHOR_NAME", name), ("GIT_AUTHOR_EMAIL", email), ("GIT_AUTHOR_DATE", &date)])?;
        renamed.insert(old.to_string(), new);
    }
    let tip = renamed.get(&head).ok_or("git_unexpected_output")?;
    let subject = message.lines().next().unwrap_or("");
    run(Some(path), &["update-ref", "-m", &format!("reword: {subject}"), "HEAD", tip, &head]).map_err(|e| classify(&e))?;
    renamed.remove(&sha).ok_or_else(|| "git_unexpected_output".into())
}

/// Issue de [`fixup`] : `sha`, le commit recréé, ou `conflict`, et rien n'a changé.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Fixup {
    pub sha: Option<String>,
    pub conflict: Option<FixupConflict>,
}

/// Commit qui ne s'applique plus avec l'ajout, et ses fichiers en conflit.
#[derive(Serialize, Debug, PartialEq)]
pub struct FixupConflict {
    pub sha: String,
    pub subject: String,
    pub files: Vec<String>,
}

/// Ajoute ce qui est indexé au commit `sha` de la branche courante, sans changer son message. Le
/// commit et ceux qui le suivent sont recréés par des fusions à blanc (cf. [`try_merge`]), puis
/// HEAD avance d'un coup : l'index et la copie de travail ne bougent pas, il n'y a plus rien
/// d'indexé par rapport au nouveau HEAD. Un conflit, sur ce commit ou un suivant : rien n'est
/// changé. Les hooks ne sont pas lancés. Refusé avec un merge dans la plage (`fixup_merges`), et
/// sans `allow_pushed` si le commit est déjà sur une branche distante (`fixup_pushed`).
pub fn fixup(path: &Path, sha: &str, allow_pushed: bool) -> Result<Fixup, String> {
    let fixup_code = |e: String| if e.starts_with("reword_") { e.replacen("reword_", "fixup_", 1) } else { e };
    check_dir(path)?;
    check_sha(sha)?;
    let (sha, head) = check_rewrite(path, sha, allow_pushed).map_err(fixup_code)?;
    // Stash réappliqué en conflit, sans opération en cours : l'index n'a pas d'arbre.
    if has_conflicts(path) {
        return Err("fixup_unmerged".into());
    }
    let index = run(Some(path), &["write-tree"])?;
    if index == run(Some(path), &["rev-parse", &format!("{head}^{{tree}}")])? {
        return Err("nothing_staged".into());
    }
    let mut log = read_commits(path, "%B", &["-1", &sha]).map_err(fixup_code)?;
    if sha != head {
        log.push('\0');
        log.push_str(&read_commits(path, "%B", &["--reverse", "--topo-order", &format!("{sha}..{head}")]).map_err(fixup_code)?);
    }
    let commits = parse_commits(&log)?;
    // Un seul parent chacun (le premier commit du dépôt n'en a pas) : la plage est une ligne.
    if commits.iter().any(|c| c.1.split_whitespace().count() > 1) {
        return Err("fixup_merges".into());
    }

    // D'abord les arbres, avec des commits provisoires non signés (`merge-tree` ne prend des
    // arbres que depuis git 2.45) : un conflit au milieu n'aura rien signé pour rien.
    let drivers = disabled_drivers(path).ok_or("fixup_unavailable")?;
    let wrap = |tree: &str| commit_tree(path, false, &[tree], SCRATCH, &[]);
    let mut trees = Vec::with_capacity(commits.len());
    let (mut base, mut theirs) = (head.clone(), wrap(&index)?);
    let mut ours = sha.clone();
    for (i, commit) in commits.iter().enumerate() {
        if i > 0 {
            (base, theirs) = (commits[i - 1].0.to_string(), commit.0.to_string());
        }
        match try_merge(path, &drivers, Some(&base), &ours, &theirs) {
            None => return Err("fixup_unavailable".into()),
            Some(Ok(tree)) => {
                ours = wrap(&tree)?;
                trees.push(tree);
            }
            Some(Err(files)) => {
                let subject = commit.5.lines().next().unwrap_or("").to_string();
                return Ok(Fixup { sha: None, conflict: Some(FixupConflict { sha: commit.0.to_string(), subject, files }) });
            }
        }
    }
    // Le haut de la branche doit être exactement ce qui est indexé, sinon des différences
    // apparaîtraient dans la copie de travail.
    if trees.last() != Some(&index) {
        return Err("fixup_differs".into());
    }

    let sign = signs_commits(path);
    let mut parent = commits[0].1.trim().to_string();
    let mut fixed = None;
    for ((_, _, name, email, date, body), tree) in commits.iter().zip(&trees) {
        let mut args = vec![tree.as_str()];
        if !parent.is_empty() {
            args.extend(["-p", parent.as_str()]);
        }
        parent = commit_tree(path, sign, &args, body, &[("GIT_AUTHOR_NAME", name), ("GIT_AUTHOR_EMAIL", email), ("GIT_AUTHOR_DATE", date)])?;
        fixed.get_or_insert_with(|| parent.clone());
    }
    let subject = commits[0].5.lines().next().unwrap_or("");
    run(Some(path), &["update-ref", "-m", &format!("fixup: {subject}"), "HEAD", &parent, &head]).map_err(|e| classify(&e))?;
    Ok(Fixup { sha: fixed, conflict: None })
}

/// Commit à qui proposer l'ajout de l'indexé : les lignes modifiées viennent de lui.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct FixupTarget {
    pub sha: String,
    pub subject: String,
    /// Lignes modifiées, ou voisines d'un ajout, qui viennent de ce commit.
    pub lines: usize,
    /// Fichiers de ces lignes.
    pub files: Vec<String>,
    pub pushed: bool,
}

/// Fichiers indexés lus au plus, et commits rendus au plus.
const TARGET_FILES: usize = 50;
const TARGETS: usize = 5;

/// Lignes de l'ancienne version que touche un diff `-U0` : celles qu'il change, ou les deux qui
/// entourent un simple ajout.
fn touched_lines(diff: &str) -> Vec<usize> {
    let mut out = vec![];
    for line in diff.lines() {
        // « @@ -début[,nombre] +… » ; dans un diff, le contenu ne commence jamais par « @ ».
        let Some(old) = line.strip_prefix("@@ -").and_then(|l| l.split(' ').next()) else { continue };
        let (start, count) = old.split_once(',').unwrap_or((old, "1"));
        let (Ok(start), Ok(count)) = (start.parse::<usize>(), count.parse::<usize>()) else { continue };
        out.extend(if count == 0 { start..start + 2 } else { start..start + count });
    }
    out.retain(|n| *n > 0);
    out.sort_unstable();
    out.dedup();
    out
}

/// Commits de la branche d'où viennent les lignes que l'indexé modifie (`git blame`), celui qui en a
/// le plus d'abord, le plus récent à égalité. Seulement ceux que [`fixup`] peut recréer : après le
/// dernier merge, et sur aucune autre branche distante que la sienne. Vide : rien à proposer.
pub fn fixup_targets(path: &Path) -> Result<Vec<FixupTarget>, String> {
    check_dir(path)?;
    let head = run(Some(path), &["rev-parse", "HEAD"])?;
    // Branche distante où part la courante : ses commits restent proposés (dits poussés), sauf si
    // c'est une branche principale, que tout le monde partage.
    let own = current_branch(path).and_then(|b| push_target(path, &b, None).ok()).and_then(|target| {
        let name = target.branch.strip_prefix("refs/heads/")?;
        (!trunks(path).iter().any(|t| t == name)).then(|| format!("--exclude=refs/remotes/{}/{name}", target.remote))
    });
    let mut args = vec!["log", "--no-show-signature", "--topo-order", "--max-count=500", "--format=%H%x1f%P%x1f%s", &head, "--not"];
    args.extend(own.as_deref());
    args.push("--glob=refs/remotes/*");
    let log = run(Some(path), &args)?;
    // Clone léger : son plus ancien commit semble avoir écrit tous les fichiers, et `fixup` le refuse.
    let shallow = run(Some(path), &["rev-parse", "--git-path", "shallow"])?;
    let shallow = std::fs::read_to_string(path.join(shallow)).unwrap_or_default();
    // Du plus récent au plus ancien, jusqu'au premier merge.
    let mut commits: Vec<(&str, &str)> = vec![];
    let mut base = None;
    for line in log.lines() {
        let fields: Vec<&str> = line.splitn(3, '\x1f').collect();
        let [sha, parents, subject] = fields[..] else { continue };
        if parents.contains(' ') || shallow.lines().any(|l| l.trim() == sha) {
            break;
        }
        base = Some(parents);
        commits.push((sha, subject));
    }
    let Some(base) = base else { return Ok(vec![]) };

    // Lignes touchées de l'ancienne version, dans l'indexé limité à ces chemins.
    let touched_in = |paths: &[&str]| -> Result<Vec<usize>, String> {
        let args = ["--literal-pathspecs", "diff", "--cached", "-U0", "--inter-hunk-context=0", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "--"];
        crate::git::run_bytes(Some(path), &[&args, paths].concat()).map(|diff| touched_lines(&String::from_utf8_lossy(&diff)))
    };
    let names = run_raw(Some(path), &["diff", "--cached", "--name-status", "-M", "--diff-filter=MDR", "-z"])?;
    let mut names = names.split('\0');
    // Ancien nom, puis le nouveau d'un fichier renommé.
    let files = std::iter::from_fn(|| {
        let status = names.next().filter(|s| !s.is_empty())?;
        let old = names.next()?;
        Some(if status.starts_with('R') { vec![old, names.next()?] } else { vec![old] })
    });
    let mut found: std::collections::HashMap<String, (usize, Vec<String>)> = Default::default();
    for paths in files.take(TARGET_FILES) {
        let file = paths[0];
        let mut touched = touched_in(&paths)?;
        // Seulement renommé : tout l'ancien fichier compte, comme s'il était supprimé.
        if touched.is_empty() && paths.len() > 1 {
            touched = touched_in(&paths[..1])?;
        }
        if touched.is_empty() {
            continue;
        }
        let not = format!("^{base}");
        // Les vraies lignes du fichier et leur vrai auteur, malgré `textconv` et `blame.ignoreRevsFile`.
        let mut args = vec!["--literal-pathspecs", "blame", "--porcelain", "--no-textconv", "--ignore-revs-file=", &head];
        if !base.is_empty() {
            args.push(&not);
        }
        args.extend(["--", file]);
        // Un fichier illisible (sous-module…) n'empêche pas de proposer d'après les autres.
        let Ok(blame) = crate::git::run_bytes(Some(path), &args) else { continue };
        for line in String::from_utf8_lossy(&blame).lines().filter(|l| !l.starts_with('\t')) {
            // En-tête d'une ligne : « sha ancien-numéro numéro [taille du groupe] ».
            let mut words = line.split(' ');
            let (Some(sha), Some(_), Some(n)) = (words.next(), words.next(), words.next()) else { continue };
            if sha.len() < 40 || !commits.iter().any(|c| c.0 == sha) || !n.parse().is_ok_and(|n: usize| touched.binary_search(&n).is_ok()) {
                continue;
            }
            let entry = found.entry(sha.to_string()).or_default();
            entry.0 += 1;
            if entry.1.last().map(String::as_str) != Some(file) {
                entry.1.push(file.to_string());
            }
        }
    }
    let remote = run(Some(path), &["rev-list", &head, "--not", "--remotes"])?;
    let local: std::collections::HashSet<&str> = remote.lines().collect();
    // `commits` va du plus récent au plus ancien : le tri, stable, garde cet ordre à égalité.
    let mut targets: Vec<FixupTarget> = commits
        .iter()
        .filter_map(|(sha, subject)| {
            let (lines, files) = found.remove(*sha)?;
            Some(FixupTarget { sha: sha.to_string(), subject: subject.to_string(), lines, files, pushed: !local.contains(sha) })
        })
        .collect();
    targets.sort_by_key(|t| std::cmp::Reverse(t.lines));
    targets.truncate(TARGETS);
    Ok(targets)
}

/// Fichier posé dans le dossier du rebase de [`fixup_rebase`] (git l'efface avec lui) : les champs
/// de [`FixupStart`], séparés par des espaces.
const FIXUP_START: &str = "gitgr-fixup";

struct FixupStart {
    /// Commit provisoire de l'ajout.
    added: String,
    /// HEAD d'avant.
    head: String,
    /// Auto-stash qui attend la fin du rebase.
    stash: Option<String>,
}

fn fixup_start(path: &Path) -> Option<FixupStart> {
    let text = std::fs::read_to_string(git_dir(path).ok()?.join("rebase-merge").join(FIXUP_START)).ok()?;
    let mut fields = text.split_whitespace().map(str::to_string);
    Some(FixupStart { added: fields.next()?, head: fields.next()?, stash: fields.next() })
}

/// Fichier ignoré par git qu'un retour à `sha` écraserait sans prévenir : suivi par un commit de
/// `sha..tip`, retiré depuis (`git rm --cached`), et toujours sur le disque. L'auto-stash ne
/// prend pas les fichiers ignorés.
fn ignored_in_the_way(path: &Path, sha: &str, tip: &str) -> Result<Option<String>, String> {
    let range = format!("{sha}..{tip}");
    let removed = run_raw(Some(path), &["log", "--no-show-signature", "--format=", "--name-only", "--no-renames", "--diff-filter=D", "-z", &range])?;
    for file in removed.split('\0').map(|f| f.trim_start_matches('\n')).filter(|f| !f.is_empty()) {
        // Un fichier peut aussi avoir pris la place d'un de ses dossiers.
        let on_disk = |p: &&Path| path.join(p).symlink_metadata().is_ok_and(|m| *p == Path::new(file) || !m.is_dir());
        let Some(found) = Path::new(file).ancestors().filter(|p| !p.as_os_str().is_empty()).find(on_disk) else { continue };
        let found = found.to_string_lossy();
        let ignored = run_raw(Some(path), &["--literal-pathspecs", "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", &found])?;
        if let Some(first) = ignored.split('\0').find(|f| !f.is_empty()) {
            return Ok(Some(first.to_string()));
        }
    }
    Ok(None)
}

/// Fichier modifié que git tient pour inchangé (`update-index --assume-unchanged`) : `status` et
/// le stash ne le voient pas, mais annuler un rebase (`reset --hard`) le remettrait à sa version
/// commitée. `--skip-worktree`, lui, protège ses fichiers.
fn assumed_unchanged_edit(path: &Path) -> Result<Option<String>, String> {
    // « h mode sha étape<tab>fichier » ; `h` minuscule : tenu pour inchangé.
    let list = run_raw(Some(path), &["ls-files", "-v", "--stage", "-z"])?;
    let assumed: Vec<(&str, &str)> = list
        .split('\0')
        .filter_map(|l| l.strip_prefix("h ")?.split_once('\t'))
        .filter(|(info, file)| !info.starts_with("160000") && path.join(file).is_file())
        .filter_map(|(info, file)| Some((info.split(' ').nth(1)?, file)))
        .collect();
    if assumed.is_empty() {
        return Ok(None);
    }
    let names: String = assumed.iter().map(|(_, file)| format!("{file}\n")).collect();
    let now = run_input(Some(path), &["hash-object", "--stdin-paths"], &names)?;
    Ok(assumed.iter().zip(now.lines()).find(|((sha, _), now)| sha != now).map(|((_, file), _)| file.to_string()))
}

/// Remet HEAD sous le commit provisoire de l'ajout, sans toucher à l'index ni aux fichiers :
/// l'ajout redevient indexé. Refusé par git si HEAD n'est plus ce commit.
fn unwrap_fixup(path: &Path, added: &str, head: &str) -> Result<(), String> {
    run(Some(path), &["update-ref", "-m", "fixup: abort", "HEAD", head, added]).map(|_| ()).map_err(|e| classify(&e))
}

/// Comme [`fixup`], quand il entre en conflit : un rebase qui s'arrête dessus, à résoudre puis à
/// continuer depuis l'interface. L'ajout devient d'abord un commit provisoire « fixup! … » au bout
/// de la branche : s'il arrive quoi que ce soit, il n'est pas perdu. [`abort_operation`] le remet
/// dans l'index. Refusé si un fichier que git ne surveille pas serait écrasé : ignoré
/// (`fixup_ignored:fichier`) ou tenu pour inchangé (`fixup_assumed:fichier`).
pub fn fixup_rebase(path: &Path, sha: &str, allow_pushed: bool, auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    check_sha(sha)?;
    let (sha, head) = check_rewrite(path, sha, allow_pushed).map_err(|e| if e.starts_with("reword_") { e.replacen("reword_", "fixup_", 1) } else { e })?;
    if has_conflicts(path) {
        return Err("fixup_unmerged".into());
    }
    let index = run(Some(path), &["write-tree"])?;
    if index == run(Some(path), &["rev-parse", &format!("{head}^{{tree}}")])? {
        return Err("nothing_staged".into());
    }
    let parents = run(Some(path), &["log", "-1", "--no-show-signature", "--format=%P", &sha])?;
    if parents.contains(' ') || !run(Some(path), &["rev-list", "--merges", "-n", "1", &format!("{sha}..{head}")])?.is_empty() {
        return Err("fixup_merges".into());
    }
    let after = run(Some(path), &["rev-list", "--reverse", &format!("{sha}..{head}")])?;
    let subject = run(Some(path), &["log", "-1", "--no-show-signature", "--format=%s", &sha])?;
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());

    let added = commit_tree(path, false, &[&index, "-p", &head], &format!("fixup! {subject}"), &[])?;
    if let Some(file) = ignored_in_the_way(path, &sha, &added)? {
        return Err(format!("fixup_ignored:{file}"));
    }
    if let Some(file) = assumed_unchanged_edit(path)? {
        return Err(format!("fixup_assumed:{file}"));
    }
    let picks: String = after.lines().map(|c| format!("pick {c}\n")).collect();
    let dir = git_dir(path)?.join("gitgr-rebase");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let list = dir.join("todo");
    // Message remis tel quel : après un conflit, git en retirerait les lignes en « # ». L'ajout est
    // un `pick`, fondu ensuite dans la cible : avec `fixup`, git reprendrait le message de la cible,
    // et resterait bloqué s'il n'en gardait rien (« #42 … »).
    let message = dir.join("msg");
    let text = crate::git::run_bytes(Some(path), &["log", "-1", "--no-show-signature", "--encoding=UTF-8", "--format=%B", &sha])?;
    std::fs::write(&message, text).map_err(|e| e.to_string())?;
    // En cas d'échec (signature…), HEAD revient sur l'ajout : « Continuer » refait cette étape.
    let amend = format!(
        "exec h=$(git rev-parse HEAD) && git reset -q --soft {sha} && git -c i18n.commitEncoding=UTF-8 commit --amend -q --allow-empty --allow-empty-message --no-verify --cleanup=whitespace -F {} || {{ git reset -q --soft $h; exit 1; }}",
        crate::rebase::sh_path(&message)
    );
    std::fs::write(&list, format!("pick {added}\n{amend}\n{picks}")).map_err(|e| e.to_string())?;
    // Posé avec la liste, avant que git ne touche à rien : le rebase peut toujours être défait.
    let start = dir.join("start");
    std::fs::write(&start, format!("{added} {head}\n")).map_err(|e| e.to_string())?;
    let mark = git_dir(path)?.join("rebase-merge").join(FIXUP_START);
    let editor = format!("cp {} {} && cp {}", crate::rebase::sh_path(&start), crate::rebase::sh_path(&mark), crate::rebase::sh_path(&list));

    run(Some(path), &["update-ref", "-m", &format!("fixup: {subject}"), "HEAD", &added, &head]).map_err(|e| classify(&e))?;
    let result = with_autostash(path, auto_stash, &label, || {
        // Un commit dont l'ajout reprend tous les changements disparaît, comme dans un rebase simple.
        // Une résolution reprise par `rerere` reste à relire : indexée d'office
        // (`rerere.autoUpdate`), l'arrêt passerait pour un échec sans conflit.
        let args = ["rebase", "-i", "--no-autosquash", "--empty=drop", "--reschedule-failed-exec", "--no-rerere-autoupdate", &sha];
        match run_signing(path, &args, &[("GIT_SEQUENCE_EDITOR", &editor), ("GIT_EDITOR", "true")]) {
            Ok(_) => Ok(OpResult::default()),
            Err(_) if operation(path) == Some("rebase") && has_conflicts(path) => Ok(OpResult { conflicts: true, ..Default::default() }),
            Err(e) => {
                if operation(path) == Some("rebase") {
                    let _ = run(Some(path), &["rebase", "--abort"]);
                }
                Err(classify(&e))
            }
        }
    });
    if result.is_err() && operation(path).is_none() {
        unwrap_fixup(path, &added, &head)?;
    }
    // Mises de côté jusqu'à la fin du rebase : notées, pour les rendre s'il est annulé.
    if let (Ok(OpResult { conflicts: true, stash_kept: true, .. }), Some(stash)) = (&result, top_stash(path)) {
        let _ = std::fs::write(&mark, format!("{added} {head} {stash}\n"));
    }
    result
}

/// Branche d'une pile (`main` ← A ← B ← C), déduite du graphe.
#[derive(Serialize, Debug, PartialEq)]
pub struct StackBranch {
    pub name: String,
    /// Extraite (ou en cours de rebase) dans un autre worktree : jamais déplacée, sa copie de
    /// travail ne suivrait pas.
    pub elsewhere: bool,
}

/// Refs qu'un rebase en cours, dans n'importe quel worktree, déplacera à la fin : `worktree list`
/// y donne une HEAD détachée, sans nommer la branche.
fn rebasing_refs(path: &Path) -> Vec<String> {
    let Ok(common) = run(Some(path), &["rev-parse", "--git-common-dir"]) else { return Vec::new() };
    let common = path.join(common);
    let mut dirs = vec![common.clone()];
    dirs.extend(std::fs::read_dir(common.join("worktrees")).into_iter().flatten().flatten().map(|e| e.path()));
    let files = dirs.iter().flat_map(|d| ["rebase-merge/head-name", "rebase-merge/update-refs", "rebase-apply/head-name"].map(|f| d.join(f)));
    let texts: Vec<String> = files.filter_map(|f| std::fs::read_to_string(f).ok()).collect();
    texts.iter().flat_map(|t| t.lines()).filter(|l| l.starts_with("refs/heads/")).map(str::to_string).collect()
}

/// Branches locales (`args` : filtres de `for-each-ref`), avec leur commit, sans les refs
/// symboliques (cf. [`other_branches`]).
fn local_branches(path: &Path, args: &[&str]) -> Result<Vec<(String, String)>, String> {
    let base = ["for-each-ref", "--format=%(objectname) %(refname) %(symref)"];
    let out = run(Some(path), &[&base, args, &["refs/heads/"]].concat())?;
    let all = out.lines().filter_map(|l| {
        let mut fields = l.split_whitespace();
        let (sha, full, None) = (fields.next()?, fields.next()?, fields.next()) else { return None };
        Some((full.strip_prefix("refs/heads/")?.to_string(), sha.to_string()))
    });
    Ok(all.collect())
}

/// Branches locales autres que la courante (`args` : filtres de `for-each-ref`), avec leur commit.
/// Sans les refs symboliques (`master` → `main`) : elles suivent la branche qu'elles désignent, et
/// git refuse de déplacer les deux à la fois.
fn other_branches(path: &Path, args: &[&str]) -> Result<Vec<(StackBranch, String)>, String> {
    let current = current_branch(path);
    let used = run(Some(path), &["worktree", "list", "--porcelain"]).unwrap_or_default();
    let rebasing = rebasing_refs(path);
    let all = local_branches(path, args)?.into_iter().filter(|(name, _)| current.as_ref() != Some(name)).map(|(name, sha)| {
        let full = format!("refs/heads/{name}");
        let elsewhere = used.lines().any(|l| l.strip_prefix("branch ") == Some(&full)) || rebasing.contains(&full);
        (StackBranch { name, elsewhere }, sha)
    });
    Ok(all.collect())
}

/// Branches principales : `main`, `master` et la branche par défaut de chaque remote. Elles
/// servent de base aux piles et n'en font pas partie : un amend sur une branche neuve ne doit pas
/// proposer de déplacer `main`, dont elle part.
fn trunks(path: &Path) -> Vec<String> {
    let heads = remotes(path).into_iter().filter_map(|r| {
        let full = run(Some(path), &["symbolic-ref", "-q", &format!("refs/remotes/{r}/HEAD")]).ok()?;
        full.strip_prefix(&format!("refs/remotes/{r}/")).map(str::to_string)
    });
    heads.chain(["main".into(), "master".into()]).collect()
}

/// `git rebase --update-refs` existe depuis git 2.38.
fn has_update_refs() -> bool {
    let version = run(None, &["--version"]).unwrap_or_default();
    let mut parts = version.split_whitespace().nth(2).unwrap_or("").split('.').map(|n| n.parse::<u32>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0)) >= (2, 38)
}

/// Branches de la pile en dessous de la courante, qu'un rebase sur `full` laisserait sur les
/// anciens commits : celles dont le commit fait partie de ceux à rejouer.
pub fn stack_below(path: &Path, full: &str) -> Result<Vec<StackBranch>, String> {
    check_dir(path)?;
    check_branch_ref(path, full)?;
    if contains(path, full) || !has_update_refs() {
        return Ok(Vec::new());
    }
    let replayed = run(Some(path), &["rev-list", &format!("{full}..HEAD")])?;
    let replayed: std::collections::HashSet<&str> = replayed.lines().collect();
    let all = other_branches(path, &["--no-contains", full])?;
    Ok(all.into_iter().filter(|(b, sha)| replayed.contains(sha.as_str()) && format!("refs/heads/{}", b.name) != full).map(|(b, _)| b).collect())
}

/// Commits de la branche courante recréés un pour un entre `old` et `new` (message changé,
/// ajout à un commit, amend) : ancien → nouveau. Seulement `old` → `new` quand ils ne se
/// correspondent pas (rebase, squash…). Et le plus ancien de ces anciens commits.
fn rewritten(path: &Path, old: &str, new: &str) -> (std::collections::HashMap<String, String>, String) {
    let mut map = std::collections::HashMap::from([(old.to_string(), new.to_string())]);
    let mut oldest = old.to_string();
    let Ok(base) = run(Some(path), &["merge-base", old, new]) else { return (map, oldest) };
    let list = |tip: &str| -> Vec<(String, String)> {
        let out = run(Some(path), &["log", "--no-show-signature", "--topo-order", "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at", &format!("{base}..{tip}")]).unwrap_or_default();
        let mut commits = Vec::new();
        for line in out.lines() {
            let mut fields = line.splitn(3, '\x1f');
            let (sha, parents, who) = (fields.next().unwrap_or(""), fields.next().unwrap_or(""), fields.next().unwrap_or(""));
            if parents.contains(' ') {
                return Vec::new();
            }
            commits.push((sha.to_string(), who.to_string()));
        }
        commits
    };
    let (before, after) = (list(old), list(new));
    if before.len() == after.len() && before.iter().zip(&after).all(|(a, b)| a.1 == b.1) {
        oldest = before.last().map_or(oldest, |c| c.0.clone());
        map.extend(before.into_iter().zip(after).map(|(a, b)| (a.0, b.0)));
    }
    (map, oldest)
}

/// Branches restées sur les anciens commits quand la branche courante est passée de `old` à
/// `new` en réécrivant son historique : celles qui contiennent `old` ou un des commits recréés un
/// pour un (au-dessus, ou partie du milieu de la branche), et celles qui pointent dessus. Aucune
/// si `new` contient `old` (simple avance), et sans celles qui ont un merge au-dessus de ces
/// commits (elles ne se rejouent pas) ni la branche principale (cf. [`trunks`]).
pub fn stack_behind(path: &Path, old: &str, new: &str) -> Result<Vec<StackBranch>, String> {
    check_dir(path)?;
    check_sha(old)?;
    check_sha(new)?;
    if run(Some(path), &["merge-base", "--is-ancestor", old, new]).is_ok() {
        return Ok(Vec::new());
    }
    let (moved, oldest) = rewritten(path, old, new);
    let above = other_branches(path, &["--contains", &oldest])?;
    let above: std::collections::HashSet<String> = above
        .into_iter()
        .filter(|(_, sha)| run(Some(path), &["rev-list", "--merges", "-n", "1", &format!("{oldest}..{sha}")]).is_ok_and(|m| m.is_empty()))
        .map(|(b, _)| b.name)
        .collect();
    let trunks = trunks(path);
    let all = other_branches(path, &[])?.into_iter().filter(|(b, _)| !trunks.contains(&b.name));
    Ok(all.filter(|(b, sha)| moved.contains_key(sha) || above.contains(&b.name)).map(|(b, _)| b).collect())
}

/// Branche d'une pile à pousser ([`stack`]).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StackPush {
    pub name: String,
    /// Branche de la pile juste en dessous ; absente : la branche principale.
    pub below: Option<String>,
    /// Où elle part (mêmes règles que [`push_branch`]).
    pub remote: String,
    pub remote_branch: String,
    /// Commit de la branche distante au dernier fetch.
    pub remote_sha: Option<String>,
    /// Par rapport au dernier fetch : `new`, `gone` (suivie, mais disparue du serveur), `upToDate`,
    /// `ahead`, `behind`, `force` (réécrite ici : un push simple serait refusé), `diverged` (la
    /// distante a aussi des commits que la locale n'a jamais eus), ou `other` (elle suit la branche
    /// principale ou celle d'une autre : la pousser l'écraserait).
    pub state: &'static str,
}

/// La branche locale a-t-elle déjà contenu le commit `sha` (d'après son reflog) ?
fn once_had(path: &Path, name: &str, sha: &str) -> bool {
    let log = run(Some(path), &["log", "-g", "-n", "500", "--no-show-signature", "--format=%H", &format!("refs/heads/{name}"), "--"]).unwrap_or_default();
    let mut seen: Vec<&str> = log.lines().collect();
    seen.sort_unstable();
    seen.dedup();
    !seen.is_empty() && run(Some(path), &[&["rev-list", "-n", "1", sha, "--not"], seen.as_slice()].concat()).is_ok_and(|out| out.is_empty())
}

/// Pile dont fait partie `branch`, de bas en haut : les branches locales sur sa ligne de premiers
/// parents, en dessous (jusqu'à la branche principale) et au-dessus. Vide pour la branche
/// principale ou une branche qui n'a pas de commit à elle.
pub fn stack(path: &Path, branch: &str) -> Result<Vec<StackPush>, String> {
    let members = stack_line(path, branch)?;
    let trunks = trunks(path);
    let targets = members.iter().map(|(name, _)| push_target(path, name, None)).collect::<Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for (i, (name, commits)) in members.iter().enumerate() {
        let below = below_in(&members, commits);
        let target = &targets[i];
        let remote_branch = target.branch.strip_prefix("refs/heads/").unwrap_or(&target.branch).to_string();
        let ancestor = |a: &str, b: &str| run(Some(path), &["merge-base", "--is-ancestor", a, b]).is_ok();
        let remote_sha = run(Some(path), &["rev-parse", "-q", "--verify", &format!("refs/remotes/{}/{remote_branch}^{{commit}}", target.remote)]).ok();
        // `git switch -c b origin/a` : b suit la branche de a, et `git push` irait dessus.
        let shared = || targets.iter().enumerate().any(|(j, t)| j != i && t.remote == target.remote && t.branch == target.branch);
        let other = trunks.contains(&remote_branch) || (remote_branch != *name && (local_exists(path, &remote_branch) || shared()));
        let state = match &remote_sha {
            _ if other => "other",
            None if upstream_of(path, name).is_some_and(|(r, _)| r != ".") => "gone",
            None => "new",
            Some(there) if *there == commits[0] => "upToDate",
            Some(there) if ancestor(there, &commits[0]) => "ahead",
            Some(there) if ancestor(&commits[0], there) => "behind",
            Some(there) if once_had(path, name, there) => "force",
            Some(_) => "diverged",
        };
        out.push(StackPush { name: name.clone(), below: below.map(str::to_string), remote: target.remote.clone(), remote_branch, remote_sha, state });
    }
    Ok(out)
}

/// Branche de `members` ([`stack_line`]) juste en dessous de celle dont voici les commits.
fn below_in<'a>(members: &'a [(String, Vec<String>)], commits: &[String]) -> Option<&'a str> {
    commits.iter().skip(1).find_map(|c| members.iter().find(|(_, other)| other.first() == Some(c))).map(|(name, _)| name.as_str())
}

/// Branches de la pile de `branch` (cf. [`stack`]), de bas en haut, avec leurs commits absents de la
/// branche principale, du plus récent au plus ancien. Ne demande pas de remote.
fn stack_line(path: &Path, branch: &str) -> Result<Vec<(String, Vec<String>)>, String> {
    check_dir(path)?;
    if branch.starts_with('-') || !local_exists(path, branch) {
        return Err("branch_not_found".into());
    }
    let trunks = trunks(path);
    if trunks.iter().any(|t| t == branch) {
        return Ok(Vec::new());
    }
    // Commits à exclure : ceux de la branche principale, locale ou sur un remote.
    let bases = run(Some(path), &["for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/"])?;
    let remotes = remotes(path);
    let is_trunk = |full: &str| {
        trunks.iter().any(|t| full.strip_prefix("refs/heads/") == Some(t) || remotes.iter().any(|r| full.strip_prefix("refs/remotes/") == Some(&format!("{r}/{t}"))))
    };
    let bases: Vec<&str> = bases.lines().filter(|full| is_trunk(full)).collect();
    // Du plus récent au plus ancien, sans suivre les branches fusionnées dans celle-ci.
    let line = |full: &str| -> Result<Vec<String>, String> {
        let out = run(Some(path), &[&["rev-list", "--first-parent", full, "--not"], bases.as_slice()].concat())?;
        Ok(out.lines().map(str::to_string).collect())
    };
    let own = line(&format!("refs/heads/{branch}"))?;
    let Some(tip) = own.first() else { return Ok(Vec::new()) };
    let above = local_branches(path, &["--contains", tip])?;
    let mut members: Vec<(String, Vec<String>)> = Vec::new();
    for (name, sha) in local_branches(path, &[])? {
        if trunks.contains(&name) {
            continue;
        }
        let commits = if own.contains(&sha) || above.iter().any(|(n, _)| *n == name) { line(&format!("refs/heads/{name}"))? } else { continue };
        if own.contains(&sha) || commits.contains(tip) {
            members.push((name, commits));
        }
    }
    members.sort_by_key(|(_, commits)| commits.len());
    Ok(members)
}

/// Issue de [`restack`] pour une branche ; `conflict` : elle n'a pas bougé.
#[derive(Serialize, Debug, PartialEq)]
pub struct Restacked {
    pub branch: String,
    pub conflict: Option<FixupConflict>,
}

/// Rejoue sur `new` les branches `names` restées sur `old` (cf. [`stack_behind`]), sans checkout :
/// fusions à blanc puis `commit-tree`, comme [`fixup`]. Les commits communs à plusieurs branches
/// ne sont recréés qu'une fois : la pile garde sa forme. Une branche en conflit ne bouge pas, les
/// autres sont déplacées d'un coup.
pub fn restack(path: &Path, old: &str, new: &str, names: &[String]) -> Result<Vec<Restacked>, String> {
    check_dir(path)?;
    check_sha(old)?;
    check_sha(new)?;
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    // La branche courante a encore bougé depuis la question.
    if run(Some(path), &["rev-parse", "HEAD"])? != new {
        return Err("stack_stale".into());
    }
    let known = stack_behind(path, old, new)?;
    if names.iter().any(|n| !known.iter().any(|b| &b.name == n && !b.elsewhere)) {
        return Err("stack_stale".into());
    }
    let (moved, oldest) = rewritten(path, old, new);
    replay(path, moved, &oldest, names)
}

/// Rejoue sans checkout les branches `names`, qui partent de `oldest` ; `moved` : anciens commits
/// déjà recréés → leur remplaçant.
fn replay(path: &Path, mut moved: std::collections::HashMap<String, String>, oldest: &str, names: &[String]) -> Result<Vec<Restacked>, String> {
    let drivers = disabled_drivers(path).ok_or("stack_unavailable")?;
    let sign = signs_commits(path);
    let tree_of = |c: &str| run(Some(path), &["rev-parse", &format!("{c}^{{tree}}")]);
    // Ancien commit → recréé ; `trial` : les mêmes, provisoires et non signés, avec leur arbre
    // (absent : commit déjà contenu dans `new`, sauté comme le ferait un rebase).
    let mut trial = std::collections::HashMap::<String, (String, Option<String>)>::new();
    let mut results = Vec::new();
    let mut updates = String::from("start\n");
    for name in names {
        let full = format!("refs/heads/{name}");
        let tip = run(Some(path), &["rev-parse", "--verify", &full])?;
        let mut conflict = None;
        if !moved.contains_key(&tip) {
            let log = read_commits(path, "%B", &["--reverse", "--topo-order", &format!("{oldest}..{tip}")]).map_err(|e| e.replacen("reword_", "stack_", 1))?;
            let commits = parse_commits(&log)?;
            for (sha, parent, _, _, _, body) in &commits {
                if trial.contains_key(*sha) || moved.contains_key(*sha) {
                    continue;
                }
                let ours = trial.get(*parent).map(|t| &t.0).or(moved.get(*parent)).ok_or("stack_stale")?.clone();
                match try_merge(path, &drivers, Some(parent), &ours, sha) {
                    None => return Err("stack_unavailable".into()),
                    Some(Ok(tree)) if tree == tree_of(&ours)? && tree_of(sha)? != tree_of(parent)? => {
                        trial.insert(sha.to_string(), (ours, None));
                    }
                    Some(Ok(tree)) => {
                        let wrapped = commit_tree(path, false, &[&tree], SCRATCH, &[])?;
                        trial.insert(sha.to_string(), (wrapped, Some(tree)));
                    }
                    Some(Err(files)) => {
                        let subject = body.lines().next().unwrap_or("").to_string();
                        conflict = Some(FixupConflict { sha: sha.to_string(), subject, files });
                        break;
                    }
                }
            }
            if conflict.is_none() {
                for (sha, parent, author, email, date, body) in &commits {
                    if moved.contains_key(*sha) {
                        continue;
                    }
                    let onto = moved.get(*parent).ok_or("stack_stale")?.clone();
                    let next = match &trial[*sha].1 {
                        None => onto,
                        Some(tree) => {
                            let who = [("GIT_AUTHOR_NAME", *author), ("GIT_AUTHOR_EMAIL", *email), ("GIT_AUTHOR_DATE", date.as_str())];
                            commit_tree(path, sign, &[tree, "-p", &onto], body, &who)?
                        }
                    };
                    moved.insert(sha.to_string(), next);
                }
            }
        }
        if conflict.is_none() {
            updates.push_str(&format!("update {full} {} {tip}\n", moved[&tip]));
        }
        results.push(Restacked { branch: name.clone(), conflict });
    }
    updates.push_str("commit\n");
    // Toutes ou aucune, et seulement si elles n'ont pas bougé entre-temps.
    crate::git::run_input_env(Some(path), &["update-ref", "-m", "GitGR: pile rejouée", "--stdin"], &updates, &[]).map_err(|e| classify(&e))?;
    Ok(results)
}

/// Branche au-dessus de celle qui sort de la pile ; `direct` : juste au-dessus (sa PR / MR la vise).
#[derive(Serialize, Debug, PartialEq)]
pub struct ExitBranch {
    pub name: String,
    pub elsewhere: bool,
    pub direct: bool,
    /// Un merge au-dessus de la branche qui sort : elle ne se rejoue pas.
    pub merges: bool,
}

/// Ce que donnerait la sortie d'une branche de sa pile ([`stack_exit`]).
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StackExit {
    /// Où vont les branches du dessus : nom complet, puis court (`origin/main`).
    pub onto: String,
    pub onto_short: String,
    /// Son contenu y est déjà (merge, squash ou rebase).
    pub merged: bool,
    /// Ses commits y sont tels quels : rien à rejouer.
    pub contained: bool,
    pub above: Vec<ExitBranch>,
}

/// `tip` est-il dans `onto` : tel quel, et par son contenu (merge, squash ou rebase : l'y fusionner
/// encore n'apporterait rien).
fn merged_into(path: &Path, tip: &str, onto: &str) -> (bool, bool) {
    if run(Some(path), &["merge-base", "--is-ancestor", tip, onto]).is_ok() {
        return (true, true);
    }
    let tree = disabled_drivers(path).and_then(|d| try_merge(path, &d, None, onto, tip)).and_then(Result::ok);
    (false, tree.is_some() && tree == run(Some(path), &["rev-parse", &format!("{onto}^{{tree}}")]).ok())
}

/// Où rejouer les branches au-dessus de `branch` : la branche principale si le contenu de `branch` y
/// est déjà, sinon la branche du dessous, sinon la principale. Celle du dessous est prise sur le
/// serveur quand il n'y manque rien de la locale (elle vient peut-être d'y recevoir `branch`).
fn exit_onto(path: &Path, branch: &str, tip: &str) -> Result<String, String> {
    let trunk = match crate::git::push_base(path) {
        Some(base) => Some(format!("refs/remotes/{base}")),
        None => ["main", "master"].iter().find(|b| local_exists(path, b)).map(|b| format!("refs/heads/{b}")),
    };
    let members = stack_line(path, branch)?;
    let below = members.iter().find(|(name, _)| name == branch).and_then(|(_, commits)| below_in(&members, commits));
    let Some(below) = below.filter(|_| !trunk.as_ref().is_some_and(|t| merged_into(path, tip, t).1)) else {
        return trunk.ok_or_else(|| "stack_no_trunk".into());
    };
    // Sans remote, `stack` échoue : la locale.
    let pushed = stack(path, branch).unwrap_or_default().into_iter().find(|b| b.name == below);
    Ok(match pushed {
        Some(b) if ["upToDate", "behind", "diverged"].contains(&b.state) => format!("refs/remotes/{}/{}", b.remote, b.remote_branch),
        _ => format!("refs/heads/{below}"),
    })
}

/// Sortie de `branch` de sa pile, le plus souvent après son merge : les branches du dessus, et où
/// les rejouer (`onto`, sinon cf. [`exit_onto`]).
pub fn stack_exit(path: &Path, branch: &str, onto: Option<&str>) -> Result<StackExit, String> {
    check_dir(path)?;
    if branch.starts_with('-') || !local_exists(path, branch) {
        return Err("branch_not_found".into());
    }
    let trunks = trunks(path);
    if trunks.iter().any(|t| t == branch) {
        return Err("stack_no_trunk".into());
    }
    let tip = run(Some(path), &["rev-parse", "--verify", &format!("refs/heads/{branch}")])?;
    let full = match onto {
        Some(full) => full.to_string(),
        None => exit_onto(path, branch, &tip)?,
    };
    check_branch_ref(path, &full)?;
    let onto = run(Some(path), &["rev-parse", "--verify", &format!("{full}^{{commit}}")])?;
    let (contained, merged) = merged_into(path, &tip, &onto);
    let current = current_branch(path);
    let others = other_branches(path, &["--contains", &tip])?;
    let mut above: Vec<(ExitBranch, Vec<String>)> = Vec::new();
    for (name, _) in local_branches(path, &["--contains", &tip])? {
        let ours = format!("refs/heads/{name}");
        if trunks.contains(&name) || ours == full {
            continue;
        }
        // Sans ce qui est déjà dans `onto` : toute la suite de la principale, pour une vieille branche.
        let commits: Vec<String> = run(Some(path), &["rev-list", &ours, "--not", &tip, &onto])?.lines().map(str::to_string).collect();
        if commits.is_empty() {
            continue;
        }
        let merges = !contained && !run(Some(path), &["rev-list", "--merges", "-n", "1", &format!("{tip}..{ours}")])?.is_empty();
        let elsewhere = current.as_ref() != Some(&name) && others.iter().any(|(b, _)| b.name == name && b.elsewhere);
        above.push((ExitBranch { name, elsewhere, direct: true, merges }, commits));
    }
    above.sort_by_key(|(_, commits)| commits.len());
    let tips: std::collections::HashSet<String> = above.iter().map(|(_, commits)| commits[0].clone()).collect();
    let list = above.into_iter().map(|(b, commits)| ExitBranch { direct: !commits[1..].iter().any(|c| tips.contains(c)), ..b });
    let onto_short = full.trim_start_matches("refs/heads/").trim_start_matches("refs/remotes/").to_string();
    Ok(StackExit { above: list.collect(), onto_short, onto: full, merged, contained })
}

/// Issue de [`unstack`] ; `result` : le rebase de la branche courante, s'il a eu lieu ; `left` :
/// branches restées où elles étaient, parce qu'il s'est arrêté sur un conflit, ou qu'elles n'ont pas
/// pu être rejouées après lui (outil de merge configuré…).
#[derive(Serialize, Debug, Default)]
pub struct Unstacked {
    pub result: OpResult,
    pub branches: Vec<Restacked>,
    pub left: Vec<String>,
}

/// Rejoue sur `onto` les branches au-dessus de `branch` sans les commits de celle-ci, qui ne bouge
/// pas. La courante passe par un vrai rebase, qui déplace celles entre les deux et s'arrête sur un
/// conflit comme d'habitude (alors rien d'autre ne bouge : l'abandonner rend la pile d'avant) ; les
/// autres sont rejouées sans checkout.
pub fn unstack(path: &Path, branch: &str, onto: &str, auto_stash: bool) -> Result<Unstacked, String> {
    let exit = stack_exit(path, branch, Some(onto))?;
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    if exit.contained {
        return Ok(Unstacked::default());
    }
    let tip = run(Some(path), &["rev-parse", "--verify", &format!("refs/heads/{branch}")])?;
    let new = run(Some(path), &["rev-parse", "--verify", &format!("{onto}^{{commit}}")])?;
    let current = current_branch(path).filter(|c| exit.above.iter().any(|b| &b.name == c && !b.merges));
    let sha_of = |rev: &str| run(Some(path), &["rev-parse", "--verify", rev]);
    let free: Vec<String> = exit.above.iter().filter(|b| !b.elsewhere && !b.merges && current.as_ref() != Some(&b.name)).map(|b| b.name.clone()).collect();
    let start = std::collections::HashMap::from([(tip.clone(), new.clone())]);
    let Some(current) = current else {
        return Ok(Unstacked { branches: replay(path, start, &tip, &free)?, ..Default::default() });
    };

    let head = sha_of("HEAD")?;
    // Celles en dessous de la courante (avec leur commit), qu'elle emmène, et les autres.
    let (mut under, mut rest) = (Vec::new(), Vec::new());
    for name in free {
        let sha = sha_of(&format!("refs/heads/{name}"))?;
        if run(Some(path), &["merge-base", "--is-ancestor", &sha, &head]).is_ok() {
            under.push((name, sha));
        } else {
            rest.push(name);
        }
    }
    if !under.is_empty() && !has_update_refs() {
        return Err("stack_unavailable".into());
    }
    let mut args = vec!["rebase"];
    if has_update_refs() {
        args.push("--update-refs");
    }
    args.extend(["--onto", &new, &tip]);
    // En premier : s'il est refusé, rien n'a bougé.
    let result = with_autostash(path, auto_stash, &current, || run_stoppable(path, &args))?;
    if result.conflicts || operation(path).is_some() {
        return Ok(Unstacked { result, branches: Vec::new(), left: rest });
    }
    let mut branches = Vec::new();
    let mut moved = start;
    let mut left = Vec::new();
    // Les commits communs ne sont pas recréés une deuxième fois : la pile garde sa forme.
    let now = sha_of("HEAD")?;
    let line = |range: String| run(Some(path), &["rev-list", "--topo-order", &range]).unwrap_or_default();
    let (before, after) = (line(format!("{tip}..{head}")), line(format!("{new}..{now}")));
    if before.lines().count() == after.lines().count() {
        moved.extend(before.lines().zip(after.lines()).map(|(a, b)| (a.to_string(), b.to_string())));
    }
    for (name, sha) in under {
        moved.insert(sha, sha_of(&format!("refs/heads/{name}"))?);
        branches.push(Restacked { branch: name, conflict: None });
    }
    moved.insert(head, now);
    branches.push(Restacked { branch: current, conflict: None });
    if !rest.is_empty() {
        match replay(path, moved, &tip, &rest) {
            Ok(done) => branches.extend(done),
            Err(_) => left = rest,
        }
    }
    Ok(Unstacked { result, branches, left })
}

/// Cherry-pick de `shas` (du plus ancien au plus récent) sur la branche locale `branch` **sans
/// la checkout** : chaque arbre est calculé par `git merge-tree --write-tree` (git 2.38 et plus),
/// le commit créé par `commit-tree` (auteur et message d'origine), puis la branche avancée d'un
/// coup (`update-ref` avec l'ancienne valeur attendue). La copie de travail n'est pas touchée.
/// `needs_checkout` quand ce n'est pas possible ainsi : conflit, merge, commit racine, branche
/// courante ou extraite ailleurs, git trop ancien — l'interface passe alors par un checkout.
/// Renvoie le nombre de commits ajoutés (ceux déjà présents sont sautés).
pub fn cherry_pick_to_branch(path: &Path, branch: &str, shas: &[String]) -> Result<usize, String> {
    check_dir(path)?;
    if shas.is_empty() {
        return Err("no_commits".into());
    }
    for s in shas {
        check_sha(s)?;
    }
    if branch.starts_with('-') || !local_exists(path, branch) {
        return Err("branch_not_found".into());
    }
    if current_branch(path).as_deref() == Some(branch) {
        return Err("needs_checkout".into());
    }
    // Extraite dans un autre worktree : sa copie de travail ne suivrait pas.
    let full = format!("refs/heads/{branch}");
    let used = run(Some(path), &["worktree", "list", "--porcelain"]).unwrap_or_default();
    if used.lines().any(|l| l == format!("branch {full}")) {
        return Err("needs_checkout".into());
    }
    let old = run(Some(path), &["rev-parse", "--verify", &full])?;
    let sign = signs_commits(path);
    let mut tip = old.clone();
    let mut added = 0;
    for sha in shas {
        let parents = run(Some(path), &["rev-list", "--parents", "-n", "1", sha])?;
        let parents: Vec<&str> = parents.split_whitespace().skip(1).collect();
        if parents.len() != 1 {
            return Err("needs_checkout".into());
        }
        let base = format!("--merge-base={}", parents[0]);
        // Sortie : l'arbre (code 0), ou l'arbre et les conflits (code 1) ; option inconnue : git ancien.
        let tree = match run(Some(path), &["merge-tree", "--write-tree", "--messages", &base, &tip, sha]) {
            Ok(out) => out.lines().next().unwrap_or("").trim().to_string(),
            Err(_) => return Err("needs_checkout".into()),
        };
        check_sha(&tree).map_err(|_| "needs_checkout".to_string())?;
        // Rien de nouveau (déjà appliqué) : sauté, comme `cherry-pick` avec un commit vide.
        if tree == run(Some(path), &["rev-parse", &format!("{tip}^{{tree}}")])? {
            continue;
        }
        let who = run(Some(path), &["log", "-1", "--format=%an%x1f%ae%x1f%ad", "--date=raw", sha])?;
        let mut who = who.splitn(3, '\x1f');
        let (name, email, date) = (who.next().unwrap_or(""), who.next().unwrap_or(""), who.next().unwrap_or(""));
        let message = run_raw(Some(path), &["log", "-1", "--format=%B", sha])?;
        let new = commit_tree(
            path,
            sign,
            &[&tree, "-p", &tip],
            &message,
            &[("GIT_AUTHOR_NAME", name), ("GIT_AUTHOR_EMAIL", email), ("GIT_AUTHOR_DATE", date)],
        )?;
        tip = new;
        added += 1;
    }
    if added > 0 {
        let reason = format!("cherry-pick: {added} commit(s) sur {branch}");
        run(Some(path), &["update-ref", "-m", &reason, &full, &tip, &old]).map_err(|e| classify(&e))?;
    }
    Ok(added)
}

/// Suite de cherry-pick / revert gardée par git (`.git/sequencer`).
fn sequencer(path: &Path) -> bool {
    git_dir(path).map(|d| d.join("sequencer").is_dir()).unwrap_or(false)
}

/// `verb` : « cherry-pick » ou « revert » (même séquenceur de git, mêmes arrêts).
fn apply_commits(path: &Path, verb: &'static str, shas: &[String], auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    if shas.is_empty() {
        return Err("no_commits".into());
    }
    for s in shas {
        check_sha(s)?;
    }
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    for s in shas {
        let line = run(Some(path), &["rev-list", "--parents", "-n", "1", s.as_str()])?;
        if line.split_whitespace().count() > 2 {
            return Err(if verb == "revert" { "revert_merge" } else { "cherry_pick_merge" }.into());
        }
    }
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());
    let editor = [("GIT_EDITOR", "true")];
    with_autostash(path, auto_stash, &label, || {
        let mut args = vec![verb, "--no-edit"];
        args.extend(shas.iter().map(String::as_str));
        let mut res = run_signing(path, &args, &editor);
        // Au plus un « skip » par commit : jamais de boucle sans fin.
        for _ in 0..=shas.len() {
            match res {
                Ok(_) => return Ok(OpResult::default()),
                Err(_) if operation(path) == Some(verb) && has_conflicts(path) => {
                    return Ok(OpResult { conflicts: true, ..Default::default() });
                }
                // Le commit est déjà sur la branche (ou déjà annulé) : vide, sauté. Tout autre
                // arrêt (signature, hook…) reste en cours, à finir ou annuler par l'utilisateur.
                Err(e) if operation(path) == Some(verb) && (e.contains("is now empty") || e.contains("nothing to commit")) => {
                    res = run_signing(path, &[verb, "--skip"], &editor)
                }
                // Un seul commit, déjà là : git s'arrête sans rien laisser en cours.
                Err(e) if operation(path).is_none() && !sequencer(path) && (e.contains("is now empty") || e.contains("nothing to commit")) => {
                    return Ok(OpResult::default());
                }
                Err(e) => {
                    // Refusé avant d'avoir commencé un commit (modifications locales) : git garde
                    // la suite dans `.git/sequencer`, qui bloquerait un nouvel essai. Les commits
                    // déjà faits restent ; ils seront sautés (vides) au nouvel essai.
                    if operation(path).is_none() && sequencer(path) {
                        let _ = run(Some(path), &[verb, "--quit"]);
                    }
                    return Err(classify(&e));
                }
            }
        }
        res.map(|_| OpResult::default()).map_err(|e| classify(&e))
    })
}

// ---------------------------------------------------------------------------
// Erreurs
// ---------------------------------------------------------------------------

/// Codes pour les erreurs connues de checkout, branches et réseau ; sinon le message de git.
pub fn classify(stderr: &str) -> String {
    let s = stderr;
    let has = |p: &str| s.contains(p);
    let code = if crate::git::is_sign_error(s) {
        "sign_failed"
    } else if has("would be overwritten by checkout")
        || has("would be overwritten by merge")
        || has("cannot pull with rebase")
        || has("cannot rebase: You have unstaged changes")
        || has("cannot rebase: Your index contains uncommitted changes")
        || has("Please commit or stash them")
    {
        "local_changes_conflict"
    } else if has("is already used by worktree") || has("is already checked out at") {
        "branch_in_worktree"
    } else if has("not fully merged") {
        "branch_not_merged"
    } else if has("Not possible to fast-forward") || has("not possible to fast-forward") {
        "not_fast_forward"
    } else if has("without `workflow` scope") {
        // GitHub : token sans le droit `workflow`, refusé pour un fichier de `.github/workflows/`.
        "push_workflow_scope"
    } else if has("stale info") {
        "push_stale"
    } else if has("[rejected]") || has("non-fast-forward") || has("fetch first") {
        "push_rejected"
    } else if has("Host key verification failed") {
        "host_key_unknown"
    } else if has("Authentication failed")
        || has("could not read Username")
        || has("could not read Password")
        || has("terminal prompts disabled")
        || has("Permission denied (publickey")
        || has("Access denied")
        || has("The requested URL returned error: 403")
    {
        "auth_failed"
    } else if has("Could not resolve host")
        || has("Could not resolve hostname")
        || has("Connection timed out")
        || has("Connection refused")
        || has("Failed to connect")
        || has("Network is unreachable")
        // ssh sous macOS : « connect to host x port 22: Operation timed out ».
        || (has("connect to host") && has("timed out"))
    {
        "network_unreachable"
    } else if has("not responding")
        || has("Connection timed out during banner exchange")
        || has("Operation too slow")
        || has("Operation timed out")
        || has("curl 28")
    {
        // Délai d'inactivité atteint (cf. `git::SSH_STALL_OPTIONS`, `HTTP_LOW_SPEED`).
        "network_stalled"
    } else if has("couldn't find remote ref") || has("Couldn't find remote ref") {
        "remote_ref_not_found"
    } else if has("Repository not found")
        || has("does not appear to be a git repository")
        // Chemin local absent (git sous Linux : « fatal: repository 'x' does not exist »).
        || (has("fatal: repository '") && has("' does not exist"))
    {
        "remote_not_found"
    } else if let Some(code) = crate::git::classify_error(s) {
        code
    } else {
        return s.to_string();
    };
    code.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};

    fn git(repo: &Path, args: &[&str]) -> String {
        run(Some(repo), args).unwrap()
    }

    fn read(repo: &Path, name: &str) -> String {
        std::fs::read_to_string(repo.join(name)).unwrap()
    }

    /// Un dépôt nu (« distant ») et un clone avec un premier commit poussé sur `main`.
    fn with_remote() -> (tempfile::TempDir, tempfile::TempDir) {
        let remote = tempfile::tempdir().unwrap();
        git(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
        let a = temp_repo();
        git(a.path(), &["remote", "add", "origin", &remote.path().to_string_lossy()]);
        commit_file(a.path(), "f.txt", "1\n");
        git(a.path(), &["push", "-q", "-u", "origin", "main"]);
        (remote, a)
    }

    #[test]
    fn forecasts_merge_and_rebase_without_touching_the_repository() {
        let repo = temp_repo();
        let p = repo.path();
        let (main, side) = ("refs/heads/main", "refs/heads/side");
        commit_file(p, "é.txt", "1\n");
        commit_file(p, "b.txt", "1\n");
        git(p, &["branch", "-M", "main"]);
        git(p, &["switch", "-q", "-c", "side"]);
        assert_eq!(forecast(p, false, main, side).unwrap(), Forecast::of("upToDate"));
        commit_file(p, "c.txt", "side\n");
        // Avance rapide.
        assert_eq!(forecast(p, false, main, side).unwrap(), Forecast::of("clean"));
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "d.txt", "main\n");
        assert_eq!(forecast(p, false, main, side).unwrap(), Forecast::of("clean"));
        assert_eq!(forecast(p, true, side, main).unwrap(), Forecast::of("clean"));

        // Deuxième commit de la branche en conflit, un troisième ensuite.
        commit_file(p, "é.txt", "main\n");
        git(p, &["switch", "-q", "side"]);
        commit_file(p, "é.txt", "side\n");
        commit_file(p, "b.txt", "side\n");
        let before = (git(p, &["rev-parse", "main", "side", "HEAD"]), git(p, &["status", "--porcelain"]));
        assert_eq!(forecast(p, false, main, side).unwrap(), Forecast { files: vec!["é.txt".into()], ..Forecast::of("conflicts") });
        let stop = Forecast { state: "conflicts", files: vec!["é.txt".into()], step: 2, total: 3 };
        assert_eq!(forecast(p, true, side, main).unwrap(), stop);
        assert_eq!((git(p, &["rev-parse", "main", "side", "HEAD"]), git(p, &["status", "--porcelain"])), before);
        // La prévision dit vrai.
        assert!(rebase_onto(p, main, false).unwrap().conflicts);
        assert_eq!(git(p, &["log", "-1", "--format=%s", "REBASE_HEAD"]), git(p, &["log", "-1", "--format=%s", "side~1"]));
        abort_operation(p).unwrap();

        // Une plage avec un merge n'est pas vérifiée.
        git(p, &["merge", "-q", "-s", "ours", "--no-edit", "main"]);
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "d.txt", "encore\n");
        assert_eq!(forecast(p, true, side, main).unwrap(), Forecast::of("unknown"));
        assert_eq!(forecast(p, true, side, "refs/heads/absente").unwrap_err(), "branch_not_found");
    }

    #[test]
    fn forecasts_a_conflict_without_conflicting_files() {
        let repo = temp_repo();
        let p = repo.path();
        let (main, side) = ("refs/heads/main", "refs/heads/side");
        std::fs::create_dir_all(p.join("z")).unwrap();
        let text = |from: usize| (from..from + 20).map(|i| format!("ligne {i}\n")).collect::<String>();
        commit_file(p, "z/b", &text(0));
        commit_file(p, "z/c", &text(100));
        git(p, &["branch", "-M", "main"]);
        git(p, &["switch", "-q", "-c", "side"]);
        commit_file(p, "z/d", &text(200));
        // Dossier renommé vers deux endroits : conflit, sans fichier en conflit.
        git(p, &["switch", "-q", "main"]);
        for (dir, file) in [("y", "b"), ("w", "c")] {
            std::fs::create_dir_all(p.join(dir)).unwrap();
            git(p, &["mv", &format!("z/{file}"), &format!("{dir}/{file}")]);
        }
        git(p, &["commit", "-q", "-m", "dossier coupé"]);
        assert_eq!(forecast(p, false, main, side).unwrap(), Forecast::of("conflicts"));
        assert_eq!(forecast(p, true, side, main).unwrap(), Forecast { step: 1, total: 1, ..Forecast::of("conflicts") });
    }

    #[test]
    fn forecast_never_runs_merge_drivers() {
        let repo = temp_repo();
        let p = repo.path();
        let (main, side) = ("refs/heads/main", "refs/heads/side");
        commit_file(p, ".gitattributes", "lock.json merge=x\n");
        commit_file(p, "lock.json", "1\n");
        git(p, &["branch", "-M", "main"]);
        git(p, &["switch", "-q", "-c", "side"]);
        commit_file(p, "b.txt", "side\n");
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "lock.json", "main\n");
        git(p, &["config", "merge.x.driver", "echo lance > %P; cp %P %A"]);
        // Aucun fichier à fusionner ne passe par l'outil.
        assert_eq!(forecast(p, false, main, side).unwrap(), Forecast::of("clean"));
        git(p, &["switch", "-q", "side"]);
        commit_file(p, "lock.json", "side\n");
        assert_eq!(forecast(p, false, main, side).unwrap(), Forecast::of("unknown"));
        assert_eq!(forecast(p, true, side, main).unwrap(), Forecast::of("unknown"));
        assert_eq!(git(p, &["status", "--porcelain"]), "");
    }

    #[test]
    fn forecast_of_a_rebase_skips_picked_commits_and_gives_up_on_long_ranges() {
        let repo = temp_repo();
        let p = repo.path();
        let (main, side) = ("refs/heads/main", "refs/heads/side");
        commit_file(p, "a.txt", "1\n");
        git(p, &["branch", "-M", "main"]);
        git(p, &["switch", "-q", "-c", "side"]);
        commit_file(p, "a.txt", "2\n");
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "z.txt", "z\n");
        git(p, &["cherry-pick", "side"]);
        commit_file(p, "a.txt", "3\n");
        // Déjà repris dans main, qui a changé depuis : le rejouer ferait un conflit, git le saute.
        assert_eq!(forecast(p, true, side, main).unwrap(), Forecast::of("clean"));
        git(p, &["switch", "-q", "side"]);
        for i in 0..FORECAST_MAX_COMMITS {
            git(p, &["commit", "-q", "--allow-empty", "-m", &i.to_string()]);
        }
        assert_eq!(forecast(p, true, side, main).unwrap(), Forecast::of("unknown"));
    }

    /// gpg factice qui échoue au premier appel (agent pas prêt), puis signe.
    fn flaky_gpg(dir: &Path) -> PathBuf {
        let script = dir.join("gpg.sh");
        let count = dir.join("count");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nif [ ! -f '{c}' ]; then : > '{c}'; echo 'gpg: signing failed: Inappropriate ioctl for device' >&2; exit 2; fi\ncat > /dev/null\necho '[GNUPG:] SIG_CREATED D 1 8 00 0 X' >&2\necho '-----BEGIN PGP SIGNATURE-----'\necho 'x'\necho '-----END PGP SIGNATURE-----'\n",
                c = count.display()
            ),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }

    #[test]
    fn cherry_pick_goes_on_when_gpg_agent_was_not_ready() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1\n");
        run(Some(p), &["switch", "-q", "-c", "autre"]).unwrap();
        commit_file(p, "b.txt", "b\n");
        let b = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        let tools = tempfile::tempdir().unwrap();
        let gpg = flaky_gpg(tools.path());
        for (k, v) in [("commit.gpgSign", "true"), ("user.signingKey", "X"), ("gpg.program", gpg.to_str().unwrap())] {
            run(Some(p), &["config", k, v]).unwrap();
        }
        assert_eq!(cherry_pick(p, &[b], false).unwrap(), OpResult::default());
        assert_eq!(operation(p), None);
        assert_eq!(run(Some(p), &["show", "HEAD:b.txt"]).unwrap(), "b");
    }

    /// Squash, cherry-pick sans checkout et nouveau message créent leurs commits par `commit-tree`,
    /// qui ignore `commit.gpgsign` : ils sont signés quand même, y compris quand gpg-agent n'est
    /// pas prêt au premier essai.
    #[test]
    fn commits_made_without_git_commit_are_signed_too() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["branch", "cible"]);
        commit_file(p, "b.txt", "b\n");
        let b = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "c.txt", "c\n");
        let c = git(p, &["rev-parse", "HEAD"]);
        let signed = |rev: &str| git(p, &["cat-file", "commit", rev]).contains("-----BEGIN PGP SIGNATURE-----");
        assert!(!signed(&c));
        let tools = tempfile::tempdir().unwrap();
        let gpg = flaky_gpg(tools.path());
        for (k, v) in [("commit.gpgSign", "true"), ("user.signingKey", "X"), ("gpg.program", gpg.to_str().unwrap())] {
            git(p, &["config", k, v]);
        }
        assert_eq!(cherry_pick_to_branch(p, "cible", std::slice::from_ref(&b)).unwrap(), 1);
        assert!(signed("cible"));
        squash(p, &[c, b], "b et c", false, true).unwrap();
        assert!(signed("HEAD"));
        assert_eq!(git(p, &["log", "-1", "--format=%B"]), "b et c");
        let sha = git(p, &["rev-parse", "HEAD"]);
        reword(p, &sha, "autre message", false).unwrap();
        assert!(signed("HEAD"));
        // Signature coupée : rien n'est signé.
        git(p, &["config", "commit.gpgSign", "false"]);
        let sha = git(p, &["rev-parse", "HEAD"]);
        reword(p, &sha, "sans signature", false).unwrap();
        assert!(!signed("HEAD"));
    }

    #[test]
    fn squash_refuses_what_it_would_damage() {
        let (_remote, a) = with_remote();
        let p = a.path();
        let head = || git(p, &["rev-parse", "HEAD"]);
        let root = head();
        commit_file(p, "b.txt", "b\n");
        let b = head();
        // Le premier commit n'a pas de parent sur lequel poser le résultat.
        assert_eq!(squash(p, &[b.clone(), root.clone()], "x", true, true).unwrap_err(), "squash_root");
        assert_eq!(squash(p, std::slice::from_ref(&b), "x", true, true).unwrap_err(), "no_commits");
        commit_file(p, "c.txt", "c\n");
        let c = head();
        // Déjà poussés : refusé, sauf accord.
        git(p, &["push", "-q"]);
        assert_eq!(squash(p, &[c.clone(), b.clone()], "x", false, true).unwrap_err(), "squash_pushed");
        // D'une autre branche que la courante.
        git(p, &["switch", "-q", "-c", "autre", &root]);
        assert_eq!(squash(p, &[c.clone(), b.clone()], "x", true, true).unwrap_err(), "squash_not_on_branch");
        // Un merge dans la sélection, ou après elle.
        commit_file(p, "d.txt", "d\n");
        git(p, &["switch", "-q", "main"]);
        git(p, &["merge", "-q", "--no-edit", "autre"]);
        let merge = head();
        assert_eq!(squash(p, &[merge.clone(), c.clone()], "x", true, true).unwrap_err(), "squash_merge");
        assert_eq!(squash(p, &[c.clone(), b.clone()], "x", true, true).unwrap_err(), "squash_merges_after");
        assert_eq!(head(), merge);
        assert_eq!(git(p, &["status", "--porcelain"]), "");
        // Avec l'accord, les commits déjà poussés sont réunis.
        git(p, &["reset", "-q", "--hard", &c]);
        squash(p, &[c, b], "b et c", true, true).unwrap();
        assert_eq!(git(p, &["rev-parse", "HEAD~1"]), root);
    }

    #[test]
    fn fetch_of_one_remote_leaves_the_others() {
        let (_remote, a) = with_remote();
        let p = a.path();
        let other = tempfile::tempdir().unwrap();
        git(other.path(), &["init", "-q", "--bare", "-b", "main"]);
        git(p, &["remote", "add", "autre", &other.path().to_string_lossy()]);
        // Les deux remotes ont une branche que ce clone ne connaît pas encore.
        git(p, &["push", "-q", "autre", "main:nouvelle"]);
        git(p, &["push", "-q", "origin", "main:nouvelle"]);
        for r in ["autre", "origin"] {
            git(p, &["update-ref", "-d", &format!("refs/remotes/{r}/nouvelle")]);
        }
        let known = |r: &str| run(Some(p), &["rev-parse", "-q", "--verify", &format!("refs/remotes/{r}/nouvelle")]).is_ok();
        fetch_remote(p, "autre").unwrap();
        assert_eq!((known("autre"), known("origin")), (true, false));
        // Supprimée là-bas : retirée ici.
        git(p, &["push", "-q", "autre", "--delete", "nouvelle"]);
        git(p, &["update-ref", "refs/remotes/autre/nouvelle", "HEAD"]);
        fetch_remote(p, "autre").unwrap();
        assert!(!known("autre"));
        assert_eq!(fetch_remote(p, "absent").unwrap_err(), "remote_not_found");
        assert_eq!(fetch_remote(p, "--all").unwrap_err(), "remote_not_found");
    }

    #[test]
    fn a_stash_that_does_not_apply_is_never_lost() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        std::fs::write(p.join("a.txt"), "stash\n").unwrap();
        git(p, &["stash", "push", "-q"]);
        let sha = git(p, &["rev-parse", "refs/stash"]);
        // Le même fichier modifié ici : rien n'est écrasé.
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        assert_eq!(stash_apply(p, &sha, true).unwrap_err(), "stash_would_overwrite");
        assert_eq!(stash_pop(p).unwrap_err(), "stash_would_overwrite");
        assert_eq!((read(p, "a.txt").as_str(), stash_count(p)), ("local\n", 1));
        // Modification commitée : conflit, annoncé d'avance ; le stash reste, même avec « retirer ».
        git(p, &["commit", "-qam", "local"]);
        assert_eq!(stash_conflicts(p, Some(&sha)).unwrap(), ["a.txt"]);
        let r = stash_apply(p, &sha, true).unwrap();
        assert!(r.stash_kept);
        assert!(has_conflicts(p));
        assert_eq!(stash_count(p), 1);
        // Conflit pas encore résolu : aucun autre stash par-dessus.
        assert_eq!(stash_apply(p, &sha, true).unwrap_err(), "unresolved_conflicts");
        assert_eq!(stash_pop(p).unwrap_err(), "unresolved_conflicts");
        assert_eq!(stash_count(p), 1);
    }

    #[test]
    fn cherry_pick_to_another_branch_without_checkout() {
        let repo = crate::git::tests::temp_repo();
        let p = repo.path();
        crate::git::tests::commit_file(p, "a.txt", "1\n");
        run(Some(p), &["branch", "cible"]).unwrap();
        crate::git::tests::commit_file(p, "b.txt", "b\n");
        let b = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        crate::git::tests::commit_file(p, "c.txt", "c\n");
        let c = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        std::fs::write(p.join("local.txt"), "pas touché").unwrap();
        assert_eq!(cherry_pick_to_branch(p, "cible", &[b.clone(), c.clone()]).unwrap(), 2);
        // La branche courante et la copie de travail n'ont pas bougé.
        assert_eq!(current_branch(p).as_deref(), Some("main"));
        assert_eq!(run(Some(p), &["rev-parse", "HEAD"]).unwrap(), c);
        assert!(p.join("local.txt").exists());
        let log = run(Some(p), &["log", "--format=%s", "-n", "3", "cible"]).unwrap();
        assert_eq!(log.lines().count(), 3);
        assert_eq!(run(Some(p), &["show", "cible:c.txt"]).unwrap(), "c");
        // Déjà là : sautés.
        assert_eq!(cherry_pick_to_branch(p, "cible", &[c.clone()]).unwrap(), 0);
        // Branche courante, conflit : par un checkout.
        assert_eq!(cherry_pick_to_branch(p, "main", &[b.clone()]).unwrap_err(), "needs_checkout");
        run(Some(p), &["switch", "-q", "-c", "autre", "cible~2"]).unwrap();
        crate::git::tests::commit_file(p, "c.txt", "autre\n");
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        assert_eq!(cherry_pick_to_branch(p, "autre", &[c]).unwrap_err(), "needs_checkout");
    }

    #[test]
    fn tags_created_pushed_and_deleted() {
        let (remote, a) = with_remote();
        let p = a.path();
        let first = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "f.txt", "2\n");

        create_tag(p, "v1", Some(&first), None).unwrap();
        assert_eq!(git(p, &["rev-parse", "v1"]), first);
        assert_eq!(git(p, &["cat-file", "-t", "v1"]), "commit");
        create_tag(p, "v2", None, Some("Version 2\n\nDétails")).unwrap();
        assert_eq!(git(p, &["cat-file", "-t", "v2"]), "tag");
        assert_eq!(git(p, &["tag", "-l", "--format=%(contents:subject)", "v2"]), "Version 2");
        assert_eq!(create_tag(p, "v1", None, None).unwrap_err(), "tag_exists");
        assert_eq!(create_tag(p, "a b", None, None).unwrap_err(), "invalid_tag_name");
        assert_eq!(create_tag(p, "-x", None, None).unwrap_err(), "invalid_tag_name");
        assert_eq!(create_tag(p, "v3", Some("-x"), None).unwrap_err(), "invalid_start_point");

        assert_eq!(push_tag(p, "v2", None).unwrap(), "origin");
        let r = remote.path().to_string_lossy().to_string();
        let on_remote = |name: &str| run(None, &["--git-dir", &r, "rev-parse", "-q", "--verify", &format!("refs/tags/{name}")]).is_ok();
        assert!(on_remote("v2"));
        assert!(!on_remote("v1"));
        assert_eq!(push_tag(p, "v2", Some("autre")).unwrap_err(), "remote_not_found");

        assert_eq!(delete_remote_tag(p, "v2", None).unwrap(), "origin");
        assert!(!on_remote("v2"));
        delete_tag(p, "v1").unwrap();
        assert!(!tag_exists(p, "v1"));
        assert_eq!(delete_tag(p, "v1").unwrap_err(), "tag_not_found");
    }

    /// Un second clone du même distant, avec une identité.
    fn clone_of(remote: &Path) -> tempfile::TempDir {
        let b = tempfile::tempdir().unwrap();
        // autocrlf dès le clone : sinon la copie extraite par Git pour Windows paraît modifiée.
        git(b.path(), &["clone", "-q", "-c", "core.autocrlf=false", &remote.to_string_lossy(), "."]);
        for (k, v) in [("user.name", "B"), ("user.email", "b@exemple.fr"), ("commit.gpgsign", "false")] {
            git(b.path(), &["config", k, v]);
        }
        b
    }

    fn stash_list(repo: &Path) -> String {
        git(repo, &["stash", "list"])
    }

    #[test]
    fn classifies_errors() {
        assert_eq!(classify("error: The following untracked working tree files would be overwritten by checkout:"), "local_changes_conflict");
        assert_eq!(classify("error: the branch 'x' is not fully merged."), "branch_not_merged");
        assert_eq!(classify("fatal: Not possible to fast-forward, aborting."), "not_fast_forward");
        assert_eq!(classify(" ! [rejected]        main -> main (fetch first)"), "push_rejected");
        assert_eq!(classify(" ! [rejected]        main -> main (stale info)"), "push_stale");
        assert_eq!(
            classify(" ! [remote rejected] main -> main (refusing to allow a Personal Access Token to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)"),
            "push_workflow_scope"
        );
        assert_eq!(classify("git@github.com: Permission denied (publickey)."), "auth_failed");
        assert_eq!(classify("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), "auth_failed");
        assert_eq!(classify("ssh: Could not resolve hostname gitlab.local: Name or service not known"), "network_unreachable");
        assert_eq!(classify("Timeout, server gitlab.local not responding.\nfatal: the remote end hung up unexpectedly"), "network_stalled");
        assert_eq!(classify("error: RPC failed; curl 28 Operation too slow. Less than 1000 bytes/sec transferred the last 60 seconds"), "network_stalled");
        assert_eq!(classify("cancelled"), "cancelled");
        assert_eq!(classify("ssh: connect to host gitlab.local port 22: Operation timed out"), "network_unreachable");
        assert_eq!(classify("Host key verification failed."), "host_key_unknown");
        assert_eq!(classify("fatal: couldn't find remote ref refs/heads/x"), "remote_ref_not_found");
        assert_eq!(classify("fatal: autre chose"), "fatal: autre chose");
    }

    #[test]
    fn checkout_without_need_does_not_stash() {
        // Git garde lui-même les modifications qui ne gênent pas : aucun fichier réécrit.
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["switch", "-q", "-c", "feature"]);
        commit_file(p, "c.txt", "c\n");
        git(p, &["switch", "-q", "main"]);
        std::fs::write(p.join("a.txt"), "a modifié\n").unwrap();
        let r = checkout(p, "feature", true).unwrap();
        assert_eq!(r, OpResult::default());
        assert_eq!(read(p, "a.txt"), "a modifié\n");
        assert_eq!(stash_list(p), "");
    }

    #[test]
    fn checkout_with_autostash_brings_changes_along() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1\n2\n3\n4\n5\n");
        git(p, &["switch", "-q", "-c", "feature"]);
        commit_file(p, "a.txt", "un\n2\n3\n4\n5\n");
        git(p, &["switch", "-q", "main"]);
        // Même fichier que la branche cible (git refuse), autre endroit (réapplication propre).
        std::fs::write(p.join("a.txt"), "1\n2\n3\n4\ncinq\n").unwrap();
        std::fs::write(p.join("b.txt"), "nouveau\n").unwrap();
        git(p, &["add", "b.txt"]);

        let r = checkout(p, "feature", true).unwrap();
        assert_eq!(r, OpResult { stashed: true, stash_kept: false, conflicts: false, stopped: false });
        assert_eq!(current_branch(p).as_deref(), Some("feature"));
        assert_eq!(read(p, "a.txt"), "un\n2\n3\n4\ncinq\n");
        // L'index est restauré lui aussi.
        assert_eq!(git(p, &["diff", "--cached", "--name-only"]), "b.txt");
        assert_eq!(stash_list(p), "");
    }

    #[test]
    fn autostash_conflict_keeps_the_stash() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "main\n");
        git(p, &["switch", "-q", "-c", "feature"]);
        commit_file(p, "a.txt", "feature\n");
        git(p, &["switch", "-q", "main"]);
        std::fs::write(p.join("a.txt"), "local\n").unwrap();

        // Sans auto-stash, git refuse : les modifications seraient écrasées.
        assert_eq!(checkout(p, "feature", false).unwrap_err(), "local_changes_conflict");
        assert_eq!(current_branch(p).as_deref(), Some("main"));

        let r = checkout(p, "feature", true).unwrap();
        assert_eq!(r, OpResult { stashed: true, stash_kept: true, conflicts: false, stopped: false });
        assert_eq!(current_branch(p).as_deref(), Some("feature"));
        assert!(stash_list(p).contains(&format!("{AUTOSTASH_PREFIX}main")));
        assert_eq!(stash_info(p).1.unwrap().message, format!("{AUTOSTASH_PREFIX}main"));
        assert!(has_conflicts(p), "le conflit est visible dans la copie de travail");
    }

    #[test]
    fn failed_operation_says_when_the_autostash_stays() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "base\n");
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        // L'opération refuse d'abord (modifications locales), puis échoue après avoir changé
        // le fichier : les modifications mises de côté ne peuvent plus revenir.
        let calls = std::cell::Cell::new(0);
        let op = || {
            calls.set(calls.get() + 1);
            if calls.get() == 1 {
                return Err("local_changes_conflict".to_string());
            }
            commit_file(p, "a.txt", "autre\n");
            Err("boom".to_string())
        };
        assert_eq!(with_autostash(p, true, "main", op).unwrap_err(), "autostash_kept:boom");
        assert!(stash_list(p).contains(&format!("{AUTOSTASH_PREFIX}main")));
    }

    #[test]
    fn checkout_on_a_clean_tree_does_not_stash() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["branch", "feature"]);
        assert_eq!(checkout(p, "feature", true).unwrap(), OpResult::default());
        assert_eq!(checkout(p, "absente", true).unwrap_err(), "branch_not_found");
        assert_eq!(checkout(p, "--orphan", true).unwrap_err(), "branch_not_found");
    }

    #[test]
    fn create_rename_and_delete_branches() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        let first = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "b\n");

        assert_eq!(create_branch(p, "pas bon", None, false, true).unwrap_err(), "invalid_branch_name");
        assert_eq!(create_branch(p, "-x", None, false, true).unwrap_err(), "invalid_branch_name");
        assert_eq!(create_branch(p, "x", Some("--all"), false, true).unwrap_err(), "invalid_start_point");

        create_branch(p, "old", Some(&first), false, true).unwrap();
        assert_eq!(git(p, &["rev-parse", "old"]), first);
        assert_eq!(current_branch(p).as_deref(), Some("main"));
        assert_eq!(create_branch(p, "old", None, false, true).unwrap_err(), "branch_exists");

        create_branch(p, "feature/new", None, true, true).unwrap();
        assert_eq!(current_branch(p).as_deref(), Some("feature/new"));

        rename_branch(p, "old", "ancienne").unwrap();
        assert!(local_exists(p, "ancienne") && !local_exists(p, "old"));
        assert_eq!(rename_branch(p, "ancienne", "main").unwrap_err(), "branch_exists");

        assert_eq!(delete_branch(p, "feature/new", false).unwrap_err(), "branch_is_current");
        git(p, &["switch", "-q", "main"]);
        delete_branch(p, "feature/new", false).unwrap(); // au même commit que main : fusionnée
        // `ancienne` est un ancêtre de main : fusionnée elle aussi.
        delete_branch(p, "ancienne", false).unwrap();

        git(p, &["switch", "-q", "-c", "wip"]);
        commit_file(p, "c.txt", "c\n");
        git(p, &["switch", "-q", "main"]);
        assert_eq!(delete_branch(p, "wip", false).unwrap_err(), "branch_not_merged");
        delete_branch(p, "wip", true).unwrap();
        assert!(!local_exists(p, "wip"));
    }

    #[test]
    fn checkout_remote_creates_a_tracking_branch() {
        let (remote, a) = with_remote();
        git(a.path(), &["switch", "-q", "-c", "feature/x"]);
        commit_file(a.path(), "x.txt", "x\n");
        git(a.path(), &["push", "-q", "origin", "feature/x"]);

        let b = clone_of(remote.path());
        let (r, local) = checkout_remote(b.path(), "origin/feature/x", true).unwrap();
        assert_eq!((r, local.as_str()), (OpResult::default(), "feature/x"));
        assert_eq!(current_branch(b.path()).as_deref(), Some("feature/x"));
        assert_eq!(git(b.path(), &["rev-parse", "--abbrev-ref", "@{u}"]), "origin/feature/x");

        // La locale existe déjà : on passe simplement dessus.
        git(b.path(), &["switch", "-q", "main"]);
        let (_, again) = checkout_remote(b.path(), "origin/feature/x", true).unwrap();
        assert_eq!(again, "feature/x");
        assert_eq!(current_branch(b.path()).as_deref(), Some("feature/x"));
    }

    #[test]
    fn push_sets_the_upstream_of_a_new_branch() {
        let (remote, a) = with_remote();
        let p = a.path();
        git(p, &["switch", "-q", "-c", "nouvelle"]);
        commit_file(p, "n.txt", "n\n");
        push(p, false, None).unwrap();
        assert_eq!(git(p, &["rev-parse", "--abbrev-ref", "@{u}"]), "origin/nouvelle");
        assert_eq!(git(remote.path(), &["--git-dir=.", "rev-parse", "nouvelle"]), git(p, &["rev-parse", "HEAD"]));

        git(p, &["switch", "-q", "--detach"]);
        assert_eq!(push(p, false, None).unwrap_err(), "detached_head");
    }

    #[test]
    fn push_of_a_branch_tracking_a_local_branch_goes_to_the_remote() {
        let (remote, a) = with_remote();
        let p = a.path();
        let main = git(p, &["rev-parse", "main"]);
        git(p, &["switch", "-q", "-c", "suite", "--track", "main"]);
        commit_file(p, "s.txt", "s\n");
        push(p, true, None).unwrap();
        assert_eq!(git(remote.path(), &["--git-dir=.", "rev-parse", "suite"]), git(p, &["rev-parse", "HEAD"]));
        assert_eq!(git(p, &["rev-parse", "main"]), main, "la branche locale suivie n'a pas bougé");
        assert_eq!(git(p, &["rev-parse", "--abbrev-ref", "@{u}"]), "main", "le suivi est inchangé");
    }

    #[test]
    fn branch_created_before_the_first_commit() {
        let repo = temp_repo();
        let p = repo.path();
        assert_eq!(create_branch(p, "dev", None, true, true).unwrap(), OpResult::default());
        assert_eq!(current_branch(p).as_deref(), Some("dev"));
    }

    #[test]
    fn stash_pop_falls_back_without_index_on_a_dirty_tree() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1\n2\n3\n4\n5\n");
        // Stash avec un changement indexé…
        std::fs::write(p.join("a.txt"), "un\n2\n3\n4\n5\n").unwrap();
        git(p, &["add", "a.txt"]);
        git(p, &["stash", "push", "-q"]);
        // … dont le contexte change ensuite : l'index ne peut plus être restauré tel quel,
        // mais les modifications se fusionnent sans conflit.
        commit_file(p, "a.txt", "1\n2\n3\nquatre\n5\n");
        // Copie de travail déjà sale, sans rapport avec le stash.
        std::fs::write(p.join("autre.txt"), "x\n").unwrap();
        assert_eq!(stash_pop(p).unwrap(), OpResult::default());
        assert_eq!(read(p, "a.txt"), "un\n2\n3\nquatre\n5\n");
        assert_eq!(stash_count(p), 0);
    }

    #[test]
    fn push_rejected_then_forced_with_lease() {
        let (remote, a) = with_remote();
        let b = clone_of(remote.path());
        commit_file(b.path(), "b.txt", "b\n");
        git(b.path(), &["push", "-q"]);

        commit_file(a.path(), "a.txt", "a\n");
        assert_eq!(push(a.path(), false, None).unwrap_err(), "push_rejected");
        // Le lease se base sur origin/main connu localement : périmé tant qu'on n'a pas fetch.
        assert_eq!(push(a.path(), true, None).unwrap_err(), "push_stale");
        fetch(a.path()).unwrap();
        push(a.path(), true, None).unwrap();
        assert_eq!(git(remote.path(), &["--git-dir=.", "rev-parse", "main"]), git(a.path(), &["rev-parse", "HEAD"]));
    }

    #[test]
    fn pull_strategies() {
        let (remote, a) = with_remote();
        let b = clone_of(remote.path());
        commit_file(b.path(), "b.txt", "b\n");
        git(b.path(), &["push", "-q"]);

        // Avance rapide possible.
        pull(a.path(), "ff-only", true).unwrap();
        assert_eq!(read(a.path(), "b.txt"), "b\n");

        // Branches divergentes : refusé en ff-only, linéaire en rebase.
        commit_file(b.path(), "b2.txt", "b2\n");
        git(b.path(), &["push", "-q"]);
        commit_file(a.path(), "a.txt", "a\n");
        assert_eq!(pull(a.path(), "ff-only", true).unwrap_err(), "not_fast_forward");
        // Modification locale non commitée : auto-stash autour du pull.
        std::fs::write(a.path().join("f.txt"), "local\n").unwrap();
        let r = pull(a.path(), "rebase", true).unwrap();
        assert_eq!(r, OpResult { stashed: true, stash_kept: false, conflicts: false, stopped: false });
        assert_eq!(read(a.path(), "f.txt"), "local\n");
        assert_eq!(git(a.path(), &["rev-list", "--count", "--merges", "HEAD"]), "0");
        assert_eq!(git(a.path(), &["rev-parse", "HEAD~1"]), git(b.path(), &["rev-parse", "HEAD"]));

        assert_eq!(pull(a.path(), "autre", true).unwrap_err(), "invalid_strategy");

        // Copie sale et distante pas encore récupérée : le commit est tiré, pas « déjà à jour ».
        commit_file(b.path(), "b3.txt", "b3
");
        git(b.path(), &["push", "-q"]);
        let r = pull(a.path(), "rebase", true).unwrap();
        assert_eq!(r, OpResult { stashed: true, stash_kept: false, conflicts: false, stopped: false });
        assert_eq!(read(a.path(), "b3.txt"), "b3
");
        assert_eq!(read(a.path(), "f.txt"), "local
");

        // Déjà à jour avec une copie sale : rien n'est stashé, même en rebase.
        let r = pull(a.path(), "rebase", true).unwrap();
        assert_eq!(r, OpResult::default());
        assert_eq!(stash_list(a.path()), "");
    }

    #[test]
    fn pull_merge_conflict_then_abort() {
        let (remote, a) = with_remote();
        let b = clone_of(remote.path());
        commit_file(b.path(), "f.txt", "b\n");
        git(b.path(), &["push", "-q"]);
        commit_file(a.path(), "f.txt", "a\n");

        let r = pull(a.path(), "merge", true).unwrap();
        assert!(r.conflicts);
        assert_eq!(operation(a.path()), Some("merge"));
        assert!(merge_message(a.path()).unwrap().starts_with("Merge branch 'main'"));
        assert_eq!(continue_operation(a.path()).unwrap_err(), "merge_needs_commit");
        assert_eq!(pull(a.path(), "merge", true).unwrap_err(), "operation_in_progress");

        abort_operation(a.path()).unwrap();
        assert_eq!(operation(a.path()), None);
        assert_eq!(read(a.path(), "f.txt"), "a\n");
        assert_eq!(abort_operation(a.path()).unwrap_err(), "no_operation");
    }

    #[test]
    fn rebase_conflict_then_continue() {
        let (remote, a) = with_remote();
        let b = clone_of(remote.path());
        commit_file(b.path(), "f.txt", "b\n");
        git(b.path(), &["push", "-q"]);
        commit_file(a.path(), "f.txt", "a\n");

        assert!(pull(a.path(), "rebase", true).unwrap().conflicts);
        assert_eq!(operation(a.path()), Some("rebase"));
        assert_eq!(continue_operation(a.path()).unwrap_err(), "unresolved_conflicts");
        std::fs::write(a.path().join("f.txt"), "résolu\n").unwrap();
        git(a.path(), &["add", "f.txt"]);
        continue_operation(a.path()).unwrap();
        assert_eq!(operation(a.path()), None);
        assert_eq!(current_branch(a.path()).as_deref(), Some("main"));
        assert_eq!(git(a.path(), &["log", "-1", "--format=%s"]), "test");
    }

    #[test]
    fn pull_stopped_without_conflict_is_undone_and_reports_the_error() {
        let (remote, a) = with_remote();
        let b = clone_of(remote.path());
        commit_file(b.path(), "b.txt", "b
");
        git(b.path(), &["push", "-q"]);
        commit_file(a.path(), "a.txt", "a
");
        let before = git(a.path(), &["rev-parse", "HEAD"]);
        // Modification locale gênante pour le rebase : passe par l'auto-stash.
        std::fs::write(a.path().join("f.txt"), "local
").unwrap();

        // Le rebase doit re-signer le commit local, avec une clé qui n'existe pas (programme de
        // signature de Git, pas celui que la config globale de la machine pourrait imposer).
        git(a.path(), &["config", "gpg.ssh.program", "ssh-keygen"]);
        let absent = a.path().join("absente").to_string_lossy().to_string();
        let id = crate::git::Identity { name: "A".into(), email: "a@exemple.fr".into(), ssh_key: None, signing: crate::git::Signing::Ssh(absent) };
        crate::git::tests::set_identity(a.path(), Some(id));
        let res = pull(a.path(), "rebase", true);
        crate::git::tests::set_identity(a.path(), None);

        assert_eq!(res.unwrap_err(), "sign_failed");
        assert_eq!(operation(a.path()), None, "pas de rebase laissé en cours");
        assert_eq!(git(a.path(), &["rev-parse", "HEAD"]), before);
        assert_eq!(read(a.path(), "f.txt"), "local
", "modifications locales revenues");
        assert_eq!(stash_list(a.path()), "");
    }

    #[test]
    fn fetch_prunes_and_remote_branch_deletion() {
        let (remote, a) = with_remote();
        git(a.path(), &["push", "-q", "origin", "main:refs/heads/temp"]);
        let b = clone_of(remote.path());
        assert!(ref_exists(b.path(), "refs/remotes/origin/temp"));

        delete_remote_branch(a.path(), "origin/temp").unwrap();
        assert!(run(Some(remote.path()), &["--git-dir=.", "rev-parse", "-q", "--verify", "refs/heads/temp"]).is_err());
        fetch(b.path()).unwrap();
        assert!(!ref_exists(b.path(), "refs/remotes/origin/temp"), "branche distante supprimée retirée");

        let alone = temp_repo();
        assert_eq!(fetch(alone.path()).unwrap_err(), "no_remote");
    }

    /// Un second remote nu (`client`) ajouté au clone, avec `main` poussée dessus.
    fn add_remote(repo: &Path, name: &str) -> tempfile::TempDir {
        let remote = tempfile::tempdir().unwrap();
        git(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
        git(repo, &["remote", "add", name, &remote.path().to_string_lossy()]);
        git(repo, &["push", "-q", name, "main"]);
        remote
    }

    #[test]
    fn push_to_a_chosen_remote() {
        let (origin, a) = with_remote();
        let p = a.path();
        let client = add_remote(p, "client");
        let head = |repo: &Path, branch: &str| git(repo, &["rev-parse", branch]);
        // Remote nu : lu avec `--git-dir` (accepté même avec `safe.bareRepository = explicit`).
        let remote_head = |repo: &Path, branch: &str| git(repo, &["--git-dir=.", "rev-parse", branch]);
        commit_file(p, "a.txt", "a\n");

        // Vers l'autre remote : même nom de branche, le suivi (origin/main) ne change pas.
        push(p, false, Some("client")).unwrap();
        assert_eq!(remote_head(client.path(), "main"), head(p, "HEAD"));
        assert_ne!(remote_head(origin.path(), "main"), head(p, "HEAD"), "origin n'a rien reçu");
        assert_eq!(git(p, &["rev-parse", "--abbrev-ref", "@{u}"]), "origin/main");
        // Vers le remote de la branche suivie : comme un push ordinaire.
        push(p, false, Some("origin")).unwrap();
        assert_eq!(remote_head(origin.path(), "main"), head(p, "HEAD"));
        assert_eq!(push(p, false, Some("absent")).unwrap_err(), "remote_not_found");

        // Branche suivie sous un autre nom : ce nom sur son remote, le sien ailleurs.
        git(p, &["switch", "-q", "-c", "locale", "--track", "origin/main"]);
        commit_file(p, "b.txt", "b\n");
        push(p, false, Some("client")).unwrap();
        assert_eq!(remote_head(client.path(), "locale"), head(p, "HEAD"));
        push(p, false, Some("origin")).unwrap();
        assert_eq!(remote_head(origin.path(), "main"), head(p, "HEAD"));

        // Branche sans suivi poussée vers un remote choisi : elle le suit.
        git(p, &["switch", "-q", "-c", "nouvelle"]);
        push(p, false, Some("client")).unwrap();
        assert_eq!(git(p, &["rev-parse", "--abbrev-ref", "@{u}"]), "client/nouvelle");
    }

    #[test]
    fn pull_from_a_chosen_remote() {
        let (_origin, a) = with_remote();
        let p = a.path();
        let client = add_remote(p, "client");
        let b = clone_of(client.path());
        commit_file(b.path(), "b.txt", "b\n");
        git(b.path(), &["push", "-q"]);

        assert_eq!(pull_from(p, "absent", "main", "ff-only", true).unwrap_err(), "remote_not_found");
        assert_eq!(pull_from(p, "client", "--all", "ff-only", true).unwrap_err(), "invalid_branch_name");
        assert_eq!(pull_from(p, "client", "absente", "ff-only", true).unwrap_err(), "remote_ref_not_found");

        // Avance rapide depuis l'autre remote ; la branche suivie reste origin/main.
        assert_eq!(pull_from(p, "client", "main", "ff-only", true).unwrap(), OpResult::default());
        assert_eq!(read(p, "b.txt"), "b\n");
        assert_eq!(git(p, &["rev-parse", "--abbrev-ref", "@{u}"]), "origin/main");

        // Branches divergentes, copie sale : refusé en ff-only, rebase avec auto-stash.
        commit_file(b.path(), "b2.txt", "b2\n");
        git(b.path(), &["push", "-q"]);
        commit_file(p, "a.txt", "a\n");
        assert_eq!(pull_from(p, "client", "main", "ff-only", true).unwrap_err(), "not_fast_forward");
        std::fs::write(p.join("f.txt"), "local\n").unwrap();
        let r = pull_from(p, "client", "main", "rebase", true).unwrap();
        assert_eq!(r, OpResult { stashed: true, stash_kept: false, conflicts: false, stopped: false });
        assert_eq!(git(p, &["rev-parse", "HEAD~1"]), git(b.path(), &["rev-parse", "HEAD"]));
        assert_eq!(read(p, "f.txt"), "local\n");

        // Déjà à jour avec une copie sale : rien n'est stashé, même en rebase.
        assert_eq!(pull_from(p, "client", "main", "rebase", true).unwrap(), OpResult::default());
        assert_eq!(stash_list(p), "");
    }

    #[test]
    fn fetch_reads_every_remote() {
        let (_origin, a) = with_remote();
        let p = a.path();
        let client = add_remote(p, "client");
        let b = clone_of(client.path());
        commit_file(b.path(), "b.txt", "b\n");
        git(b.path(), &["push", "-q"]);
        fetch(p).unwrap();
        assert_eq!(git(p, &["rev-parse", "client/main"]), git(b.path(), &["rev-parse", "HEAD"]));
    }

    #[test]
    fn unshallow_fetches_the_missing_history() {
        let (remote, a) = with_remote();
        commit_file(a.path(), "g.txt", "2\n");
        git(a.path(), &["push", "-q"]);
        let url = |p: &Path| format!("file:///{}", p.to_string_lossy().replace('\\', "/").trim_start_matches('/'));
        let light = |from: &Path| {
            let dir = tempfile::tempdir().unwrap();
            git(dir.path(), &["clone", "-q", "--depth=1", &url(from), "."]);
            dir
        };
        let b = light(remote.path());
        let p = b.path();
        // Copie légère de ce clone léger : son remote n'a pas tout non plus.
        let c = light(p);
        assert!(crate::history::refs(p).unwrap().shallow.is_some());
        // Un worktree partage l'historique (son `.git` est un fichier).
        let wt = tempfile::tempdir().unwrap();
        let wt = wt.path().join("wt");
        git(p, &["worktree", "add", "-q", "-b", "wt", &wt.to_string_lossy()]);
        assert_eq!(crate::history::shallow(&wt), crate::history::shallow(p));
        assert_eq!(unshallow(c.path()).unwrap_err(), "history_incomplete");

        let head = git(p, &["rev-parse", "HEAD"]);
        unshallow(p).unwrap();
        assert!(crate::history::refs(p).unwrap().shallow.is_none() && crate::history::shallow(&wt).is_none());
        assert_eq!(git(p, &["rev-list", "--count", "HEAD"]), "2");
        assert_eq!(git(p, &["rev-parse", "HEAD"]), head);
        // Déjà complet : rien à faire.
        unshallow(p).unwrap();
    }

    #[test]
    fn unshallow_asks_every_remote() {
        let (remote, a) = with_remote();
        commit_file(a.path(), "g.txt", "2\n");
        git(a.path(), &["push", "-q"]);
        let (client, c) = with_remote();
        commit_file(c.path(), "h.txt", "3\n");
        git(c.path(), &["push", "-q"]);
        let url = |p: &Path| format!("file:///{}", p.to_string_lossy().replace('\\', "/").trim_start_matches('/'));
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        git(p, &["clone", "-q", "--depth=1", &url(remote.path()), "."]);
        git(p, &["remote", "add", "client", &url(client.path())]);
        git(p, &["fetch", "-q", "--depth=1", "client"]);
        unshallow(p).unwrap();
        assert_eq!(git(p, &["rev-list", "--count", "HEAD"]), "2");
        assert_eq!(git(p, &["rev-list", "--count", "client/main"]), "2");
    }

    #[test]
    fn pull_without_upstream() {
        let repo = temp_repo();
        commit_file(repo.path(), "a.txt", "a\n");
        assert_eq!(pull(repo.path(), "ff-only", true).unwrap_err(), "no_upstream");
        assert_eq!(push(repo.path(), false, None).unwrap_err(), "no_remote");
    }

    #[test]
    fn reset_and_reflog_find_a_lost_commit() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        let first = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "b.txt", "b\n");
        let lost = git(p, &["rev-parse", "HEAD"]);
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        reset_to(p, &first, "soft").unwrap();
        assert_eq!(git(p, &["diff", "--cached", "--name-only"]).trim(), "b.txt");
        assert_eq!(read(p, "a.txt"), "local\n");
        reset_to(p, &lost, "hard").unwrap();
        reset_to(p, &first, "hard").unwrap();
        assert!(!p.join("b.txt").exists());
        assert_eq!(reset_to(p, &first, "dur").unwrap_err(), "unknown reset mode: dur");
        // Le commit perdu est dans le reflog de HEAD et de main.
        let head = crate::history::reflog(p, "HEAD").unwrap();
        assert_eq!(head[0].action, "reset");
        assert_eq!(head[0].sha, first);
        assert!(head.iter().any(|e| e.sha == lost && e.action == "reset"));
        assert!(head[0].time > 1_000_000_000);
        let main = crate::history::reflog(p, "main").unwrap();
        assert!(main.iter().any(|e| e.sha == lost));
        assert_eq!(crate::history::reflog(p, "absente").unwrap_err(), "branch_not_found");
        assert_eq!(crate::history::reflog(p, "--all").unwrap_err(), "invalid_branch_name");
    }

    #[test]
    fn reword_keeps_the_rest_of_the_branch() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        let a = git(p, &["rev-parse", "HEAD"]).trim().to_string();
        // Une branche mergée après le commit, et un auteur différent du committer.
        git(p, &["checkout", "-q", "-b", "side"]);
        commit_file(p, "b.txt", "b\n");
        git(p, &["commit", "-q", "--amend", "--author=Zoé <zoe@exemple.fr>", "--date=2020-01-02T03:04:05+0200", "-m", "côté\n\ndétail\n\n# pas un commentaire"]);
        git(p, &["checkout", "-q", "-"]);
        commit_file(p, "c.txt", "c\n");
        git(p, &["merge", "-q", "--no-ff", "-m", "merge de side", "side"]);
        let tree = git(p, &["rev-parse", "HEAD^{tree}"]);
        let shape = |p: &Path| git(p, &["log", "--topo-order", "--format=%an|%ae|%ad|%T|%b"]);
        let before = shape(p);
        // Une modification indexée et une autre non : ni touchées ni prises dans le commit.
        std::fs::write(p.join("a.txt"), "indexé\n").unwrap();
        git(p, &["add", "a.txt"]);
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        let status = git(p, &["status", "--porcelain"]);

        assert_eq!(reword(p, &a, "  \n", false).unwrap_err(), "empty_message");
        let new = reword(p, &a, "nouveau titre", false).unwrap();
        assert_eq!(git(p, &["log", "-1", "--format=%B", &new]).trim(), "nouveau titre");
        assert_eq!(shape(p), before);
        assert_eq!(git(p, &["rev-parse", "HEAD^{tree}"]), tree);
        assert_eq!(git(p, &["status", "--porcelain"]), status);
        assert_eq!(read(p, "a.txt"), "local\n");
        assert!(git(p, &["merge-base", "--is-ancestor", &new, "HEAD"]).is_empty());
        assert_eq!(git(p, &["log", "-1", "--format=%s", "HEAD^2"]).trim(), "côté");
        // L'ancien commit n'est plus sur la branche (side le garde).
        assert_eq!(reword(p, &a, "x", false).unwrap_err(), "reword_not_on_branch");

        // Le commit courant, puis le tout premier ; un message avec une description.
        let head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
        let new = reword(p, &head, "merge\n\navec une description", false).unwrap();
        assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), new);
        assert_eq!(git(p, &["log", "-1", "--format=%b"]).trim(), "avec une description");
        let root = git(p, &["rev-list", "--max-parents=0", "HEAD"]).trim().to_string();
        let new = reword(p, &root, "racine", false).unwrap();
        assert_eq!(git(p, &["rev-list", "--max-parents=0", "HEAD"]).trim(), new);
    }

    #[test]
    fn reword_never_damages_a_text_that_is_not_utf8() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        let a = git(p, &["rev-parse", "HEAD"]).trim().to_string();
        // Message en Latin-1 sans en-tête d'encodage, écrit tel quel dans l'objet.
        let tree = git(p, &["rev-parse", "HEAD^{tree}"]).trim().to_string();
        let mut raw = format!("tree {tree}\nparent {a}\nauthor A <a@b.c> 1600000000 +0000\ncommitter A <a@b.c> 1600000000 +0000\n\n").into_bytes();
        raw.extend(b"\xe9t\xe9\n");
        std::fs::write(p.join("objet"), raw).unwrap();
        let old = git(p, &["hash-object", "-t", "commit", "-w", "objet"]).trim().to_string();
        std::fs::remove_file(p.join("objet")).unwrap();
        git(p, &["update-ref", "HEAD", &old]);
        assert_eq!(reword(p, &a, "nouveau", false).unwrap_err(), "reword_encoding");
        assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), old);
        // Son propre message se remplace : rien à garder de l'ancien.
        reword(p, &old, "été", false).unwrap();
        assert_eq!(git(p, &["log", "-1", "--format=%s"]).trim(), "été");
        reword(p, &a, "nouveau", false).unwrap();
    }

    #[test]
    fn fixup_adds_the_index_to_an_older_commit() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n");
        git(p, &["commit", "-q", "--amend", "--author=Zoé <zoe@exemple.fr>", "--date=2020-01-02T03:04:05+0200", "-m", "cible\n\ndétail"]);
        let target = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "b.txt", "b\n");
        commit_file(p, "a.txt", "1\n2\n3\n4\n5\n6\n7\n8\nneuf\n");
        let head = git(p, &["rev-parse", "HEAD"]);
        let who = |sha: &str| git(p, &["log", "-1", "--format=%an|%ae|%ad|%B", sha]);
        assert_eq!(fixup(p, &target, false).unwrap_err(), "nothing_staged");

        // Une modification indexée, un nouveau fichier, et une autre pas indexée.
        std::fs::write(p.join("a.txt"), "un\n2\n3\n4\n5\n6\n7\n8\nneuf\n").unwrap();
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        git(p, &["add", "a.txt", "n.txt"]);
        std::fs::write(p.join("b.txt"), "en cours\n").unwrap();
        let index = git(p, &["write-tree"]);
        let new = fixup(p, &target, false).unwrap().sha.unwrap();
        assert_eq!(who(&new), who(&target));
        assert_eq!(git(p, &["show", &format!("{new}:a.txt")]), "un\n2\n3\n4\n5\n6\n7\n8\n9");
        assert_eq!(git(p, &["show", &format!("{new}:n.txt")]), "n");
        assert_eq!(git(p, &["rev-parse", "HEAD~2"]), new);
        assert_eq!(git(p, &["rev-parse", "HEAD^{tree}"]), index);
        assert_eq!(git(p, &["log", "--format=%s", "-n", "2"]), git(p, &["log", "--format=%s", "-n", "2", &head]));
        assert_eq!(git(p, &["status", "--porcelain"]), " M b.txt");
        assert_eq!(read(p, "b.txt"), "en cours\n");

        // Le commit courant : comme un amend.
        git(p, &["add", "b.txt"]);
        let tip = git(p, &["rev-parse", "HEAD"]);
        let new = fixup(p, &tip, false).unwrap().sha.unwrap();
        assert_eq!(git(p, &["rev-parse", "HEAD"]), new);
        assert_eq!(git(p, &["status", "--porcelain"]), "");
    }

    #[test]
    fn fixup_that_conflicts_or_cannot_be_done_changes_nothing() {
        let (_origin, a) = with_remote();
        let p = a.path();
        let pushed = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "1\n");
        let target = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "2\n");
        let next = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "c.txt", "c\n");
        let state = || (git(p, &["rev-parse", "HEAD"]), git(p, &["status", "--porcelain"]), git(p, &["write-tree"]));

        // La ligne vient du commit suivant : l'ajout ne s'applique pas à la cible.
        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        git(p, &["add", "a.txt"]);
        let before = state();
        let conflict = fixup(p, &target, false).unwrap().conflict.unwrap();
        assert_eq!((conflict.sha, conflict.files), (target.clone(), vec!["a.txt".to_string()]));
        assert_eq!(state(), before);
        assert!(fixup(p, &next, false).unwrap().sha.is_some());

        // Déjà poussé : accord demandé.
        std::fs::write(p.join("f.txt"), "f\n").unwrap();
        git(p, &["add", "f.txt"]);
        assert_eq!(fixup(p, &pushed, false).unwrap_err(), "fixup_pushed");
        assert!(fixup(p, &pushed, true).unwrap().sha.is_some());
        assert_eq!(fixup(p, &pushed, true).unwrap_err(), "fixup_not_on_branch");

        // Un merge après la cible.
        let target = git(p, &["rev-parse", "HEAD"]);
        git(p, &["switch", "-q", "-c", "side", "HEAD~1"]);
        commit_file(p, "s.txt", "s\n");
        git(p, &["switch", "-q", "main"]);
        git(p, &["merge", "-q", "--no-ff", "--no-edit", "side"]);
        std::fs::write(p.join("f.txt"), "g\n").unwrap();
        git(p, &["add", "f.txt"]);
        let before = state();
        assert_eq!(fixup(p, &target, true).unwrap_err(), "fixup_merges");
        assert_eq!(state(), before);
    }

    #[test]
    fn fixup_targets_come_from_the_changed_lines() {
        let (_origin, a) = with_remote();
        let p = a.path();
        commit_file(p, "a.txt", "1\n2\n3\n4\n5\n6\n");
        git(p, &["push", "-q", "origin", "HEAD"]);
        git(p, &["switch", "-q", "-c", "sujet"]);
        let sha = || git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "1\ndeux\ntrois\n4\n5\n6\n");
        let first = sha();
        commit_file(p, "a.txt", "1\ndeux\ntrois\n4\ncinq\n6\n");
        let second = sha();
        commit_file(p, "é t.txt", "x\n");
        let third = sha();
        let targets = || fixup_targets(p).unwrap().into_iter().map(|t| (t.sha, t.lines, t.files, t.pushed)).collect::<Vec<_>>();
        assert_eq!(targets(), []);

        // Deux lignes du premier, une du deuxième, une d'un commit déjà partagé (la 1re), un ajout
        // après la ligne du troisième, et un nouveau fichier.
        std::fs::write(p.join("a.txt"), "un\nDEUX\nTROIS\n4\nCINQ\n6\n").unwrap();
        std::fs::write(p.join("é t.txt"), "x\ny\n").unwrap();
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        git(p, &["add", "."]);
        let f = |s: &str| vec![s.to_string()];
        assert_eq!(targets(), [(first.clone(), 2, f("a.txt"), false), (third.clone(), 1, f("é t.txt"), false), (second.clone(), 1, f("a.txt"), false)]);

        // Poussés sur leur propre branche : encore proposés, et dits poussés.
        git(p, &["push", "-q", "-u", "origin", "sujet"]);
        assert_eq!(targets().iter().map(|t| t.3).collect::<Vec<_>>(), [true, true, true]);
        // Sur la branche d'un autre : plus proposés.
        git(p, &["push", "-q", "origin", "HEAD~1:refs/heads/autre"]);
        assert_eq!(targets(), [(third, 1, f("é t.txt"), true)]);

        // Un fichier supprimé, et rien au-delà d'un merge.
        git(p, &["push", "-q", "origin", ":autre"]);
        git(p, &["reset", "-q", "--hard"]);
        git(p, &["rm", "-q", "a.txt"]);
        assert_eq!(targets().iter().map(|t| t.0.clone()).collect::<Vec<_>>(), [first, second]);
        git(p, &["reset", "-q", "--hard"]);
        git(p, &["switch", "-q", "-c", "cote", "HEAD~1"]);
        commit_file(p, "s.txt", "s\n");
        git(p, &["switch", "-q", "sujet"]);
        git(p, &["merge", "-q", "--no-ff", "--no-edit", "cote"]);
        std::fs::write(p.join("a.txt"), "1\n").unwrap();
        git(p, &["add", "a.txt"]);
        assert_eq!(targets(), []);
    }

    #[test]
    fn fixup_targets_read_only_the_lines_really_changed() {
        let repo = temp_repo();
        let p = repo.path();
        let sha = || git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n");
        let first = sha();
        commit_file(p, "a.txt", "un\n2\n3\nquatre\n5\n6\n7\n8\n");
        let second = sha();
        let targets = || fixup_targets(p).unwrap().into_iter().map(|t| (t.sha, t.lines)).collect::<Vec<_>>();
        // Réglages qui réuniraient les deux blocs, ou attribueraient ces lignes à un autre commit.
        git(p, &["config", "diff.interHunkContext", "5"]);
        std::fs::write(p.join(".git/ignorees"), format!("{second}\n")).unwrap();
        git(p, &["config", "blame.ignoreRevsFile", ".git/ignorees"]);
        git(p, &["config", "diff.inverse.textconv", "sort -r"]);
        std::fs::write(p.join(".git/info/attributes"), "*.txt diff=inverse\n").unwrap();
        std::fs::write(p.join("a.txt"), "UN\n2\n3\nQUATRE\n5\n6\n7\n8\n").unwrap();
        git(p, &["add", "a.txt"]);
        assert_eq!(targets(), [(second.clone(), 2)]);
        // Renommé en plus : les mêmes lignes. Seulement renommé : tout le fichier.
        git(p, &["mv", "a.txt", "b.txt"]);
        assert_eq!(targets(), [(second.clone(), 2)]);
        git(p, &["reset", "-q", "--hard"]);
        git(p, &["mv", "a.txt", "b.txt"]);
        assert_eq!(targets(), [(first, 6), (second, 2)]);
    }

    #[test]
    fn fixup_targets_leave_shared_and_cut_commits() {
        let (origin, a) = with_remote();
        let p = a.path();
        let targets = |p: &Path| fixup_targets(p).unwrap().into_iter().map(|t| (t.sha, t.pushed)).collect::<Vec<_>>();
        // main poussée, sans `origin/HEAD` pour dire que c'est la branche par défaut.
        std::fs::write(p.join("f.txt"), "2\n").unwrap();
        git(p, &["add", "f.txt"]);
        assert_eq!(targets(p), []);
        // Poussée sans être suivie : c'est quand même la branche distante de la courante.
        git(p, &["switch", "-q", "-c", "sujet"]);
        git(p, &["commit", "-q", "-m", "deux"]);
        let two = git(p, &["rev-parse", "HEAD"]);
        git(p, &["push", "-q", "origin", "sujet"]);
        std::fs::write(p.join("f.txt"), "3\n").unwrap();
        git(p, &["add", "f.txt"]);
        assert_eq!(targets(p), [(two, true)]);
        // Clone léger de cette branche : son seul commit connu ne peut pas être recréé.
        let dir = tempfile::tempdir().unwrap();
        let url = format!("file://{}", origin.path().to_string_lossy().replace('\\', "/"));
        git(dir.path(), &["clone", "-q", "--depth", "1", "--branch", "sujet", &url, "leger"]);
        let light = dir.path().join("leger");
        std::fs::write(light.join("f.txt"), "4\n").unwrap();
        git(&light, &["add", "f.txt"]);
        assert_eq!(targets(&light), []);
    }

    #[test]
    fn fixup_in_conflict_is_resolved_or_given_back() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "b.txt", "b\n");
        commit_file(p, "a.txt", "1\n");
        git(p, &["commit", "-q", "--amend", "--cleanup=verbatim", "--author=Zoé <zoe@exemple.fr>", "-m", "cible\n\n# gardé\ndétail"]);
        let target = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "2\n");
        commit_file(p, "c.txt", "c\n");
        let state = || (git(p, &["rev-parse", "HEAD"]), git(p, &["symbolic-ref", "HEAD"]), git(p, &["status", "--porcelain"]), git(p, &["write-tree"]));
        assert_eq!(fixup_rebase(p, &target, false, true).unwrap_err(), "nothing_staged");

        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        git(p, &["add", "a.txt"]);
        let before = state();
        assert!(fixup(p, &target, false).unwrap().conflict.is_some());
        assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
        assert_eq!(operation(p), Some("rebase"));
        abort_operation(p).unwrap();
        assert_eq!(state(), before);

        // Avec une modification pas indexée et un nouveau fichier : mis de côté, puis rendus.
        std::fs::write(p.join("b.txt"), "en cours\n").unwrap();
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        let dirty = state();
        assert_eq!(fixup_rebase(p, &target, false, false).unwrap_err(), "local_changes_conflict");
        assert_eq!(state(), dirty);
        let r = fixup_rebase(p, &target, false, true).unwrap();
        assert!(r.conflicts && r.stash_kept);
        // Un stash fait entre-temps n'est pas pris pour l'auto-stash.
        let other = git(p, &["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-p", "HEAD~1", "-m", "autre"]);
        git(p, &["stash", "store", "-m", "autre", &other]);
        abort_operation(p).unwrap();
        assert_eq!(state(), dirty);
        assert_eq!(read(p, "b.txt"), "en cours\n");
        assert_eq!(git(p, &["stash", "list", "--format=%H"]), other);
        git(p, &["stash", "drop", "-q"]);

        // Résolu : l'ajout dans la cible, le commit suivant (« 2 ») garde sa place.
        assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
        std::fs::write(p.join("a.txt"), "1 bis\n").unwrap();
        git(p, &["add", "a.txt"]);
        assert!(continue_operation(p).unwrap().conflicts);
        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        git(p, &["add", "a.txt"]);
        assert!(!continue_operation(p).unwrap().conflicts);
        assert_eq!(operation(p), None);
        assert_eq!(git(p, &["log", "-1", "--format=%an|%B", "HEAD~2"]).trim(), "Zoé|cible\n\n# gardé\ndétail");
        assert_eq!(git(p, &["show", "HEAD~2:a.txt"]), "1 bis");
        assert_eq!(git(p, &["show", "HEAD:a.txt"]), "3");
        assert!(!git(p, &["log", "--format=%s"]).contains("fixup!"));
        assert!(pop_stash(p));
        assert_eq!(read(p, "b.txt"), "en cours\n");
    }

    #[test]
    fn fixup_rebase_never_overwrites_an_ignored_file() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1\n");
        std::fs::create_dir(p.join("conf")).unwrap();
        commit_file(p, "conf/local.env", "suivi\n");
        let target = git(p, &["rev-parse", "HEAD~1"]);
        commit_file(p, "a.txt", "2\n");
        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        std::fs::write(p.join(".gitignore"), "*.env\n").unwrap();
        std::fs::write(p.join("conf/local.env"), "à moi\n").unwrap();
        git(p, &["rm", "-q", "--cached", "conf/local.env"]);
        git(p, &["add", "a.txt", ".gitignore"]);
        let state = || (git(p, &["rev-parse", "HEAD"]), git(p, &["status", "--porcelain", "--ignored"]));
        let before = state();
        assert_eq!(fixup_rebase(p, &target, false, true).unwrap_err(), "fixup_ignored:conf/local.env");
        assert_eq!(state(), before);
        assert_eq!(read(p, "conf/local.env"), "à moi\n");

        // Plus sur le disque : rien à écraser.
        std::fs::remove_file(p.join("conf/local.env")).unwrap();
        let before = state();
        assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
        abort_operation(p).unwrap();
        assert_eq!(state(), before);
    }

    #[test]
    fn fixup_rebase_keeps_edits_git_does_not_watch() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "local.conf", "partagé\n");
        commit_file(p, "a.txt", "1\n");
        let target = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "2\n");
        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        git(p, &["add", "a.txt"]);
        let head = git(p, &["rev-parse", "HEAD"]);
        // Tenu pour inchangé, et modifié : git l'écraserait en annulant.
        git(p, &["update-index", "--assume-unchanged", "local.conf"]);
        std::fs::write(p.join("local.conf"), "à moi\n").unwrap();
        assert_eq!(fixup_rebase(p, &target, false, true).unwrap_err(), "fixup_assumed:local.conf");
        assert_eq!((git(p, &["rev-parse", "HEAD"]), read(p, "local.conf")), (head, "à moi\n".to_string()));

        // Pas modifié : rien à perdre. `--skip-worktree` : gardé par git.
        std::fs::write(p.join("local.conf"), "partagé\n").unwrap();
        assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
        abort_operation(p).unwrap();
        git(p, &["update-index", "--no-assume-unchanged", "--skip-worktree", "local.conf"]);
        std::fs::write(p.join("local.conf"), "à moi\n").unwrap();
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
        abort_operation(p).unwrap();
        assert_eq!(read(p, "local.conf"), "à moi\n");
    }

    /// Conflit déjà résolu une fois, que git réglerait et indexerait seul : toujours arrêté dessus.
    #[test]
    fn fixup_rebase_stops_on_a_conflict_known_to_rerere() {
        let repo = temp_repo();
        let p = repo.path();
        git(p, &["config", "rerere.enabled", "true"]);
        git(p, &["config", "rerere.autoUpdate", "true"]);
        commit_file(p, "a.txt", "1\n");
        let target = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "2\n");
        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        git(p, &["add", "a.txt"]);
        for _ in 0..2 {
            assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
            std::fs::write(p.join("a.txt"), "1 bis\n").unwrap();
            git(p, &["add", "a.txt"]);
            assert!(continue_operation(p).unwrap().conflicts);
            abort_operation(p).unwrap();
        }
    }

    /// Le premier commit du dépôt, au message dont git ne garderait rien après un conflit.
    #[test]
    fn fixup_rebase_into_a_root_commit_titled_with_a_hash() {
        let repo = temp_repo();
        let p = repo.path();
        git(p, &["switch", "-q", "--orphan", "neuve"]);
        std::fs::write(p.join("a.txt"), "1\n").unwrap();
        git(p, &["add", "a.txt"]);
        git(p, &["commit", "-q", "--cleanup=verbatim", "-m", "#42 cible"]);
        let target = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "2\n");
        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        git(p, &["add", "a.txt"]);
        let state = || (git(p, &["rev-parse", "HEAD"]), git(p, &["status", "--porcelain"]));
        let before = state();
        assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
        abort_operation(p).unwrap();
        assert_eq!(state(), before);

        assert!(fixup_rebase(p, &target, false, true).unwrap().conflicts);
        std::fs::write(p.join("a.txt"), "1 bis\n").unwrap();
        git(p, &["add", "a.txt"]);
        assert!(continue_operation(p).unwrap().conflicts);
        std::fs::write(p.join("a.txt"), "3\n").unwrap();
        git(p, &["add", "a.txt"]);
        assert!(!continue_operation(p).unwrap().conflicts);
        assert_eq!(git(p, &["rev-list", "--count", "HEAD"]), "2");
        assert_eq!(git(p, &["log", "-1", "--format=%s", "HEAD~1"]), "#42 cible");
        assert_eq!(git(p, &["show", "HEAD~1:a.txt"]), "1 bis");
    }

    /// `main` ← a ← b ← c, un commit par branche, sur `a` ; renvoie le commit de chacune.
    fn stack(p: &Path) -> [String; 3] {
        commit_file(p, "f.txt", "1\n");
        git(p, &["branch", "-M", "main"]);
        ["a", "b", "c"].map(|b| {
            git(p, &["switch", "-q", "-c", b]);
            commit_file(p, &format!("{b}.txt"), "1\n");
            git(p, &["rev-parse", "HEAD"])
        })
    }

    fn names(list: Vec<StackBranch>) -> Vec<String> {
        list.into_iter().map(|b| if b.elsewhere { format!("{} ailleurs", b.name) } else { b.name }).collect()
    }

    #[test]
    fn rebase_moves_the_branches_below() {
        let repo = temp_repo();
        let p = repo.path();
        stack(p);
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "m.txt", "m\n");
        git(p, &["switch", "-q", "c"]);
        let main = "refs/heads/main";
        assert_eq!(names(stack_below(p, main).unwrap()), ["a", "b"]);
        assert!(!rebase_onto_with(p, main, false, Some(true)).unwrap().conflicts);
        assert_eq!(git(p, &["rev-parse", "c~1", "c~2", "c~3"]), git(p, &["rev-parse", "b", "a", "main"]));
        assert!(stack_below(p, main).unwrap().is_empty());
        // Refusé : elles restent où elles sont, même si la config de git dit le contraire.
        git(p, &["config", "rebase.updateRefs", "true"]);
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "m.txt", "n\n");
        git(p, &["switch", "-q", "c"]);
        let b = git(p, &["rev-parse", "b"]);
        rebase_onto_with(p, main, false, Some(false)).unwrap();
        assert_eq!(git(p, &["rev-parse", "b"]), b);
    }

    #[test]
    fn restack_replays_the_branches_above() {
        let repo = temp_repo();
        let p = repo.path();
        let [old, _, _] = stack(p);
        git(p, &["switch", "-q", "a"]);
        git(p, &["branch", "jumelle"]);
        // Un nouveau commit n'est pas une réécriture.
        assert!(stack_behind(p, &git(p, &["rev-parse", "main"]), &old).unwrap().is_empty());
        std::fs::write(p.join("a.txt"), "2\n").unwrap();
        git(p, &["commit", "-q", "-a", "--amend", "--no-edit"]);
        let new = git(p, &["rev-parse", "HEAD"]);
        assert_eq!(names(stack_behind(p, &old, &new).unwrap()), ["b", "c", "jumelle"]);
        std::fs::write(p.join("f.txt"), "local\n").unwrap();
        let all = ["b", "c", "jumelle"].map(String::from);
        let done = restack(p, &old, &new, &all).unwrap();
        assert!(done.iter().all(|r| r.conflict.is_none()));
        assert_eq!(git(p, &["rev-parse", "c~1", "c~2", "b~1", "jumelle"]), git(p, &["rev-parse", "b", "a", "a", "a"]));
        assert_eq!(git(p, &["show", "refs/heads/c:a.txt"]), "2");
        assert_eq!(git(p, &["show", "refs/heads/c:c.txt"]), "1");
        assert_eq!(read(p, "f.txt"), "local\n");
        assert_eq!(restack(p, &old, &new, &all).unwrap_err(), "stack_stale");
    }

    #[test]
    fn stack_to_push_says_what_each_branch_needs() {
        let repo = temp_repo();
        let p = repo.path();
        stack(p);
        let bare = tempfile::tempdir().unwrap();
        git(bare.path(), &["init", "-q", "--bare"]);
        git(p, &["remote", "add", "origin", &bare.path().to_string_lossy()]);
        git(p, &["push", "-q", "-u", "origin", "main", "a", "b"]);
        let list = |b: &str| -> Vec<String> {
            let all = super::stack(p, b).unwrap().into_iter();
            all.map(|s| format!("{} sur {} : {}", s.name, s.below.unwrap_or("-".into()), s.state)).collect()
        };
        assert_eq!(list("a"), ["a sur - : upToDate", "b sur a : upToDate", "c sur b : new"]);
        assert_eq!(list("c"), list("a"));
        assert!(list("main").is_empty());

        // a réécrite, b et c rejouées : a et b demandent un push forcé.
        git(p, &["switch", "-q", "a"]);
        let old = git(p, &["rev-parse", "HEAD"]);
        git(p, &["commit", "-q", "--amend", "-m", "autre"]);
        restack(p, &old, &git(p, &["rev-parse", "HEAD"]), &["b".into(), "c".into()]).unwrap();
        assert_eq!(list("b"), ["a sur - : force", "b sur a : force", "c sur b : new"]);
        push_branch(p, "a", true, None).unwrap();
        commit_file(p, "a2.txt", "2\n");
        // a a avancé : b part du milieu de sa ligne, elle n'est plus au-dessus.
        assert_eq!(list("a"), ["a sur - : ahead"]);
        git(p, &["push", "-q"]);
        git(p, &["reset", "-q", "--hard", "HEAD~1"]);
        assert_eq!(list("b"), ["a sur - : behind", "b sur a : force", "c sur b : new"]);

        // Une branche qui a fusionné la pile n'en fait pas partie, et n'a pas de pile à elle.
        git(p, &["switch", "-q", "-c", "essais", "main"]);
        commit_file(p, "e.txt", "e\n");
        git(p, &["merge", "-q", "--no-edit", "c"]);
        assert_eq!(list("c").len(), 3);
        assert_eq!(list("essais"), ["essais sur - : new"]);
    }

    #[test]
    fn stack_to_push_spots_what_a_push_would_overwrite() {
        let repo = temp_repo();
        let p = repo.path();
        let [_, _, c] = stack(p);
        let bare = tempfile::tempdir().unwrap();
        git(bare.path(), &["init", "-q", "--bare"]);
        git(p, &["remote", "add", "origin", &bare.path().to_string_lossy()]);
        git(p, &["push", "-q", "-u", "origin", "main", "a", "b", "c"]);
        let states = || super::stack(p, "a").unwrap().into_iter().map(|s| s.state).collect::<Vec<_>>();

        // Commit d'un collègue sur c, récupéré mais jamais repris, puis c réécrite ici.
        git(p, &["switch", "-q", "--detach", "c"]);
        commit_file(p, "collegue.txt", "1\n");
        git(p, &["push", "-q", "origin", "HEAD:refs/heads/c"]);
        git(p, &["switch", "-q", "c"]);
        git(p, &["commit", "-q", "--amend", "-m", "réécrite"]);
        assert_eq!(states(), ["upToDate", "upToDate", "diverged"]);
        // Le fetch a eu lieu après la confirmation : le commit attendu n'est plus le bon.
        assert_eq!(push_branch_with(p, "c", true, None, Some(&c)).unwrap_err(), "push_stale");
        let there = super::stack(p, "a").unwrap()[2].remote_sha.clone().unwrap();
        push_branch_with(p, "c", true, None, Some(&there)).unwrap();
        assert_eq!(states(), ["upToDate"; 3]);

        // Suivie, mais supprimée du serveur (PR fusionnée par un squash).
        git(p, &["push", "-q", "origin", "--delete", "a"]);
        assert_eq!(states(), ["gone", "upToDate", "upToDate"]);

        // b et c suivent la branche d'une autre : jamais poussées dessus.
        git(p, &["branch", "-q", "-u", "origin/main", "b"]);
        git(p, &["branch", "-q", "-u", "origin/b", "c"]);
        assert_eq!(states(), ["gone", "other", "other"]);
    }

    /// Le commit unique qui met `a` dans `main` (squash), après un autre commit.
    fn squash_a_into_main(p: &Path) {
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "m.txt", "m\n");
        git(p, &["merge", "-q", "--squash", "a"]);
        git(p, &["commit", "-q", "-m", "a (#1)"]);
    }

    #[test]
    fn a_squashed_branch_leaves_its_stack() {
        let repo = temp_repo();
        let p = repo.path();
        let [a, _, _] = stack(p);
        git(p, &["switch", "-q", "a"]);
        // Deux commits, dont le second reprend le premier : les rejouer sur `main` serait un conflit.
        commit_file(p, "a.txt", "2\n");
        git(p, &["rebase", "-q", "--onto", "a", &a, "b"]);
        git(p, &["rebase", "-q", "--onto", "b", "c~1", "c"]);
        assert!(!stack_exit(p, "a", None).unwrap().merged);
        squash_a_into_main(p);
        let exit = stack_exit(p, "a", None).unwrap();
        assert!(exit.merged && !exit.contained);
        assert_eq!(exit.onto_short, "main");
        let above: Vec<_> = exit.above.iter().map(|b| (b.name.as_str(), b.direct)).collect();
        assert_eq!(above, [("b", true), ("c", false)]);

        // Depuis main : aucun checkout.
        let done = unstack(p, "a", &exit.onto, false).unwrap();
        assert!(done.branches.len() == 2 && done.branches.iter().all(|r| r.conflict.is_none()));
        assert_eq!(git(p, &["rev-parse", "b~1", "c~1"]), git(p, &["rev-parse", "main", "b"]));
        assert_eq!(git(p, &["log", "--format=%s", "main..c"]).lines().count(), 2);
    }

    #[test]
    fn leaving_a_stack_from_one_of_its_branches() {
        let repo = temp_repo();
        let p = repo.path();
        stack(p);
        git(p, &["switch", "-q", "-c", "d", "a"]);
        commit_file(p, "d.txt", "d\n");
        squash_a_into_main(p);
        // Sur b : c est au-dessus, d à part.
        git(p, &["switch", "-q", "b"]);
        let done = unstack(p, "a", "refs/heads/main", false).unwrap();
        assert!(!done.result.conflicts);
        let mut moved: Vec<_> = done.branches.iter().map(|r| r.branch.as_str()).collect();
        moved.sort();
        assert_eq!(moved, ["b", "c", "d"]);
        assert_eq!(git(p, &["rev-parse", "b~1", "c~1", "d~1"]), git(p, &["rev-parse", "main", "b", "main"]));
        assert_eq!(git(p, &["status", "--porcelain"]), "");
    }

    #[test]
    fn leaving_a_stack_keeps_the_commits_shared_with_the_current_branch() {
        let repo = temp_repo();
        let p = repo.path();
        let [_, b, _] = stack(p);
        // e part de b, sous la courante c ; g d'un commit de c qui n'a pas de branche.
        git(p, &["switch", "-q", "-c", "e", &b]);
        commit_file(p, "e.txt", "e\n");
        git(p, &["switch", "-q", "-c", "g", "c"]);
        commit_file(p, "g.txt", "g\n");
        git(p, &["switch", "-q", "c"]);
        commit_file(p, "c2.txt", "c\n");
        squash_a_into_main(p);
        git(p, &["switch", "-q", "c"]);
        // Une seconde passe après le rebase : b rejouée une deuxième fois serait un autre commit.
        let hooks = p.join(".git/hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        std::fs::write(hooks.join("post-rewrite"), "#!/bin/sh\nsleep 2\n").unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(hooks.join("post-rewrite"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let done = unstack(p, "a", "refs/heads/main", false).unwrap();
        assert!(done.left.is_empty() && done.branches.len() == 4);
        assert_eq!(git(p, &["rev-parse", "b~1", "c~2", "e~1", "g~1"]), git(p, &["rev-parse", "main", "b", "b", "c~1"]));
    }

    #[test]
    fn a_conflict_moves_nothing_else_so_that_aborting_restores_the_stack() {
        let repo = temp_repo();
        let p = repo.path();
        let [_, b, c] = stack(p);
        git(p, &["switch", "-q", "-c", "d", "a"]);
        commit_file(p, "d.txt", "d\n");
        let d = git(p, &["rev-parse", "d"]);
        squash_a_into_main(p);
        commit_file(p, "b.txt", "autre\n");
        git(p, &["switch", "-q", "b"]);
        let done = unstack(p, "a", "refs/heads/main", false).unwrap();
        assert!(done.result.conflicts && done.branches.is_empty());
        let mut left = done.left;
        left.sort();
        assert_eq!(left, ["c", "d"]);
        abort_operation(p).unwrap();
        assert_eq!(git(p, &["rev-parse", "b", "c", "d"]), [b, c, d].join("\n"));
    }

    #[test]
    fn a_branch_with_a_merge_is_said_and_left_in_place() {
        let repo = temp_repo();
        let p = repo.path();
        stack(p);
        // « Mettre à jour » la PR de b : a, qui a avancé, y est mergée.
        git(p, &["switch", "-q", "a"]);
        commit_file(p, "a2.txt", "a\n");
        git(p, &["switch", "-q", "b"]);
        git(p, &["merge", "-q", "--no-edit", "a"]);
        let b = git(p, &["rev-parse", "b"]);
        squash_a_into_main(p);
        let above = stack_exit(p, "a", None).unwrap().above;
        assert_eq!(above, [ExitBranch { name: "b".into(), elsewhere: false, direct: true, merges: true }]);
        assert!(unstack(p, "a", "refs/heads/main", false).unwrap().branches.is_empty());
        assert_eq!(git(p, &["rev-parse", "b"]), b);
        // Un vrai merge : rien à rejouer, elle compte comme les autres (la cible de sa PR change).
        git(p, &["merge", "-q", "--no-edit", "a"]);
        let exit = stack_exit(p, "a", None).unwrap();
        assert!(exit.contained && exit.above.len() == 1 && !exit.above[0].merges);
    }

    #[test]
    fn a_refused_rebase_leaves_the_whole_stack_in_place() {
        let repo = temp_repo();
        let p = repo.path();
        stack(p);
        git(p, &["switch", "-q", "-c", "d", "a"]);
        commit_file(p, "d.txt", "d\n");
        let d = git(p, &["rev-parse", "d"]);
        squash_a_into_main(p);
        git(p, &["switch", "-q", "b"]);
        std::fs::write(p.join("b.txt"), "modifié\n").unwrap();
        assert_eq!(unstack(p, "a", "refs/heads/main", false).unwrap_err(), "local_changes_conflict");
        assert_eq!(git(p, &["rev-parse", "d"]), d);
    }

    #[test]
    fn leaving_the_middle_of_a_stack_goes_to_the_branch_below() {
        let repo = temp_repo();
        let p = repo.path();
        stack(p);
        // Sans remote : la locale, et non main, qui n'a pas les commits de a.
        assert_eq!(stack_exit(p, "b", None).unwrap().onto, "refs/heads/a");
        let server = tempfile::tempdir().unwrap();
        git(server.path(), &["init", "-q", "--bare"]);
        git(p, &["remote", "add", "origin", server.path().to_str().unwrap()]);
        git(p, &["push", "-q", "origin", "main", "a", "b"]);
        assert_eq!(stack_exit(p, "b", None).unwrap().onto, "refs/remotes/origin/a");
        // a suit la principale (`git switch -c a origin/main`) : ce n'est pas a sur le serveur.
        git(p, &["branch", "-q", "--set-upstream-to", "origin/main", "a"]);
        assert_eq!(stack_exit(p, "b", None).unwrap().onto, "refs/heads/a");
        // a et b mergées toutes les deux : c va sur la principale.
        git(p, &["switch", "-q", "main"]);
        git(p, &["merge", "-q", "--squash", "b"]);
        git(p, &["commit", "-q", "-m", "a et b"]);
        git(p, &["push", "-q", "origin", "main"]);
        assert_eq!(stack_exit(p, "b", None).unwrap().onto, "refs/remotes/origin/main");
    }

    #[test]
    fn leaving_a_stack_after_a_real_merge_replays_nothing() {
        let repo = temp_repo();
        let p = repo.path();
        let [_, b, _] = stack(p);
        git(p, &["switch", "-q", "main"]);
        git(p, &["merge", "-q", "--no-ff", "--no-edit", "a"]);
        let exit = stack_exit(p, "a", None).unwrap();
        assert!(exit.contained && exit.above.len() == 2);
        assert!(unstack(p, "a", &exit.onto, false).unwrap().branches.is_empty());
        assert_eq!(git(p, &["rev-parse", "b"]), b);
        assert_eq!(stack_exit(p, "main", None).unwrap_err(), "stack_no_trunk");
    }

    #[test]
    fn the_main_branch_is_never_part_of_a_stack() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "f.txt", "1\n");
        git(p, &["branch", "-M", "develop"]);
        git(p, &["branch", "main"]);
        git(p, &["branch", "autre"]);
        git(p, &["remote", "add", "origin", "https://exemple.invalid/x.git"]);
        git(p, &["update-ref", "refs/remotes/origin/develop", "HEAD"]);
        git(p, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"]);
        // Branche neuve, sans commit à elle, puis un amend.
        git(p, &["switch", "-q", "-c", "neuve"]);
        let old = git(p, &["rev-parse", "HEAD"]);
        git(p, &["commit", "-q", "--amend", "-m", "autre message"]);
        let new = git(p, &["rev-parse", "HEAD"]);
        assert_eq!(names(stack_behind(p, &old, &new).unwrap()), ["autre"]);
    }

    #[test]
    fn restack_moves_branches_inside_and_leaves_conflicts_and_worktrees() {
        let repo = temp_repo();
        let p = repo.path();
        let [a, _, old] = stack(p);
        // Sur c : le message du commit de a change, a et b suivent.
        reword(p, &a, "a renommé", false).unwrap();
        let new = git(p, &["rev-parse", "HEAD"]);
        assert_eq!(names(stack_behind(p, &old, &new).unwrap()), ["a", "b"]);
        restack(p, &old, &new, &["a".into(), "b".into()]).unwrap();
        assert_eq!(git(p, &["rev-parse", "c~1", "c~2"]), git(p, &["rev-parse", "b", "a"]));

        // b touche la même ligne que le nouvel a : ni b ni c ne bougent, d si.
        git(p, &["switch", "-q", "b"]);
        commit_file(p, "a.txt", "de b\n");
        git(p, &["switch", "-q", "-c", "d", "a"]);
        commit_file(p, "d.txt", "d\n");
        git(p, &["switch", "-q", "a"]);
        let old = git(p, &["rev-parse", "HEAD"]);
        std::fs::write(p.join("a.txt"), "de a\n").unwrap();
        git(p, &["commit", "-q", "-a", "--amend", "--no-edit"]);
        let new = git(p, &["rev-parse", "HEAD"]);
        let b = git(p, &["rev-parse", "b"]);
        let done = restack(p, &old, &new, &["b".into(), "d".into()]).unwrap();
        assert_eq!(done[0].conflict.as_ref().unwrap().files, ["a.txt"]);
        assert_eq!(done[1], Restacked { branch: "d".into(), conflict: None });
        assert_eq!(git(p, &["rev-parse", "b"]), b);
        assert_eq!(git(p, &["rev-parse", "d~1"]), new);

        // Extraite dans un autre worktree : dite, jamais déplacée.
        let tmp = tempfile::tempdir().unwrap();
        git(p, &["worktree", "add", "-q", &tmp.path().join("w").to_string_lossy(), "b"]);
        assert_eq!(names(stack_behind(p, &old, &new).unwrap()), ["b ailleurs", "c"]);
        assert_eq!(restack(p, &old, &new, &["b".into()]).unwrap_err(), "stack_stale");
    }

    #[test]
    fn restack_follows_a_branch_from_the_middle_and_skips_symbolic_refs() {
        let repo = temp_repo();
        let p = repo.path();
        let [a, _, old] = stack(p);
        git(p, &["switch", "-q", "-c", "d", "a"]);
        commit_file(p, "d.txt", "d\n");
        git(p, &["symbolic-ref", "refs/heads/alias", "refs/heads/b"]);
        git(p, &["switch", "-q", "c"]);
        reword(p, &a, "a renommé", false).unwrap();
        let new = git(p, &["rev-parse", "HEAD"]);
        let list = names(stack_behind(p, &old, &new).unwrap());
        assert_eq!(list, ["a", "b", "d"]);
        let done = restack(p, &old, &new, &list).unwrap();
        assert!(done.iter().all(|r| r.conflict.is_none()));
        assert_eq!(git(p, &["rev-parse", "c~1", "c~2", "d~1"]), git(p, &["rev-parse", "b", "a", "a"]));
        assert_eq!(git(p, &["show", "refs/heads/d:d.txt"]), "d");
        assert_eq!(git(p, &["rev-parse", "alias"]), git(p, &["rev-parse", "b"]));
    }

    #[test]
    fn restack_leaves_a_branch_being_rebased_in_another_worktree() {
        let repo = temp_repo();
        let p = repo.path();
        let [old, _, _] = stack(p);
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "b.txt", "de main\n");
        git(p, &["switch", "-q", "a"]);
        let tmp = tempfile::tempdir().unwrap();
        let w = tmp.path().join("w");
        git(p, &["worktree", "add", "-q", &w.to_string_lossy(), "b"]);
        // Arrêté sur un conflit : HEAD y est détachée, mais b sera déplacée à la fin.
        assert!(rebase_onto(&w, "refs/heads/main", false).unwrap().conflicts);
        git(p, &["commit", "-q", "--amend", "-m", "a renommé"]);
        let new = git(p, &["rev-parse", "HEAD"]);
        assert_eq!(names(stack_behind(p, &old, &new).unwrap()), ["b ailleurs", "c"]);
        assert_eq!(restack(p, &old, &new, &["b".into()]).unwrap_err(), "stack_stale");
    }

    #[test]
    fn reword_of_a_pushed_commit_needs_consent() {
        let (_origin, a) = with_remote();
        let p = a.path();
        let head = git(p, &["rev-parse", "HEAD"]).trim().to_string();
        assert_eq!(reword(p, &head, "autre", false).unwrap_err(), "reword_pushed");
        assert_eq!(git(p, &["rev-parse", "HEAD"]).trim(), head);
        reword(p, &head, "autre", true).unwrap();
        assert_eq!(git(p, &["log", "-1", "--format=%s"]).trim(), "autre");
    }

    #[test]
    fn squash_contiguous_commits() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        commit_file(p, "b.txt", "b\n");
        let b = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "c.txt", "c\n");
        let c = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "d.txt", "d\n");
        let d = git(p, &["rev-parse", "HEAD"]);
        let count = |p: &Path| git(p, &["rev-list", "--count", "HEAD"]).trim().parse::<u32>().unwrap();
        // Pas contigus, ou dans le mauvais ordre : refusé.
        assert_eq!(squash(p, &[d.clone(), b.clone()], "x", false, true).unwrap_err(), "squash_not_contiguous");
        assert_eq!(squash(p, &[c.clone(), b.clone()], " ", false, true).unwrap_err(), "empty_message");
        // Au milieu de la branche : d rejoué sur le commit réuni, avec une modification locale.
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        let r = squash(p, &[c.clone(), b.clone()], "b et c", false, true).unwrap();
        assert!(!r.conflicts);
        assert_eq!(count(p), 3);
        assert_eq!(git(p, &["log", "--format=%s", "-n", "2"]).lines().collect::<Vec<_>>(), [git(p, &["log", "-1", "--format=%s", &d]).trim(), "b et c"]);
        assert!(p.join("b.txt").exists() && p.join("c.txt").exists() && p.join("d.txt").exists());
        assert_eq!(read(p, "a.txt"), "local\n");
        // En haut de la branche : HEAD et le commit d'avant.
        git(p, &["checkout", "-q", "--", "a.txt"]);
        let top: Vec<String> = git(p, &["rev-list", "-n", "2", "HEAD"]).lines().map(str::to_string).collect();
        squash(p, &top, "tout", false, true).unwrap();
        assert_eq!(count(p), 2);
        assert_eq!(git(p, &["log", "-1", "--format=%s"]).trim(), "tout");
        assert!(git(p, &["status", "--porcelain"]).trim().is_empty());
    }

    #[test]
    fn revert_several_commits() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a
");
        commit_file(p, "b.txt", "b
");
        let b = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "c.txt", "c
");
        let c = git(p, &["rev-parse", "HEAD"]);
        // Du plus récent au plus ancien : deux commits d'annulation.
        assert_eq!(revert(p, &[c.clone(), b.clone()], true).unwrap(), OpResult::default());
        assert!(!p.join("b.txt").exists() && !p.join("c.txt").exists());
        assert!(git(p, &["log", "--format=%s", "-n", "1"]).starts_with("Revert"));
        // Déjà annulé : sauté sans erreur ni commit vide.
        let before = git(p, &["rev-parse", "HEAD"]);
        assert_eq!(revert(p, &[c], true).unwrap(), OpResult::default());
        assert_eq!(git(p, &["rev-parse", "HEAD"]), before);
        assert_eq!(operation(p), None);
    }

    #[test]
    fn cherry_pick_several_commits() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["checkout", "-q", "-b", "autre"]);
        commit_file(p, "b.txt", "b\n");
        let b = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "c.txt", "c\n");
        let c = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "a modifié\n");
        let conflict = git(p, &["rev-parse", "HEAD"]);
        git(p, &["checkout", "-q", "main"]);
        // Déjà appliqué sur main : sauté sans erreur.
        git(p, &["cherry-pick", &b]);
        std::fs::write(p.join("local.txt"), "garde\n").unwrap();
        let r = cherry_pick(p, &[b.clone(), c.clone()], true).unwrap();
        assert_eq!(r, OpResult::default());
        assert!(p.join("c.txt").exists());
        assert_eq!(read(p, "local.txt"), "garde\n");
        assert_eq!(git(p, &["log", "--format=%s", "-n", "3"]).lines().count(), 3);
        // Modifications locales sur un fichier touché par le second commit : refusé, puis
        // refait avec l'auto-stash (le premier, déjà appliqué, est sauté au nouvel essai).
        commit_file(p, "d.txt", "d
");
        git(p, &["checkout", "-q", "autre"]);
        commit_file(p, "e.txt", "e
");
        let e = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "d.txt", "d autre
");
        let d = git(p, &["rev-parse", "HEAD"]);
        git(p, &["checkout", "-q", "main"]);
        std::fs::write(p.join("d.txt"), "d local
").unwrap();
        assert_eq!(cherry_pick(p, &[e.clone(), d.clone()], false).unwrap_err(), "local_changes_conflict");
        assert!(!git_dir(p).unwrap().join("sequencer").exists());
        let r = cherry_pick(p, &[e, d], true).unwrap();
        assert!(r.stashed);
        assert_eq!(git(p, &["log", "--format=%s", "-n", "1"]).trim(), git(p, &["log", "--format=%s", "-n", "1", "autre"]).trim());
        git(p, &["reset", "-q", "--hard"]);
        git(p, &["stash", "clear"]);
        // Conflit : le cherry-pick reste en cours.
        let _ = std::fs::remove_file(p.join("local.txt"));
        commit_file(p, "a.txt", "a sur main\n");
        let r = cherry_pick(p, &[conflict], true).unwrap();
        assert!(r.conflicts);
        assert_eq!(operation(p), Some("cherry-pick"));
        assert_eq!(cherry_pick(p, &[c.clone()], true).unwrap_err(), "operation_in_progress");
        abort_operation(p).unwrap();
        assert_eq!(cherry_pick(p, &[], true).unwrap_err(), "no_commits");
    }

    #[test]
    fn stash_list_apply_and_drop() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a
");
        std::fs::write(p.join("a.txt"), "un
").unwrap();
        git(p, &["stash", "push", "-q", "-m", "premier"]);
        std::fs::write(p.join("b.txt"), "b
").unwrap();
        git(p, &["stash", "push", "-q", "-u", "-m", "second"]);
        let list = list_stashes(p).unwrap();
        assert_eq!(list.iter().map(|s| s.message.as_str()).collect::<Vec<_>>(), ["On main: second", "On main: premier"]);
        assert_eq!(list[0].base.len(), 40);
        // Le plus ancien, gardé dans la pile.
        stash_apply(p, &list[1].sha, false).unwrap();
        assert_eq!(std::fs::read_to_string(p.join("a.txt")).unwrap(), "un
");
        assert_eq!(stash_count(p), 2);
        git(p, &["checkout", "-q", "--", "a.txt"]);
        // Le second, retiré : il était au-dessus, le premier devient stash@{0}.
        stash_apply(p, &list[0].sha, true).unwrap();
        assert!(p.join("b.txt").exists());
        assert_eq!(list_stashes(p).unwrap().len(), 1);
        // Renommé : même commit, nouveau message, branche gardée ; un seul exemplaire.
        stash_rename(p, &list[1].sha, "renommé").unwrap();
        assert_eq!(list_stashes(p).unwrap().iter().map(|s| (s.sha.as_str(), s.message.as_str())).collect::<Vec<_>>(), [(list[1].sha.as_str(), "On main: renommé")]);
        assert_eq!(stash_rename(p, &list[1].sha, " ").unwrap_err(), "stash_message_invalid");
        // Le premier, sur une branche à lui : extraite, le stash appliqué puis retiré.
        git(p, &["checkout", "-q", "--", "."]);
        std::fs::remove_file(p.join("b.txt")).unwrap();
        stash_branch(p, &list[1].sha, "reprise").unwrap();
        assert_eq!(run(Some(p), &["branch", "--show-current"]).unwrap().trim(), "reprise");
        assert_eq!(std::fs::read_to_string(p.join("a.txt")).unwrap(), "un
");
        assert_eq!(stash_count(p), 0);
        assert_eq!(stash_drop(p, &list[1].sha).unwrap_err(), "stash_missing");
        assert_eq!(stash_branch(p, &list[1].sha, "x").unwrap_err(), "stash_missing");
    }

    #[test]
    fn stash_pop_and_count() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        assert_eq!(stash_pop(p).unwrap_err(), "no_stash");
        assert_eq!(stash_info(p).1, None);
        std::fs::write(p.join("a.txt"), "b\n").unwrap();
        git(p, &["stash", "push", "-q"]);
        assert_eq!(stash_count(p), 1);
        assert_eq!(stash_info(p).1, None, "stash fait à la main : pas de bandeau");
        // Un auto-stash au-dessus : compté, et proposé ; l'autre en dessous ne l'est pas.
        std::fs::write(p.join("a.txt"), "x\n").unwrap();
        git(p, &["stash", "push", "-q", "-m", &format!("{AUTOSTASH_PREFIX}main")]);
        let (count, auto) = stash_info(p);
        assert_eq!((count, auto.map(|a| a.message)), (2, Some(format!("{AUTOSTASH_PREFIX}main"))));
        git(p, &["stash", "drop", "-q"]);
        assert_eq!(stash_pop(p).unwrap(), OpResult::default());
        assert_eq!((stash_count(p), read(p, "a.txt").as_str()), (0, "b\n"));

        // Un fichier remis depuis le stash, sans le réappliquer.
        git(p, &["stash", "push", "-q"]);
        let top = git(p, &["rev-parse", "refs/stash"]);
        std::fs::write(p.join("b.txt"), "local\n").unwrap();
        git(p, &["stash", "push", "-q", "-u"]);
        let with_untracked = git(p, &["rev-parse", "refs/stash"]);
        stash_restore_file(p, &top, "a.txt", false).unwrap();
        assert_eq!(read(p, "a.txt"), "b\n");
        stash_restore_file(p, &with_untracked, "b.txt", true).unwrap();
        assert_eq!(read(p, "b.txt"), "local\n");
        assert_eq!(stash_count(p), 2);
        assert_eq!(stash_restore_file(p, &top, "../x", false).unwrap_err(), "invalid_path");
        git(p, &["stash", "drop", "-q"]);
        std::fs::remove_file(p.join("b.txt")).unwrap();
        git(p, &["checkout", "-q", "--", "a.txt"]);
        git(p, &["stash", "pop", "-q"]);

        // Conflit : annoncé avant, puis le stash est gardé.
        git(p, &["stash", "push", "-q"]);
        assert!(stash_conflicts(p, None).unwrap().is_empty());
        commit_file(p, "a.txt", "c\n");
        commit_file(p, "z.txt", "z\n");
        let top = git(p, &["rev-parse", "refs/stash"]);
        assert_eq!(stash_conflicts(p, None).unwrap(), ["a.txt"]);
        assert_eq!(stash_conflicts(p, Some(&top)).unwrap(), ["a.txt"]);
        assert_eq!(stash_pop(p).unwrap(), OpResult { stash_kept: true, ..Default::default() });
        assert_eq!(stash_count(p), 1);
    }

    #[test]
    fn detached_checkout() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        let first = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "a.txt", "b\n");
        checkout_detached(p, &first, true).unwrap();
        assert_eq!(current_branch(p), None);
        assert_eq!(git(p, &["rev-parse", "HEAD"]), first);
        assert_eq!(checkout_detached(p, "--help", true).unwrap_err(), "invalid_start_point");
    }

    #[test]
    fn fast_forward_of_another_branch_without_checkout() {
        let (remote, a) = with_remote();
        let p = a.path();
        git(p, &["switch", "-q", "-c", "travail"]);
        // Le distant avance sur `main` (second clone).
        let b = clone_of(remote.path());
        commit_file(b.path(), "g.txt", "g\n");
        git(b.path(), &["push", "-q"]);
        git(p, &["fetch", "-q"]);
        assert!(fast_forward_branch(p, "main").unwrap());
        assert_eq!(git(p, &["rev-parse", "main"]), git(p, &["rev-parse", "origin/main"]));
        assert_eq!(current_branch(p).as_deref(), Some("travail"));
        assert_eq!(fast_forward_branch(p, "travail").unwrap_err(), "same_branch");
        assert!(!fast_forward_branch(p, "main").unwrap(), "déjà à jour");

        // Divergé : refusé, rien ne bouge.
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "local.txt", "l\n");
        let local = git(p, &["rev-parse", "main"]);
        // En avance seulement : rien à tirer, pas une divergence.
        git(p, &["switch", "-q", "travail"]);
        assert!(!fast_forward_branch(p, "main").unwrap());
        assert_eq!(git(p, &["rev-parse", "main"]), local);
        commit_file(b.path(), "h.txt", "h\n");
        git(b.path(), &["push", "-q"]);
        git(p, &["fetch", "-q"]);
        git(p, &["switch", "-q", "travail"]);
        assert_eq!(fast_forward_branch(p, "main").unwrap_err(), "not_fast_forward");
        assert_eq!(git(p, &["rev-parse", "main"]), local);
    }

    #[test]
    fn push_and_upstream_of_another_branch() {
        let (remote, a) = with_remote();
        let p = a.path();
        git(p, &["switch", "-q", "-c", "autre"]);
        commit_file(p, "x.txt", "x\n");
        git(p, &["switch", "-q", "main"]);
        push_branch(p, "autre", false, None).unwrap();
        assert_eq!(git(remote.path(), &["--git-dir=.", "rev-parse", "autre"]), git(p, &["rev-parse", "autre"]));
        assert_eq!(git(p, &["rev-parse", "--abbrev-ref", "autre@{u}"]), "origin/autre");
        assert_eq!(current_branch(p).as_deref(), Some("main"));

        set_upstream(p, "autre", None).unwrap();
        assert!(run(Some(p), &["rev-parse", "--abbrev-ref", "autre@{u}"]).is_err());
        set_upstream(p, "autre", None).unwrap();
        set_upstream(p, "autre", Some("origin/main")).unwrap();
        assert_eq!(git(p, &["rev-parse", "--abbrev-ref", "autre@{u}"]), "origin/main");
        assert_eq!(set_upstream(p, "autre", Some("origin/nulle-part")).unwrap_err(), "branch_not_found");
    }

    #[test]
    fn summary_gives_the_last_fetch() {
        let (_remote, a) = with_remote();
        let p = a.path();
        assert_eq!(crate::git::summary(p).unwrap().last_fetch, None);
        fetch(p).unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        let at = crate::git::summary(p).unwrap().last_fetch.unwrap();
        assert!(at + 60 > now && at <= now + 1);
    }

    #[test]
    fn set_branch_tip_for_undo() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a
");
        let first = git(p, &["rev-parse", "HEAD"]);
        commit_file(p, "b.txt", "b
");
        let second = git(p, &["rev-parse", "HEAD"]);

        // Courante, soft : le commit annulé, ses modifications indexées.
        set_branch_tip(p, Some("main"), Some(&second), Some(&first), "soft").unwrap();
        assert_eq!(git(p, &["rev-parse", "HEAD"]), first);
        assert_eq!(git(p, &["diff", "--cached", "--name-only"]), "b.txt");
        // Plus sur `second` : refusé.
        assert_eq!(set_branch_tip(p, Some("main"), Some(&second), Some(&first), "soft").unwrap_err(), "undo_stale");
        set_branch_tip(p, Some("main"), Some(&first), Some(&second), "soft").unwrap();
        assert_eq!(git(p, &["status", "--porcelain"]), "");

        // Courante, keep : modification sans rapport gardée ; en conflit, refusé sans rien toucher.
        std::fs::write(p.join("a.txt"), "local
").unwrap();
        set_branch_tip(p, Some("main"), Some(&second), Some(&first), "keep").unwrap();
        assert_eq!(read(p, "a.txt"), "local
");
        assert!(!p.join("b.txt").exists());
        set_branch_tip(p, Some("main"), Some(&first), Some(&second), "keep").unwrap();
        std::fs::write(p.join("b.txt"), "local
").unwrap();
        assert_eq!(set_branch_tip(p, Some("main"), Some(&second), Some(&first), "keep").unwrap_err(), "undo_local_changes");
        assert_eq!(git(p, &["rev-parse", "HEAD"]), second);
        git(p, &["checkout", "--", "."]);

        // Autre branche : recréée, déplacée, supprimée ; jamais si elle a bougé.
        set_branch_tip(p, Some("autre"), None, Some(&first), "keep").unwrap();
        assert_eq!(git(p, &["rev-parse", "autre"]), first);
        assert_eq!(set_branch_tip(p, Some("autre"), None, Some(&first), "keep").unwrap_err(), "undo_stale");
        set_branch_tip(p, Some("autre"), Some(&first), Some(&second), "keep").unwrap();
        assert_eq!(git(p, &["rev-parse", "autre"]), second);
        set_branch_tip(p, Some("autre"), Some(&second), None, "keep").unwrap();
        assert!(!local_exists(p, "autre"));

        // HEAD détachée.
        git(p, &["switch", "-q", "--detach", &second]);
        set_branch_tip(p, None, Some(&second), Some(&first), "keep").unwrap();
        assert_eq!(git(p, &["rev-parse", "HEAD"]), first);
        assert_eq!(current_branch(p), None);
    }

    #[test]
    fn move_another_branch_to_a_commit() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a
");
        let first = git(p, &["rev-parse", "HEAD"]);
        git(p, &["branch", "autre"]);
        commit_file(p, "b.txt", "b
");
        let second = git(p, &["rev-parse", "HEAD"]);
        move_branch(p, "autre", &second).unwrap();
        assert_eq!(git(p, &["rev-parse", "autre"]), second);
        move_branch(p, "autre", &first).unwrap();
        assert_eq!(git(p, &["rev-parse", "autre"]), first);
        assert_eq!(move_branch(p, "main", &first).unwrap_err(), "same_branch");
        assert_eq!(move_branch(p, "nulle-part", &first).unwrap_err(), "branch_not_found");
    }

    #[test]
    fn merge_a_branch_into_the_current_one() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["switch", "-q", "-c", "feature"]);
        commit_file(p, "b.txt", "b\n");
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "c.txt", "c\n");
        // Modification locale sans rapport : gardée telle quelle.
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        assert_eq!(merge_branch(p, "refs/heads/feature", true).unwrap(), OpResult::default());
        assert_eq!(git(p, &["rev-list", "--parents", "-n", "1", "HEAD"]).split_whitespace().count(), 3);
        assert_eq!(read(p, "b.txt"), "b\n");
        assert_eq!(read(p, "a.txt"), "local\n");
        assert_eq!(merge_branch(p, "refs/heads/main", true).unwrap_err(), "same_branch");
        assert_eq!(merge_branch(p, "refs/tags/x", true).unwrap_err(), "branch_not_found");
    }

    #[test]
    fn merge_can_skip_the_hooks() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["switch", "-q", "-c", "feature"]);
        commit_file(p, "b.txt", "b\n");
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "c.txt", "c\n");
        // Hook commit-msg qui échoue toujours (husky sans `npm`) : le merge est annulé.
        let hooks = p.join(".git").join("hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        std::fs::write(hooks.join("commit-msg"), "#!/bin/sh\necho 'npm: command not found' >&2\nexit 127\n").unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(hooks.join("commit-msg"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let before = git(p, &["rev-parse", "HEAD"]);
        assert!(merge_branch(p, "refs/heads/feature", false).is_err());
        assert_eq!(git(p, &["rev-parse", "HEAD"]), before);
        assert_eq!(operation(p), None);
        assert_eq!(merge_branch_with(p, "refs/heads/feature", false, true).unwrap(), OpResult::default());
        assert_eq!(git(p, &["rev-list", "--parents", "-n", "1", "HEAD"]).split_whitespace().count(), 3);
    }

    #[test]
    fn merge_conflict_stays_in_progress() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["switch", "-q", "-c", "feature"]);
        commit_file(p, "a.txt", "feature\n");
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "a.txt", "main\n");
        let r = merge_branch(p, "refs/heads/feature", true).unwrap();
        assert!(r.conflicts);
        assert_eq!(operation(p), Some("merge"));
        assert_eq!(merge_branch(p, "refs/heads/feature", true).unwrap_err(), "operation_in_progress");
    }

    #[test]
    fn rebase_the_current_branch_onto_another() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a\n");
        git(p, &["switch", "-q", "-c", "feature"]);
        commit_file(p, "b.txt", "b\n");
        git(p, &["switch", "-q", "main"]);
        commit_file(p, "c.txt", "c\n");
        git(p, &["switch", "-q", "feature"]);
        // Copie sale : git refuse le rebase, l'auto-stash la met de côté puis la réapplique.
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        let r = rebase_onto(p, "refs/heads/main", true).unwrap();
        assert_eq!(r, OpResult { stashed: true, stash_kept: false, conflicts: false, stopped: false });
        assert_eq!(git(p, &["rev-parse", "HEAD~1"]), git(p, &["rev-parse", "main"]));
        assert_eq!(read(p, "a.txt"), "local\n");
        // Déjà à jour : rien à faire, même avec la copie sale.
        assert_eq!(rebase_onto(p, "refs/heads/main", false).unwrap(), OpResult::default());
    }
}
