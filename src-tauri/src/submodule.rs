//! Submodules du dépôt : liste et état (lus sans un processus par submodule quand c'est
//! possible), mise à jour (`git submodule update`, opération réseau), commits entre deux
//! versions enregistrées (« abc → def » du diff).

use crate::git::{run, run_env};
use crate::history::{check_dir, check_sha};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Au-delà, la liste des commits entre deux versions est coupée (`truncated`).
const LOG_MAX: usize = 200;

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Submodule {
    /// Chemin depuis la racine du dépôt ouvert (séparateurs `/`), submodules imbriqués compris.
    pub path: String,
    /// Nom dans `.gitmodules` (souvent le chemin).
    pub name: String,
    pub url: Option<String>,
    /// Commit enregistré par le dépôt qui le contient (index) ; `None` en conflit.
    pub recorded: Option<String>,
    /// Commit extrait dans le submodule ; `None` s'il n'est pas initialisé.
    pub head: Option<String>,
    /// "ok", "uninit" (pas initialisé), "moved" (sur un autre commit), "conflict", "missing"
    /// (adresse absente de `.gitmodules`).
    pub state: String,
    /// Modifications en cours dans le submodule.
    pub dirty: bool,
    /// Décalé : commits du submodule absents du commit enregistré, et l'inverse.
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    /// Profondeur (0 : submodule du dépôt ouvert).
    pub depth: u32,
    /// Submodule qui le contient (chemin), pour les imbriqués.
    pub parent: Option<String>,
}

/// `.gitmodules` d'un dossier → (nom, chemin, adresse), dans l'ordre du fichier.
fn read_gitmodules(dir: &Path) -> Vec<(String, String, Option<String>)> {
    if !dir.join(".gitmodules").is_file() {
        return Vec::new();
    }
    let out = run(Some(dir), &["config", "-f", ".gitmodules", "--get-regexp", r"^submodule\..*\.(path|url)$"]).unwrap_or_default();
    let mut list: Vec<(String, String, Option<String>)> = Vec::new();
    let mut urls: HashMap<String, String> = HashMap::new();
    for line in out.lines() {
        let Some((key, value)) = line.split_once(' ') else { continue };
        let Some(rest) = key.strip_prefix("submodule.") else { continue };
        if let Some(name) = rest.strip_suffix(".path") {
            list.push((name.to_string(), value.trim().trim_end_matches('/').to_string(), None));
        } else if let Some(name) = rest.strip_suffix(".url") {
            urls.insert(name.to_string(), value.trim().to_string());
        }
    }
    for item in &mut list {
        item.2 = urls.get(&item.0).cloned().filter(|u| !u.is_empty());
    }
    list
}

/// Dossier `.git` d'un submodule extrait : `.git` est un dossier, ou un fichier `gitdir: …`.
fn git_dir(dir: &Path) -> Option<PathBuf> {
    let dot = dir.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let target = text.trim().strip_prefix("gitdir:")?.trim();
    let p = Path::new(target);
    Some(if p.is_absolute() { p.to_path_buf() } else { dir.join(p) })
}

/// Commit extrait d'un submodule, lu dans son `HEAD` (détachée d'ordinaire) ; une branche
/// passe par `rev-parse`.
fn head_of(dir: &Path) -> Option<String> {
    let gd = git_dir(dir)?;
    let head = std::fs::read_to_string(gd.join("HEAD")).ok()?;
    let head = head.trim();
    if head.len() == 40 && head.chars().all(|c| c.is_ascii_hexdigit()) {
        return Some(head.to_string());
    }
    run(Some(dir), &["rev-parse", "-q", "--verify", "HEAD"]).ok().filter(|s| !s.is_empty())
}

