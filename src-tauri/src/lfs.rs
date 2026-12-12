//! Git LFS : les gros fichiers sont rangés hors du dépôt, et le dépôt ne garde qu'un pointeur de
//! trois lignes (`version`, `oid sha256:…`, `size …`). Commit, push, pull et checkout passent par
//! le binaire `git` : les filtres de `git-lfs` s'y appliquent d'eux-mêmes. Ici : reconnaître un
//! pointeur (diff, aperçu des images), lire l'objet déjà téléchargé, télécharger ceux qui
//! manquent (`git lfs pull`), suivre un type de fichier (`git lfs track`) et dire si `git-lfs`
//! manque alors que le dépôt s'en sert.

use crate::git::{run, run_raw};
use crate::history::check_dir;
use serde::Serialize;
use std::path::{Path, PathBuf};

/// Première ligne d'un pointeur LFS.
const SPEC: &str = "version https://git-lfs.github.com/spec/";

/// Un pointeur fait moins de 200 octets ; au-delà, ce n'en est pas un.
pub const POINTER_MAX: u64 = 1024;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pointer {
    /// Empreinte SHA-256 du contenu (64 caractères hexadécimaux).
    pub oid: String,
    /// Taille du vrai fichier.
    pub size: u64,
}

/// Le contenu est-il un pointeur LFS ? Lignes `version`, puis `ext-…` éventuelles, `oid`,
/// `size`, dans cet ordre (spécification v1).
pub fn parse_pointer(bytes: &[u8]) -> Option<Pointer> {
    if bytes.len() as u64 > POINTER_MAX {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    let mut lines = text.lines();
    if !lines.next()?.starts_with(SPEC) {
        return None;
    }
    let (mut oid, mut size) = (None, None);
    for line in lines {
        if let Some(v) = line.strip_prefix("oid sha256:") {
            if v.len() != 64 || !v.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            oid = Some(v.to_ascii_lowercase());
        } else if let Some(v) = line.strip_prefix("size ") {
            size = Some(v.trim().parse().ok()?);
        } else if !line.starts_with("ext-") && !line.is_empty() {
            return None;
        }
    }
    Some(Pointer { oid: oid?, size: size? })
}

/// Le texte d'une ligne de diff est-il une ligne de pointeur LFS ?
pub fn is_pointer_line(text: &str) -> bool {
    text.starts_with(SPEC) || text.starts_with("oid sha256:") || text.starts_with("size ") || text.starts_with("ext-")
}

/// Fichier de l'objet dans le stockage local (`<git-common-dir>/lfs/objects/ab/cd/<oid>`).
fn object_path(path: &Path, oid: &str) -> Option<PathBuf> {
    if oid.len() != 64 || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let common = run(Some(path), &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()?;
    Some(PathBuf::from(common).join("lfs").join("objects").join(&oid[0..2]).join(&oid[2..4]).join(oid))
}

/// L'objet est-il déjà sur cet ordinateur ?
pub fn downloaded(path: &Path, p: &Pointer) -> bool {
    object_path(path, &p.oid).is_some_and(|f| std::fs::metadata(f).is_ok_and(|m| m.len() == p.size))
}

/// Contenu de l'objet s'il est déjà téléchargé (sinon `None` : rien n'est téléchargé ici).
pub fn content(path: &Path, p: &Pointer) -> Option<Vec<u8>> {
    if !downloaded(path, p) {
        return None;
    }
    std::fs::read(object_path(path, &p.oid)?).ok()
}

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LfsInfo {
    /// `git lfs` répond.
    pub installed: bool,
    /// Le dépôt suit des fichiers avec LFS (`filter=lfs` dans un `.gitattributes`).
    pub used: bool,
    /// Motifs suivis (`*.psd`…), dans l'ordre des fichiers.
    pub patterns: Vec<String>,
}

/// `git-lfs` est-il installé ?
pub fn installed() -> bool {
    run(None, &["lfs", "version"]).is_ok()
}

/// Motifs `filter=lfs` d'un `.gitattributes` (`dir` : son dossier, relatif à la racine).
fn patterns_of(text: &str, dir: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let mut parts = l.split_whitespace();
            let pattern = parts.next()?;
            parts.any(|a| a == "filter=lfs").then(|| if dir.is_empty() { pattern.to_string() } else { format!("{dir}/{pattern}") })
        })
        .collect()
}

