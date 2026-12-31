//! Ce que des agents ont fait GitGR fermé, pour l'annuler une fois l'app ouverte (Ctrl+Z).
//!
//! Même principe que l'app (`src/lib/undo.ts`) : l'état des branches locales et de HEAD avant et
//! après chaque action qui les déplace. Le relais les note, un fichier par dépôt, sous le verrou de
//! celui-ci ; l'app les lit à l'ouverture du dépôt. Une entrée ne vaut que si le dépôt est encore
//! dans l'état qu'elle a laissé : rien à effacer après une annulation, elle ne correspond plus.

use crate::agent_write::Write;
use crate::git::{run, run_input};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Actions gardées par dépôt, comme dans l'app.
const LIMIT: usize = 50;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    head: Option<String>,
    head_branch: Option<String>,
    /// Branches locales (nom → commit). Dans une entrée : seulement celles que l'action a changées.
    branches: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Entry {
    /// Clé de traduction (`undo.label.*`).
    label: String,
    before: Snapshot,
    after: Snapshot,
    /// Un commit : ses modifications redeviennent indexées.
    soft: bool,
    agent: String,
}

pub fn snapshot(root: &Path) -> Result<Snapshot, String> {
    let out = run(Some(root), &["for-each-ref", "--format=%(refname:short)%00%(objectname)", "refs/heads"])?;
    Ok(Snapshot {
        head: run(Some(root), &["rev-parse", "-q", "--verify", "HEAD"]).ok(),
        head_branch: crate::branches::current_branch(root),
        branches: out.lines().filter_map(|l| l.split_once('\0')).map(|(name, sha)| (name.into(), sha.into())).collect(),
    })
}

/// Libellé d'une action qui s'annule ; les mêmes que l'app ouverte (`queueOf`, store/agents.ts).
fn label(action: &Write) -> Option<&'static str> {
    Some(match action {
        Write::Commit { amend: true, .. } => "amend",
        Write::Commit { .. } => "commit",
        Write::Pull { .. } => "pull",
        Write::Checkout { .. } => "checkout",
        Write::CreateBranch { .. } => "newBranch",
        Write::DeleteBranch { remote: false, .. } => "deleteBranch",
        Write::Merge { .. } => "merge",
        Write::Rebase { .. } => "rebase",
        Write::Reset { .. } => "reset",
        Write::CherryPick { .. } => "cherryPick",
        _ => return None,
    })
}

/// Le dépôt (`now`) est-il encore dans l'état laissé par cette entrée ?
fn fits(now: &Snapshot, e: &Entry) -> bool {
    let names = e.before.branches.keys().chain(e.after.branches.keys());
    now.head == e.after.head && now.head_branch == e.after.head_branch && names.into_iter().all(|n| now.branches.get(n) == e.after.branches.get(n))
}

fn file(dir: &Path, root: &Path) -> PathBuf {
    let lock = crate::locks::repo(dir, root);
    dir.join("agent-undo").join(lock.file_name().unwrap_or_default()).with_extension("json")
}

/// Entrées encore annulables dans l'état `now`, la plus ancienne d'abord.
fn left(path: &Path, now: &Snapshot) -> Vec<Entry> {
    let mut entries: Vec<Entry> = std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    while entries.last().is_some_and(|e| !fits(now, e)) {
        entries.pop();
    }
    entries
}

/// Note une action qui vient de finir ; `before` : l'état lu juste avant. Rien si elle n'a rien
/// déplacé, ou si elle s'est arrêtée sur des conflits.
pub fn record(dir: &Path, root: &Path, agent: &str, action: &Write, mut before: Snapshot) -> Result<(), String> {
    let Some(label) = label(action) else { return Ok(()) };
    if crate::branches::operation(root).is_some() {
        return Ok(());
    }
    let mut after = snapshot(root)?;
    if after == before {
        return Ok(());
    }
    let path = file(dir, root);
    // Une action plus ancienne ne s'annule qu'après celle-ci : elle doit mener à `before`.
    let mut entries = left(&path, &before);
    let same: Vec<String> = before.branches.iter().filter(|(n, sha)| after.branches.get(*n) == Some(sha)).map(|(n, _)| n.clone()).collect();
    for name in &same {
        before.branches.remove(name);
        after.branches.remove(name);
    }
    entries.push(Entry { label: label.into(), before, after, soft: matches!(action, Write::Commit { .. }), agent: agent.into() });
    let start = entries.len().saturating_sub(LIMIT);
    let text = serde_json::to_string(&entries[start..]).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(path.parent().unwrap_or(dir)).map_err(|e| e.to_string())?;
    // Remplacé d'un coup : l'app ne lit jamais un fichier à moitié écrit.
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, text).and_then(|()| std::fs::rename(&temp, &path)).map_err(|e| e.to_string())
}

/// Actions d'agents faites GitGR fermé et encore annulables, la plus ancienne d'abord.
pub fn read(dir: &Path, root: &Path) -> Result<Vec<Entry>, String> {
    let path = file(dir, root);
    if !path.exists() {
        return Ok(vec![]);
    }
    reachable(root, left(&path, &snapshot(root)?))
}