/// `git ls-files -s` des chemins : gitlinks (mode 160000) → commit enregistré ; plusieurs
/// étapes pour un même chemin : conflit.
fn recorded(dir: &Path, paths: &[&str]) -> HashMap<String, Option<String>> {
    let mut args = vec!["--literal-pathspecs", "ls-files", "-s", "-z", "--"];
    args.extend(paths);
    let out = crate::git::run_raw(Some(dir), &args).unwrap_or_default();
    let mut map: HashMap<String, Option<String>> = HashMap::new();
    for entry in out.split('\0').filter(|e| !e.is_empty()) {
        let Some((meta, path)) = entry.split_once('\t') else { continue };
        let mut f = meta.split(' ');
        let (mode, sha, stage) = (f.next().unwrap_or(""), f.next().unwrap_or(""), f.next().unwrap_or("0"));
        if mode != "160000" {
            continue;
        }
        let value = if stage == "0" { Some(sha.to_string()) } else { None };
        map.entry(path.to_string()).and_modify(|v| *v = None).or_insert(value);
    }
    map
}

/// Submodules aux modifications en cours, d'après `git status --porcelain=v2` du dépôt qui
/// les contient (champ `S<c><m><u>`).
fn dirty(dir: &Path, paths: &[&str]) -> Vec<String> {
    let mut args = vec!["--literal-pathspecs", "status", "--porcelain=v2", "-z", "--ignore-submodules=none", "--"];
    args.extend(paths);
    let out = crate::git::run_raw(Some(dir), &args).unwrap_or_default();
    let mut list = Vec::new();
    for entry in out.split('\0') {
        let f: Vec<&str> = entry.splitn(9, ' ').collect();
        // `1 XY sub mH mI mW hH hI path`
        if f.len() == 9 && f[0] == "1" && f[2].starts_with('S') {
            let s = f[2].as_bytes();
            if s.get(2) == Some(&b'M') || s.get(3) == Some(&b'U') {
                list.push(f[8].to_string());
            }
        }
    }
    list
}

fn scan(dir: &Path, prefix: &str, depth: u32, parent: Option<&str>, out: &mut Vec<Submodule>) {
    let modules = read_gitmodules(dir);
    if modules.is_empty() || depth > 8 {
        return;
    }
    let paths: Vec<&str> = modules.iter().map(|m| m.1.as_str()).collect();
    let rec = recorded(dir, &paths);
    let dirty = dirty(dir, &paths);
    for (name, rel, url) in &modules {
        // Entrée de `.gitmodules` sans gitlink (submodule retiré sans nettoyer) : ignorée.
        let Some(recorded) = rec.get(rel).cloned() else { continue };
        let sub_dir = dir.join(rel);
        let head = head_of(&sub_dir);
        let state = if recorded.is_none() {
            "conflict"
        } else if url.is_none() {
            "missing"
        } else if head.is_none() {
            "uninit"
        } else if head != recorded {
            "moved"
        } else {
            "ok"
        };
        let (mut ahead, mut behind) = (None, None);
        if state == "moved" {
            let range = format!("{}...{}", recorded.as_deref().unwrap_or(""), head.as_deref().unwrap_or(""));
            if let Ok(c) = run(Some(&sub_dir), &["rev-list", "--left-right", "--count", &range]) {
                let mut n = c.split_whitespace().map(|x| x.parse::<u32>().ok());
                behind = n.next().flatten();
                ahead = n.next().flatten();
            }
        }
        let full = format!("{prefix}{rel}");
        out.push(Submodule {
            path: full.clone(),
            name: name.clone(),
            url: url.clone(),
            recorded,
            head: head.clone(),
            state: state.into(),
            dirty: dirty.iter().any(|d| d == rel),
            ahead,
            behind,
            depth,
            parent: parent.map(str::to_string),
        });
        if head.is_some() {
            scan(&sub_dir, &format!("{full}/"), depth + 1, Some(&full), out);
        }
    }
}

/// Submodules du dépôt de `path` (imbriqués compris, juste après celui qui les contient).
pub fn list(path: &Path) -> Result<Vec<Submodule>, String> {
    check_dir(path)?;
    let top = crate::git::toplevel(path)?;
    let mut out = Vec::new();
    scan(&top, "", 0, None, &mut out);
    Ok(out)
}

/// Dépôt qui contient celui de `path` comme submodule (sa racine), `None` sinon.
pub fn parent_repo(path: &Path) -> Result<Option<String>, String> {
    check_dir(path)?;
    let out = run(Some(path), &["rev-parse", "--show-superproject-working-tree"]).unwrap_or_default();
    Ok(Some(out.replace('\\', "/")).filter(|s| !s.is_empty()))
}

