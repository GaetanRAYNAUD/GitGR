//! Travail perdu : commits que plus aucune ref ne tient, et stashes retirés de la pile. Git les garde
//! quelque temps (deux semaines au moins) avant de les effacer pour de bon.
//!
//! Même résultat que `git fsck --no-reflogs`, sans parcourir les fichiers de chaque commit : tous les
//! commits de la base d'objets, moins ceux qu'une ref, un worktree ou un stash tient.

use crate::branches::{list_stashes, SCRATCH};
use crate::git::{run, run_input};
use crate::history::{check_dir, check_sha};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// Entrées renvoyées au plus, les plus récentes ; celles que l'historique a sous une autre forme en dernier.
const MAX: usize = 500;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LostEntry {
    pub sha: String,
    /// Premier parent (pour un stash : le commit d'où il part). Vide : premier commit.
    pub base: String,
    /// Sujet ; pour un stash, `On main: message` ou `WIP on main: …`.
    pub message: String,
    pub author: String,
    /// Date du commit ou du stash (secondes Unix).
    pub time: i64,
    pub stash: bool,
    /// Commits perdus avec celui-ci (lui compris) : le bout d'une branche supprimée les tient tous.
    pub commits: usize,
    /// Tous ces commits ont leur pareil (auteur, date, sujet) dans l'historique : un amend ou un
    /// rebase les a réécrits.
    pub rewritten: bool,
}

struct Info {
    parents: Vec<String>,
    time: i64,
    /// Date d'auteur, e-mail et sujet : gardés par un rebase, un cherry-pick ou un amend.
    key: String,
    authored: i64,
    author: String,
    subject: String,
}

pub fn lost(path: &Path) -> Result<Vec<LostEntry>, String> {
    newest(path, MAX)
}