/// Écarte ce qui mène à un commit que git a effacé depuis (`git gc`, dépôt recloné) : le fichier
/// reste, pas les commits que plus rien ne tient. Avec toutes les entrées d'avant, qu'on
/// n'atteint qu'en passant par là.
fn reachable(root: &Path, mut entries: Vec<Entry>) -> Result<Vec<Entry>, String> {
    let shas = |e: &Entry| e.before.head.iter().chain(e.before.branches.values()).cloned().collect::<Vec<_>>();
    let all: Vec<String> = entries.iter().flat_map(shas).collect();
    if all.is_empty() {
        return Ok(entries);
    }
    let out = run_input(Some(root), &["cat-file", "--batch-check"], &(all.join("\n") + "\n"))?;
    let gone: Vec<&str> = out.lines().filter_map(|l| l.strip_suffix(" missing")).collect();
    let start = entries.iter().rposition(|e| shas(e).iter().any(|s| gone.contains(&s.as_str()))).map_or(0, |i| i + 1);
    Ok(entries.split_off(start))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};

    fn commit() -> Write {
        Write::Commit { message: "x".into(), amend: false, no_verify: false, profile: None, replaced: None }
    }

    #[test]
    fn entries_are_kept_as_long_as_the_repo_is_where_they_left_it() {
        let (repo, dir) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, d) = (repo.path(), dir.path());
        commit_file(p, "a.txt", "1\n");
        run(Some(p), &["branch", "autre"]).unwrap();
        let labels = || read(d, p).unwrap().into_iter().map(|e| e.label).collect::<Vec<_>>();
        assert!(labels().is_empty());

        let start = snapshot(p).unwrap();
        commit_file(p, "a.txt", "2\n");
        record(d, p, "Claude Code", &commit(), start.clone()).unwrap();
        let first = read(d, p).unwrap();
        assert_eq!((first[0].agent.as_str(), first[0].soft, first[0].before.branches.len()), ("Claude Code", true, 1), "la branche qui n'a pas bougé n'est pas notée");
        let head = |rev: &str| run(Some(p), &["rev-parse", rev]).unwrap();
        assert_eq!((first[0].before.head.clone(), first[0].after.head.clone()), (Some(head("HEAD~1")), Some(head("HEAD"))));

        // Rien de déplacé, ou action qui ne s'annule pas : rien de noté.
        record(d, p, "Claude Code", &commit(), snapshot(p).unwrap()).unwrap();
        record(d, p, "Claude Code", &Write::Fetch, start).unwrap();
        assert_eq!(labels(), ["commit"]);

        let before = snapshot(p).unwrap();
        run(Some(p), &["switch", "-q", "-c", "sujet"]).unwrap();
        record(d, p, "Claude Code", &Write::CreateBranch { name: "sujet".into(), from: None, checkout: true, auto_stash: false }, before).unwrap();
        assert_eq!(labels(), ["commit", "newBranch"]);
        // La dernière annulée à la main : la précédente vaut encore.
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        run(Some(p), &["branch", "-D", "sujet"]).unwrap();
        assert_eq!(labels(), ["commit"]);
        // Une autre branche a bougé : sans rapport.
        run(Some(p), &["branch", "-f", "autre", "main"]).unwrap();
        assert_eq!(labels(), ["commit"]);

        // Le dépôt a bougé : plus rien, et l'action suivante repart de zéro.
        commit_file(p, "a.txt", "3\n");
        assert!(labels().is_empty());
        let before = snapshot(p).unwrap();
        commit_file(p, "a.txt", "4\n");
        record(d, p, "Codex", &commit(), before).unwrap();
        assert_eq!(labels(), ["commit"]);
        assert_eq!(read(d, p).unwrap()[0].agent, "Codex");
    }

    #[test]
    fn a_commit_that_git_erased_is_not_offered() {
        let (repo, dir) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, d) = (repo.path(), dir.path());
        commit_file(p, "a.txt", "1\n");
        run(Some(p), &["switch", "-q", "-c", "sujet"]).unwrap();
        commit_file(p, "a.txt", "2\n");
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        let before = snapshot(p).unwrap();
        run(Some(p), &["branch", "-D", "sujet"]).unwrap();
        let delete = Write::DeleteBranch { branch: "sujet".into(), remote: false, sha: before.branches["sujet"].clone(), unmerged: 1 };
        record(d, p, "Claude Code", &delete, before).unwrap();
        let labels = || read(d, p).unwrap().into_iter().map(|e| e.label).collect::<Vec<_>>();
        assert_eq!(labels(), ["deleteBranch"]);
        let before = snapshot(p).unwrap();
        commit_file(p, "a.txt", "3\n");
        record(d, p, "Claude Code", &commit(), before).unwrap();
        assert_eq!(labels(), ["deleteBranch", "commit"]);

        run(Some(p), &["reflog", "expire", "--expire-unreachable=now", "--all"]).unwrap();
        run(Some(p), &["gc", "-q", "--prune=now"]).unwrap();
        assert_eq!(labels(), ["commit"], "la suppression ne peut plus être annulée");
    }
}