fn check_paths(paths: &[String]) -> Result<(), String> {
    // Relatif à la racine (pas de chemin absolu ni de `..`) : `top.join(p)` reste dans le dépôt.
    if paths.iter().any(|p| p.starts_with('-') || p.starts_with(':') || p.split(['/', '\\']).any(|c| c == "..") || crate::worktree::check_relative(p).is_err()) {
        return Err("invalid_path".into());
    }
    Ok(())
}

/// Dépôt qui contient le submodule `sub` (chemin depuis `top`, imbriqués compris) et son chemin
/// dans ce dépôt : `git submodule update` ne connaît que les submodules de son propre dépôt.
fn owner(top: &Path, sub: &str) -> (PathBuf, String) {
    let (mut dir, mut rest) = (top.to_path_buf(), sub.to_string());
    'down: loop {
        let modules = read_gitmodules(&dir);
        if modules.iter().any(|m| m.1 == rest) {
            break;
        }
        for (_, p, _) in &modules {
            // Un vrai submodule extrait : `.gitmodules` peut nommer un simple dossier du dépôt.
            if let Some(r) = rest.strip_prefix(&format!("{p}/")).filter(|_| git_dir(&dir.join(p)).is_some()) {
                dir = dir.join(p);
                rest = r.to_string();
                continue 'down;
            }
        }
        break;
    }
    (dir, rest)
}

/// `git submodule update [--init] --recursive -- <chemins>` (tous si `paths` est vide) :
/// remet chaque submodule sur le commit enregistré, en le clonant s'il le faut.
pub fn update(path: &Path, paths: &[String], init: bool) -> Result<(), String> {
    update_env(path, paths, init, &[])
}

fn update_env(path: &Path, paths: &[String], init: bool, env: &[(&str, &str)]) -> Result<(), String> {
    check_dir(path)?;
    check_paths(paths)?;
    let top = crate::git::toplevel(path)?;
    // Un submodule imbriqué se met à jour depuis le submodule qui le contient ; dans l'ordre
    // reçu (celui de la liste : un parent avant ses imbriqués).
    let mut groups: Vec<(PathBuf, Vec<String>)> = vec![(top.clone(), vec![])];
    for p in paths {
        let (dir, rel) = owner(&top, p);
        match groups.iter_mut().find(|g| g.0 == dir) {
            Some(g) => g.1.push(rel),
            None => groups.push((dir, vec![rel])),
        }
    }
    for (dir, rels) in &groups {
        if rels.is_empty() && !paths.is_empty() {
            continue;
        }
        update_in(dir, rels, init, env)?;
    }
    Ok(())
}

fn update_in(dir: &Path, paths: &[String], init: bool, env: &[(&str, &str)]) -> Result<(), String> {
    let mut args = vec!["submodule", "update", "--recursive"];
    if init {
        args.push("--init");
    }
    args.push("--");
    args.extend(paths.iter().map(String::as_str));
    run_env(Some(dir), &args, env).map(|_| ()).map_err(|e| {
        if e.contains("local changes") || e.contains("would be overwritten") {
            "submodule_dirty".to_string()
        } else {
            crate::branches::classify(&e)
        }
    })
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubCommit {
    pub sha: String,
    pub author: String,
    pub time: i64,
    pub summary: String,
}

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleLog {
    /// Commits de `to` absents de `from` (récent d'abord).
    pub added: Vec<SubCommit>,
    /// Commits de `from` absents de `to` (retour en arrière, ou histoires séparées).
    pub removed: Vec<SubCommit>,
    /// Submodule pas initialisé, ou un des deux commits absent (pas encore récupéré).
    pub unavailable: bool,
    pub truncated: bool,
}

fn commits(dir: &Path, range: &str) -> Result<(Vec<SubCommit>, bool), String> {
    let max = format!("--max-count={}", LOG_MAX + 1);
    let out = run(Some(dir), &["log", &max, "--format=%H%x1f%an%x1f%at%x1f%s", range, "--"])?;
    let mut list: Vec<SubCommit> = out
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.splitn(4, '\x1f').collect();
            (f.len() == 4).then(|| SubCommit { sha: f[0].into(), author: f[1].into(), time: f[2].parse().unwrap_or(0), summary: f[3].into() })
        })
        .collect();
    let truncated = list.len() > LOG_MAX;
    list.truncate(LOG_MAX);
    Ok((list, truncated))
}

