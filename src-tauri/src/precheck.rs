//! Contrôle de l'indexé avant un commit : clé privée, token, fichier `.env`, magasin de clés, gros
//! fichier hors Git LFS. Seulement ce que le commit ajoute : une ligne ou un fichier déjà dans HEAD
//! n'est pas signalé à nouveau. Les secrets eux-mêmes ne sortent jamais d'ici.

use crate::git::{run_bytes, run_input};
use serde::Serialize;
use std::path::Path;

/// Taille à partir de laquelle un fichier hors LFS est signalé.
const LARGE: u64 = 10 * 1024 * 1024;
/// Contenu non relu au-delà (`core.bigFileThreshold` : git le traite comme binaire).
const UNREAD: &str = "core.bigFileThreshold=2m";
/// Signalements au plus : au-delà, la liste n'apprend plus rien.
const MAX: usize = 100;
/// Lignes signalées au plus dans un même fichier : un jeu d'essai plein de tokens ne doit pas cacher
/// les fichiers qui le suivent.
const MAX_LINES: usize = 10;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Env,
    Keystore,
    Key,
    Token,
    Large,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Finding {
    pub file: String,
    /// Ligne dans la nouvelle version ; absente : le fichier entier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    pub kind: Kind,
    /// Service du token (`GitHub`…).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<&'static str>,
    /// Taille en octets d'un gros fichier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// Jetons reconnus à leur préfixe : service, préfixe, longueur minimale de la suite.
const TOKENS: [(&str, &str, usize); 20] = [
    ("GitHub", "ghp_", 36),
    ("GitHub", "gho_", 36),
    ("GitHub", "ghu_", 36),
    ("GitHub", "ghs_", 36),
    ("GitHub", "ghr_", 36),
    ("GitHub", "github_pat_", 60),
    ("GitLab", "glpat-", 20),
    ("AWS", "AKIA", 16),
    ("AWS", "ASIA", 16),
    ("Slack", "xoxb-", 20),
    ("Slack", "xoxp-", 20),
    ("Slack", "xoxa-", 20),
    ("Google", "AIza", 35),
    ("Anthropic", "sk-ant-", 20),
    ("OpenAI", "sk-proj-", 20),
    ("Stripe", "sk_live_", 20),
    ("Stripe", "rk_live_", 20),
    ("npm", "npm_", 36),
    ("Docker", "dckr_pat_", 20),
    ("PyPI", "pypi-AgEI", 40),
];

/// Service du premier token de la ligne. Un exemple (`…EXAMPLE`, `xxxx…`, `your-…`) n'en est pas un.
fn token(line: &str) -> Option<&'static str> {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    TOKENS.iter().find_map(|(service, prefix, min)| {
        line.match_indices(prefix).find_map(|(at, _)| {
            if line[..at].chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric()) {
                return None;
            }
            let rest = &line[at + prefix.len()..];
            let body = &rest[..rest.find(|c| !word(c)).unwrap_or(rest.len())];
            let shape = match *service {
                // Identifiant : seize majuscules ou chiffres, ni plus ni moins.
                "AWS" => body.len() == *min && body.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()),
                // Jamais de `_` ensuite : `npm_install_…` est un nom de fonction ou de variable.
                "npm" => body.chars().all(|c| c.is_ascii_alphanumeric()),
                _ => true,
            };
            let varied = body.chars().collect::<std::collections::HashSet<_>>().len() >= 8;
            let upper = body.to_ascii_uppercase();
            let example = ["EXAMPLE", "YOUR-", "YOUR_"].iter().any(|e| upper.contains(e));
            (body.len() >= *min && shape && varied && !example).then_some(*service)
        })
    })
}

fn private_key(line: &str) -> bool {
    // Chaque bloc de la ligne : un certificat peut précéder la clé (PEM sur une seule ligne d'un JSON).
    line.split("-----BEGIN ").skip(1).any(|rest| rest.split_once("-----").is_some_and(|(name, _)| name.contains("PRIVATE KEY")))
}

/// Fichier à ne pas commiter d'après son nom.
fn by_name(file: &str) -> Option<Kind> {
    let name = file.rsplit('/').next().unwrap_or(file).to_ascii_lowercase();
    if name.ends_with(".env") || name.starts_with(".env.") {
        // Modèles, faits pour être commités (`.env.example`, `example.env`).
        let model = ["example", "sample", "template", "dist", "defaults", "test"].iter().any(|m| name.split('.').any(|part| part == *m));
        return (!model).then_some(Kind::Env);
    }
    let store = [".p12", ".pfx", ".jks", ".keystore", ".kdbx"].iter().any(|ext| name.ends_with(ext));
    // Celui d'Android, le même partout.
    (store && name != "debug.keystore").then_some(Kind::Keystore)
}

