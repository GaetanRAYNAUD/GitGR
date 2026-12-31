// Patchs : exporter des commits dans un fichier `.patch` (`git format-patch`), et en appliquer
// un, soit en recréant ses commits (`git am --3way`, qui s'arrête sur un conflit comme un
// cherry-pick), soit sur les fichiers seulement (`git apply`, tout ou rien).

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::branches::{classify, current_branch, git_dir, has_conflicts, operation, run_signing, with_autostash, OpResult};
use crate::git::{git_command, run, run_bytes, run_env, run_raw};
use crate::history::{check_dir, check_sha};

/// Au-delà, un fichier déposé n'est pas lu.
const MAX_BYTES: u64 = 50 * 1024 * 1024;
/// Commits détaillés dans l'aperçu (les autres sont comptés).
const MAX_SHOWN: usize = 50;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatchCommit {
    pub subject: String,
    pub author: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatchFile {
    pub path: String,
    /// `None` : fichier binaire.
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
}

/// Contenu d'un patch, montré avant de l'appliquer.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatchInfo {
    /// Commits du patch (`total` : leur nombre) ; aucun pour un simple diff.
    pub commits: Vec<PatchCommit>,
    pub total: usize,
    pub files: Vec<PatchFile>,
}

// ---------------------------------------------------------------------------
// Exporter
// ---------------------------------------------------------------------------

/// Le message de ce commit revient-il entier de son patch ? `git am` le coupe à une ligne `---`
/// (commits de Dependabot) ou à un diff collé dedans, et retire un « From: » en tête.
fn message_survives(path: &Path, scratch: &Scratch, sha: &str, patch: &[u8]) -> Result<bool, String> {
    let file = scratch.file("export");
    std::fs::write(&file, patch).map_err(|e| e.to_string())?;
    if split(path, scratch, &file)? != 1 {
        return Ok(false);
    }
    read_mail(path, scratch, 1)?;
    let read = std::fs::read(scratch.file("msg")).map_err(|e| e.to_string())?;
    let body = run_bytes(Some(path), &["-c", "i18n.logOutputEncoding=UTF-8", "log", "-1", "--no-show-signature", "--format=%b", sha])?;
    let lines = |b: &[u8]| String::from_utf8_lossy(b).trim().lines().map(|l| l.trim_end().to_string()).collect::<Vec<_>>();
    Ok(lines(&read) == lines(&body))
}

/// Écrit ces commits (du plus ancien au plus récent) dans le fichier `dest`, à la suite. Renvoie le
/// nombre de ceux dont une partie du message sera perdue à l'import.
pub fn export(path: &Path, shas: &[String], dest: &Path) -> Result<usize, String> {
    check_dir(path)?;
    if shas.is_empty() {
        return Err("no_commits".into());
    }
    if !dest.is_absolute() {
        return Err("invalid_path".into());
    }
    // Relire les messages n'est qu'un contrôle : s'il échoue (dépôt en lecture seule…), l'export se
    // fait quand même, sans avertissement.
    let scratch = Scratch::new(path).ok();
    let (mut out, mut cut) = (Vec::new(), 0);
    for sha in shas {
        check_sha(sha)?;
        if run(Some(path), &["rev-list", "--parents", "-n", "1", sha])?.split_whitespace().count() > 2 {
            return Err("patch_merge".into());
        }
        // Un commit vide n'a rien à mettre dans un patch, et `format-patch -1` prendrait le précédent.
        if run(Some(path), &["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", sha])?.is_empty() {
            return Err("patch_empty_commit".into());
        }
        // Les réglages `format.*` et `diff.*` de l'utilisateur ne changent pas le fichier.
        let one = run_bytes(
            Some(path),
            &[
                "-c", "i18n.logOutputEncoding=UTF-8", "format-patch", "--stdout", "-1", "--root", "-U3", "--subject-prefix=PATCH", "--no-numbered",
                "--no-cover-letter", "--no-attach", "--no-thread", "--no-signoff", "--no-from", "--no-base", "--no-notes", "--no-to", "--no-cc",
                "--no-add-header", "--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/",
                "--binary", "--full-index", sha,
            ],
        )?;
        if scratch.as_ref().is_some_and(|s| message_survives(path, s, sha, &one) == Ok(false)) {
            cut += 1;
        }
        out.extend(one);
    }
    std::fs::write(dest, out).map_err(|e| e.to_string())?;
    Ok(cut)
}