fn newest(path: &Path, max: usize) -> Result<Vec<LostEntry>, String> {
    check_dir(path)?;
    let objects = run(Some(path), &["cat-file", "--batch-all-objects", "--unordered", "--batch-check=%(objecttype) %(objectname)"])?;
    // `--all` tient aussi les HEAD des autres worktrees ; de la pile de stash, seulement le premier.
    let stashes: String = list_stashes(path)?.iter().map(|s| format!("{}\n", s.sha)).collect();
    let held = run_input(Some(path), &["rev-list", "--all", "--stdin"], &stashes)?;
    let held: HashSet<&str> = held.lines().collect();
    let free: String = objects.lines().filter_map(|l| l.strip_prefix("commit ")).filter(|sha| !held.contains(sha)).map(|sha| format!("{sha}\n")).collect();
    if free.is_empty() {
        return Ok(vec![]);
    }
    // Sans parcours : un ancien parent déjà effacé ne gêne pas.
    let log = run_input(Some(path), &["log", "--no-walk=unsorted", "--no-show-signature", "--format=%H%x1f%P%x1f%ct%x1f%at%x1f%ae%x1f%an%x1f%s", "--stdin"], &free)?;
    let mut infos: HashMap<&str, Info> = HashMap::new();
    for line in log.lines() {
        let fields: Vec<&str> = line.splitn(7, '\x1f').collect();
        let [sha, parents, time, authored, email, author, subject] = fields[..] else { continue };
        // Commit provisoire d'un calcul de GitGR (fixup, pile rejouée) : pas un travail.
        if parents.is_empty() && subject == SCRATCH {
            continue;
        }
        infos.insert(
            sha,
            Info {
                parents: parents.split_whitespace().map(str::to_string).collect(),
                time: time.parse().unwrap_or(0),
                key: format!("{authored}\x1f{email}\x1f{subject}"),
                authored: authored.parse().unwrap_or(0),
                author: author.into(),
                subject: subject.into(),
            },
        );
    }
    // Un stash : son 2e parent garde l'index (« index on … »). Deux stashes faits dans la même seconde
    // peuvent partager ce commit : s'il est tenu par l'autre, le sujet du stash décide.
    let is_stash = |i: &Info| {
        matches!(i.parents.len(), 2 | 3)
            && match infos.get(i.parents[1].as_str()) {
                Some(index) => index.subject.starts_with("index on "),
                None => ["On ", "WIP on "].iter().any(|p| i.subject.starts_with(p)) && i.subject.contains(": "),
            }
    };
    // Commits internes des stashes (index, fichiers non suivis). Le commit d'où part un stash, lui,
    // est un travail à part : ni le stash ni son index ne le cachent.
    let inside: HashSet<&str> = infos.values().filter(|i| is_stash(i)).flat_map(|i| &i.parents[1..]).map(String::as_str).collect();
    let mut inner = inside.clone();
    inner.extend(infos.iter().filter(|(sha, i)| !is_stash(i) && !inside.contains(*sha)).flat_map(|(_, i)| &i.parents).map(String::as_str));
    let mut tips: Vec<(&str, &Info)> = infos.iter().filter(|(sha, _)| !inner.contains(*sha)).map(|(sha, i)| (*sha, i)).collect();

    // Commits sans pareil dans l'historique, et tous ceux qui en descendent : pas (seulement) réécrits.
    let oldest = infos.values().filter(|i| !is_stash(i)).map(|i| i.authored).min();
    let kept = match oldest {
        Some(from) => run(Some(path), &["log", "--all", "--no-show-signature", &format!("--max-age={from}"), "--format=%at%x1f%ae%x1f%s"])?,
        None => String::new(),
    };
    let kept: HashSet<&str> = kept.lines().collect();
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for (sha, i) in &infos {
        for parent in &i.parents {
            children.entry(parent.as_str()).or_default().push(*sha);
        }
    }
    let mut unique: HashSet<&str> = HashSet::new();
    let mut todo: Vec<&str> = infos.iter().filter(|(_, i)| !kept.contains(i.key.as_str())).map(|(sha, _)| *sha).collect();
    while let Some(sha) = todo.pop() {
        if unique.insert(sha) {
            todo.extend(children.get(sha).into_iter().flatten());
        }
    }
    let rewritten = |sha: &str, i: &Info| !is_stash(i) && !unique.contains(sha);

    // Les réécrits passent après : ils ne prennent pas la place d'un travail vraiment perdu.
    let recent = |a: &(&str, &Info), b: &(&str, &Info)| b.1.time.cmp(&a.1.time).then(a.0.cmp(b.0));
    tips.sort_by(|a, b| rewritten(a.0, a.1).cmp(&rewritten(b.0, b.1)).then(recent(a, b)));
    tips.truncate(max);
    tips.sort_by(recent);

    // Commits perdus que chaque bout tient.
    let chain = |tip: &str| {
        let (mut seen, mut todo) = (HashSet::new(), vec![tip.to_string()]);
        while let Some(sha) = todo.pop() {
            if let Some(i) = infos.get(sha.as_str()) {
                if seen.insert(sha) {
                    todo.extend(i.parents.iter().cloned());
                }
            }
        }
        seen
    };
    let chains: Vec<HashSet<String>> = tips.iter().map(|(sha, i)| if is_stash(i) { HashSet::new() } else { chain(sha) }).collect();
    Ok(tips
        .iter()
        .zip(&chains)
        .map(|((sha, i), chain)| LostEntry {
            sha: sha.to_string(),
            base: i.parents.first().cloned().unwrap_or_default(),
            message: i.subject.clone(),
            author: i.author.clone(),
            time: i.time,
            stash: is_stash(i),
            commits: chain.len().max(1),
            rewritten: rewritten(sha, i),
        })
        .collect())
}

