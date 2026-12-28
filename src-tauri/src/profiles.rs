//! Clés SSH des profils : lecture (type, empreinte, clé publique, phrase de passe ou non) et
//! génération d'une clé ed25519, avec `ssh-keygen`.
//!
//! L'injection de l'identité et de la clé dans les commandes git est dans `git.rs`
//! (`Identity`, `GIT_SSH_COMMAND`).

use crate::git::{expand_home, quiet_command};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Output;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyInfo {
    /// `ED25519`, `RSA`…
    pub kind: String,
    pub bits: u32,
    /// `SHA256:…`
    pub fingerprint: String,
    pub comment: String,
    /// Contenu de la clé publique (`ssh-ed25519 AAAA… commentaire`), si on a pu le lire.
    pub public_key: Option<String>,
    /// Protégée par une phrase de passe.
    pub encrypted: bool,
    /// Sa phrase de passe est dans le trousseau de l'OS (ssh l'obtient par `askpass`).
    pub passphrase_stored: bool,
}

/// `ssh-keygen` du PATH, sinon celui de Git pour Windows (`<git>/usr/bin`, hors du PATH en
/// général). Renvoie la sortie de la première qui a pu être lancée.
fn ssh_keygen(args: &[&str]) -> Result<Output, String> {
    ssh_keygen_env(args, &[])
}

/// Comme [`ssh_keygen`], pour une commande qui demande une phrase de passe : `pass` lui est
/// donnée par l'askpass de GitGR, jamais sur la ligne de commande (lisible des autres programmes).
fn ssh_keygen_asking(args: &[&str], pass: &str) -> Result<Output, String> {
    #[cfg(not(test))]
    {
        let (var, _held) = crate::channel::grant_once(pass).ok_or("askpass: local channel unavailable")?;
        let mut env = crate::git::askpass_env(&[]);
        env.push(var);
        ssh_keygen_env(args, &env)
    }
    // Le programme des tests n'est pas GitGR : un script répond à sa place.
    #[cfg(test)]
    {
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let script = dir.path().join(if cfg!(windows) { "askpass.cmd" } else { "askpass.sh" });
        let text = if cfg!(windows) { format!("@echo {pass}\r\n") } else { format!("#!/bin/sh\nprintf '%s\\n' '{pass}'\n") };
        std::fs::write(&script, text).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o700)).map_err(|e| e.to_string())?;
        let mut env = crate::git::askpass_env(&[]);
        env[0].1 = script.to_string_lossy().replace('\\', "/");
        ssh_keygen_env(args, &env)
    }
}