// ---------------------------------------------------------------------------
// Lire
// ---------------------------------------------------------------------------

/// Dossier de travail d'une lecture, dans le dossier git du dépôt ; effacé à la fin.
struct Scratch(PathBuf);

impl Scratch {
    fn new(path: &Path) -> Result<Scratch, String> {
        static SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = git_dir(path)?.join(format!("gitgr-patch-{}-{n}", std::process::id()));
        std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
        Ok(Scratch(dir))
    }

    fn file(&self, name: &str) -> String {
        self.0.join(name).to_string_lossy().into_owned()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Remet un patch tel que git l'a écrit : `git diff > x.patch` dans PowerShell le convertit en
/// UTF-16 et en CRLF. Des CRLF sur une partie des lignes seulement viennent des fichiers : gardés.
fn normalize(bytes: Vec<u8>) -> Vec<u8> {
    let wide = |le: bool| {
        let units = bytes[2..].chunks_exact(2).map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) });
        char::decode_utf16(units).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER)).collect::<String>().into_bytes()
    };
    let bytes = match bytes.as_slice() {
        [0xFF, 0xFE, ..] => wide(true),
        [0xFE, 0xFF, ..] => wide(false),
        [0xEF, 0xBB, 0xBF, rest @ ..] => rest.to_vec(),
        _ => bytes,
    };
    let lines: Vec<&[u8]> = bytes.split_inclusive(|b| *b == b'\n').collect();
    if lines.is_empty() || !lines.iter().all(|l| l.ends_with(b"\r\n") || !l.ends_with(b"\n")) {
        return bytes;
    }
    lines.iter().flat_map(|l| l.strip_suffix(b"\r\n").map_or_else(|| l.to_vec(), |l| [l, b"\n"].concat())).collect()
}

/// Un ou plusieurs commits (courrier de `format-patch`), ou un simple diff ?
fn is_mail(bytes: &[u8]) -> bool {
    let first = bytes.split(|b| *b == b'\n').find(|l| !l.trim_ascii().is_empty()).unwrap_or_default();
    ["From ", "From: ", "Subject: ", "Date: ", "Message-I", "Return-Path: ", "Received: "].iter().any(|h| first.starts_with(h.as_bytes()))
}

/// Courrier dont le contenu est encodé (enregistré depuis une messagerie) : `git apply` ne sait
/// pas le lire tel quel.
fn is_encoded(bytes: &[u8]) -> bool {
    bytes.split(|b| *b == b'\n').any(|l| {
        let l = l.trim_ascii().to_ascii_lowercase();
        l.strip_prefix(b"content-transfer-encoding:").is_some_and(|v| [&b"base64"[..], b"quoted-printable"].contains(&v.trim_ascii()))
    })
}

/// Patch lu, recopié dans le dossier de travail.
struct Patch {
    file: String,
    /// Ses changements, lisibles par `git apply` (`file`, sauf courrier encodé).
    diff: String,
    /// Contient des commits.
    mail: bool,
}

/// Sépare les commits du patch (un courrier chacun) ; renvoie leur nombre.
fn split(path: &Path, scratch: &Scratch, patch: &str) -> Result<usize, String> {
    let dir = scratch.file("mails");
    // Déjà séparés (courrier encodé) : `mailsplit` n'écrase rien.
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    // `-b` : un courrier enregistré seul (`.eml`) n'a pas de ligne « From ».
    run(Some(path), &["mailsplit", "-b", "--keep-cr", &format!("-o{dir}"), patch])?.trim().parse().map_err(|_| "not_a_patch".to_string())
}

