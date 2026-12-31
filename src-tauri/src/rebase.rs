//! Rebase interactif visuel : les commits de la branche courante depuis une base, réordonnés,
//! renommés, réunis ou retirés, puis rejoués par `git rebase -i` avec la liste écrite par GitGR
//! (`GIT_SEQUENCE_EDITOR`). Un nouveau message passe par `exec git commit --amend -F` : git
//! n'ouvre aucun éditeur.
//!
//! Plage avec des merges : rejouée par `--rebase-merges` (merges gardés, forme des branches
//! conservée), avec une liste à labels écrite par GitGR. Forme prise en charge : une ligne
//! principale (premiers parents) dont chaque merge ramène une branche linéaire, partie de la
//! ligne principale, de la base (ou du point commun avec elle : elle suit la base) ou d'un
//! commit hors de la plage (point de départ gardé, comme git sans `--rebase-cousins`). Chaque branche et chaque
//! tronçon de la ligne principale entre deux merges forment un segment : on réordonne dans un
//! segment, pas d'un segment à l'autre ; un merge se garde ou se renomme.

use crate::branches::{classify, git_dir, operation, with_autostash, OpResult};
use crate::git::run;
use crate::history::{check_dir, check_sha};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Au plus, commits proposés à la réécriture.
const PLAN_LIMIT: usize = 500;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanCommit {
    pub sha: String,
    pub subject: String,
    /// Message complet (pour « Renommer »).
    pub message: String,
    pub author: String,
    pub time: i64,
    /// Déjà sur une branche distante : le réécrire demandera un push forcé.
    pub pushed: bool,
    /// Segment (plage avec des merges) : tronçon de la ligne principale, branche fusionnée ou
    /// merge seul ; toujours 0 sans merge. Un commit ne change pas de segment.
    pub segment: usize,
    /// Commit de merge (garder ou renommer seulement).
    pub merge: bool,
    /// Commit d'une branche fusionnée (pas de la ligne principale).
    pub side: bool,
    /// Branche fusionnée : point de départ (`onto`, ou SHA d'un commit hors de la plage ou de
    /// la ligne principale).
    #[serde(skip)]
    fork: Option<String>,
    /// Merge : segment de la branche qu'il ramène ; `None` : il ramène `other` (hors plage).
    #[serde(skip)]
    merged: Option<usize>,
    /// Merge : son second parent.
    #[serde(skip)]
    other: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RebasePlan {
    /// Commits à rejouer, du plus ancien au plus récent.
    pub commits: Vec<PlanCommit>,
    /// Base réelle (SHA), `None` : depuis le premier commit du dépôt.
    pub base: Option<String>,
    /// La plage contient des merges : rejouée avec `--rebase-merges`.
    pub merges: bool,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub sha: String,
    /// `pick`, `reword`, `edit`, `squash`, `fixup`, `drop`.
    pub action: String,
    /// Nouveau message : exigé pour `reword` ; pour `pick` / `edit`, celui du commit réuni
    /// (avec les `squash` / `fixup` qui le suivent). Appliqué une fois ces commits réunis.
    pub message: Option<String>,
}

/// Commits de la branche courante après `base` (une ref, un SHA ; `None` : tout l'historique).
/// Avec des merges dans la plage : rangés par segment (cf. en-tête du module), ou refusés si la
/// forme n'est pas prise en charge. Sans `onto` (« à partir d'ici »), la base doit être un
/// ancêtre de HEAD : sinon le rebase déplacerait la branche.
pub fn plan(path: &Path, base: Option<&str>, onto: bool) -> Result<RebasePlan, String> {
    check_dir(path)?;
    run(Some(path), &["symbolic-ref", "-q", "--short", "HEAD"]).map_err(|_| "detached_head".to_string())?;
    let base_sha = match base {
        Some(b) => {
            if b.starts_with('-') {
                return Err("invalid_start_point".into());
            }
            Some(run(Some(path), &["rev-parse", "-q", "--verify", &format!("{b}^{{commit}}")]).map_err(|_| "invalid_start_point".to_string())?)
        }
        None => None,
    };
    if let (Some(b), false) = (&base_sha, onto) {
        if run(Some(path), &["merge-base", "--is-ancestor", b, "HEAD"]).is_err() {
            return Err("rebase_not_ancestor".into());
        }
    }
    let range = match &base_sha {
        Some(b) => format!("{b}..HEAD"),
        None => "HEAD".to_string(),
    };
    let merges = !run(Some(path), &["rev-list", "--merges", "-n", "1", &range])?.is_empty();
    // Depuis le premier commit : `--root` avec des merges n'est pas pris en charge.
    if merges && base_sha.is_none() {
        return Err("rebase_merges_root".into());
    }
    // Un de plus que la limite : assez pour savoir qu'elle est dépassée, sans tout lire.
    let count = run(Some(path), &["rev-list", "--count", &format!("--max-count={}", PLAN_LIMIT + 1), &range])?;
    if count.trim().parse::<usize>().unwrap_or(0) > PLAN_LIMIT {
        return Err("rebase_too_many".into());
    }
    let out = run(Some(path), &["log", "--reverse", "-z", "--format=%H%x1f%P%x1f%s%x1f%an%x1f%at%x1f%B", &range, "--"])?;
    let mut parents: std::collections::HashMap<String, Vec<String>> = Default::default();
    let mut commits: Vec<PlanCommit> = out
        .split('\0')
        .filter(|r| !r.trim().is_empty())
        .filter_map(|rec| {
            let rec = rec.trim_start_matches('\n');
            let mut f = rec.splitn(6, '\x1f');
            let sha = f.next()?.to_string();
            parents.insert(sha.clone(), f.next()?.split_whitespace().map(str::to_string).collect());
            Some(PlanCommit {
                sha,
                subject: f.next()?.to_string(),
                author: f.next()?.to_string(),
                time: f.next()?.parse().unwrap_or(0),
                message: f.next().unwrap_or("").trim_end().to_string(),
                pushed: false,
                segment: 0,
                merge: false,
                side: false,
                fork: None,
                merged: None,
                other: String::new(),
            })
        })
        .collect();
    if commits.is_empty() {
        return Err("rebase_nothing".into());
    }
    if commits.len() > PLAN_LIMIT {
        return Err("rebase_too_many".into());
    }
    // Commits déjà sur une branche distante : ceux que `--remotes` atteint.
    let remote = run(Some(path), &["rev-list", &range, "--not", "--remotes"]).unwrap_or_default();
    let local: std::collections::HashSet<&str> = remote.lines().collect();
    for c in &mut commits {
        c.pushed = !local.contains(c.sha.as_str());
    }
    if merges {
        let main = run(Some(path), &["rev-list", "--first-parent", "--reverse", &range])?;
        // Une branche partie de la base, ou du point commun avec elle, suit la base (comme
        // git) ; partie d'ailleurs hors de la plage, elle garde son point de départ.
        let b = base_sha.clone().unwrap_or_default();
        let common = run(Some(path), &["merge-base", &b, "HEAD"]).unwrap_or_default();
        commits = shape(commits, &parents, &main.lines().collect::<Vec<_>>(), &[b.as_str(), common.as_str()])?;
    }
    Ok(RebasePlan { commits, base: base_sha, merges })
}

/// Range les commits d'une plage avec des merges par segment, dans l'ordre de la liste
/// `--rebase-merges` : tronçon de la ligne principale, puis pour chaque merge la branche qu'il
/// ramène, le merge, et le tronçon suivant. `main` : la ligne principale, du plus ancien au plus
/// récent. `rebase_merges_complex` pour une forme non prise en charge : merge de plus de deux
/// parents, merge dans une branche fusionnée. Une branche fusionnée deux fois (ou partie d'une
/// branche déjà fusionnée) est acceptée : ses nouveaux commits partent du dernier commit déjà
/// rangé, rejoué avant eux (`fork`, étiqueté par [`todo_merges`]), comme `git rebase
/// --rebase-merges`.
fn shape(commits: Vec<PlanCommit>, parents: &std::collections::HashMap<String, Vec<String>>, main: &[&str], base: &[&str]) -> Result<Vec<PlanCommit>, String> {
    use std::collections::{HashMap, HashSet};
    let complex = || "rebase_merges_complex".to_string();
    let main_set: HashSet<&str> = main.iter().copied().collect();
    let mut by_sha: HashMap<String, PlanCommit> = commits.into_iter().map(|c| (c.sha.clone(), c)).collect();
    let mut out: Vec<PlanCommit> = Vec::with_capacity(by_sha.len());
    let mut segment = 0;
    for &m in main {
        let ps = parents.get(m).ok_or_else(complex)?;
        if ps.len() > 2 {
            return Err(complex());
        }
        if ps.len() == 2 {
            // Commits de la branche fusionnée : ceux de la plage atteints par le second parent
            // et pas par le premier (ni par un commit déjà rangé : retirés de `by_sha`, ils
            // arrêtent la remontée et deviennent le départ), du plus ancien au plus récent.
            let mut side: Vec<String> = vec![];
            let mut at = ps[1].clone();
            while by_sha.contains_key(&at) && !main_set.contains(at.as_str()) {
                let p = &parents[&at];
                if p.len() != 1 {
                    return Err(complex());
                }
                side.push(at.clone());
                at = p[0].clone();
            }
            side.reverse();
            let merged = if side.is_empty() {
                None
            } else {
                // Départ : la ligne principale, la base, ou hors de la plage.
                let fork = if base.contains(&at.as_str()) { "onto".to_string() } else { at.clone() };
                segment += 1;
                for sha in &side {
                    let mut c = by_sha.remove(sha).ok_or_else(complex)?;
                    c.segment = segment;
                    c.side = true;
                    c.fork = Some(fork.clone());
                    out.push(c);
                }
                Some(segment)
            };
            segment += 1;
            let mut c = by_sha.remove(m).ok_or_else(complex)?;
            c.segment = segment;
            c.merge = true;
            c.merged = merged;
            c.other = ps[1].clone();
            out.push(c);
            segment += 1;
        } else {
            let mut c = by_sha.remove(m).ok_or_else(complex)?;
            c.segment = segment;
            out.push(c);
        }
    }
    // Des commits de la plage qu'aucune branche linéaire n'atteint : forme non prise en charge.
    if !by_sha.is_empty() {
        return Err(complex());
    }
    Ok(out)
}

/// Chemin pour la commande shell lancée par git (`sh`, celui de Git pour Windows aussi) :
/// `/` partout, entre apostrophes.
pub(crate) fn sh_path(p: &Path) -> String {
    format!("'{}'", p.to_string_lossy().replace('\\', "/").replace('\'', r"'\''"))
}

/// Liste `git-rebase-todo` des étapes ; messages des `reword` (et des commits réunis) écrits
/// dans `dir`. Un nouveau message est posé par `exec git commit --amend` après le commit et
/// tous ceux qui s'y fondent (`squash` / `fixup`, les retirés entre eux ne comptant pas).
fn todo(steps: &[Step], dir: &Path) -> Result<String, String> {
    let mut out = String::new();
    // Message en attente : posé à la fin du groupe en cours.
    let mut pending: Option<PathBuf> = None;
    let flush = |out: &mut String, pending: &mut Option<PathBuf>| {
        if let Some(file) = pending.take() {
            out.push_str(&format!("exec git commit --amend -q --allow-empty --no-verify -F {}\n", sh_path(&file)));
        }
    };
    for (i, s) in steps.iter().enumerate() {
        check_sha(&s.sha)?;
        if !matches!(s.action.as_str(), "squash" | "fixup" | "drop") {
            flush(&mut out, &mut pending);
        }
        let message = s.message.as_deref().map(str::trim).filter(|m| !m.is_empty());
        match s.action.as_str() {
            "drop" => out.push_str(&format!("drop {}\n", s.sha)),
            "squash" | "fixup" => {
                // Rien avant à quoi le réunir (premier, ou seulement des commits retirés avant).
                if !steps[..i].iter().any(|p| p.action != "drop") {
                    return Err("rebase_squash_first".into());
                }
                out.push_str(&format!("{} {}\n", s.action, s.sha));
            }
            "pick" | "reword" | "edit" => {
                if s.action == "reword" && message.is_none() {
                    return Err("empty_message".into());
                }
                out.push_str(&format!("{} {}\n", if s.action == "edit" { "edit" } else { "pick" }, s.sha));
                if let Some(msg) = message {
                    let file = dir.join(format!("msg-{i}"));
                    std::fs::write(&file, format!("{msg}\n")).map_err(|e| e.to_string())?;
                    pending = Some(file);
                }
            }
            _ => return Err("invalid_action".into()),
        }
    }
    flush(&mut out, &mut pending);
    if !steps.iter().any(|s| s.action != "drop") {
        return Err("rebase_all_dropped".into());
    }
    Ok(out)
}

/// Liste `--rebase-merges` des étapes (plage avec des merges, rangée par `shape`) : chaque
/// branche fusionnée repart de son point de départ (`reset`), reçoit un label, puis le merge
/// est refait (`merge -C <sha d'origine>`, même message) depuis la ligne principale. Les
/// commits de la ligne principale d'où part une branche reçoivent un label après leur groupe.
fn todo_merges(steps: &[Step], plan: &[PlanCommit], dir: &Path) -> Result<String, String> {
    use std::collections::{HashMap, HashSet};
    let by_sha: HashMap<&str, &PlanCommit> = plan.iter().map(|c| (c.sha.as_str(), c)).collect();
    // On réordonne dans un segment, pas d'un segment à l'autre : même suite de segments.
    let segs = |it: &mut dyn Iterator<Item = usize>| {
        let mut v: Vec<usize> = vec![];
        for s in it {
            if v.last() != Some(&s) {
                v.push(s);
            }
        }
        v
    };
    let mut got = steps.iter().map(|s| by_sha.get(s.sha.as_str()).map(|c| c.segment).unwrap_or(usize::MAX));
    if segs(&mut got) != segs(&mut plan.iter().map(|c| c.segment)) {
        return Err("rebase_segment_moved".into());
    }
    let forks: HashSet<&str> = plan.iter().filter_map(|c| c.fork.as_deref()).filter(|f| by_sha.contains_key(f)).collect();
    let mut out = String::from("label onto\n");
    let mut pending: Option<PathBuf> = None;
    let mut labels: Vec<String> = vec![];
    let flush = |out: &mut String, pending: &mut Option<PathBuf>, labels: &mut Vec<String>| {
        if let Some(file) = pending.take() {
            out.push_str(&format!("exec git commit --amend -q --allow-empty --no-verify -F {}\n", sh_path(&file)));
        }
        for l in labels.drain(..) {
            out.push_str(&format!("label {l}\n"));
        }
    };
    let label_of = |sha: &str| format!("fork-{sha}");
    for (i, s) in steps.iter().enumerate() {
        check_sha(&s.sha)?;
        let c = by_sha[s.sha.as_str()];
        let first_in_segment = i == 0 || by_sha[steps[i - 1].sha.as_str()].segment != c.segment;
        if first_in_segment {
            flush(&mut out, &mut pending, &mut labels);
            if c.side {
                // Une branche fusionnée entière retirée : le merge n'aurait plus rien à ramener.
                if steps.iter().filter(|x| by_sha[x.sha.as_str()].segment == c.segment).all(|x| x.action == "drop") {
                    return Err("rebase_merge_empty".into());
                }
                let fork = c.fork.as_deref().unwrap_or("onto");
                let fork = if forks.contains(fork) { label_of(fork) } else { fork.to_string() };
                out.push_str(&format!("label main-{}\nreset {fork}\n", c.segment));
            }
        } else if !matches!(s.action.as_str(), "squash" | "fixup" | "drop") {
            flush(&mut out, &mut pending, &mut labels);
        }
        let message = s.message.as_deref().map(str::trim).filter(|m| !m.is_empty());
        if c.merge {
            match (s.action.as_str(), c.merged) {
                ("pick" | "reword", Some(side)) => out.push_str(&format!("label side-{side}\nreset main-{side}\nmerge -C {} side-{side}\n", c.sha)),
                ("pick" | "reword", None) => out.push_str(&format!("merge -C {} {}\n", c.sha, c.other)),
                _ => return Err("invalid_action".into()),
            }
            if s.action == "reword" && message.is_none() {
                return Err("empty_message".into());
            }
        } else {
            match s.action.as_str() {
                "drop" => out.push_str(&format!("drop {}\n", s.sha)),
                "squash" | "fixup" => {
                    // Rien avant dans le segment à quoi le réunir.
                    let start = steps[..i].iter().rposition(|p| by_sha[p.sha.as_str()].segment != c.segment).map_or(0, |k| k + 1);
                    if !steps[start..i].iter().any(|p| p.action != "drop") {
                        return Err("rebase_squash_first".into());
                    }
                    out.push_str(&format!("{} {}\n", s.action, s.sha));
                }
                "pick" | "reword" | "edit" => {
                    if s.action == "reword" && message.is_none() {
                        return Err("empty_message".into());
                    }
                    out.push_str(&format!("{} {}\n", if s.action == "edit" { "edit" } else { "pick" }, s.sha));
                }
                _ => return Err("invalid_action".into()),
            }
        }
        if let Some(msg) = message.filter(|_| s.action != "drop") {
            let file = dir.join(format!("msg-{i}"));
            std::fs::write(&file, format!("{msg}\n")).map_err(|e| e.to_string())?;
            pending = Some(file);
        }
        if forks.contains(c.sha.as_str()) {
            labels.push(label_of(&c.sha));
        }
    }
    flush(&mut out, &mut pending, &mut labels);
    if !steps.iter().any(|s| s.action != "drop") {
        return Err("rebase_all_dropped".into());
    }
    Ok(out)
}

/// Rejoue les commits après `base` selon `steps` (dans leur ordre). S'arrête comme un rebase
/// ordinaire sur des conflits (`conflicts`), à continuer depuis l'interface.
pub fn run_rebase(path: &Path, base: Option<&str>, onto: bool, steps: &[Step], auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    let p = plan(path, base, onto)?;
    // Les étapes reprennent exactement les commits de la plage (aucun en plus, aucun oublié).
    let mut want: Vec<&str> = p.commits.iter().map(|c| c.sha.as_str()).collect();
    let mut got: Vec<&str> = steps.iter().map(|s| s.sha.as_str()).collect();
    want.sort_unstable();
    got.sort_unstable();
    if want != got {
        return Err("rebase_plan_changed".into());
    }
    let dir: PathBuf = git_dir(path)?.join("gitgr-rebase");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let list = dir.join("todo");
    let list_text = if p.merges { todo_merges(steps, &p.commits, &dir)? } else { todo(steps, &dir)? };
    std::fs::write(&list, list_text).map_err(|e| e.to_string())?;
    let editor = format!("cp {}", sh_path(&list));
    let branch = run(Some(path), &["symbolic-ref", "-q", "--short", "HEAD"]).unwrap_or_else(|_| "HEAD".into());
    let base_arg = p.base.clone();
    with_autostash(path, auto_stash, &branch, || {
        let mut args = vec!["rebase", "-i", "--no-autosquash"];
        if p.merges {
            args.push("--rebase-merges");
        }
        match &base_arg {
            Some(b) => args.push(b),
            None => args.push("--root"),
        }
        match crate::branches::run_signing(path, &args, &[("GIT_SEQUENCE_EDITOR", &editor), ("GIT_EDITOR", "true")]) {
            // Arrêté sur un commit à modifier (`edit`) : à continuer depuis l'interface.
            Ok(_) if operation(path) == Some("rebase") => Ok(OpResult { stopped: true, ..Default::default() }),
            Ok(_) => Ok(OpResult::default()),
            Err(_) if operation(path) == Some("rebase") && crate::branches::has_conflicts(path) => Ok(OpResult { conflicts: true, ..Default::default() }),
            Err(e) if operation(path) == Some("rebase") => {
                let _ = run(Some(path), &["rebase", "--abort"]);
                Err(classify(&e))
            }
            Err(e) => Err(classify(&e)),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};

    fn subjects(p: &Path, n: usize) -> Vec<String> {
        run(Some(p), &["log", "--format=%s", "-n", &n.to_string()]).unwrap().lines().map(str::to_string).collect()
    }

    fn setup() -> (tempfile::TempDir, Vec<String>) {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "base.txt", "0");
        let mut shas = vec![];
        for (i, name) in ["a", "b", "c", "d"].iter().enumerate() {
            std::fs::write(p.join(format!("{name}.txt")), format!("{i}")).unwrap();
            run(Some(p), &["add", "."]).unwrap();
            run(Some(p), &["commit", "-qm", name]).unwrap();
            shas.push(run(Some(p), &["rev-parse", "HEAD"]).unwrap());
        }
        (repo, shas)
    }

    fn step(sha: &str, action: &str, message: Option<&str>) -> Step {
        Step { sha: sha.into(), action: action.into(), message: message.map(str::to_string) }
    }

    #[test]
    fn plans_the_commits_after_the_base() {
        let (repo, shas) = setup();
        let p = repo.path();
        let plan = plan(p, Some(&format!("{}^", shas[0])), false).unwrap();
        assert_eq!(plan.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["a", "b", "c", "d"]);
        assert!(plan.commits.iter().all(|c| !c.pushed));
        assert_eq!(super::plan(p, Some("HEAD"), false).unwrap_err(), "rebase_nothing");
        // « À partir d'ici » sur un commit d'une autre branche : refusé ; « ici » (onto) : permis.
        run(Some(p), &["switch", "-q", "-c", "autre", &shas[1]]).unwrap();
        commit_file(p, "z.txt", "z");
        let other = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        assert_eq!(super::plan(p, Some(&other), false).unwrap_err(), "rebase_not_ancestor");
        assert_eq!(super::plan(p, Some("autre"), true).unwrap().commits.len(), 2);
    }

    #[test]
    fn reorders_rewords_squashes_and_drops() {
        let (repo, shas) = setup();
        let p = repo.path();
        let base = format!("{}^", shas[0]);
        // d en premier, a renommé, b réuni dans a, c retiré.
        let steps = [step(&shas[3], "pick", None), step(&shas[0], "reword", Some("A renommé")), step(&shas[1], "fixup", None), step(&shas[2], "drop", None)];
        let res = run_rebase(p, Some(&base), false, &steps, true).unwrap();
        assert!(!res.conflicts);
        assert_eq!(subjects(p, 3), ["A renommé", "d", "test"]);
        assert!(p.join("b.txt").exists() && !p.join("c.txt").exists());
        assert_eq!(operation(p), None);
    }

    #[test]
    fn a_squashed_commit_gets_the_chosen_message() {
        let (repo, shas) = setup();
        let p = repo.path();
        let base = format!("{}^", shas[0]);
        // a + b (réuni) + c (sans son message), avec un message choisi ; d gardé.
        let steps = [step(&shas[0], "pick", Some("A, B et C ensemble")), step(&shas[1], "squash", None), step(&shas[2], "fixup", None), step(&shas[3], "pick", None)];
        run_rebase(p, Some(&base), false, &steps, true).unwrap();
        assert_eq!(subjects(p, 3), ["d", "A, B et C ensemble", "test"]);
        assert!(p.join("b.txt").exists() && p.join("c.txt").exists());
        // Renommé puis réuni : le message donné est celui du commit final (pas suivi de celui de b).
        let (repo, shas) = setup();
        let p = repo.path();
        let base = format!("{}^", shas[0]);
        let steps = [step(&shas[0], "reword", Some("Tout")), step(&shas[2], "drop", None), step(&shas[1], "squash", None), step(&shas[3], "pick", None)];
        run_rebase(p, Some(&base), false, &steps, true).unwrap();
        assert_eq!(run(Some(p), &["log", "-1", "--format=%B", "HEAD~1"]).unwrap(), "Tout");
        assert!(!p.join("c.txt").exists());
    }

    #[test]
    fn refuses_bad_plans() {
        let (repo, shas) = setup();
        let p = repo.path();
        let base = format!("{}^", shas[0]);
        let all = |a: &str| shas.iter().map(|s| step(s, a, None)).collect::<Vec<_>>();
        assert_eq!(run_rebase(p, Some(&base), false, &all("drop"), true).unwrap_err(), "rebase_all_dropped");
        let mut s = all("pick");
        s[0].action = "squash".into();
        assert_eq!(run_rebase(p, Some(&base), false, &s, true).unwrap_err(), "rebase_squash_first");
        assert_eq!(run_rebase(p, Some(&base), false, &all("pick")[1..], true).unwrap_err(), "rebase_plan_changed");
        let mut s = all("pick");
        s[1].action = "reword".into();
        assert_eq!(run_rebase(p, Some(&base), false, &s, true).unwrap_err(), "empty_message");
        assert_eq!(operation(p), None);
    }

    #[test]
    fn stops_to_edit_a_commit_then_amends_what_is_staged() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "f.txt", "0\n");
        let base = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        commit_file(p, "a.txt", "1\n");
        let one = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        commit_file(p, "b.txt", "2\n");
        let two = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        let res = run_rebase(p, Some(&base), false, &[step(&one, "edit", None), step(&two, "pick", None)], true).unwrap();
        assert!(res.stopped && !res.conflicts);
        assert_eq!(operation(p), Some("rebase"));
        assert_eq!(crate::branches::rebase_edit(p).as_deref(), Some(one.as_str()));
        // Une modification non indexée : refusée avec une raison claire, rien n'avance.
        std::fs::write(p.join("a.txt"), "1 modifié\n").unwrap();
        assert_eq!(crate::branches::continue_operation(p).unwrap_err(), "rebase_edit_unstaged");
        // Indexée : ajoutée au commit modifié, puis la suite est rejouée.
        run(Some(p), &["add", "a.txt"]).unwrap();
        let res = crate::branches::continue_operation(p).unwrap();
        assert!(!res.stopped && !res.conflicts);
        assert_eq!(operation(p), None);
        assert_eq!(run(Some(p), &["show", "HEAD~1:a.txt"]).unwrap(), "1 modifié");
        assert_eq!(subjects(p, 2).len(), 2);
    }

    /// base → a → (merge de feature : f1, f2 partis de a) → c, sur main.
    fn merged_setup() -> (tempfile::TempDir, String) {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "base.txt", "0");
        let base = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        commit_file(p, "a.txt", "a");
        run(Some(p), &["switch", "-q", "-c", "feature"]).unwrap();
        commit_file(p, "f1.txt", "f1");
        commit_file(p, "f2.txt", "f2");
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        commit_file(p, "b.txt", "b");
        run(Some(p), &["merge", "-q", "--no-ff", "-m", "Merge feature", "feature"]).unwrap();
        commit_file(p, "c.txt", "c");
        (repo, base)
    }

    #[test]
    fn plans_a_range_with_merges_by_segment() {
        let (repo, base) = merged_setup();
        let p = repo.path();
        let plan = plan(p, Some(&base), false).unwrap();
        assert!(plan.merges);
        let order: Vec<(String, usize, bool, bool)> = plan.commits.iter().map(|c| (c.message.lines().next().unwrap_or("").to_string(), c.segment, c.side, c.merge)).collect();
        assert_eq!(order.len(), 6);
        // Tronçon principal (a, b), branche (f1, f2), merge, tronçon suivant (c).
        assert_eq!(order.iter().map(|o| o.1).collect::<Vec<_>>(), [0, 0, 1, 1, 2, 3]);
        assert_eq!(order.iter().map(|o| o.2).collect::<Vec<_>>(), [false, false, true, true, false, false]);
        assert!(order[4].3 && plan.commits[4].subject == "Merge feature");
        // Depuis le premier commit : refusé avec des merges.
        assert_eq!(super::plan(p, None, false).unwrap_err(), "rebase_merges_root");
    }

    #[test]
    fn replays_a_range_with_merges_and_keeps_them() {
        let (repo, base) = merged_setup();
        let p = repo.path();
        let plan = plan(p, Some(&base), false).unwrap();
        let shas: Vec<&str> = plan.commits.iter().map(|c| c.sha.as_str()).collect();
        // b avant a, f2 retiré, merge renommé, c gardé.
        let steps = [
            step(shas[1], "pick", None),
            step(shas[0], "pick", None),
            step(shas[2], "pick", None),
            step(shas[3], "drop", None),
            step(shas[4], "reword", Some("Merge renommé")),
            step(shas[5], "pick", None),
        ];
        let res = run_rebase(p, Some(&base), false, &steps, true).unwrap();
        assert!(!res.conflicts && !res.stopped);
        assert_eq!(operation(p), None);
        // Le merge est toujours là, avec deux parents, et renommé.
        assert_eq!(run(Some(p), &["log", "-1", "--format=%B", "HEAD~1"]).unwrap(), "Merge renommé");
        assert_eq!(run(Some(p), &["rev-list", "--parents", "-n", "1", "HEAD~1"]).unwrap().split(' ').count(), 3);
        assert!(p.join("f1.txt").exists() && !p.join("f2.txt").exists() && p.join("a.txt").exists() && p.join("c.txt").exists());
        // La branche fusionnée part toujours de a (réécrit) : elle a a.txt et f1, pas c.
        let files = |rev: &str| run(Some(p), &["ls-tree", "--name-only", rev]).unwrap();
        assert!(files("HEAD~1^2").contains("a.txt") && files("HEAD~1^2").contains("f1.txt"));
        assert!(!files("HEAD~1^1").contains("f1.txt"));
        assert_eq!(run(Some(p), &["rev-list", "--count", &format!("{base}..HEAD")]).unwrap(), "5");
    }

    #[test]
    fn refuses_bad_plans_with_merges() {
        let (repo, base) = merged_setup();
        let p = repo.path();
        let plan = plan(p, Some(&base), false).unwrap();
        let shas: Vec<&str> = plan.commits.iter().map(|c| c.sha.as_str()).collect();
        let all = |a: &[&str]| shas.iter().zip(a).map(|(s, a)| step(s, a, None)).collect::<Vec<_>>();
        // Un commit de la branche fusionnée passé sur la ligne principale.
        let mut moved = all(&["pick"; 6]);
        moved.swap(1, 2);
        assert_eq!(run_rebase(p, Some(&base), false, &moved, true).unwrap_err(), "rebase_segment_moved");
        // Premier de la branche réuni : rien avant lui dans sa branche.
        assert_eq!(run_rebase(p, Some(&base), false, &all(&["pick", "pick", "fixup", "pick", "pick", "pick"]), true).unwrap_err(), "rebase_squash_first");
        // Toute la branche retirée, ou le merge retiré / réuni.
        assert_eq!(run_rebase(p, Some(&base), false, &all(&["pick", "pick", "drop", "drop", "pick", "pick"]), true).unwrap_err(), "rebase_merge_empty");
        assert_eq!(run_rebase(p, Some(&base), false, &all(&["pick", "pick", "pick", "pick", "drop", "pick"]), true).unwrap_err(), "invalid_action");
        assert_eq!(operation(p), None);
    }

    #[test]
    fn a_branch_from_the_base_follows_it_and_one_from_below_keeps_its_start() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "m0.txt", "0");
        let m0 = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        commit_file(p, "m1.txt", "1");
        let base = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        // « vieille » part de m0 (sous la base), « neuve » de la base.
        run(Some(p), &["switch", "-q", "-c", "vieille", &m0]).unwrap();
        commit_file(p, "o.txt", "o");
        run(Some(p), &["switch", "-q", "-c", "neuve", &base]).unwrap();
        commit_file(p, "n.txt", "n");
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        commit_file(p, "a.txt", "a");
        run(Some(p), &["merge", "-q", "--no-ff", "-m", "Merge vieille", "vieille"]).unwrap();
        run(Some(p), &["merge", "-q", "--no-ff", "-m", "Merge neuve", "neuve"]).unwrap();
        let plan = plan(p, Some(&base), false).unwrap();
        let fork = |f: &str| plan.commits.iter().find(|c| c.side && run(Some(p), &["show", "--name-only", "--format=", &c.sha]).unwrap() == f).unwrap().fork.clone();
        assert_eq!(fork("o.txt").as_deref(), Some(m0.as_str()));
        assert_eq!(fork("n.txt").as_deref(), Some("onto"));
        // Tout gardé, sauf a renommé : les deux merges sont refaits.
        let steps: Vec<Step> = plan.commits.iter().enumerate().map(|(i, c)| step(&c.sha, if i == 0 { "reword" } else { "pick" }, if i == 0 { Some("A") } else { None })).collect();
        run_rebase(p, Some(&base), false, &steps, true).unwrap();
        assert_eq!(run(Some(p), &["rev-list", "--merges", "--count", &format!("{base}..HEAD")]).unwrap(), "2");
        assert_eq!(run(Some(p), &["merge-base", "HEAD^2", "HEAD~1^2"]).unwrap(), m0);
    }

    /// feature fusionnée une première fois (f1, f2), puis f3 et une seconde fusion : f3 repart de
    /// f2 réécrit, comme avec git ; f2 retiré, f3 repart de f1.
    #[test]
    fn a_branch_merged_twice_continues_from_its_first_part() {
        for drop_f2 in [false, true] {
            let (repo, base) = merged_setup();
            let p = repo.path();
            run(Some(p), &["switch", "-q", "feature"]).unwrap();
            commit_file(p, "f3.txt", "f3");
            run(Some(p), &["switch", "-q", "main"]).unwrap();
            run(Some(p), &["merge", "-q", "--no-ff", "-m", "Merge feature 2", "feature"]).unwrap();
            let plan = plan(p, Some(&base), false).unwrap();
            let by_file = |f: &str| plan.commits.iter().find(|c| run(Some(p), &["show", "--name-only", "--format=", &c.sha]).unwrap() == f).unwrap();
            let (f2, f3) = (by_file("f2.txt"), by_file("f3.txt"));
            assert!(f3.side && f3.segment != f2.segment);
            assert_eq!(f3.fork.as_deref(), Some(f2.sha.as_str()));
            // a renommé : tout est réécrit.
            let steps: Vec<Step> = plan
                .commits
                .iter()
                .enumerate()
                .map(|(i, c)| match () {
                    _ if i == 0 => step(&c.sha, "reword", Some("A")),
                    _ if drop_f2 && c.sha == f2.sha => step(&c.sha, "drop", None),
                    _ => step(&c.sha, "pick", None),
                })
                .collect();
            let res = run_rebase(p, Some(&base), false, &steps, true).unwrap();
            assert!(!res.conflicts && !res.stopped);
            // main : A, b, Merge feature, c, Merge feature 2 ; f3 posé sur le haut de la première fusion.
            assert_eq!(run(Some(p), &["rev-list", "--merges", "--count", &format!("{base}..HEAD")]).unwrap(), "2");
            assert_eq!(run(Some(p), &["rev-parse", "HEAD^2^"]).unwrap(), run(Some(p), &["rev-parse", "HEAD~2^2"]).unwrap());
            assert_eq!(p.join("f2.txt").exists(), !drop_f2);
            assert!(p.join("f3.txt").exists() && p.join("f1.txt").exists());
            assert_eq!(run(Some(p), &["log", "-1", "--format=%s", "HEAD~4"]).unwrap(), "A");
        }
    }

    #[test]
    fn refuses_a_merge_inside_a_merged_branch() {
        let (repo, base) = merged_setup();
        let p = repo.path();
        // Sur feature, un merge d'une autre branche, puis feature refusionnée dans main.
        run(Some(p), &["switch", "-q", "-c", "autre", &base]).unwrap();
        commit_file(p, "x.txt", "x");
        run(Some(p), &["switch", "-q", "feature"]).unwrap();
        run(Some(p), &["merge", "-q", "--no-ff", "-m", "Merge autre", "autre"]).unwrap();
        run(Some(p), &["switch", "-q", "main"]).unwrap();
        run(Some(p), &["merge", "-q", "--no-ff", "-m", "Merge feature 2", "feature"]).unwrap();
        assert_eq!(plan(p, Some(&base), false).unwrap_err(), "rebase_merges_complex");
    }

    #[test]
    fn stops_on_conflicts() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "f.txt", "0\n");
        let base = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        commit_file(p, "f.txt", "1\n");
        let one = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        commit_file(p, "f.txt", "2\n");
        let two = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        // Inverser deux modifications de la même ligne : conflit.
        let res = run_rebase(p, Some(&base), false, &[step(&two, "pick", None), step(&one, "pick", None)], true).unwrap();
        assert!(res.conflicts);
        assert_eq!(operation(p), Some("rebase"));
        run(Some(p), &["rebase", "--abort"]).unwrap();
    }
}