/// Commits entre deux versions d'un submodule (`sub` : son chemin dans le dépôt), lus dans
/// le submodule. Un côté absent (ajouté / retiré) : seulement l'autre.
pub fn log(path: &Path, sub: &str, from: Option<&str>, to: Option<&str>) -> Result<SubmoduleLog, String> {
    check_dir(path)?;
    check_paths(&[sub.to_string()])?;
    for s in [from, to].into_iter().flatten() {
        check_sha(s)?;
    }
    let top = crate::git::toplevel(path)?;
    let dir = top.join(sub);
    let mut res = SubmoduleLog::default();
    if head_of(&dir).is_none() {
        res.unavailable = true;
        return Ok(res);
    }
    let has = |s: &str| run(Some(&dir), &["cat-file", "-e", &format!("{s}^{{commit}}")]).is_ok();
    if [from, to].into_iter().flatten().any(|s| !has(s)) {
        res.unavailable = true;
        return Ok(res);
    }
    match (from, to) {
        (Some(a), Some(b)) => {
            let (added, t1) = commits(&dir, &format!("{a}..{b}"))?;
            let (removed, t2) = commits(&dir, &format!("{b}..{a}"))?;
            res.added = added;
            res.removed = removed;
            res.truncated = t1 || t2;
        }
        // Ajouté : son commit seul (l'histoire entière n'apprend rien) ; idem pour un retrait.
        (None, Some(b)) => res.added = commits(&dir, b)?.0.into_iter().take(1).collect(),
        (Some(a), None) => res.removed = commits(&dir, a)?.0.into_iter().take(1).collect(),
        (None, None) => {}
    }
    Ok(res)
}

/// Nom de branche passé à `-b` : pas d'option, ni d'espace ou de fin de ligne.
fn check_branch(branch: &str) -> Result<(), String> {
    if branch.is_empty() || branch.starts_with('-') || branch.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("invalid_branch_name".into());
    }
    Ok(())
}

/// Ajoute le submodule `url` dans `sub` (`git submodule add`, commande réseau : clone) ;
/// `branch` : branche suivie (`-b`). `.gitmodules` et le lien sont indexés, pas commités.
pub fn add(path: &Path, url: &str, sub: &str, branch: Option<&str>) -> Result<(), String> {
    add_env(path, url, sub, branch, &[])
}

fn add_env(path: &Path, url: &str, sub: &str, branch: Option<&str>, env: &[(&str, &str)]) -> Result<(), String> {
    check_dir(path)?;
    crate::remotes::check_url(url)?;
    let sub = sub.trim().trim_matches('/');
    check_paths(&[sub.to_string()])?;
    if sub.is_empty() {
        return Err("invalid_path".into());
    }
    let mut args = vec!["submodule", "add", "-q"];
    if let Some(b) = branch.map(str::trim).filter(|b| !b.is_empty()) {
        check_branch(b)?;
        args.extend(["-b", b]);
    }
    args.extend(["--", url, sub]);
    run_env(Some(path), &args, env).map(|_| ()).map_err(|e| {
        if e.contains("already exists in the index") || e.contains("already exists and is not a valid git repo") {
            "submodule_exists".into()
        } else {
            crate::branches::classify(&e)
        }
    })
}