/// Lit le commit `n` (à partir de 1) séparé par `split` : ses en-têtes, et le fichier de ses changements.
fn read_mail(path: &Path, scratch: &Scratch, n: usize) -> Result<(String, String), String> {
    let mail = std::fs::File::open(Path::new(&scratch.file("mails")).join(format!("{n:04}"))).map_err(|e| e.to_string())?;
    let diff = scratch.file("mail-diff");
    // En UTF-8 même si le dépôt commite dans un autre encodage (`i18n.commitEncoding`).
    let args = ["-c", "i18n.commitEncoding=UTF-8", "mailinfo", "-b", &scratch.file("msg"), &diff];
    let out = git_command().current_dir(path).args(args).stdin(mail).output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("not_a_patch".into());
    }
    Ok((String::from_utf8_lossy(&out.stdout).into_owned(), diff))
}

/// Courrier sans changement : la présentation d'une série (`--cover-letter`).
fn is_cover(diff: &str) -> bool {
    std::fs::metadata(diff).is_ok_and(|m| m.len() == 0)
}

/// Lit le fichier et le recopie, remis en forme, dans `scratch`.
fn load(path: &Path, scratch: &Scratch, file: &Path) -> Result<Patch, String> {
    let meta = std::fs::metadata(file).map_err(|_| "path_not_found".to_string())?;
    if !meta.is_file() {
        return Err("not_a_patch".into());
    }
    if meta.len() > MAX_BYTES {
        return Err("patch_too_large".into());
    }
    let bytes = normalize(std::fs::read(file).map_err(|e| e.to_string())?);
    let copy = scratch.file("patch");
    std::fs::write(&copy, &bytes).map_err(|e| e.to_string())?;
    let mail = is_mail(&bytes);
    let mut diff = copy.clone();
    if mail && is_encoded(&bytes) {
        let mut all = Vec::new();
        for n in 1..=split(path, scratch, &copy)? {
            all.extend(std::fs::read(read_mail(path, scratch, n)?.1).map_err(|e| e.to_string())?);
        }
        diff = scratch.file("decoded");
        std::fs::write(&diff, all).map_err(|e| e.to_string())?;
    }
    Ok(Patch { file: copy, diff, mail })
}