fn ssh_keygen_env(args: &[&str], env: &[(&'static str, String)]) -> Result<Output, String> {
    let launch = |program: &Path| {
        let mut cmd = quiet_command(program);
        cmd.args(args).envs(env.iter().map(|(k, v)| (*k, v))).stdin(std::process::Stdio::null()).output()
    };
    let missing = |e: &std::io::Error| e.kind() == std::io::ErrorKind::NotFound;
    match launch(Path::new("ssh-keygen")) {
        Err(e) if missing(&e) => {}
        other => return other.map_err(|e| e.to_string()),
    }
    // Celui de Git pour Windows n'est cherché que si le PATH n'en a pas.
    match crate::git::git_for_windows_tool("ssh-keygen").map(|program| launch(&program)) {
        Some(Ok(out)) => Ok(out),
        Some(Err(e)) if !missing(&e) => Err(e.to_string()),
        _ => Err("ssh_keygen_not_found".into()),
    }
}

/// Fichier de la clé publique : `<clé>.pub`.
fn public_path(file: &Path) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(".pub");
    PathBuf::from(name)
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_string()
}

/// Ligne de `ssh-keygen -l` : `256 SHA256:abc… commentaire (ED25519)`.
fn parse_fingerprint(line: &str) -> Option<(u32, String, String, String)> {
    let line = line.lines().next()?.trim();
    let (bits, rest) = line.split_once(' ')?;
    let (fingerprint, rest) = rest.split_once(' ').unwrap_or((rest, ""));
    let (comment, kind) = match rest.rfind(" (") {
        Some(i) if rest.ends_with(')') => (&rest[..i], &rest[i + 2..rest.len() - 1]),
        _ if rest.starts_with('(') && rest.ends_with(')') => ("", &rest[1..rest.len() - 1]),
        _ => (rest, ""),
    };
    Some((bits.parse().ok()?, fingerprint.to_string(), comment.trim().to_string(), kind.to_string()))
}

/// Informations sur une clé privée (`~` accepté).
pub fn key_info(path: &str) -> Result<SshKeyInfo, String> {
    let file = expand_home(path.trim());
    if !file.is_file() {
        return Err("key_not_found".into());
    }
    // Une clé publique se lit aussi avec `-l`, mais ssh ne peut pas s'en servir comme identité.
    if file.extension().is_some_and(|e| e == "pub") {
        return Err("key_is_public".into());
    }
    let f = file.to_string_lossy();
    let out = ssh_keygen(&["-l", "-f", &f])?;
    let (bits, fingerprint, comment, kind) =
        parse_fingerprint(&text(&out.stdout)).filter(|_| out.status.success()).ok_or("not_a_key")?;
    // Sans phrase de passe, `-y -P ""` redonne la clé publique. Un échec ne veut dire « phrase de
    // passe » que si ssh-keygen le dit ; sinon la clé est inutilisable (droits trop larges…) :
    // son message est renvoyé tel quel.
    let derived = ssh_keygen(&["-y", "-P", "", "-f", &f])?;
    let encrypted = !derived.status.success();
    if encrypted {
        let err = text(&derived.stderr);
        if !err.to_lowercase().contains("passphrase") {
            return Err(if err.is_empty() { "not_a_key".into() } else { err });
        }
    }
    let public_key = std::fs::read_to_string(public_path(&file))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| (!encrypted).then(|| text(&derived.stdout)).filter(|s| !s.is_empty()));
    let passphrase_stored = encrypted && crate::secrets::has_passphrase(path);
    Ok(SshKeyInfo { kind, bits, fingerprint, comment, public_key, encrypted, passphrase_stored })
}

/// Enregistre la phrase de passe d'une clé dans le trousseau, après avoir vérifié qu'elle
/// l'ouvre (`wrong_passphrase` sinon) ; `None` l'oublie.
pub fn set_passphrase(path: &str, passphrase: Option<&str>) -> Result<SshKeyInfo, String> {
    match passphrase {
        None => crate::secrets::delete_passphrase(path)?,
        Some(pass) => {
            let file = expand_home(path.trim());
            if !file.is_file() {
                return Err("key_not_found".into());
            }
            check_passphrase(&file, pass)?;
            crate::secrets::set_passphrase(path, pass)?;
        }
    }
    key_info(path)
}

/// `pass` ouvre-t-elle la clé `file` ? `wrong_passphrase` sinon, autre erreur de ssh-keygen
/// telle quelle.
fn check_passphrase(file: &Path, pass: &str) -> Result<(), String> {
    let out = ssh_keygen_asking(&["-y", "-f", &file.to_string_lossy()], pass)?;
    if !out.status.success() {
        let err = text(&out.stderr);
        let wrong = err.is_empty() || err.to_lowercase().contains("passphrase");
        return Err(if wrong { "wrong_passphrase".into() } else { err });
    }
    Ok(())
}

/// Phrase donnée à la demande : `Some(false)` si elle n'ouvre pas la clé, `None` si on ne peut
/// pas le savoir (fichier absent, ssh-keygen introuvable : gardée comme avant).
pub fn passphrase_opens(path: &str, pass: &str) -> Option<bool> {
    let file = expand_home(path.trim());
    if !file.is_file() {
        return None;
    }
    match check_passphrase(&file, pass) {
        Ok(()) => Some(true),
        Err(e) if e == "wrong_passphrase" => Some(false),
        Err(_) => None,
    }
}