/// Retire le submodule `sub` (de premier niveau) : `deinit`, `git rm`, puis son dépôt rangé
/// dans `.git/modules` (sinon un nouvel ajout au même nom réutiliserait l'ancien). Retrait
/// indexé, pas commité.
pub fn remove(path: &Path, sub: &str) -> Result<(), String> {
    check_dir(path)?;
    check_paths(&[sub.to_string()])?;
    let listed = run(Some(path), &["config", "-f", ".gitmodules", "--get-regexp", r"^submodule\..*\.path$"]).unwrap_or_default();
    let entries: Vec<(&str, &str)> = listed
        .lines()
        .filter_map(|l| {
            let (key, value) = l.split_once(' ')?;
            Some((key.strip_prefix("submodule.")?.strip_suffix(".path")?, value))
        })
        .collect();
    let name = entries.iter().find(|(_, p)| *p == sub).ok_or("submodule_not_found")?.0;
    // Chemin pris tel quel : écrit comme un motif, il viserait aussi d'autres submodules.
    run(Some(path), &["--literal-pathspecs", "submodule", "deinit", "-q", "-f", "--", sub])?;
    run(Some(path), &["--literal-pathspecs", "rm", "-q", "-f", "--", sub])?;
    let git_dir = run(Some(path), &["rev-parse", "--absolute-git-dir"])?;
    let modules = Path::new(&git_dir).join("modules");
    let dir = modules.join(name);
    // Le nom vient de `.gitmodules` : on ne supprime qu'un vrai dépôt rangé sous `.git/modules`,
    // et jamais celui d'un autre submodule (même nom, ou rangé dessous : `lib` et `lib/b`).
    let parts = |n: &str| n.split(['/', '\\']).map(str::to_lowercase).collect::<Vec<_>>();
    let mine = parts(name);
    let plain = !mine.iter().any(|c| c.is_empty() || c.trim_end_matches(['.', ' ']).is_empty() || c.contains(':'));
    let shared = entries.iter().any(|(n, p)| *p != sub && parts(n).starts_with(&mine));
    let real = std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) && dir.join("HEAD").is_file() && dir.join("objects").is_dir();
    if plain && !shared && real && dir.starts_with(&modules) {
        let _ = std::fs::remove_dir_all(&dir);
    }
    Ok(())
}

/// Change l'URL du submodule `sub` (`git submodule set-url`, qui la recopie dans sa config) ;
/// `.gitmodules` indexé.
pub fn set_url(path: &Path, sub: &str, url: &str) -> Result<(), String> {
    check_dir(path)?;
    check_paths(&[sub.to_string()])?;
    crate::remotes::check_url(url)?;
    run(Some(path), &["submodule", "set-url", "--", sub, url])?;
    run(Some(path), &["add", "--", ".gitmodules"]).map(|_| ())
}

/// Branche suivie par le submodule `sub` (`None` : celle par défaut du remote) ; `.gitmodules`
/// indexé.
pub fn set_branch(path: &Path, sub: &str, branch: Option<&str>) -> Result<(), String> {
    check_dir(path)?;
    check_paths(&[sub.to_string()])?;
    match branch.map(str::trim).filter(|b| !b.is_empty()) {
        Some(b) => {
            check_branch(b)?;
            run(Some(path), &["submodule", "set-branch", "-b", b, "--", sub])?;
        }
        None => {
            run(Some(path), &["submodule", "set-branch", "--default", "--", sub])?;
        }
    }
    run(Some(path), &["add", "--", ".gitmodules"]).map(|_| ())
}