/// Fichiers touchés, chacun une fois (un patch de plusieurs commits peut y revenir).
fn files(path: &Path, patch: &str) -> Result<Vec<PatchFile>, String> {
    let out = run_raw(Some(path), &["apply", "--numstat", "--whitespace=nowarn", "-z", patch]).map_err(|_| "not_a_patch".to_string())?;
    let mut found: Vec<PatchFile> = Vec::new();
    for entry in out.split('\0') {
        let mut parts = entry.splitn(3, '\t');
        let (Some(add), Some(del), Some(name)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let (add, del) = (add.trim().parse().ok(), del.parse().ok());
        match found.iter_mut().find(|f| f.path == name) {
            Some(f) => {
                f.additions = f.additions.zip(add).map(|(a, b): (u32, u32)| a + b);
                f.deletions = f.deletions.zip(del).map(|(a, b): (u32, u32)| a + b);
            }
            None => found.push(PatchFile { path: name.into(), additions: add, deletions: del }),
        }
    }
    if found.is_empty() {
        return Err("not_a_patch".into());
    }
    Ok(found)
}

pub fn inspect(path: &Path, file: &Path) -> Result<PatchInfo, String> {
    check_dir(path)?;
    let scratch = Scratch::new(path)?;
    let patch = load(path, &scratch, file)?;
    let files = files(path, &patch.diff)?;
    let (mut commits, mut total) = (Vec::new(), 0);
    if patch.mail {
        total = split(path, &scratch, &patch.file)?;
        for n in 1..=total.min(MAX_SHOWN) {
            let (info, diff) = read_mail(path, &scratch, n)?;
            if is_cover(&diff) {
                total -= 1;
                continue;
            }
            let field = |name: &str| info.lines().find_map(|l| l.strip_prefix(name)).unwrap_or_default().trim().to_string();
            commits.push(PatchCommit { subject: field("Subject:"), author: field("Author:") });
        }
    }
    Ok(PatchInfo { commits, total, files })
}

// ---------------------------------------------------------------------------
// Appliquer
// ---------------------------------------------------------------------------

fn refusal(e: &str) -> String {
    // Fichier modifié que `apply` n'avait pas annoncé (ancien nom d'un fichier renommé), ou non suivi.
    if e.contains("does not match index") || e.contains("Dirty index") || e.contains("would be overwritten by merge") {
        return "local_changes_conflict".into();
    }
    let missing = ["does not apply", "patch failed", "wrong type", "No such file or directory", "does not exist in", "already exists in", "sha1 information is lacking", "Repository lacks necessary blobs", "could not build fake ancestor", "Failed to merge in the changes"];
    if missing.iter().any(|m| e.contains(m)) {
        return "patch_does_not_apply".into();
    }
    classify(e)
}

/// Changements de tous les commits du patch réunis en un seul diff, par un index à part :
/// `git apply` ne suit pas un fichier renommé par un commit puis touché par un suivant.
fn combined(path: &Path, scratch: &Scratch, patch: &Patch) -> Result<String, String> {
    let index = scratch.file("index");
    let env = [("GIT_INDEX_FILE", index.as_str())];
    run_env(Some(path), &["read-tree", "HEAD"], &env)?;
    for n in 1..=split(path, scratch, &patch.file)? {
        let (_, diff) = read_mail(path, scratch, n)?;
        if !is_cover(&diff) {
            run_env(Some(path), &["apply", "--cached", "--whitespace=nowarn", &diff], &env)?;
        }
    }
    let tree = run_env(Some(path), &["write-tree"], &env)?;
    let all = run_bytes(Some(path), &["diff-tree", "-r", "-p", "-U3", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/", "HEAD^{tree}", &tree])?;
    let file = scratch.file("combined");
    std::fs::write(&file, all).map_err(|e| e.to_string())?;
    Ok(file)
}

/// Applique le patch `file`. `commits` : ses commits sont recréés sur la branche courante, avec
/// l'auto-stash ; un conflit laisse l'opération en cours (Continuer / Annuler), tout autre échec
/// ne garde rien. Sinon : sur les fichiers seulement, sans rien indexer, tout ou rien.
pub fn apply(path: &Path, file: &Path, commits: bool, auto_stash: bool) -> Result<OpResult, String> {
    check_dir(path)?;
    if operation(path).is_some() {
        return Err("operation_in_progress".into());
    }
    let scratch = Scratch::new(path)?;
    let patch = load(path, &scratch, file)?;
    let touched = files(path, &patch.diff)?;
    if !commits {
        let on_files = |diff: &str| run(Some(path), &["apply", "--whitespace=nowarn", diff]);
        let mut res = on_files(&patch.diff);
        if res.is_err() && patch.mail {
            res = combined(path, &scratch, &patch).and_then(|diff| on_files(&diff)).or(res);
        }
        return res.map(|_| OpResult::default()).map_err(|e| match refusal(&e) {
            // `git apply` ne regarde pas l'index : ce sont les fichiers qui ont changé.
            code if code == "local_changes_conflict" => "patch_does_not_apply".into(),
            code => code,
        });
    }
    if !patch.mail {
        return Err("patch_no_commits".into());
    }
    let mut args = vec!["am", "-q", "--3way", "--keep-cr", "--keep-non-patch", "--whitespace=nowarn"];
    // Présentation d'une série : sans commit à créer. `--empty` n'existe que depuis git 2.35.
    split(path, &scratch, &patch.file)?;
    if is_cover(&read_mail(path, &scratch, 1)?.1) {
        args.push("--empty=drop");
    }
    args.push(&patch.file);
    let head = || run(Some(path), &["rev-parse", "-q", "--verify", "HEAD"]).ok();
    let before = head();
    let label = current_branch(path).unwrap_or_else(|| "HEAD".into());
    let res = with_autostash(path, auto_stash, &label, || {
        // Vérifié avant : `git am` s'arrêterait en route, après les premiers commits.
        let changed = run_raw(Some(path), &["diff", "--name-only", "-z"])?;
        let staged = before.is_some() && !run_raw(Some(path), &["diff", "--cached", "--name-only"])?.is_empty();
        if staged || changed.split('\0').any(|c| touched.iter().any(|f| f.path == c)) {
            return Err("local_changes_conflict".into());
        }
        match run_signing(path, &args, &[]) {
            Ok(_) => Ok(OpResult::default()),
            Err(_) if operation(path) == Some("am") && has_conflicts(path) => Ok(OpResult { conflicts: true, ..Default::default() }),
            Err(e) => {
                // Pas de conflit à résoudre : rien ne reste en route.
                if operation(path) == Some("am") {
                    run(Some(path), &["am", "--abort"])?;
                }
                Err(refusal(&e))
            }
        }
    })?;
    if !res.conflicts && head() == before {
        return Err("patch_already_applied".into());
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};

    fn head(p: &Path) -> String {
        run(Some(p), &["rev-parse", "HEAD"]).unwrap()
    }
    fn read(p: &Path, f: &str) -> String {
        std::fs::read_to_string(p.join(f)).unwrap()
    }
    fn commit(p: &Path, f: &str, text: &str, message: &str) -> String {
        std::fs::write(p.join(f), text).unwrap();
        run(Some(p), &["add", f]).unwrap();
        run(Some(p), &["commit", "-q", "--author", "Zoé Été <zoe@exemple.fr>", "-m", message]).unwrap();
        head(p)
    }
    fn reset(p: &Path, sha: &str) {
        run(Some(p), &["reset", "-q", "--hard", sha]).unwrap();
    }
    fn no_scratch(p: &Path) {
        let left = std::fs::read_dir(p.join(".git")).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("gitgr-patch"));
        assert!(!left);
    }

    #[test]
    fn commits_exported_then_applied_elsewhere() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("deux commits.patch"));
        commit_file(p, "a.txt", "1\n2\n3\n");
        let base = head(p);
        let one = commit(p, "a.txt", "1\n2\nété\n", "[api] Première étape : l'été arrive");
        // Fins de ligne Windows dans le fichier, contenu binaire.
        std::fs::write(p.join("b.bin"), [0u8, 1, 2, 255]).unwrap();
        let two = commit(p, "crlf.txt", "x\r\ny\r\n", "Deuxième");
        let three = {
            run(Some(p), &["add", "b.bin"]).unwrap();
            run(Some(p), &["commit", "-q", "-m", "Binaire"]).unwrap();
            head(p)
        };
        run(Some(p), &["config", "diff.noprefix", "true"]).unwrap();
        run(Some(p), &["config", "format.attach", "true"]).unwrap();
        export(p, &[one, two, three.clone()], &file).unwrap();

        let info = inspect(p, &file).unwrap();
        assert_eq!(info.total, 3);
        assert_eq!(info.commits[0], PatchCommit { subject: "[api] Première étape : l'été arrive".into(), author: "Zoé Été".into() });
        assert_eq!(info.files.iter().map(|f| (f.path.as_str(), f.additions)).collect::<Vec<_>>(), [("a.txt", Some(1)), ("crlf.txt", Some(2)), ("b.bin", None)]);

        reset(p, &base);
        assert_eq!(apply(p, &file, true, false).unwrap(), OpResult::default());
        assert!(run(Some(p), &["diff", "--quiet", &three, "HEAD"]).is_ok());
        assert_eq!(run(Some(p), &["log", "-3", "--reverse", "--format=%an %s"]).unwrap().lines().next().unwrap(), "Zoé Été [api] Première étape : l'été arrive");
        // Déjà là : dit, sans rien changer.
        let now = head(p);
        assert_eq!(apply(p, &file, true, false).unwrap_err(), "patch_already_applied");
        assert_eq!((head(p), operation(p)), (now, None));

        // Sur les fichiers seulement : aucun commit, rien d'indexé.
        reset(p, &base);
        apply(p, &file, false, false).unwrap();
        assert_eq!((head(p), read(p, "a.txt")), (base, "1\n2\nété\n".into()));
        assert!(run(Some(p), &["diff", "--cached", "--quiet"]).is_ok());
        no_scratch(p);
    }

    #[test]
    fn a_conflict_is_resolved_or_abandoned_like_any_other() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("x.patch"));
        commit_file(p, "a.txt", "1\n");
        let base = head(p);
        let sha = commit(p, "a.txt", "patch\n", "Du patch");
        export(p, &[sha], &file).unwrap();
        reset(p, &base);
        let ours = commit(p, "a.txt", "nous\n", "Nous");
        let stop = || {
            assert!(apply(p, &file, true, false).unwrap().conflicts);
            assert_eq!(operation(p), Some("am"));
        };
        stop();
        assert_eq!(apply(p, &file, true, false).unwrap_err(), "operation_in_progress");
        crate::branches::abort_operation(p).unwrap();
        assert_eq!((head(p), read(p, "a.txt"), operation(p)), (ours.clone(), "nous\n".into(), None));

        stop();
        assert_eq!(crate::branches::continue_operation(p).unwrap_err(), "unresolved_conflicts");
        crate::worktree::resolve_conflict(p, "a.txt", "nous et patch\n").unwrap();
        crate::branches::continue_operation(p).unwrap();
        assert_eq!((run(Some(p), &["log", "-1", "--format=%s"]).unwrap(), operation(p)), ("Du patch".into(), None));

        // Notre version gardée telle quelle : plus rien à commiter, le commit est sauté.
        reset(p, &ours);
        stop();
        crate::worktree::resolve_conflict(p, "a.txt", "nous\n").unwrap();
        crate::branches::continue_operation(p).unwrap();
        assert_eq!((head(p), operation(p)), (ours, None));
    }

    #[test]
    fn a_commit_that_cannot_be_applied_is_never_skipped() {
        let (repo, other, out) = (temp_repo(), temp_repo(), tempfile::tempdir().unwrap());
        let (p, o, file) = (repo.path(), other.path(), out.path().join("x.patch"));
        commit_file(o, "a.txt", "1\n");
        commit_file(o, "b.txt", "ailleurs\n");
        let shas = [commit(o, "a.txt", "patch\n", "Un"), commit(o, "b.txt", "autre\n", "Deux")];
        export(o, &shas, &file).unwrap();
        commit_file(p, "a.txt", "1\n");
        commit_file(p, "b.txt", "ici\n");
        let ours = commit(p, "a.txt", "nous\n", "Nous");
        assert!(apply(p, &file, true, false).unwrap().conflicts);
        crate::worktree::resolve_conflict(p, "a.txt", "nous et patch\n").unwrap();
        // Le second n'a ni ses versions d'origine, ni conflit à résoudre : « Continuer » ne le saute pas.
        for _ in 0..2 {
            assert_eq!(crate::branches::continue_operation(p).unwrap_err(), "patch_commit_stuck");
            assert_eq!(operation(p), Some("am"));
        }
        crate::branches::abort_operation(p).unwrap();
        assert_eq!((head(p), operation(p)), (ours, None));
    }

    #[test]
    fn a_renamed_file_with_local_changes_is_set_aside() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("x.patch"));
        commit_file(p, "vieux.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n");
        let base = head(p);
        run(Some(p), &["mv", "vieux.txt", "neuf.txt"]).unwrap();
        run(Some(p), &["commit", "-q", "-m", "Renommé"]).unwrap();
        // Puis changé : sur les fichiers seulement, `git apply` ne suit pas ce second commit.
        let shas = [head(p), commit(p, "neuf.txt", "un\n2\n3\n4\n5\n6\n7\n8\n9\n", "Changé")];
        export(p, &shas, &file).unwrap();
        reset(p, &base);
        apply(p, &file, false, false).unwrap();
        assert_eq!((read(p, "neuf.txt").lines().next().unwrap(), p.join("vieux.txt").exists()), ("un", false));
        assert!(run(Some(p), &["diff", "--cached", "--quiet"]).is_ok());
        std::fs::remove_file(p.join("neuf.txt")).unwrap();
        reset(p, &base);

        std::fs::write(p.join("vieux.txt"), "1\n2\n3\n4\n5\n6\n7\n8\nneuf\n").unwrap();
        assert_eq!(apply(p, &file, true, false).unwrap_err(), "local_changes_conflict");
        assert_eq!((head(p), operation(p)), (base, None));
        assert!(apply(p, &file, true, true).unwrap().stashed);
        assert_eq!(run(Some(p), &["log", "-1", "--format=%s"]).unwrap(), "Changé");
        no_scratch(p);
    }

    #[test]
    fn a_mail_saved_alone_encoded_or_with_a_cover_letter() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("x.eml"));
        commit_file(p, "a.txt", "1\n");
        let base = head(p);
        // Réglages qui rendraient le patch inutilisable.
        run(Some(p), &["config", "diff.context", "0"]).unwrap();
        run(Some(p), &["config", "apply.whitespace", "error"]).unwrap();
        let sha = commit(p, "a.txt", "1\nx=1  \n", "Un");
        export(p, &[sha], &file).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        let alone = text.split_once('\n').unwrap().1.to_string();
        // Accents du nom de l'auteur : `format-patch` a déjà écrit les en-têtes MIME.
        let encoded = alone.replace("Content-Transfer-Encoding: 8bit", "Content-Transfer-Encoding: quoted-printable").replace("x=1  ", "x=3D1 =20");
        let encoded = if encoded.contains("quoted-printable") { encoded } else { encoded.replacen("Subject:", "MIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: quoted-printable\nSubject:", 1) };
        let cover = format!("From {} Mon Sep 17 00:00:00 2001\nFrom: Z <z@exemple.fr>\nDate: Thu, 31 Dec 2026 10:00:00 +0100\nSubject: [PATCH 0/1] Une serie\n\nBonjour\n\n-- \n2.45\n\n{text}", "0".repeat(40));
        for content in [alone, encoded, cover] {
            std::fs::write(&file, content).unwrap();
            reset(p, &base);
            let info = inspect(p, &file).unwrap();
            assert_eq!((info.total, info.commits[0].subject.as_str(), info.files[0].additions), (1, "Un", Some(1)));
            apply(p, &file, true, false).unwrap();
            assert_eq!((read(p, "a.txt"), run(Some(p), &["rev-parse", "HEAD~1"]).unwrap()), ("1\nx=1  \n".into(), base.clone()));
            reset(p, &base);
            apply(p, &file, false, false).unwrap();
            assert_eq!(read(p, "a.txt"), "1\nx=1  \n");
        }
    }

    #[test]
    fn a_refused_patch_changes_nothing() {
        let (repo, other, out) = (temp_repo(), temp_repo(), tempfile::tempdir().unwrap());
        let (p, o, file) = (repo.path(), other.path(), out.path().join("x.patch"));
        // Écrit dans un autre dépôt : les versions d'origine manquent ici. Le premier s'applique.
        commit_file(o, "a.txt", "1\n");
        commit_file(o, "b.txt", "ailleurs\n");
        let shas = [commit(o, "a.txt", "2\n", "Un"), commit(o, "b.txt", "autre\n", "Deux")];
        export(o, &shas, &file).unwrap();
        commit_file(p, "a.txt", "1\n");
        commit_file(p, "b.txt", "ici\n");
        commit_file(p, "c.txt", "c\n");
        let before = head(p);
        std::fs::write(p.join("c.txt"), "en cours\n").unwrap();
        assert_eq!(apply(p, &file, true, false).unwrap_err(), "patch_does_not_apply");
        assert_eq!(apply(p, &file, false, false).unwrap_err(), "patch_does_not_apply");
        assert_eq!((head(p), read(p, "a.txt"), read(p, "c.txt"), operation(p)), (before, "1\n".into(), "en cours\n".into(), None));

        // Pas un patch.
        std::fs::write(&file, "bonjour\n").unwrap();
        assert_eq!(inspect(p, &file).unwrap_err(), "not_a_patch");
        assert_eq!(inspect(p, out.path()).unwrap_err(), "not_a_patch");
        assert_eq!(inspect(p, &out.path().join("absent")).unwrap_err(), "path_not_found");
        no_scratch(p);
    }

    #[test]
    fn local_changes_are_set_aside() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("x.patch"));
        commit_file(p, "a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n");
        let base = head(p);
        let sha = commit(p, "a.txt", "un\n2\n3\n4\n5\n6\n7\n8\n9\n", "Un");
        export(p, &[sha], &file).unwrap();
        reset(p, &base);
        std::fs::write(p.join("a.txt"), "1\n2\n3\n4\n5\n6\n7\n8\nneuf\n").unwrap();
        assert_eq!(apply(p, &file, true, false).unwrap_err(), "local_changes_conflict");
        assert!(apply(p, &file, true, true).unwrap().stashed);
        assert_eq!(read(p, "a.txt"), "un\n2\n3\n4\n5\n6\n7\n8\nneuf\n");

        // Gardé : le stash porte le nom que donne le message de l'interface (la branche).
        reset(p, &base);
        std::fs::write(p.join("a.txt"), "local\n2\n3\n4\n5\n6\n7\n8\n9\n").unwrap();
        assert!(apply(p, &file, true, true).unwrap().stash_kept);
        assert!(run(Some(p), &["stash", "list"]).unwrap().ends_with("GitGR-autostash: main"));
    }

    #[test]
    fn a_plain_diff_even_rewritten_by_powershell() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("x.diff"));
        commit_file(p, "a.txt", "été\n2\n");
        std::fs::write(p.join("a.txt"), "hiver\n2\n").unwrap();
        let diff = run_raw(Some(p), &["diff"]).unwrap();
        let mut wide = vec![0xFF, 0xFE];
        wide.extend(diff.replace('\n', "\r\n").encode_utf16().flat_map(u16::to_le_bytes));
        for bytes in [diff.into_bytes(), wide] {
            std::fs::write(&file, bytes).unwrap();
            run(Some(p), &["checkout", "-q", "--", "a.txt"]).unwrap();
            let info = inspect(p, &file).unwrap();
            assert_eq!((info.total, info.files.len()), (0, 1));
            assert_eq!(apply(p, &file, true, false).unwrap_err(), "patch_no_commits");
            apply(p, &file, false, false).unwrap();
            assert_eq!(read(p, "a.txt"), "hiver\n2\n");
        }
    }

    #[test]
    fn a_message_cut_at_import_is_told() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("x.patch"));
        commit_file(p, "a.txt", "0\n");
        let messages = [
            ("Titre\n\nCorps été, une liste :\n\n  - un\n  -- deux\n\nCo-authored-by: Zoé <z@exemple.fr>", 0),
            ("Titre sur\ndeux lignes\n\nCorps", 0),
            ("Bump x\n\nUpdates x\n\n---\nupdated-dependencies:\n- x\n", 1),
            ("Collé\n\ndiff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n", 1),
        ];
        let mut shas = Vec::new();
        for (i, (message, cut)) in messages.iter().enumerate() {
            shas.push(commit(p, "a.txt", &format!("{}\n", i + 1), message));
            assert_eq!(export(p, &shas[i..], &file).unwrap(), *cut, "{message}");
        }
        assert_eq!(export(p, &shas, &file).unwrap(), 2);
        // Dépôt qui commite en latin-1 : les accents ne passent pas pour une coupure.
        run(Some(p), &["config", "i18n.commitEncoding", "ISO-8859-1"]).unwrap();
        assert_eq!(export(p, &shas[..1], &file).unwrap(), 0);
        no_scratch(p);
    }

    #[test]
    fn a_merge_or_an_empty_commit_is_not_exported() {
        let (repo, out) = (temp_repo(), tempfile::tempdir().unwrap());
        let (p, file) = (repo.path(), out.path().join("x.patch"));
        commit_file(p, "a.txt", "1\n");
        // Le premier commit du dépôt s'exporte.
        export(p, &[head(p)], &file).unwrap();
        run(Some(p), &["commit", "-q", "--allow-empty", "-m", "vide"]).unwrap();
        std::fs::remove_file(&file).unwrap();
        assert_eq!(export(p, &[head(p)], &file).unwrap_err(), "patch_empty_commit");
        run(Some(p), &["checkout", "-q", "-b", "x", "HEAD~1"]).unwrap();
        commit_file(p, "b.txt", "1\n");
        run(Some(p), &["merge", "-q", "--no-edit", "main"]).unwrap();
        assert_eq!(export(p, &[head(p)], &file).unwrap_err(), "patch_merge");
        assert!(!file.exists());
    }
}