struct Staged {
    file: String,
    /// Nom dans HEAD ; absent : fichier ajouté.
    before: Option<String>,
    old: String,
    new: String,
}

/// Début commun aux deux lectures de l'index, qui doivent donner les mêmes fichiers dans le même
/// ordre. Renommages suivis : un fichier déplacé n'ajoute que ses lignes modifiées.
const DIFF: [&str; 6] = ["-c", UNREAD, "diff", "--cached", "--find-renames", "--diff-filter=AMRT"];

/// Fichiers ajoutés, modifiés, renommés ou changés de type (lien devenu fichier) dans l'index par rapport à HEAD (`git diff --raw -z`).
fn staged(path: &Path) -> Result<Vec<Staged>, String> {
    let raw = run_bytes(Some(path), &[&DIFF[..], &["--raw", "-z", "--no-abbrev"]].concat())?;
    let raw = String::from_utf8_lossy(&raw);
    let mut parts = raw.split('\0');
    let mut out = Vec::new();
    while let (Some(meta), Some(file)) = (parts.next(), parts.next()) {
        // « :100644 100644 <ancien> <nouveau> M » ; renommé (« R091 ») : l'ancien nom, puis le nouveau.
        let fields: Vec<&str> = meta.split(' ').collect();
        let [_, _, old, new, status] = fields[..] else { break };
        let (before, file) = match status.as_bytes().first() {
            Some(b'A') => (None, file),
            Some(b'R') => (Some(file), parts.next().unwrap_or(file)),
            _ => (Some(file), file),
        };
        out.push(Staged { file: file.into(), before: before.map(Into::into), old: old.into(), new: new.into() });
    }
    Ok(out)
}