/// État de LFS dans le dépôt : `.gitattributes` suivis (et celui de la racine, même pas encore
/// commité).
pub fn info(path: &Path) -> Result<LfsInfo, String> {
    check_dir(path)?;
    let mut files: Vec<String> = run(Some(path), &["ls-files", "-z", "--", ".gitattributes", "*/.gitattributes"])
        .unwrap_or_default()
        .split('\0')
        .filter(|f| !f.is_empty())
        .map(str::to_string)
        .collect();
    if !files.iter().any(|f| f == ".gitattributes") {
        files.insert(0, ".gitattributes".into());
    }
    let mut patterns = vec![];
    for f in &files {
        if crate::worktree::check_relative(f).is_err() {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(path.join(f)) else { continue };
        let dir = f.strip_suffix(".gitattributes").unwrap_or("").trim_end_matches('/');
        patterns.extend(patterns_of(&text, dir));
    }
    Ok(LfsInfo { installed: installed(), used: !patterns.is_empty(), patterns })
}

/// Télécharge les objets LFS manquants : ceux des commits `revs` (un aperçu d'une ancienne
/// version), puis ceux de la branche courante, mis dans la copie de travail (`git lfs pull`).
/// `files` : seulement ces fichiers. Commande réseau : clé SSH et compte du profil du dépôt.
pub fn pull(path: &Path, files: &[String], revs: &[String]) -> Result<(), String> {
    check_dir(path)?;
    for f in files {
        crate::worktree::check_relative(f)?;
    }
    for r in revs {
        if r.is_empty() || r.starts_with('-') || r.starts_with(':') {
            return Err("invalid_start_point".into());
        }
    }
    if !installed() {
        return Err("lfs_missing".into());
    }
    // `--include` : motifs séparés par des virgules ; un nom de fichier y est un motif, ses
    // `*`, `?`, `[` et `\` échappés. Un nom avec une virgule ne s'y écrit pas : tous les fichiers.
    let include = files.iter().map(|f| f.chars().flat_map(|c| if matches!(c, '*' | '?' | '[' | '\\') { vec!['\\', c] } else { vec![c] }).collect::<String>()).collect::<Vec<_>>().join(",");
    let filter: Vec<&str> = if files.is_empty() || files.iter().any(|f| f.contains(',')) { vec![] } else { vec!["--include", &include, "--exclude", ""] };
    let classify = |e: String| crate::branches::classify(&e);
    if !revs.is_empty() {
        let remotes = crate::branches::remotes(path);
        let remote = remotes.iter().find(|r| r.as_str() == "origin").or(remotes.first()).ok_or("no_remote")?;
        let mut args = vec!["lfs", "fetch"];
        args.extend(&filter);
        args.push(remote);
        args.extend(revs.iter().map(String::as_str));
        run(Some(path), &args).map_err(classify)?;
    }
    let mut args = vec!["lfs", "pull"];
    args.extend(&filter);
    run(Some(path), &args).map(|_| ()).map_err(classify)
}

/// Suit `pattern` avec LFS (`git lfs track`) et indexe le `.gitattributes` modifié. Les
/// fichiers déjà indexés qui correspondent y repassent, cette fois en pointeur.
pub fn track(path: &Path, pattern: &str) -> Result<(), String> {
    check_dir(path)?;
    let pattern = pattern.trim();
    if pattern.is_empty() || pattern.starts_with('-') || pattern.contains(['\n', '\r', '"']) {
        return Err("invalid_pattern".into());
    }
    if !installed() {
        return Err("lfs_missing".into());
    }
    run(Some(path), &["lfs", "track", "--", pattern])?;
    run(Some(path), &["add", "--", ".gitattributes"])?;
    // Fichiers déjà indexés que le motif désigne (d'après le `.gitattributes` qu'on vient
    // d'indexer) : repassés par le filtre (`--renormalize`, qui relit la copie de travail) ;
    // les autres gardent ce qui est indexé (lignes choisies comprises). Ceux de la copie de
    // travail le seront à leur prochain ajout.
    let staged = run_raw(Some(path), &["diff", "--cached", "--name-only", "-z", "--diff-filter=AM"]).unwrap_or_default();
    let files: Vec<&str> = staged.split('\0').filter(|f| !f.is_empty() && *f != ".gitattributes").collect();
    if files.is_empty() {
        return Ok(());
    }
    let input: String = files.iter().map(|f| format!("{f}\0")).collect();
    let attrs = crate::git::run_input(Some(path), &["check-attr", "--cached", "-z", "--stdin", "filter"], &input).unwrap_or_default();
    // `-z` : chemin, attribut, valeur, chacun suivi d'un NUL.
    let fields: Vec<&str> = attrs.split('\0').collect();
    let matching: Vec<&str> = fields.chunks(3).filter(|c| c.len() == 3 && c[2] == "lfs").map(|c| c[0]).collect();
    if !matching.is_empty() {
        let mut args = vec!["add", "--renormalize", "--"];
        args.extend(matching);
        run(Some(path), &args)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::temp_repo;

    const PTR: &str = "version https://git-lfs.github.com/spec/v1\noid sha256:8d23838e6fdcd02763cb7647a3bd2648661e7f741d164954099f896d23e1d4b5\nsize 8\n";

    #[test]
    fn reads_a_pointer() {
        let p = parse_pointer(PTR.as_bytes()).unwrap();
        assert_eq!(p.size, 8);
        assert!(p.oid.starts_with("8d23838e"));
        // Extension avant l'oid : permise.
        let ext = PTR.replace("\noid", "\next-0-foo sha256:abc\noid");
        assert!(parse_pointer(ext.as_bytes()).is_some());
        // Pas un pointeur : autre texte, oid abîmé, taille absente, trop long.
        assert!(parse_pointer(b"hello").is_none());
        assert!(parse_pointer(PTR.replace("8d23", "zz23").as_bytes()).is_none());
        assert!(parse_pointer(PTR.replace("size 8\n", "").as_bytes()).is_none());
        assert!(parse_pointer(format!("{PTR}{}", "x".repeat(2000)).as_bytes()).is_none());
        assert!(is_pointer_line("oid sha256:abc") && !is_pointer_line("fn main() {}"));
    }

    #[test]
    fn finds_tracked_patterns() {
        assert_eq!(patterns_of("*.psd filter=lfs diff=lfs merge=lfs -text\n# *.zip filter=lfs\n*.txt text\n", ""), ["*.psd"]);
        assert_eq!(patterns_of("*.bin filter=lfs\n", "assets"), ["assets/*.bin"]);
        let repo = temp_repo();
        let p = repo.path();
        assert_eq!(info(p).unwrap().used, false);
        std::fs::write(p.join(".gitattributes"), "*.png filter=lfs diff=lfs merge=lfs -text\n").unwrap();
        let i = info(p).unwrap();
        assert!(i.used);
        assert_eq!(i.patterns, ["*.png"]);
    }

    /// Avec `git-lfs` installé (CI, poste de dev) : suivre, commiter, relire l'objet local.
    #[test]
    fn tracks_commits_and_reads_the_local_object() {
        if !installed() {
            eprintln!("git-lfs absent : test sauté");
            return;
        }
        let repo = temp_repo();
        let p = repo.path();
        run(Some(p), &["lfs", "install", "--local"]).unwrap();
        std::fs::write(p.join("a.png"), "PNGDATA1").unwrap();
        run(Some(p), &["add", "a.png"]).unwrap();
        // Un autre fichier indexé, puis modifié : `track` ne touche pas à ce qui est indexé.
        std::fs::write(p.join("b.txt"), "indexé").unwrap();
        run(Some(p), &["add", "b.txt"]).unwrap();
        std::fs::write(p.join("b.txt"), "modifié").unwrap();
        // Indexé avant d'être suivi : repassé en pointeur par `track`.
        track(p, "*.png").unwrap();
        assert_eq!(run(Some(p), &["show", ":b.txt"]).unwrap(), "indexé");
        assert_eq!(info(p).unwrap().patterns, ["*.png"]);
        run(Some(p), &["commit", "-qm", "image"]).unwrap();
        let blob = crate::git::run_bytes(Some(p), &["cat-file", "blob", "HEAD:a.png"]).unwrap();
        let ptr = parse_pointer(&blob).expect("le commit garde un pointeur");
        assert_eq!(ptr.size, 8);
        assert!(downloaded(p, &ptr));
        assert_eq!(content(p, &ptr).unwrap(), b"PNGDATA1");
        assert_eq!(track(p, "-x").unwrap_err(), "invalid_pattern");
        // Sans remote, rien à télécharger : erreur de git-lfs, pas de panique.
        let _ = pull(p, &["a.png".into()], &[]);
        assert_eq!(pull(p, &["../x".into()], &[]).unwrap_err(), "invalid_path");
        assert_eq!(pull(p, &[], &["--all".into()]).unwrap_err(), "invalid_start_point");
        assert_eq!(pull(p, &[], &["HEAD".into()]).unwrap_err(), "no_remote");
    }
}
