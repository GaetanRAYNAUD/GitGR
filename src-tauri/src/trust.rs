//! Confiance dans un dépôt jamais ouvert : sa configuration peut lancer des commandes.
//!
//! Git exécute ce que nomment `core.fsmonitor`, `core.sshCommand`, `filter.*`, les hooks… dès un
//! simple `git status`. Un clone n'apporte jamais ces réglages, mais une archive ou un dossier
//! partagé arrive avec son `.git`. À la première ouverture, on les cherche donc sans rien
//! exécuter (`git config --file`, lecture de fichiers), et l'utilisateur décide.

use crate::git::run_raw;
use std::path::{Path, PathBuf};

/// Imbrications de submodules suivies ; au-delà, le dépôt est signalé (cf. `scan`).
const MAX_DEPTH: usize = 8;
/// Réglages montrés au plus : la question reste lisible.
const MAX_SHOWN: usize = 20;
const MAX_VALUE: usize = 200;

/// Hooks que git lance de lui-même.
const HOOKS: &[&str] = &[
    "applypatch-msg", "commit-msg", "fsmonitor-watchman", "post-applypatch", "post-checkout", "post-commit", "post-index-change", "post-merge",
    "post-receive", "post-rewrite", "post-update", "pre-applypatch", "pre-auto-gc", "pre-commit", "pre-merge-commit", "pre-push", "pre-rebase",
    "pre-receive", "prepare-commit-msg", "proc-receive", "push-to-checkout", "reference-transaction", "sendemail-validate", "update",
];

/// Dossier `.git` de la copie de travail `dir` (`.git` peut être un fichier `gitdir: …`).
fn git_dir(dir: &Path) -> Option<PathBuf> {
    let dot = dir.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    Some(dir.join(text.trim().strip_prefix("gitdir:")?.trim()))
}

/// Dossier partagé par les worktrees d'un dépôt (`commondir`), sinon `git_dir` lui-même.
fn common_dir(git_dir: &Path) -> PathBuf {
    match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(rel) => git_dir.join(rel.trim()),
        Err(_) => git_dir.to_path_buf(),
    }
}

/// `top` appartient-il à l'un des dépôts déjà ouverts : le même, un de ses worktrees, un de ses
/// submodules ? Jugé sur le vrai dossier Git, celui dont git lira la configuration.
pub fn is_known(top: &Path, known: &[String]) -> bool {
    let common = |dir: &Path| git_dir(dir).and_then(|g| common_dir(&g).canonicalize().ok());
    let Some(own) = common(top) else { return false };
    known.iter().filter_map(|k| common(Path::new(k))).any(|k| own.starts_with(k))
}

/// Ce qui, dans la configuration du dépôt `top` et de ses submodules, lancerait une commande :
/// lignes `clé = valeur` et chemins de hooks. Vide : rien à demander.
pub fn risky_settings(top: &Path) -> Vec<String> {
    let mut found = Vec::new();
    scan(top, 0, &mut found);
    // Un submodule extrait est lu deux fois (`modules`, puis l'index).
    let mut seen = std::collections::HashSet::new();
    found.retain(|f| seen.insert(f.clone()));
    if found.len() > MAX_SHOWN {
        found.truncate(MAX_SHOWN);
        found.push("…".into());
    }
    found
}

fn scan(work: &Path, depth: usize, found: &mut Vec<String>) {
    let Some(git_dir) = git_dir(work) else { return };
    if depth > MAX_DEPTH {
        found.push(work.to_string_lossy().into_owned());
        return;
    }
    let common = common_dir(&git_dir);
    scan_git_dir(&common, 0, found);
    scan_config(&git_dir.join("config.worktree"), found);
    // Submodules extraits : leur dossier Git peut être ailleurs que dans `modules`. Lus dans
    // l'index, sans moniteur de fichiers (la seule commande que cette lecture lancerait).
    let index = run_raw(Some(work), &["-c", "core.fsmonitor=false", "ls-files", "-s", "-z"]).unwrap_or_default();
    for path in index.split('\0').filter(|e| e.starts_with("160000 ")).filter_map(|e| e.split_once('\t')).map(|(_, p)| p) {
        scan(&work.join(path), depth + 1, found);
    }
}

/// Configuration et hooks d'un dossier Git, de ses worktrees et des dépôts de ses submodules.
fn scan_git_dir(dir: &Path, depth: usize, found: &mut Vec<String>) {
    scan_config(&dir.join("config"), found);
    scan_config(&dir.join("config.worktree"), found);
    for name in HOOKS {
        let file = dir.join("hooks").join(name);
        if file.is_file() && !is_lfs_hook(&file, name) {
            found.push(file.to_string_lossy().replace('\\', "/"));
        }
    }
    for w in subdirs(&dir.join("worktrees")) {
        scan_config(&w.join("config.worktree"), found);
    }
    scan_modules(&dir.join("modules"), depth, found);
}

