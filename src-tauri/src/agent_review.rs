//! Relire le travail d'un agent : ses commits pas encore relus, par agent et par branche.
//!
//! Chaque commit fait par un agent (GitGR ouvert ou fermé) est noté ici, un fichier par dépôt
//! (worktrees compris) : le journal des agents, lui, ne garde que les derniers appels, lectures
//! comprises. Un commit réécrit ensuite (rebase, amend, message) garde son auteur et sa date
//! d'auteur : c'est ce qui le fait reconnaître.

use crate::agent_rules::{Ended, Outcome};
use crate::git::{run, run_input};
use crate::history::{Commit, EMPTY_TREE};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// Commits gardés par dépôt, les plus récents.
const LIMIT: usize = 1000;
/// Commits parcourus au plus pour retrouver ceux des agents.
const WALK: u32 = 5000;

/// « Branche » des commits d'une HEAD détachée (worktree d'un agent, souvent).
const DETACHED: &str = "HEAD";

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
struct Entry {
    sha: String,
    agent: String,
    email: String,
    /// Date d'auteur, en secondes.
    time: i64,
    #[serde(default)]
    reviewed: bool,
}

/// Des commits d'un agent qui se suivent sur une branche, à relire ensemble.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub agent: String,
    pub branch: String,
    /// Parent du plus ancien (l'arbre vide : premier commit du dépôt).
    pub base: String,
    pub tip: String,
    /// Du plus récent au plus ancien.
    pub commits: Vec<Commit>,
    /// Le plus récent est le bout de la branche.
    pub last: bool,
    /// Au moins un de ces commits est déjà sur une branche distante.
    pub pushed: bool,
}

/// Fichier du dépôt, le même pour tous ses worktrees.
fn file(dir: &Path, root: &Path) -> Result<PathBuf, String> {
    let common = run(Some(root), &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    let lock = crate::locks::repo(dir, Path::new(common.trim()));
    Ok(dir.join("agent-commits").join(lock.file_name().unwrap_or_default()).with_extension("json"))
}

fn load(path: &Path) -> Vec<Entry> {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Change les entrées, seul à le faire : l'app et les relais écrivent le même fichier.
fn change(path: &Path, f: impl FnOnce(&mut Vec<Entry>)) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _held = crate::locks::take(&path.with_extension("lock"), Duration::from_secs(2), || false).map_err(|e| e.to_string())?.ok_or("repo_busy")?;
    let mut entries = load(path);
    f(&mut entries);
    let start = entries.len().saturating_sub(LIMIT);
    let text = serde_json::to_string(&entries[start..]).map_err(|e| e.to_string())?;
    // Remplacé d'un coup : une lecture ne voit jamais un fichier à moitié écrit.
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, text).and_then(|()| std::fs::rename(&temp, path)).map_err(|e| e.to_string())
}

/// Note un commit qu'un agent vient de faire.
pub fn record(dir: &Path, root: &Path, agent: &str, sha: &str) -> Result<(), String> {
    crate::history::check_sha(sha)?;
    let who = run(Some(root), &["log", "-1", "--format=%at %ae", sha])?;
    let (time, email) = who.trim().split_once(' ').ok_or("unknown_ref")?;
    let entry = Entry { sha: sha.into(), agent: agent.into(), email: email.into(), time: time.parse().unwrap_or(0), reviewed: false };
    change(&file(dir, root)?, |entries| entries.push(entry))
}

/// Appel d'agent terminé : son commit, s'il en a fait un, est à relire. Pas noté (disque plein…) :
/// l'agent a sa réponse quand même.
pub fn note(dir: &Path, root: &Path, call: &Ended, outcome: &Outcome) {
    if let ("commit", Outcome::Done { data }) = (call.tool.as_str(), outcome) {
        if let Some(sha) = data["sha"].as_str() {
            let _ = record(dir, root, &call.client, sha);
        }
    }
}

/// Marque ces commits comme relus, ou de nouveau à relire.
pub fn mark(dir: &Path, root: &Path, shas: &[String], reviewed: bool) -> Result<(), String> {
    for sha in shas {
        crate::history::check_sha(sha)?;
    }
    if shas.is_empty() {
        return Ok(());
    }
    // Par l'entrée standard : un long travail jamais relu dépasserait la ligne de commande de Windows.
    let keys: HashSet<String> = run_input(Some(root), &["log", "--no-walk", "--format=%at %ae", "--stdin"], &(shas.join("\n") + "\n"))?.lines().map(str::to_string).collect();
    change(&file(dir, root)?, |entries| {
        // Ses versions d'avant aussi (amend, rebase) : elles ont la même clé.
        for e in entries.iter_mut().filter(|e| keys.contains(&format!("{} {}", e.time, e.email))) {
            e.reviewed = reviewed;
        }
    })
}

