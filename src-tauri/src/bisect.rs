//! Bisect visuel : marquer des commits bons / mauvais (`git bisect`), suivre la plage qui
//! reste et le commit à tester, jusqu'au premier mauvais commit.
//!
//! Le checkout du commit à tester passe par l'auto-stash, comme un checkout ordinaire.

use crate::branches::{classify, with_autostash, OpResult};
use crate::git::run;
use crate::history::{check_dir, check_sha};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

/// Bisects automatiques en cours, par dépôt : de quoi les interrompre.
static RUNS: LazyLock<Mutex<HashMap<PathBuf, Arc<AtomicBool>>>> = LazyLock::new(Default::default);

/// Interrompt le bisect automatique en cours dans `path` (la commande de test et git) ; il
/// échoue avec `cancelled`. Les commits déjà marqués le restent. Faux s'il n'y en avait pas.
pub fn cancel_run(path: &Path) -> bool {
    match RUNS.lock().ok().and_then(|m| m.get(path).cloned()) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            true
        }
        None => false,
    }
}

/// Au plus, commits de la plage restante renvoyés (pour la mise en évidence du graphe).
const CANDIDATES_LIMIT: usize = 20_000;

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BisectState {
    /// Commit marqué mauvais (le plus récent connu).
    pub bad: Option<String>,
    pub good: Vec<String>,
    pub skipped: Vec<String>,
    /// Commit extrait, à tester (HEAD).
    pub current: Option<String>,
    /// Commits qui restent à départager (sans le mauvais connu) ; `None` tant qu'il manque un
    /// bon ou le mauvais.
    pub remaining: Option<u32>,
    /// Nombre d'étapes restantes, environ.
    pub steps: Option<u32>,
    /// Trouvé : le premier mauvais commit.
    pub first_bad: Option<String>,
    /// Plus rien à tester mais des commits passés restent : le premier mauvais est l'un d'eux
    /// ou le mauvais connu (du plus récent au plus ancien).
    pub possible: Vec<String>,
    /// Commits de la plage encore en jeu (mauvais compris), du plus récent au plus ancien.
    pub candidates: Vec<String>,
    /// Termes choisis au début (`--term-old` / `--term-new`) ; `None` : bon / mauvais. Les
    /// champs `good` / `bad` / `first_bad` gardent leur sens : `good` = l'ancien terme.
    pub terms: Option<BisectTerms>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct BisectTerms {
    /// Avant le changement (à la place de « bon »).
    pub old: String,
    /// Après le changement (à la place de « mauvais »).
    pub new: String,
}

/// Termes du bisect en cours : (mauvais, bon) ; `BISECT_TERMS` les donne dans cet ordre.
fn current_terms(path: &Path) -> (String, String) {
    let read = git_path(path, "BISECT_TERMS").ok().and_then(|p| std::fs::read_to_string(p).ok());
    if let Some(text) = read {
        let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
        if let (Some(bad), Some(good)) = (lines.next(), lines.next()) {
            return (bad.to_string(), good.to_string());
        }
    }
    ("bad".into(), "good".into())
}

/// Termes demandés au début d'un bisect : non vides, différents, sans espace (git refuse en
/// plus les noms de ses sous-commandes et les termes inversés : `bisect_invalid_terms` aussi).
fn check_terms(old: &str, new: &str) -> Result<(), String> {
    let ok = |t: &str| !t.is_empty() && !t.chars().any(|c| c.is_whitespace() || c.is_control()) && !t.starts_with('-');
    if ok(old) && ok(new) && old != new {
        Ok(())
    } else {
        Err("bisect_invalid_terms".into())
    }
}

fn git_path(path: &Path, name: &str) -> Result<std::path::PathBuf, String> {
    let p = run(Some(path), &["rev-parse", "--git-path", name])?;
    let p = std::path::PathBuf::from(p.trim());
    Ok(if p.is_absolute() { p } else { path.join(p) })
}

/// Un bisect est-il en cours (`BISECT_START` présent) ?
pub fn in_progress(path: &Path) -> bool {
    git_path(path, "BISECT_START").map(|p| p.exists()).unwrap_or(false)
}

/// Étapes restantes environ pour `left` commits à départager (log2, au moins 1).
fn steps_for(left: u32) -> u32 {
    if left == 0 {
        0
    } else {
        (u32::BITS - left.leading_zeros()).saturating_sub(1).max(1)
    }
}

/// État du bisect en cours ; `None` s'il n'y en a pas.
pub fn state(path: &Path) -> Result<Option<BisectState>, String> {
    check_dir(path)?;
    if !in_progress(path) {
        return Ok(None);
    }
    let mut s = BisectState::default();
    let (bad_term, good_term) = current_terms(path);
    if bad_term != "bad" || good_term != "good" {
        s.terms = Some(BisectTerms { old: good_term.clone(), new: bad_term.clone() });
    }
    let (bad_ref, good_prefix) = (format!("refs/bisect/{bad_term}"), format!("refs/bisect/{good_term}-"));
    let refs = run(Some(path), &["for-each-ref", "--format=%(refname) %(objectname)", "refs/bisect/"]).unwrap_or_default();
    for line in refs.lines() {
        let Some((name, sha)) = line.split_once(' ') else { continue };
        let sha = sha.to_string();
        if name == bad_ref {
            s.bad = Some(sha);
        } else if name.starts_with(&good_prefix) {
            s.good.push(sha);
        } else if name.starts_with("refs/bisect/skip-") {
            s.skipped.push(sha);
        }
    }
    s.current = run(Some(path), &["rev-parse", "-q", "--verify", "HEAD"]).ok().map(|x| x.trim().to_string());
    if let (Some(bad), false) = (&s.bad, s.good.is_empty()) {
        let mut args: Vec<String> = vec!["rev-list".into(), bad.clone(), "--not".into()];
        args.extend(s.good.iter().cloned());
        let a: Vec<&str> = args.iter().map(String::as_str).collect();
        let all: Vec<String> = run(Some(path), &a)?.lines().map(str::to_string).filter(|l| !l.is_empty()).collect();
        let open: Vec<&String> = all.iter().filter(|c| !s.skipped.contains(c)).collect();
        // Plus rien que le mauvais lui-même : trouvé, ou ambigu s'il reste des commits passés.
        if open.len() == 1 && open[0] == bad {
            if all.len() == 1 {
                s.first_bad = Some(bad.clone());
            } else {
                s.possible = all.clone();
            }
        }
        let left = open.len().saturating_sub(1) as u32;
        s.remaining = Some(left);
        s.steps = Some(steps_for(left));
        s.candidates = all.into_iter().take(CANDIDATES_LIMIT).collect();
    }
    Ok(Some(s))
}

/// Marque `sha` (HEAD si absent) bon, mauvais ou à passer ; commence le bisect au besoin, avec
/// `terms` (ancien, nouveau) s'il y en a (ignorés si un bisect est déjà en cours : « bon » vaut
/// alors l'ancien terme, « mauvais » le nouveau). Dès qu'il y a un bon et un mauvais, git
/// extrait le commit suivant à tester (auto-stash).
pub fn mark(path: &Path, verdict: &str, sha: Option<&str>, auto_stash: bool, terms: Option<(&str, &str)>) -> Result<(OpResult, BisectState), String> {
    check_dir(path)?;
    let verb = match verdict {
        "good" | "bad" | "skip" => verdict,
        _ => return Err("invalid_verdict".into()),
    };
    if let Some(s) = sha {
        check_sha(s)?;
    }
    let started = !in_progress(path);
    if started {
        if verb == "skip" {
            return Err("bisect_not_started".into());
        }
        match terms {
            Some((old, new)) => {
                let (old, new) = (old.trim(), new.trim());
                check_terms(old, new)?;
                let (o, n) = (format!("--term-old={old}"), format!("--term-new={new}"));
                if let Err(e) = run(Some(path), &["bisect", "start", &o, &n]) {
                    // git peut avoir commencé avant de refuser les termes : rien à moitié commencé.
                    let _ = run(Some(path), &["bisect", "reset"]);
                    return Err(if e.contains("term") || e.contains("subcommand") { "bisect_invalid_terms".into() } else { classify(&e) });
                }
            }
            None => {
                run(Some(path), &["bisect", "start"]).map_err(|e| classify(&e))?;
            }
        }
    }
    let (bad_term, good_term) = current_terms(path);
    let verb = match verb {
        "good" => good_term.as_str(),
        "bad" => bad_term.as_str(),
        v => v,
    };
    let target = sha.unwrap_or("HEAD").to_string();
    let res = with_autostash(path, auto_stash, "bisect", || {
        match run(Some(path), &["bisect", verb, &target]) {
            // Plus que des commits passés : git s'arrête (en erreur), l'état le dit (`possible`).
            Err(e) if e.contains("only 'skip'ped commits left") => return Ok(OpResult::default()),
            other => other,
        }
        .map(|_| OpResult::default())
        .map_err(|e| {
            // Un bon plus récent que le mauvais : git refuse de continuer.
            if e.contains("merge base") || e.contains("was both good and bad") || e.contains("Some good revs are not ancestors") {
                "bisect_inconsistent".to_string()
            } else {
                classify(&e)
            }
        })
    });
    // Première marque refusée : pas de bisect à moitié commencé.
    if res.is_err() && started {
        let _ = run(Some(path), &["bisect", "reset"]);
    }
    let res = res?;
    let st = state(path)?.unwrap_or_default();
    Ok((res, st))
}

/// Lignes de la sortie gardées pour l'interface (la fin : verdicts et premier mauvais commit).
const RUN_OUTPUT_LINES: usize = 60;

/// Bisect automatique : `command` (lancée par `sh -c`, le shell de Git) est lancée sur chaque commit à
/// tester — code 0 : bon, 125 : à passer, 1 à 127 : mauvais. Il faut déjà un bon et un mauvais
/// (`bisect_needs_marks`). Renvoie l'état final et la fin de la sortie ; `bisect_run_failed`
/// (avec la sortie) si git s'arrête en route (commande introuvable, code ≥ 128…) ; `cancelled`
/// si l'utilisateur l'interrompt (`cancel_run`). `on_line` reçoit la sortie au fil de l'eau.
pub fn run_command(path: &Path, command: &str, auto_stash: bool, on_line: impl FnMut(&str)) -> Result<(OpResult, BisectState, String), String> {
    check_dir(path)?;
    let command = command.trim();
    if command.is_empty() {
        return Err("bisect_command_empty".into());
    }
    let st = state(path)?.ok_or("bisect_not_started")?;
    if st.remaining.is_none() {
        return Err("bisect_needs_marks".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    if let Ok(mut m) = RUNS.lock() {
        if m.contains_key(path) {
            return Err("operation_running".into());
        }
        m.insert(path.to_path_buf(), cancel.clone());
    }
    // Retiré des bisects en cours en sortant, quoi qu'il arrive.
    struct Registered<'a>(&'a Path);
    impl Drop for Registered<'_> {
        fn drop(&mut self) {
            if let Ok(mut m) = RUNS.lock() {
                m.remove(self.0);
            }
        }
    }
    let _registered = Registered(path);
    let output = std::cell::RefCell::new(String::new());
    let on_line = std::cell::RefCell::new(on_line);
    let res = with_autostash(path, auto_stash, "bisect", || match crate::git::run_lines(path, &["bisect", "run", "sh", "-c", command], &cancel, |l| (on_line.borrow_mut())(l)) {
        Ok(out) => {
            *output.borrow_mut() = out;
            Ok(OpResult::default())
        }
        Err(e) => {
            *output.borrow_mut() = e.clone();
            // Seulement des commits passés à la fin : un arrêt normal, l'état le dit.
            if e == "cancelled" {
                Err(e)
            } else if e.contains("only 'skip'ped commits left") {
                Ok(OpResult::default())
            } else if e.contains("local changes") || e.contains("would be overwritten") {
                Err(classify(&e))
            } else {
                Err("bisect_run_failed".into())
            }
        }
    });
    let out = output.into_inner();
    let lines: Vec<&str> = out.lines().collect();
    let tail = lines[lines.len().saturating_sub(RUN_OUTPUT_LINES)..].join("\n");
    match res {
        Ok(r) => Ok((r, state(path)?.unwrap_or_default(), tail)),
        Err(e) if e == "bisect_run_failed" => Err(format!("bisect_run_failed:{tail}")),
        Err(e) => Err(e),
    }
}

/// Arrête le bisect et revient où on était avant (`git bisect reset`, auto-stash).
pub fn reset(path: &Path, auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    if !in_progress(path) {
        return Ok(OpResult::default());
    }
    with_autostash(path, auto_stash, "bisect", || run(Some(path), &["bisect", "reset"]).map(|_| OpResult::default()).map_err(|e| classify(&e)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};

    fn head(p: &Path) -> String {
        run(Some(p), &["rev-parse", "HEAD"]).unwrap()
    }

    #[test]
    fn a_test_command_finds_the_first_bad_commit() {
        let repo = temp_repo();
        let p = repo.path();
        let mut shas = vec![];
        for i in 0..8 {
            commit_file(p, "a.txt", &format!("{i}\n"));
            shas.push(head(p));
        }
        assert_eq!(run_command(p, "true", true, |_| {}).err().as_deref(), Some("bisect_not_started"));
        mark(p, "bad", Some(&shas[7]), true, None).unwrap();
        assert_eq!(run_command(p, "true", true, |_| {}).err().as_deref(), Some("bisect_needs_marks"));
        mark(p, "good", Some(&shas[0]), true, None).unwrap();
        // Mauvais dès que a.txt vaut 5 ou plus.
        let mut lines = Vec::new();
        let (_, st, out) = run_command(p, "echo \"essai de $(cat a.txt)\"; test \"$(cat a.txt)\" -lt 5", true, |l| lines.push(l.to_string())).unwrap();
        assert_eq!(st.first_bad.as_deref(), Some(shas[5].as_str()));
        // La sortie de la commande arrive ligne à ligne pendant le bisect.
        assert!(lines.iter().any(|l| l.starts_with("essai de ")), "{lines:?}");
        // « first bad commit », ou « first 'bad' commit » selon la version de git.
        assert!(out.contains("is the first"), "{out}");
        reset(p, true).unwrap();
    }

    #[test]
    fn a_running_test_command_can_be_interrupted() {
        let repo = temp_repo();
        let p = repo.path().to_path_buf();
        let mut shas = vec![];
        for i in 0..4 {
            commit_file(&p, "a.txt", &format!("{i}\n"));
            shas.push(head(&p));
        }
        mark(&p, "bad", Some(&shas[3]), true, None).unwrap();
        mark(&p, "good", Some(&shas[0]), true, None).unwrap();
        let verdicts = run(Some(&p), &["bisect", "log"]).unwrap();
        let started = std::time::Instant::now();
        let (tx, rx) = std::sync::mpsc::channel();
        let dir = p.clone();
        let worker = std::thread::spawn(move || run_command(&dir, "echo départ; sleep 30", true, |l| { let _ = tx.send(l.to_string()); }));
        // Interrompu dès que la commande a écrit sa première ligne.
        while rx.recv().unwrap() != "départ" {}
        assert!(cancel_run(&p));
        assert_eq!(worker.join().unwrap().unwrap_err(), "cancelled");
        assert!(started.elapsed() < std::time::Duration::from_secs(20));
        // Le bisect reste en cours (les verdicts déjà donnés aussi), et rien d'autre ne tourne.
        assert!(in_progress(&p));
        assert!(!cancel_run(&p));
        // Le commit dont l'essai est interrompu n'est pas pris pour un mauvais.
        assert_eq!(run(Some(&p), &["bisect", "log"]).unwrap(), verdicts);
        reset(&p, true).unwrap();
    }

    #[test]
    fn a_failing_test_command_is_reported_with_its_output() {
        let repo = temp_repo();
        let p = repo.path();
        let mut shas = vec![];
        for i in 0..4 {
            commit_file(p, "a.txt", &format!("{i}\n"));
            shas.push(head(p));
        }
        mark(p, "bad", Some(&shas[3]), true, None).unwrap();
        mark(p, "good", Some(&shas[0]), true, None).unwrap();
        // Code 200 : git abandonne le bisect run.
        let err = run_command(p, "exit 200", true, |_| {}).unwrap_err();
        assert!(err.starts_with("bisect_run_failed:"), "{err}");
        reset(p, true).unwrap();
    }

    #[test]
    fn steps_are_a_log2() {
        assert_eq!([0, 1, 2, 3, 4, 7, 8, 1000].map(steps_for), [0, 1, 1, 1, 2, 2, 3, 9]);
    }

    #[test]
    fn finds_the_first_bad_commit() {
        let repo = temp_repo();
        let p = repo.path();
        let mut shas = vec![];
        for i in 0..8 {
            commit_file(p, "a.txt", &format!("{i}\n"));
            shas.push(head(p));
        }
        let culprit = shas[5].clone();
        assert_eq!(state(p).unwrap(), None);
        // Le dernier est mauvais : pas encore de bon, rien d'extrait.
        let (_, st) = mark(p, "bad", Some(&shas[7]), true, None).unwrap();
        assert_eq!(st.bad.as_deref(), Some(shas[7].as_str()));
        assert_eq!(st.remaining, None);
        assert_eq!(head(p), shas[7]);
        // Une modification locale ne bloque pas : auto-stash.
        std::fs::write(p.join("a.txt"), "local\n").unwrap();
        let (res, mut st) = mark(p, "good", Some(&shas[0]), true, None).unwrap();
        assert!(res.stashed);
        assert_eq!(st.remaining, Some(6));
        assert_eq!(st.candidates.len(), 7);
        // La modification (conflit au retour du stash) est jetée pour la suite du test.
        run(Some(p), &["reset", "-q", "--hard"]).unwrap();
        let _ = run(Some(p), &["stash", "drop", "-q"]);
        let mut guard = 0;
        while st.first_bad.is_none() {
            let cur = st.current.clone().unwrap();
            let idx = shas.iter().position(|s| *s == cur).unwrap();
            let verdict = if idx >= 5 { "bad" } else { "good" };
            st = mark(p, verdict, None, true, None).unwrap().1;
            guard += 1;
            assert!(guard < 6);
        }
        assert_eq!(st.first_bad.as_deref(), Some(culprit.as_str()));
        reset(p, true).unwrap();
        assert_eq!(state(p).unwrap(), None);
        assert_eq!(run(Some(p), &["branch", "--show-current"]).unwrap(), "main");
    }

    #[test]
    fn only_skipped_commits_left_is_ambiguous() {
        let repo = temp_repo();
        let p = repo.path();
        let mut shas = vec![];
        for i in 0..3 {
            commit_file(p, "a.txt", &format!("{i}\n"));
            shas.push(head(p));
        }
        mark(p, "bad", Some(&shas[2]), true, None).unwrap();
        let (_, st) = mark(p, "good", Some(&shas[0]), true, None).unwrap();
        assert_eq!(st.current.as_deref(), Some(shas[1].as_str()));
        let (_, st) = mark(p, "skip", None, true, None).unwrap();
        assert_eq!(st.first_bad, None);
        assert_eq!(st.possible, vec![shas[2].clone(), shas[1].clone()]);
        reset(p, true).unwrap();
    }

    #[test]
    fn custom_terms_find_the_first_new_commit() {
        let repo = temp_repo();
        let p = repo.path();
        let mut shas = vec![];
        for i in 0..8 {
            commit_file(p, "a.txt", &format!("{i}
"));
            shas.push(head(p));
        }
        // « nouveau » marqué d'abord, avec les termes : ils valent pour tout le bisect.
        let (_, st) = mark(p, "bad", Some(&shas[7]), true, Some(("ancien", "corrigé"))).unwrap();
        assert_eq!(st.terms, Some(BisectTerms { old: "ancien".into(), new: "corrigé".into() }));
        assert_eq!(st.bad.as_deref(), Some(shas[7].as_str()));
        // Des termes passés en cours de route sont ignorés.
        let (_, mut st) = mark(p, "good", Some(&shas[0]), true, Some(("x", "y"))).unwrap();
        assert_eq!(st.terms.as_ref().map(|t| t.old.as_str()), Some("ancien"));
        assert_eq!(st.good, vec![shas[0].clone()]);
        assert_eq!(run(Some(p), &["bisect", "terms", "--term-new"]).unwrap().trim(), "corrigé");
        let mut guard = 0;
        while st.first_bad.is_none() {
            let idx = shas.iter().position(|s| Some(s) == st.current.as_ref()).unwrap();
            st = mark(p, if idx >= 3 { "bad" } else { "good" }, None, true, None).unwrap().1;
            guard += 1;
            assert!(guard < 6);
        }
        assert_eq!(st.first_bad.as_deref(), Some(shas[3].as_str()));
        reset(p, true).unwrap();
        assert_eq!(state(p).unwrap(), None);
    }

    #[test]
    fn a_test_command_works_with_custom_terms() {
        let repo = temp_repo();
        let p = repo.path();
        let mut shas = vec![];
        for i in 0..6 {
            commit_file(p, "a.txt", &format!("{i}
"));
            shas.push(head(p));
        }
        mark(p, "good", Some(&shas[0]), true, Some(("avant", "après"))).unwrap();
        mark(p, "bad", Some(&shas[5]), true, None).unwrap();
        // Code 0 : l'ancien terme.
        let (_, st, _) = run_command(p, "test \"$(cat a.txt)\" -lt 2", true, |_| {}).unwrap();
        assert_eq!(st.first_bad.as_deref(), Some(shas[2].as_str()));
        reset(p, true).unwrap();
    }

    #[test]
    fn refuses_invalid_terms() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1");
        for (old, new) in [("", "x"), ("a", "a"), ("a b", "c"), ("-x", "y"), ("new", "old"), ("start", "fin")] {
            assert_eq!(mark(p, "bad", None, true, Some((old, new))).unwrap_err(), "bisect_invalid_terms", "{old} / {new}");
            assert!(!in_progress(p));
        }
    }

    #[test]
    fn a_refused_first_mark_leaves_no_bisect() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1");
        assert!(mark(p, "bad", Some("0123456789abcdef0123456789abcdef01234567"), true, None).is_err());
        assert!(!in_progress(p));
    }

    #[test]
    fn refuses_unknown_verdicts_and_skip_before_start() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1");
        assert_eq!(mark(p, "maybe", None, true, None).unwrap_err(), "invalid_verdict");
        assert_eq!(mark(p, "skip", None, true, None).unwrap_err(), "bisect_not_started");
        assert!(reset(p, true).is_ok());
    }
}