/// Ce que l'indexé ajoute et qui n'a sans doute rien à faire dans un commit. Vide pendant un merge :
/// l'index contient alors les commits de l'autre branche, déjà faits.
pub fn scan(path: &Path) -> Result<Vec<Finding>, String> {
    if crate::branches::operation(path).is_some_and(|op| op == "merge") {
        return Ok(Vec::new());
    }
    let files = staged(path)?;
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let mut out: Vec<Finding> = Vec::new();
    let whole = |f: &Staged, kind: Kind, size| Finding { file: f.file.clone(), line: None, kind, service: None, size };

    // Tailles de l'ancienne et de la nouvelle version (« <sha> blob <taille> », « missing » sinon).
    // Un pointeur LFS pèse une centaine d'octets : jamais signalé.
    let names: String = files.iter().map(|f| format!("{}\n{}\n", f.old, f.new)).collect();
    let sizes = run_input(Some(path), &["cat-file", "--batch-check"], &names)?;
    let sizes: Vec<u64> = sizes.lines().map(|l| l.rsplit(' ').next().and_then(|n| n.parse().ok()).unwrap_or(0)).collect();
    for (i, f) in files.iter().enumerate() {
        if let Some(kind) = by_name(&f.file).filter(|_| f.before.as_deref().and_then(by_name).is_none()) {
            out.push(whole(f, kind, None));
        }
        let (old, new) = (sizes.get(2 * i).copied().unwrap_or(0), sizes.get(2 * i + 1).copied().unwrap_or(0));
        if new >= LARGE && old < LARGE {
            out.push(whole(f, Kind::Large, Some(new)));
        }
    }

    // Lignes ajoutées. Les fichiers viennent dans le même ordre que ci-dessus : comptés, plutôt que
    // de relire leur nom, que git échappe.
    let args = ["-U0", "--inter-hunk-context=0", "--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short"];
    let patch = run_bytes(Some(path), &[&DIFF[..], &args].concat())?;
    let patch = String::from_utf8_lossy(&patch);
    let (mut seen, mut line, mut inside, mut lines) = (0usize, 0u32, false, 0usize);
    for text in patch.split('\n') {
        if text.starts_with("diff --git ") {
            seen += 1;
            inside = false;
            lines = 0;
        } else if !inside && text.starts_with("deleted file mode ") {
            // Changement de type : git montre la suppression, puis l'ajout du même fichier.
            seen -= 1;
        } else if let Some(hunk) = text.strip_prefix("@@ ") {
            // « @@ -12,0 +13,2 @@ »
            line = hunk.split('+').nth(1).and_then(|r| r.split([',', ' ']).next()).and_then(|n| n.parse().ok()).unwrap_or(1);
            inside = true;
        } else if let Some(added) = text.strip_prefix('+').filter(|_| inside) {
            let service = token(added);
            if let Some(f) = files.get(seen.wrapping_sub(1)).filter(|_| lines < MAX_LINES && (service.is_some() || private_key(added))) {
                lines += 1;
                let kind = if service.is_some() { Kind::Token } else { Kind::Key };
                out.push(Finding { file: f.file.clone(), line: Some(line), kind, service, size: None });
            }
            line += 1;
        }
        if out.len() >= MAX {
            break;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::run;

    fn git(dir: &Path, args: &[&str]) -> String {
        run(Some(dir), args).unwrap()
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "Test"), ("user.email", "t@t.fr"), ("commit.gpgsign", "false")] {
            git(dir.path(), &["config", key, value]);
        }
        git(dir.path(), &["config", "core.autocrlf", "false"]);
        dir
    }

    fn write(dir: &Path, file: &str, content: impl AsRef<[u8]>) {
        let full = dir.join(file);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, content).unwrap();
    }

    /// Assemblés ici : ce fichier ne doit pas contenir ce qu'il cherche.
    fn fake(prefix: &str) -> String {
        format!("{prefix}{}", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0")
    }
    fn pem() -> String {
        format!("-----BEGIN {} KEY-----", "OPENSSH PRIVATE")
    }

    fn found(dir: &Path) -> Vec<String> {
        git(dir, &["add", "-A"]);
        let all = scan(dir).unwrap().into_iter();
        all.map(|f| format!("{}{} {:?}{}", f.file, f.line.map(|l| format!(":{l}")).unwrap_or_default(), f.kind, f.service.map(|s| format!(" {s}")).unwrap_or_default())).collect()
    }

    #[test]
    fn finds_what_the_commit_adds_and_only_that() {
        let dir = repo();
        let p = dir.path();
        // Dépôt sans commit, noms à échapper.
        write(p, "conf/é t.txt", format!("un\nclé = \"{}\"\n", fake("ghp_")));
        write(p, "z.txt", format!("un\ndeux\n{}\n", pem()));
        write(p, ".env", "A=1\n");
        write(p, "cle.pfx", [0u8, 1, 2]);
        assert_eq!(found(p), [".env Env", "cle.pfx Keystore", "conf/é t.txt:2 Token GitHub", "z.txt:3 Key"]);
        git(p, &["commit", "-q", "-m", "un"]);

        // Déjà commités : plus signalés ; la ligne ajoutée plus loin, si, à son numéro.
        write(p, ".env", "A=2\n");
        write(p, "z.txt", format!("zéro\nun\ndeux\n{}\nfin\n{}\n", pem(), fake("glpat-")));
        assert_eq!(found(p), ["z.txt:6 Token GitLab"]);
        // Retirer un secret n'est pas en ajouter un.
        git(p, &["commit", "-q", "-m", "deux"]);
        write(p, "z.txt", "rien\n");
        assert!(found(p).is_empty());
    }

    #[test]
    fn a_moved_file_only_counts_for_what_it_adds() {
        let dir = repo();
        let p = dir.path();
        let text = format!("un\ndeux\ntrois\nquatre\n{}\n", fake("ghp_"));
        write(p, "a.txt", &text);
        write(p, "conf/.env", "A=1\nB=2\n");
        write(p, ".env.example", "C=3\nD=4\n");
        write(p, "gros.bin", vec![0u8; LARGE as usize]);
        git(p, &["add", "-A"]);
        git(p, &["commit", "-q", "-m", "un"]);
        std::fs::create_dir(p.join("app")).unwrap();
        for (from, to) in [("a.txt", "app/b.txt"), ("conf/.env", "app/.env"), ("gros.bin", "app/gros.bin")] {
            git(p, &["mv", from, to]);
        }
        assert!(found(p).is_empty());
        // Ligne ajoutée au fichier déplacé, modèle devenu un vrai `.env`, et un fichier après eux.
        write(p, "app/b.txt", format!("{text}{}\n", fake("glpat-")));
        git(p, &["mv", ".env.example", ".env"]);
        write(p, "z.txt", format!("{}\n", pem()));
        assert_eq!(found(p), [".env Env", "app/b.txt:6 Token GitLab", "z.txt:1 Key"]);
    }

    #[test]
    fn a_link_turned_into_a_file_is_read() {
        let dir = repo();
        let p = dir.path();
        // Par l'index : pas de lien symbolique à créer (droits sous Windows).
        let stage = |mode: &str, content: &str| {
            let sha = crate::git::run_input(Some(p), &["hash-object", "-w", "--stdin"], content).unwrap();
            git(p, &["update-index", "--add", "--cacheinfo", &format!("{mode},{sha},lien")]);
        };
        stage("120000", "cible");
        git(p, &["commit", "-q", "-m", "un"]);
        stage("100644", &format!("un\n{}\n", fake("ghp_")));
        write(p, "z.txt", format!("{}\n", pem()));
        git(p, &["add", "z.txt"]);
        let all: Vec<_> = scan(p).unwrap().into_iter().map(|f| (f.file, f.line, f.kind)).collect();
        assert_eq!(all, [("lien".to_string(), Some(2), Kind::Token), ("z.txt".to_string(), Some(1), Kind::Key)]);
    }

    #[test]
    fn a_file_full_of_tokens_does_not_hide_the_next_one() {
        let dir = repo();
        write(dir.path(), "a.txt", format!("{}\n", fake("ghp_")).repeat(MAX + 1));
        write(dir.path(), "z.txt", format!("{}\n", pem()));
        let all = found(dir.path());
        assert_eq!((all.len(), all.last().map(String::as_str)), (MAX_LINES + 1, Some("z.txt:1 Key")));
    }

    #[test]
    fn examples_and_models_are_not_secrets() {
        for line in ["AKIAIOSFODNN7EXAMPLE", &format!("ghp_{}", "x".repeat(36)), &format!("{}{}", "sk_live_", "your_stripe_secret_key"), "ghp_court", &fake("ximaghp_"), "fn npm_install_fails_when_the_registry_is_down()", "task-ant-colony", "-----BEGIN PUBLIC KEY-----"] {
            assert!(token(line).is_none() && !private_key(line), "{line}");
        }
        assert_eq!(token(&format!("url = https://x:{}@github.com", fake("ghp_"))), Some("GitHub"));
        assert_eq!(token(&format!("{}{}", "AKIA", "Q3EGRIT7PLMNB2XZ")), Some("AWS"));
        assert_eq!(token(&fake("npm_")), Some("npm"));
        // Certificat et clé sur une même ligne.
        assert!(private_key(&format!("\"-----BEGIN CERTIFICATE-----\\nMII\\n-----END CERTIFICATE-----\\n{}\"", pem())));
        for file in [".env.example", "a/.env.local.sample", ".env.test", "example.env", "docker.sample.env", "debug.keystore", "environment.ts", "env"] {
            assert_eq!(by_name(file), None, "{file}");
        }
        for file in [".env", "a/.ENV.local", "prod.env"] {
            assert_eq!(by_name(file), Some(Kind::Env), "{file}");
        }
    }

    #[test]
    fn large_files_unless_already_large_and_nothing_during_a_merge() {
        let dir = repo();
        let p = dir.path();
        write(p, "a.txt", "a\n");
        git(p, &["add", "-A"]);
        git(p, &["commit", "-q", "-m", "a"]);
        let big = vec![0u8; LARGE as usize];
        write(p, "gros.bin", &big);
        assert_eq!(found(p), ["gros.bin Large"]);
        assert_eq!(scan(p).unwrap()[0].size, Some(LARGE));
        git(p, &["commit", "-q", "-m", "gros"]);
        write(p, "gros.bin", [big.as_slice(), &[1]].concat());
        assert!(found(p).is_empty());
        git(p, &["reset", "-q", "--hard"]);

        // Merge : l'index porte les commits de l'autre branche.
        git(p, &["switch", "-q", "-c", "autre"]);
        write(p, ".env", "A=1\n");
        git(p, &["add", "-A"]);
        git(p, &["commit", "-q", "-m", "env"]);
        git(p, &["switch", "-q", "main"]);
        git(p, &["merge", "-q", "--no-commit", "--no-ff", "autre"]);
        assert!(found(p).is_empty());
    }
}