/// Génère une clé ed25519 (et sa `.pub`), protégée par `passphrase` si elle est donnée (rangée
/// aussitôt dans le trousseau, s'il est disponible) ; refuse d'écraser un fichier.
pub fn generate_key(path: &str, comment: &str, passphrase: Option<&str>) -> Result<SshKeyInfo, String> {
    let file = expand_home(path.trim());
    if path.trim().is_empty() {
        return Err("key_not_found".into());
    }
    // ssh-keygen ne demande confirmation que pour la clé privée : il écraserait la `.pub`.
    if file.exists() || public_path(&file).exists() {
        return Err("key_exists".into());
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let f = file.to_string_lossy();
    let out = match passphrase.filter(|p| !p.is_empty()) {
        Some(pass) => ssh_keygen_asking(&["-q", "-t", "ed25519", "-C", comment.trim(), "-f", &f], pass)?,
        None => ssh_keygen(&["-q", "-t", "ed25519", "-N", "", "-C", comment.trim(), "-f", &f])?,
    };
    if !out.status.success() {
        let err = text(&out.stderr);
        return Err(if err.is_empty() { text(&out.stdout) } else { err });
    }
    if let Some(pass) = passphrase.filter(|p| !p.is_empty()) {
        // Trousseau indisponible : la clé existe déjà, ce n'est pas un échec. `passphrase_stored`
        // le dit (faux) et l'interface propose alors d'enregistrer la phrase de passe.
        let _ = crate::secrets::set_passphrase(path, pass);
    }
    key_info(path)
}

/// Clé publique (`type base64 commentaire`) et empreinte d'une clé SSH : la clé privée (sa
/// `.pub` à côté, sinon dérivée) ou directement une `.pub` (clé de signature donnée ainsi).
pub fn public_key(path: &str) -> Result<(String, String), String> {
    let file = expand_home(path.trim());
    if !file.is_file() {
        return Err("key_not_found".into());
    }
    if file.extension().is_some_and(|e| e == "pub") {
        let f = file.to_string_lossy();
        let out = ssh_keygen(&["-l", "-f", &f])?;
        let (_, fingerprint, _, _) = parse_fingerprint(&text(&out.stdout)).filter(|_| out.status.success()).ok_or("not_a_key")?;
        let public = std::fs::read_to_string(&file).map_err(|e| e.to_string())?.trim().to_string();
        return Ok((public, fingerprint));
    }
    let info = key_info(path)?;
    Ok((info.public_key.ok_or("public_key_missing")?, info.fingerprint))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_fingerprint_lines() {
        assert_eq!(
            parse_fingerprint("256 SHA256:q3Vt8fXw moi@perso.fr (ED25519)\n"),
            Some((256, "SHA256:q3Vt8fXw".into(), "moi@perso.fr".into(), "ED25519".into()))
        );
        assert_eq!(
            parse_fingerprint("3072 SHA256:abc no comment here (RSA)"),
            Some((3072, "SHA256:abc".into(), "no comment here".into(), "RSA".into()))
        );
        assert_eq!(parse_fingerprint("256 SHA256:abc (ED25519)"), Some((256, "SHA256:abc".into(), "".into(), "ED25519".into())));
        assert_eq!(parse_fingerprint("pas une clé"), None);
    }

    #[test]
    fn missing_or_invalid_keys() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(key_info(&dir.path().join("absent").to_string_lossy()).unwrap_err(), "key_not_found");
        let junk = dir.path().join("junk");
        std::fs::write(&junk, "pas une clé").unwrap();
        assert_eq!(key_info(&junk.to_string_lossy()).unwrap_err(), "not_a_key");
    }

    #[test]
    fn generates_then_reads_a_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("gitgr_test_ed25519");
        let p = path.to_string_lossy().to_string();
        let info = generate_key(&p, "moi@perso.fr", None).unwrap();
        assert_eq!(info.kind, "ED25519");
        assert!(info.fingerprint.starts_with("SHA256:"), "{info:?}");
        assert_eq!(info.comment, "moi@perso.fr");
        assert!(!info.encrypted);
        let public = info.public_key.unwrap();
        assert!(public.starts_with("ssh-ed25519 ") && public.ends_with(" moi@perso.fr"), "{public}");
        assert!(dir.path().join("sub").join("gitgr_test_ed25519.pub").is_file());
        // La clé publique n'est pas une identité utilisable.
        assert_eq!(key_info(&format!("{p}.pub")).unwrap_err(), "key_is_public");
        // Clé publique pour un compte : depuis la clé privée comme depuis la `.pub`.
        let (from_private, fpr) = public_key(&p).unwrap();
        assert_eq!((from_private.as_str(), fpr.as_str()), (public.as_str(), info.fingerprint.as_str()));
        assert_eq!(public_key(&format!("{p}.pub")).unwrap(), (public.clone(), info.fingerprint.clone()));
        assert_eq!(public_key(&format!("{p}.absente")).unwrap_err(), "key_not_found");
        // Jamais d'écrasement, ni de la clé ni d'une `.pub` restée seule.
        assert_eq!(generate_key(&p, "x", None).unwrap_err(), "key_exists");
        std::fs::remove_file(&path).unwrap();
        assert_eq!(generate_key(&p, "x", None).unwrap_err(), "key_exists");
        assert!(std::fs::read_to_string(format!("{p}.pub")).unwrap().trim_end().ends_with("moi@perso.fr"), "clé publique intacte");
    }

    #[test]
    fn detects_a_passphrase() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked");
        let p = path.to_string_lossy().to_string();
        let out = ssh_keygen(&["-q", "-t", "ed25519", "-N", "secret", "-C", "c", "-f", &p]).unwrap();
        assert!(out.status.success(), "{}", text(&out.stderr));
        let info = key_info(&p).unwrap();
        assert!(info.encrypted);
        // La `.pub` est lue à la place.
        assert!(info.public_key.unwrap().starts_with("ssh-ed25519 "));
        // Sans `.pub`, pas de clé publique (il faudrait la phrase de passe), mais l'empreinte reste.
        std::fs::remove_file(dir.path().join("locked.pub")).unwrap();
        let info = key_info(&p).unwrap();
        assert!(info.encrypted && info.public_key.is_none() && info.fingerprint.starts_with("SHA256:"));
    }

    #[test]
    fn passphrase_is_checked_then_stored_and_forgotten() {
        // Avant tout le reste : relâché en dernier, après le nettoyage du trousseau.
        let _keyring = crate::secrets::tests::keyring_lock();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked");
        let p = path.to_string_lossy().to_string();
        // Rien ne reste dans le trousseau, même si une assertion échoue.
        let _cleanup = crate::secrets::tests::Cleanup(vec![p.clone()]);
        let out = ssh_keygen(&["-q", "-t", "ed25519", "-N", "bon secret", "-C", "c", "-f", &p]).unwrap();
        assert!(out.status.success(), "{}", text(&out.stderr));
        // Une mauvaise phrase est refusée sans rien écrire.
        assert_eq!(set_passphrase(&p, Some("mauvaise")).unwrap_err(), "wrong_passphrase");
        assert!(!crate::secrets::has_passphrase(&p));
        if !crate::secrets::tests::keyring_available(&_keyring) {
            eprintln!("trousseau indisponible : suite du test sautée");
            return;
        }
        let info = set_passphrase(&p, Some("bon secret")).unwrap();
        assert!(info.encrypted && info.passphrase_stored);
        assert_eq!(crate::secrets::passphrase(&p).as_deref(), Some("bon secret"));
        let info = set_passphrase(&p, None).unwrap();
        assert!(info.encrypted && !info.passphrase_stored);
    }

    #[test]
    fn generated_key_with_a_passphrase() {
        // Avant tout le reste : relâché en dernier, après le nettoyage du trousseau.
        let _keyring = crate::secrets::tests::keyring_lock();
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("protégée").to_string_lossy().to_string();
        let _cleanup = crate::secrets::tests::Cleanup(vec![p.clone()]);
        // Avec ou sans trousseau, la clé est créée et lisible.
        let info = generate_key(&p, "c", Some("phrase de passe")).unwrap();
        assert!(info.encrypted);
        assert_eq!(info.passphrase_stored, crate::secrets::tests::keyring_available(&_keyring));
        if info.passphrase_stored {
            assert_eq!(crate::secrets::passphrase(&p).as_deref(), Some("phrase de passe"));
        }
    }
}