/// Remet dans la pile un stash qui en a été retiré.
pub fn stash_store(path: &Path, sha: &str) -> Result<(), String> {
    check_dir(path)?;
    check_sha(sha)?;
    if list_stashes(path)?.iter().any(|s| s.sha == sha) {
        return Ok(());
    }
    // Effacé par Git depuis, ou pas un stash.
    run(Some(path), &["rev-parse", "-q", "--verify", &format!("{sha}^2")]).map_err(|_| "stash_missing".to_string())?;
    let subject = run(Some(path), &["log", "-1", "--no-show-signature", "--format=%s", sha])?;
    run(Some(path), &["stash", "store", "-q", "-m", &subject, sha]).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) -> String {
        run(Some(dir), args).unwrap()
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "Test"), ("user.email", "t@t.fr"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            git(dir.path(), &["config", key, value]);
        }
        dir
    }

    fn commit(dir: &Path, file: &str, message: &str) -> String {
        std::fs::write(dir.join(file), format!("{message}\n")).unwrap();
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-q", "-m", message]);
        git(dir, &["rev-parse", "HEAD"])
    }

    fn found(dir: &Path) -> Vec<(String, bool, usize, bool)> {
        let mut all: Vec<_> = lost(dir).unwrap().into_iter().map(|e| (e.message, e.stash, e.commits, e.rewritten)).collect();
        all.sort();
        all
    }

    #[test]
    fn a_deleted_branch_is_one_entry_and_rewritten_commits_are_marked() {
        let dir = repo();
        let p = dir.path();
        assert!(lost(p).unwrap().is_empty(), "dépôt sans commit");
        commit(p, "a.txt", "un");
        assert!(lost(p).unwrap().is_empty());

        // Branche supprimée, encore dans le reflog de HEAD.
        git(p, &["switch", "-q", "-c", "sujet"]);
        let first = commit(p, "b.txt", "b1");
        let tip = commit(p, "b.txt", "b2");
        git(p, &["switch", "-q", "main"]);
        git(p, &["branch", "-q", "-D", "sujet"]);
        assert_eq!(found(p), [("b2".into(), false, 2, false)]);
        let entry = &lost(p).unwrap()[0];
        assert_eq!((entry.sha.as_str(), entry.base.as_str(), entry.author.as_str()), (tip.as_str(), first.as_str(), "Test"));

        // Amend : l'ancienne version est dite réécrite. Réunie avec une autre, non.
        commit(p, "c.txt", "c");
        std::fs::write(p.join("c.txt"), "autre\n").unwrap();
        git(p, &["commit", "-q", "-a", "--amend", "--no-edit"]);
        assert_eq!(found(p), [("b2".into(), false, 2, false), ("c".into(), false, 1, true)]);
        // Liste coupée : la version réécrite, pourtant plus récente, passe après.
        assert_eq!(newest(p, 1).unwrap()[0].sha, tip);
        // Commit provisoire d'un calcul de GitGR : pas montré.
        git(p, &["commit-tree", "HEAD^{tree}", "-m", SCRATCH]);
        assert_eq!(found(p).len(), 2);

        // HEAD détachée d'un autre worktree : tenue.
        let other = tempfile::tempdir().unwrap();
        let at = other.path().join("w");
        git(p, &["worktree", "add", "-q", "--detach", at.to_str().unwrap(), &tip]);
        assert_eq!(found(p), [("c".into(), false, 1, true)]);
    }

    #[test]
    fn dropped_stashes_come_back_with_their_untracked_files() {
        let dir = repo();
        let p = dir.path();
        commit(p, "a.txt", "un");
        let stash = |message: &str, file: &str| {
            std::fs::write(p.join(file), message).unwrap();
            git(p, &["stash", "push", "-q", "-u", "-m", message]);
            git(p, &["rev-parse", "stash@{0}"])
        };
        // Parti d'un commit perdu ensuite, qui a sa propre ligne.
        git(p, &["switch", "-q", "--detach"]);
        commit(p, "d.txt", "détaché");
        let gone = stash("à garder", "neuf.txt");
        git(p, &["switch", "-q", "main"]);
        stash("deux", "a.txt");
        stash("trois", "a.txt");
        // Toujours dans la pile, même pas en tête : rien n'est perdu, son commit de départ non plus.
        assert!(found(p).is_empty());
        git(p, &["stash", "drop", "-q", "stash@{2}"]);
        assert_eq!(found(p), [("On (no branch): à garder".into(), true, 1, false), ("détaché".into(), false, 1, false)]);

        stash_store(p, &gone).unwrap();
        stash_store(p, &gone).unwrap();
        let list = list_stashes(p).unwrap();
        assert_eq!((list.len(), list[0].sha.as_str(), list[0].message.as_str()), (3, gone.as_str(), "On (no branch): à garder"));
        assert_eq!(git(p, &["ls-tree", "--name-only", "stash@{0}^3"]), "neuf.txt");
        assert_eq!(stash_store(p, &git(p, &["rev-parse", "HEAD"])).unwrap_err(), "stash_missing");
    }

    #[test]
    fn a_dropped_stash_sharing_its_index_commit_with_a_kept_one_is_still_a_stash() {
        let dir = repo();
        let p = dir.path();
        commit(p, "a.txt", "un");
        let at = [("GIT_AUTHOR_DATE", "1700000000 +0000"), ("GIT_COMMITTER_DATE", "1700000000 +0000")];
        for message in ["premier", "second"] {
            std::fs::write(p.join("a.txt"), message).unwrap();
            crate::git::run_env(Some(p), &["stash", "push", "-q", "-m", message], &at).unwrap();
        }
        assert_eq!(git(p, &["rev-parse", "stash@{0}^2"]), git(p, &["rev-parse", "stash@{1}^2"]));
        git(p, &["stash", "drop", "-q", "stash@{1}"]);
        assert_eq!(found(p), [("On main: premier".into(), true, 1, false)]);
    }
}