/// `modules/<nom>` : le nom peut contenir des `/`, un dépôt est donc à n'importe quel niveau.
fn scan_modules(dir: &Path, depth: usize, found: &mut Vec<String>) {
    if depth > MAX_DEPTH {
        found.push(dir.to_string_lossy().replace('\\', "/"));
        return;
    }
    for d in subdirs(dir) {
        if d.join("HEAD").exists() {
            scan_git_dir(&d, depth + 1, found);
        } else {
            scan_modules(&d, depth + 1, found);
        }
    }
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut list: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    list.sort();
    list
}

fn scan_config(file: &Path, found: &mut Vec<String>) {
    if !file.is_file() {
        return;
    }
    // Hors de tout dépôt et sans suivre les `include` (signalés eux-mêmes) : rien n'est appliqué.
    let out = run_raw(Some(&std::env::temp_dir()), &["config", "--file", &file.to_string_lossy(), "--no-includes", "-z", "--list"]).unwrap_or_default();
    for entry in out.split('\0').filter(|e| !e.is_empty()) {
        // Sans `=` dans le fichier (`fsmonitor` seul) : vrai, sans valeur.
        let (key, value) = entry.split_once('\n').unwrap_or((entry, "true"));
        if is_risky(key, value) {
            let mut shown: String = value.chars().take(MAX_VALUE).map(|c| if c.is_control() { ' ' } else { c }).collect();
            if value.chars().count() > MAX_VALUE {
                shown.push('…');
            }
            found.push(format!("{key} = {shown}"));
        }
    }
}

/// Le réglage `key` (section et nom en minuscules, comme git les liste) lance-t-il une commande
/// avec cette valeur, ou ouvre-t-il la voie à une autre ?
fn is_risky(key: &str, value: &str) -> bool {
    let value = value.trim();
    let section = key.split('.').next().unwrap_or("");
    let name = key.rsplit('.').next().unwrap_or("");
    match (section, name) {
        // Un autre fichier de configuration, que rien ici ne lit.
        ("include" | "includeif", _) => true,
        // Booléen : le moniteur intégré de git. Sinon, un programme.
        ("core", "fsmonitor") => !matches!(value.to_ascii_lowercase().as_str(), "" | "true" | "false" | "yes" | "no" | "on" | "off" | "0" | "1"),
        ("core", "sshcommand" | "hookspath" | "editor" | "askpass" | "gitproxy" | "alternaterefscommand" | "pager") => !value.is_empty(),
        ("sequence", "editor") | ("gpg", "program" | "defaultkeycommand") => !value.is_empty(),
        // `store`, `manager`… : un `git-credential-…` déjà installé, sans argument.
        ("credential", "helper") => !value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'),
        ("filter", "clean" | "smudge" | "process") => !is_lfs_filter(value),
        ("diff", "external" | "command" | "textconv") | ("merge", "driver") | ("interactive", "difffilter") => !value.is_empty(),
        ("difftool" | "mergetool", "cmd" | "path") | ("trailer", "cmd" | "command") => !value.is_empty(),
        ("remote", "uploadpack" | "receivepack" | "vcs") | ("uploadpack", "packobjectshook") => !value.is_empty(),
        ("protocol", "allow") => !value.eq_ignore_ascii_case("never"),
        ("submodule", "update") => value.starts_with('!'),
        ("lfs", "path" | "args" | "standalonetransferagent" | "clean" | "smudge") => !value.is_empty(),
        _ => false,
    }
}

/// Ce que `git lfs install --local` écrit.
fn is_lfs_filter(value: &str) -> bool {
    matches!(
        value,
        "" | "git-lfs clean -- %f" | "git-lfs smudge -- %f" | "git-lfs filter-process" | "git-lfs smudge --skip -- %f" | "git-lfs filter-process --skip"
    )
}

/// Hook posé par git-lfs tel quel (un clone d'un dépôt LFS les a) : aucune autre ligne.
fn is_lfs_hook(file: &Path, name: &str) -> bool {
    let Ok(text) = std::fs::read_to_string(file) else { return false };
    let mut calls = false;
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        if line == format!("git lfs {name} \"$@\"") {
            calls = true;
        } else if !is_lfs_check(line) {
            return false;
        }
    }
    // Seule la première ligne (`#!`) choisit l'interpréteur.
    calls && text.lines().next().is_some_and(|l| l.trim() == "#!/bin/sh")
}