/// Branche suivie du submodule `sub` d'après `.gitmodules` (`None` : celle par défaut).
pub fn branch_of(path: &Path, sub: &str) -> Option<String> {
    let out = run(Some(path), &["config", "-f", ".gitmodules", "--get-regexp", r"^submodule\..*\.(path|branch)$"]).ok()?;
    let mut paths: HashMap<String, String> = HashMap::new();
    let mut branches: HashMap<String, String> = HashMap::new();
    for l in out.lines() {
        let Some((key, value)) = l.split_once(' ') else { continue };
        if let Some(name) = key.strip_prefix("submodule.").and_then(|k| k.strip_suffix(".path")) {
            paths.insert(name.to_string(), value.to_string());
        } else if let Some(name) = key.strip_prefix("submodule.").and_then(|k| k.strip_suffix(".branch")) {
            branches.insert(name.to_string(), value.to_string());
        }
    }
    let name = paths.iter().find(|(_, p)| p.as_str() == sub)?.0;
    branches.get(name).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::commit_file;

    const FILE_OK: [(&str, &str); 3] = [("GIT_CONFIG_COUNT", "1"), ("GIT_CONFIG_KEY_0", "protocol.file.allow"), ("GIT_CONFIG_VALUE_0", "always")];

    fn sha(dir: &Path) -> String {
        run(Some(dir), &["rev-parse", "HEAD"]).unwrap()
    }

    #[test]
    fn removing_a_submodule_keeps_the_repository_of_another() {
        let (lib, top) = (crate::git::tests::temp_repo(), crate::git::tests::temp_repo());
        let (lib, top) = (lib.path(), top.path());
        commit_file(lib, "a.txt", "1");
        commit_file(top, "a.txt", "1");
        let url = lib.to_string_lossy().replace('\\', "/");
        let add = |name: &str, at: &str| run_env(Some(top), &["submodule", "add", "-q", "--name", name, &url, at], &FILE_OK).unwrap();
        add("x", "a");
        add("z", "c");
        // Git refuse de ranger lui-même un dépôt dans un autre ; `.gitmodules` peut l'écrire.
        run(Some(top), &["config", "-f", ".gitmodules", "submodule.x/y.path", "b"]).unwrap();
        run(Some(top), &["add", ".gitmodules"]).unwrap();
        remove(top, "a").unwrap();
        assert!(top.join(".git/modules/x/HEAD").is_file(), "un autre submodule est rangé dessous");
        remove(top, "c").unwrap();
        assert!(!top.join(".git/modules/z").exists());
    }

    #[test]
    fn add_change_and_remove_a_submodule() {
        let (root, sub, top, _clone) = setup();
        let url = sub.to_string_lossy().to_string();
        add_env(&top, &url, "vendor/autre/", Some("main"), &FILE_OK).unwrap();
        assert!(top.join("vendor/autre/a.txt").is_file());
        assert_eq!(branch_of(&top, "vendor/autre").as_deref(), Some("main"));
        assert_eq!(add_env(&top, &url, "vendor/autre", None, &FILE_OK).unwrap_err(), "submodule_exists");
        assert_eq!(add_env(&top, &url, "../x", None, &FILE_OK).unwrap_err(), "invalid_path");
        assert_eq!(add_env(&top, &url, "x", Some("-b"), &FILE_OK).unwrap_err(), "invalid_branch_name");
        // Branche et URL changées : dans `.gitmodules`, indexé.
        set_branch(&top, "vendor/autre", Some("dev")).unwrap();
        assert_eq!(branch_of(&top, "vendor/autre").as_deref(), Some("dev"));
        set_branch(&top, "vendor/autre", None).unwrap();
        assert_eq!(branch_of(&top, "vendor/autre"), None);
        set_url(&top, "vendor/autre", "https://exemple.fr/autre.git").unwrap();
        let staged = run(Some(&top), &["show", ":.gitmodules"]).unwrap();
        assert!(staged.contains("url = https://exemple.fr/autre.git"), "{staged}");
        // Retrait : plus de dossier, plus de dépôt rangé, et un nouvel ajout au même endroit passe.
        remove(&top, "vendor/autre").unwrap();
        assert!(!top.join("vendor/autre").exists());
        assert!(!top.join(".git/modules/vendor/autre").exists());
        assert_eq!(remove(&top, "absent").unwrap_err(), "submodule_not_found");
        add_env(&top, &url, "vendor/autre", None, &FILE_OK).unwrap();
        drop(root);
    }

    /// Dépôt `top` avec le submodule `libs/sub` (dépôt `sub`, deux commits), puis un clone
    /// de `top` dont le submodule n'est pas initialisé.
    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let sub = root.path().join("sub");
        let top = root.path().join("top");
        for d in [&sub, &top] {
            std::fs::create_dir(d).unwrap();
            run(Some(d), &["init", "-q", "-b", "main"]).unwrap();
            run(Some(d), &["config", "user.name", "T"]).unwrap();
            run(Some(d), &["config", "user.email", "t@x"]).unwrap();
            run(Some(d), &["config", "commit.gpgsign", "false"]).unwrap();
        }
        commit_file(&sub, "a.txt", "1");
        run_env(Some(&top), &["submodule", "add", "-q", "../sub", "libs/sub"], &FILE_OK).unwrap();
        run(Some(&top), &["commit", "-qm", "submodule"]).unwrap();
        let clone = root.path().join("clone");
        run(Some(root.path()), &["clone", "-q", "top", "clone"]).unwrap();
        (root, sub, top, clone)
    }

    #[test]
    fn lists_states_and_updates() {
        let (_root, sub, top, clone) = setup();
        let l = list(&top).unwrap();
        assert_eq!(l.len(), 1);
        assert_eq!((l[0].path.as_str(), l[0].state.as_str(), l[0].dirty), ("libs/sub", "ok", false));
        assert!(l[0].url.as_deref().unwrap().ends_with("sub"));

        assert_eq!(parent_repo(&top).unwrap(), None);
        let up = parent_repo(&top.join("libs/sub")).unwrap().unwrap();
        assert_eq!(std::fs::canonicalize(up).unwrap(), std::fs::canonicalize(&top).unwrap());
        // Clone : pas initialisé (pas de liste de commits), puis mis à jour.
        let c = list(&clone).unwrap();
        assert_eq!((c[0].state.as_str(), c[0].head.as_ref()), ("uninit", None));
        let r = c[0].recorded.clone().unwrap();
        assert!(log(&clone, "libs/sub", Some(&r), Some(&r)).unwrap().unavailable);
        update_env(&clone, &[], true, &FILE_OK).unwrap();
        assert_eq!(list(&clone).unwrap()[0].state, "ok");

        // Un commit de plus dans le submodule : décalé d'un commit en avance.
        let inner = top.join("libs/sub");
        run(Some(&inner), &["config", "user.name", "T"]).unwrap();
        run(Some(&inner), &["config", "user.email", "t@x"]).unwrap();
        run(Some(&inner), &["config", "commit.gpgsign", "false"]).unwrap();
        let before = sha(&inner);
        commit_file(&inner, "b.txt", "2");
        let l = list(&top).unwrap();
        assert_eq!((l[0].state.as_str(), l[0].ahead, l[0].behind), ("moved", Some(1), Some(0)));
        // Modification en cours dans le submodule.
        std::fs::write(inner.join("a.txt"), "modifié").unwrap();
        assert!(list(&top).unwrap()[0].dirty);

        // Commits entre les deux versions.
        let lg = log(&top, "libs/sub", Some(&before), Some(&sha(&inner))).unwrap();
        assert_eq!((lg.added.len(), lg.removed.len(), lg.unavailable), (1, 0, false));
        let back = log(&top, "libs/sub", Some(&sha(&inner)), Some(&before)).unwrap();
        assert_eq!((back.added.len(), back.removed.len()), (0, 1));
        // Commit absent du submodule (pas encore récupéré) : pas de liste.
        assert!(log(&top, "libs/sub", Some(&before), Some(&"1".repeat(40))).unwrap().unavailable);
        let _ = sub;
        assert_eq!(log(&top, "../x", None, None).unwrap_err(), "invalid_path");
        assert_eq!(update(&top, &["-x".into()], false).unwrap_err(), "invalid_path");
        let abs = if cfg!(windows) { "C:\\x" } else { "/x" };
        assert_eq!(log(&top, abs, None, None).unwrap_err(), "invalid_path");
    }

    /// Submodule imbriqué (`libs/sub/deep` : `deep` dans `sub`) : initialisé à lui seul depuis
    /// le dépôt ouvert, après son parent.
    #[test]
    fn updates_a_nested_submodule_by_its_path() {
        let (root, sub, top, _clone) = setup();
        let deep = root.path().join("deep");
        std::fs::create_dir(&deep).unwrap();
        run(Some(&deep), &["init", "-q", "-b", "main"]).unwrap();
        run(Some(&deep), &["-c", "user.name=T", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "deep"]).unwrap();
        run_env(Some(&sub), &["submodule", "add", "-q", "../deep", "deep"], &FILE_OK).unwrap();
        run(Some(&sub), &["commit", "-qm", "deep"]).unwrap();
        let inner = top.join("libs/sub");
        run_env(Some(&inner), &["pull", "-q", "--no-rebase"], &FILE_OK).unwrap();
        run(Some(&top), &["-c", "user.name=T", "-c", "user.email=t@x", "commit", "-qam", "sub à jour"]).unwrap();
        let clone = root.path().join("clone2");
        run(Some(root.path()), &["clone", "-q", "top", "clone2"]).unwrap();
        // Le parent seul (sans `--recursive`) : l'imbriqué reste à initialiser.
        run_env(Some(&clone), &["submodule", "update", "--init", "--", "libs/sub"], &FILE_OK).unwrap();
        let state = |p: &str| list(&clone).unwrap().into_iter().find(|s| s.path == p).map(|s| s.state);
        assert_eq!(state("libs/sub/deep").as_deref(), Some("uninit"));
        update_env(&clone, &["libs/sub/deep".into()], true, &FILE_OK).unwrap();
        assert_eq!(state("libs/sub/deep").as_deref(), Some("ok"));
    }

    #[test]
    fn a_submodule_diff_shows_the_two_commits() {
        let (_root, _sub, top, _clone) = setup();
        let inner = top.join("libs/sub");
        let before = sha(&inner);
        run(Some(&inner), &["-c", "user.name=T", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "deux"]).unwrap();
        let after = sha(&inner);
        let d = crate::worktree::file_diff(&top, "libs/sub", None, "unstaged", false, false).unwrap();
        let s = d.submodule.expect("diff de submodule");
        assert_eq!((s.from.as_deref(), s.to.as_deref(), s.dirty), (Some(before.as_str()), Some(after.as_str()), false));
        assert!(d.hunks.is_empty());
        std::fs::write(inner.join("x.txt"), "x").unwrap();
        run(Some(&inner), &["add", "x.txt"]).unwrap();
        let d = crate::worktree::file_diff(&top, "libs/sub", None, "unstaged", false, false).unwrap();
        assert!(d.submodule.unwrap().dirty);
    }

    /// Deux branches qui déplacent le submodule chacune vers son commit : le merge est en
    /// conflit sur le gitlink, réglé en gardant un côté (l'index reçoit ce commit).
    #[test]
    fn a_conflicted_submodule_keeps_one_side() {
        use crate::worktree::{conflict_sides, conflict_versions, resolve_conflict_with};
        let (_root, _sub, top, _clone) = setup();
        let inner = top.join("libs/sub");
        let empty = |m: &str| run(Some(&inner), &["-c", "user.name=T", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", m]).unwrap();
        let base = sha(&inner);
        run(Some(&top), &["checkout", "-q", "-b", "autre"]).unwrap();
        empty("leur");
        let theirs = sha(&inner);
        run(Some(&top), &["commit", "-qam", "sub leur"]).unwrap();
        run(Some(&top), &["checkout", "-q", "main"]).unwrap();
        run(Some(&inner), &["checkout", "-q", &base]).unwrap();
        empty("nôtre");
        let ours = sha(&inner);
        run(Some(&top), &["commit", "-qam", "sub nôtre"]).unwrap();
        assert!(run(Some(&top), &["merge", "-q", "autre"]).is_err());

        assert_eq!(conflict_versions(&top, "libs/sub").unwrap_err(), "conflict_submodule");
        let s = conflict_sides(&top, "libs/sub").unwrap();
        let link = s.submodule.expect("gitlink en conflit");
        assert_eq!((link.base.as_deref(), link.ours.as_deref(), link.theirs.as_deref()), (Some(base.as_str()), Some(ours.as_str()), Some(theirs.as_str())));

        resolve_conflict_with(&top, "libs/sub", "theirs").unwrap();
        assert!(run(Some(&top), &["ls-files", "-u"]).unwrap().is_empty());
        let staged = run(Some(&top), &["rev-parse", ":libs/sub"]).unwrap();
        assert_eq!(staged, theirs);
        // Le dossier du submodule n'a pas bougé : la section le montre décalé.
        assert_eq!(list(&top).unwrap()[0].state, "moved");
        assert_eq!(conflict_sides(&top, "libs/sub").unwrap_err(), "not_conflicted");
    }
}