/// Premiers parents depuis `tip`, tant qu'ils sont connus.
fn chain<'a>(commits: &'a HashMap<String, Commit>, tip: &str) -> impl Iterator<Item = &'a Commit> {
    std::iter::successors(commits.get(tip), |c| c.parents.first().and_then(|p| commits.get(p)))
}

/// Ce qui reste à relire : par branche (la courante d'abord), du plus récent au plus ancien.
pub fn batches(dir: &Path, root: &Path) -> Result<Vec<Batch>, String> {
    let path = file(dir, root)?;
    let entries: Vec<Entry> = load(&path).into_iter().filter(|e| !e.reviewed).collect();
    let Some(oldest) = entries.iter().map(|e| e.time).min() else { return Ok(vec![]) };
    let agents: HashMap<(i64, &str), &str> = entries.iter().map(|e| ((e.time, e.email.as_str()), e.agent.as_str())).collect();

    let out = run(Some(root), &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%00%(objectname)", "refs/heads"])?;
    let current = crate::branches::current_branch(root);
    let mut branches: Vec<(&str, &str)> = out.lines().filter_map(|l| l.split_once('\0')).collect();
    branches.sort_by_key(|(name, _)| current.as_deref() != Some(*name));
    // HEAD détachée : ses commits qu'aucune branche n'a. Pas pendant un rebase, qui les refait.
    let head = if current.is_none() && crate::branches::operation(root).is_none() { run(Some(root), &["rev-parse", "-q", "--verify", "HEAD"]).ok() } else { None };
    if let Some(sha) = &head {
        branches.push((DETACHED, sha));
    }

    // Un commit d'agent n'est pas plus vieux que sa date d'auteur, réécrit ou non.
    let commits: HashMap<String, Commit> = crate::history::branches_since(root, head.as_deref(), oldest - 1, WALK)?.into_iter().map(|c| (c.sha.clone(), c)).collect();
    // Un commit commun à plusieurs branches revient à celle dont il est le plus près du bout :
    // sur une pile, chaque branche a les siens.
    let mut owner: HashMap<&str, (usize, usize)> = HashMap::new();
    for (b, (_, tip)) in branches.iter().enumerate() {
        for (depth, c) in chain(&commits, tip).enumerate() {
            let best = owner.entry(c.sha.as_str()).or_insert((depth, b));
            if depth < best.0 && branches[b].0 != DETACHED {
                *best = (depth, b);
            }
        }
    }

    let mut found: Vec<Batch> = vec![];
    for (b, (name, tip)) in branches.iter().enumerate() {
        // Commit précédent de la chaîne ajouté au dernier lot : celui-ci peut le continuer.
        let mut open = false;
        for c in chain(&commits, tip) {
            let agent = agents.get(&(c.time, c.email.as_str())).filter(|_| owner[c.sha.as_str()].1 == b);
            let Some(agent) = agent else {
                open = false;
                continue;
            };
            let base = c.parents.first().cloned().unwrap_or_else(|| EMPTY_TREE.into());
            match found.last_mut().filter(|l| open && l.agent == **agent) {
                Some(batch) => {
                    batch.base = base;
                    batch.commits.push(c.clone());
                }
                None => found.push(Batch {
                    agent: agent.to_string(),
                    branch: name.to_string(),
                    base,
                    tip: c.sha.clone(),
                    commits: vec![c.clone()],
                    last: c.sha == *tip,
                    pushed: false,
                }),
            }
            open = true;
        }
    }
    for batch in &mut found {
        let oldest = &batch.commits[batch.commits.len() - 1].sha;
        batch.pushed = !run(Some(root), &["for-each-ref", "--count=1", "--contains", oldest, "refs/remotes"])?.trim().is_empty();
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::run_env;
    use crate::git::tests::temp_repo;

    /// Commit daté : les dates d'auteur distinguent les commits.
    fn commit(p: &Path, name: &str, time: i64) -> String {
        std::fs::write(p.join(name), format!("{time}\n")).unwrap();
        run(Some(p), &["add", "."]).unwrap();
        let date = format!("{time} +0000");
        run_env(Some(p), &["commit", "-q", "-m", name], &[("GIT_AUTHOR_DATE", &date), ("GIT_COMMITTER_DATE", &date)]).unwrap();
        run(Some(p), &["rev-parse", "HEAD"]).unwrap().trim().to_string()
    }

    fn shown(dir: &Path, p: &Path) -> Vec<(String, String, Vec<String>, bool)> {
        batches(dir, p).unwrap().into_iter().map(|b| (b.agent, b.branch, b.commits.into_iter().map(|c| c.subject).collect(), b.last)).collect()
    }

    fn row(agent: &str, branch: &str, commits: &[&str], last: bool) -> (String, String, Vec<String>, bool) {
        (agent.into(), branch.into(), commits.iter().map(|c| c.to_string()).collect(), last)
    }

    #[test]
    fn commits_are_grouped_by_agent_and_branch_until_reviewed() {
        let (repo, dir) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, d) = (repo.path(), dir.path());
        let t = 1_700_000_000;
        assert!(batches(d, p).unwrap().is_empty());
        let first = commit(p, "un", t);
        record(d, p, "Claude Code", &first).unwrap();
        for (i, (name, agent)) in [("deux", "Claude Code"), ("moi", ""), ("trois", "Claude Code"), ("quatre", "Codex")].iter().enumerate() {
            let sha = commit(p, name, t + 10 * (i as i64 + 1));
            if !agent.is_empty() {
                record(d, p, agent, &sha).unwrap();
            }
        }
        // Une branche au-dessus : ses commits à elle seulement.
        run(Some(p), &["switch", "-q", "-c", "sujet"]).unwrap();
        let top = commit(p, "cinq", t + 100);
        record(d, p, "Codex", &top).unwrap();
        assert_eq!(
            shown(d, p),
            [
                row("Codex", "sujet", &["cinq"], true),
                row("Codex", "main", &["quatre"], true),
                row("Claude Code", "main", &["trois"], false),
                row("Claude Code", "main", &["deux", "un"], false),
            ]
        );
        let all = batches(d, p).unwrap();
        assert_eq!((all[3].base.as_str(), &all[3].tip, all[0].pushed), (EMPTY_TREE, &all[3].commits[0].sha, false));

        // Réécrit (message, rebase) : reconnu, et relu une fois pour toutes.
        run(Some(p), &["commit", "-q", "--amend", "-m", "cinq bis"]).unwrap();
        assert_eq!(shown(d, p)[0], row("Codex", "sujet", &["cinq bis"], true));
        let tip = run(Some(p), &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        mark(d, p, std::slice::from_ref(&tip), true).unwrap();
        run(Some(p), &["commit", "-q", "--amend", "-m", "cinq ter"]).unwrap();
        assert_eq!(shown(d, p)[0], row("Codex", "main", &["quatre"], true));
        mark(d, p, &[tip], false).unwrap();
        assert_eq!(shown(d, p)[0], row("Codex", "sujet", &["cinq ter"], true));

        // Déjà sur une branche distante.
        run(Some(p), &["update-ref", "refs/remotes/origin/main", "main"]).unwrap();
        assert_eq!(batches(d, p).unwrap().iter().map(|b| b.pushed).collect::<Vec<_>>(), [false, true, true, true]);

        // Un worktree partage le même suivi.
        let w = d.join("wt");
        run(Some(p), &["worktree", "add", "-q", "-b", "autre", &w.to_string_lossy(), "main"]).unwrap();
        assert_eq!(batches(d, &w).unwrap().len(), 4);
    }

    #[test]
    fn commits_on_a_detached_head_are_reviewed_too() {
        let (repo, dir) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, d) = (repo.path(), dir.path());
        let t = 1_700_000_000;
        let first = commit(p, "un", t);
        record(d, p, "Codex", &first).unwrap();
        run(Some(p), &["switch", "-q", "--detach"]).unwrap();
        // Déjà sur une branche : à elle.
        assert_eq!(shown(d, p), [row("Codex", "main", &["un"], true)]);
        let second = commit(p, "deux", t + 10);
        record(d, p, "Codex", &second).unwrap();
        assert_eq!(shown(d, p), [row("Codex", "main", &["un"], true), row("Codex", "HEAD", &["deux"], true)]);
    }

    #[test]
    fn a_very_long_batch_can_be_marked() {
        let (repo, dir) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, d) = (repo.path(), dir.path());
        let sha = commit(p, "un", 1_700_000_000);
        record(d, p, "Codex", &sha).unwrap();
        mark(d, p, &vec![sha; LIMIT], true).unwrap();
        assert!(batches(d, p).unwrap().is_empty());
    }
}