/// `command -v git-lfs >/dev/null 2>&1 || { echo >&2 "\n…\n"; exit 2; }`, dont le message varie
/// selon les versions : il ne doit contenir ni substitution ni fin de chaîne.
fn is_lfs_check(line: &str) -> bool {
    line.strip_prefix("command -v git-lfs >/dev/null 2>&1 || { echo >&2 \"")
        .and_then(|l| l.strip_suffix("\"; exit 2; }"))
        .is_some_and(|m| !m.replace("\\\"", "").contains(['"', '$', '`']))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::run;
    use crate::git::tests::{commit_file, temp_repo};

    fn set(repo: &Path, key: &str, value: &str) {
        run(Some(repo), &["config", key, value]).unwrap();
    }

    #[test]
    fn an_ordinary_repository_asks_nothing() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a");
        for (k, v) in [
            ("remote.origin.url", "https://h/o/r.git"),
            ("core.fsmonitor", "true"),
            ("credential.helper", "manager"),
            ("filter.lfs.clean", "git-lfs clean -- %f"),
            ("filter.lfs.process", "git-lfs filter-process"),
            ("submodule.x.update", "rebase"),
        ] {
            set(p, k, v);
        }
        let hook = "#!/bin/sh\ncommand -v git-lfs >/dev/null 2>&1 || { echo >&2 \"\\nThis repository is configured for Git LFS but 'git-lfs' was not found on your path.\\n\"; exit 2; }\ngit lfs pre-push \"$@\"\n";
        std::fs::create_dir_all(p.join(".git/hooks")).unwrap();
        std::fs::write(p.join(".git/hooks/pre-push"), hook).unwrap();
        assert_eq!(risky_settings(p), Vec::<String>::new());
    }

    #[test]
    fn settings_that_run_a_command_are_listed() {
        for (k, v) in [
            ("core.fsmonitor", "touch x"),
            ("core.sshCommand", "evil"),
            ("core.hooksPath", ".husky/_"),
            ("filter.x.smudge", "evil"),
            ("diff.x.textconv", "evil"),
            ("gpg.program", "evil"),
            ("gpg.ssh.program", "evil"),
            ("credential.helper", "!evil"),
            ("credential.https://h.helper", "/tmp/evil"),
            ("include.path", "../piege"),
            ("includeIf.onbranch:x.path", "../piege"),
            ("protocol.ext.allow", "always"),
            ("remote.origin.uploadpack", "evil"),
            ("submodule.x.update", "!evil"),
        ] {
            let repo = temp_repo();
            set(repo.path(), k, v);
            let found = risky_settings(repo.path());
            assert!(found.len() == 1 && found[0].ends_with(&format!(" = {v}")), "{k} : {found:?}");
        }
    }

    #[test]
    fn hooks_are_listed_even_disguised_as_lfs() {
        let repo = temp_repo();
        let hooks = repo.path().join(".git/hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        std::fs::write(hooks.join("pre-commit.sample"), "x").unwrap();
        assert!(risky_settings(repo.path()).is_empty());
        for text in [
            "#!/bin/sh\nevil\ngit lfs pre-push \"$@\"\n",
            "#!/tmp/evil\ngit lfs pre-push \"$@\"\n",
            "#!/bin/sh\ncommand -v git-lfs >/dev/null 2>&1 || { echo >&2 \"$(evil)\"; exit 2; }\ngit lfs pre-push \"$@\"\n",
        ] {
            std::fs::write(hooks.join("pre-push"), text).unwrap();
            let found = risky_settings(repo.path());
            assert!(found.len() == 1 && found[0].ends_with("hooks/pre-push"), "{text} : {found:?}");
        }
    }

    #[test]
    fn submodules_are_read_too() {
        let (repo, lib) = (temp_repo(), temp_repo());
        commit_file(lib.path(), "l.txt", "l");
        commit_file(repo.path(), "a.txt", "a");
        let url = lib.path().to_string_lossy().to_string();
        run(Some(repo.path()), &["-c", "protocol.file.allow=always", "submodule", "add", &url, "libs/un"]).unwrap();
        assert!(risky_settings(repo.path()).is_empty());
        set(&repo.path().join("libs/un"), "core.fsmonitor", "evil");
        assert_eq!(risky_settings(repo.path()), ["core.fsmonitor = evil"]);
        // Ouvert à part, un submodule d'un dépôt connu l'est aussi ; un dépôt étranger, non.
        let known = [repo.path().to_string_lossy().to_string()];
        assert!(is_known(&repo.path().join("libs/un"), &known));
        assert!(is_known(repo.path(), &known));
        assert!(!is_known(lib.path(), &known));
    }

    #[test]
    fn nothing_runs_while_looking() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "a");
        let mark = p.join("lance");
        set(p, "core.fsmonitor", &format!("touch '{}' #", mark.to_string_lossy().replace('\\', "/")));
        // La commande se lance bien avec `git status` : sans quoi ce test ne prouverait rien.
        let _ = run(Some(p), &["status"]);
        assert!(mark.exists());
        std::fs::remove_file(&mark).unwrap();
        crate::git::toplevel(p).unwrap();
        assert_eq!(risky_settings(p).len(), 1);
        assert!(!mark.exists());
    }
}
