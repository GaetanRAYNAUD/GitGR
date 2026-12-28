//! Signature des commits : clés GPG disponibles (pour les proposer dans un profil).
//!
//! La signature elle-même est faite par git, avec la configuration injectée par `git.rs`
//! (`commit.gpgsign`, `gpg.format`, `user.signingkey`). La phrase de passe d'une clé GPG est
//! demandée par gpg-agent (sa fenêtre pinentry) ; celle d'une clé SSH, par l'askpass de GitGR.

use crate::git::quiet_command;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GpgKey {
    /// Identifiant long (16 caractères hexadécimaux).
    pub id: String,
    pub fingerprint: String,
    /// `Nom <e-mail>` de chaque identité valide de la clé.
    pub uids: Vec<String>,
    /// Expirée ou révoquée : inutilisable pour signer.
    pub unusable: bool,
}

/// Programmes gpg à essayer : `gpg.program` de la config git, `gpg` du PATH, puis celui de Git
/// pour Windows (que git utilise par défaut, mais hors du PATH de l'app).
fn gpg_candidates() -> Vec<PathBuf> {
    let mut list = Vec::new();
    if let Ok(p) = crate::git::run(None, &["config", "--get", "gpg.program"]) {
        let program = PathBuf::from(p.trim());
        // Un nom (cherché dans le PATH) ou un chemin complet, pas un chemin relatif au dossier
        // où GitGR a été lancé.
        if program.is_absolute() || program.components().count() == 1 {
            list.push(program);
        }
    }
    list.push(PathBuf::from("gpg"));
    list.extend(crate::git::git_for_windows_tool("gpg"));
    list
}

/// Attente au plus d'une commande gpg qui ne demande rien à l'utilisateur (le premier lancement
/// peut avoir à démarrer gpg-agent et keyboxd).
const GPG_TIMEOUT: Duration = Duration::from_secs(20);

/// Lance `cmd` (avec `input` sur son entrée) et lit ses sorties ; au bout de `timeout`, l'arrête
/// et renvoie une erreur `TimedOut`.
fn output_within(cmd: &mut Command, input: &[u8], timeout: Duration) -> std::io::Result<Output> {
    use std::io::{Read, Write};
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(cmd, 0);
    let mut child = cmd.spawn()?;
    // Entrée et sorties à côté : un tube plein ne bloque ni gpg ni l'attente.
    if let Some(mut stdin) = child.stdin.take() {
        let input = input.to_vec();
        std::thread::spawn(move || stdin.write_all(&input));
    }
    type Shared = std::sync::Arc<std::sync::Mutex<Vec<u8>>>;
    fn read(pipe: Option<impl Read + Send + 'static>) -> (Shared, std::thread::JoinHandle<()>) {
        let out = Shared::default();
        let sink = out.clone();
        let reader = std::thread::spawn(move || {
            let (Some(mut pipe), mut buf) = (pipe, [0u8; 8192]) else { return };
            while let Ok(n @ 1..) = pipe.read(&mut buf) {
                sink.lock().unwrap_or_else(|e| e.into_inner()).extend_from_slice(&buf[..n]);
            }
        });
        (out, reader)
    }
    let ((stdout, out_reader), (stderr, err_reader)) = (read(child.stdout.take()), read(child.stderr.take()));
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            // Un démon lancé par gpg peut garder les sorties ouvertes : la fin de ce que gpg a
            // écrit est attendue un court instant, pas leur fermeture.
            let exited = Instant::now();
            while !(out_reader.is_finished() && err_reader.is_finished()) && exited.elapsed() < Duration::from_millis(500) {
                std::thread::sleep(Duration::from_millis(5));
            }
            let take = |s: &Shared| std::mem::take(&mut *s.lock().unwrap_or_else(|e| e.into_inner()));
            return Ok(Output { status, stdout: take(&stdout), stderr: take(&stderr) });
        }
        if start.elapsed() >= timeout {
            crate::git::kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Port d'une socket Unix émulée par msys / Cygwin (`!<socket >60057 s …`).
fn msys_socket_port(content: &[u8]) -> Option<u16> {
    let rest = content.strip_prefix(b"!<socket >")?;
    let digits = rest.iter().take_while(|b| b.is_ascii_digit()).count();
    std::str::from_utf8(&rest[..digits]).ok()?.parse().ok().filter(|p| *p != 0)
}

/// Retire du dossier `home` les sockets de gpg-agent et de keyboxd que plus personne n'écoute.
/// Le gpg de Git pour Windows les émule par un fichier qui désigne un port local ; restées après
/// un arrêt brutal, elles peuvent le bloquer sans fin (`gpg-connect-agent` garde alors un verrou
/// que tous les gpg suivants attendent). gpg les recrée au besoin.
fn remove_dead_sockets(home: &Path) {
    for name in ["S.gpg-agent", "S.keyboxd"] {
        let file = home.join(name);
        let Some(port) = std::fs::read(&file).ok().and_then(|c| msys_socket_port(&c)) else { continue };
        // Port libre : personne n'écoute (une connexion refusée prendrait 2 s sous Windows).
        if std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).is_ok() {
            let _ = std::fs::remove_file(&file);
        }
    }
}

/// Chemin msys (`/c/x`, accepté par le gpg de Git pour Windows) → chemin Windows (`c:/x`).
fn windows_path(path: &str) -> String {
    match path.as_bytes() {
        [b'/', drive, b'/', ..] if drive.is_ascii_alphabetic() => format!("{}:{}", *drive as char, &path[2..]),
        _ => path.to_string(),
    }
}

/// [`remove_dead_sockets`] dans le dossier de gpg de l'utilisateur (Windows seulement ; les tests
/// n'y touchent pas).
fn clean_gpg_home() {
    if cfg!(windows) && !cfg!(test) {
        let home = std::env::var("GNUPGHOME").ok().filter(|h| !h.is_empty());
        remove_dead_sockets(&home.map_or_else(|| crate::git::expand_home("~/.gnupg"), |h| PathBuf::from(windows_path(&h))));
    }
}

/// Lance gpg (le premier qui existe) ; `gpg_not_found` si aucun, `gpg_timeout` s'il ne répond
/// pas. `prepare` complète la commande (environnement des tests).
fn run_gpg_with(args: &[&str], input: &[u8], prepare: impl Fn(&mut Command)) -> Result<Output, String> {
    clean_gpg_home();
    for program in gpg_candidates() {
        let mut cmd = quiet_command(&program);
        cmd.args(args);
        prepare(&mut cmd);
        match output_within(&mut cmd, input, GPG_TIMEOUT) {
            Ok(out) => return Ok(out),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) if e.kind() == std::io::ErrorKind::TimedOut => return Err("gpg_timeout".into()),
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("gpg_not_found".into())
}

/// Démarre gpg-agent en avance (`gpgconf --launch gpg-agent`), une fois par lancement de l'app
/// et en arrière-plan : un agent qui démarre pendant le premier commit le fait souvent échouer.
/// Le `gpgconf` essayé d'abord est celui d'à côté du `gpg` que git utilise.
pub fn launch_agent_once() {
    static LAUNCHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if LAUNCHED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        clean_gpg_home();
        let mut list: Vec<PathBuf> = gpg_candidates()
            .iter()
            .filter_map(|g| g.parent().filter(|d| !d.as_os_str().is_empty()).map(|d| d.join("gpgconf")))
            .collect();
        list.push(PathBuf::from("gpgconf"));
        list.extend(crate::git::git_for_windows_tool("gpgconf"));
        for program in list {
            let mut cmd = quiet_command(&program);
            cmd.args(["--launch", "gpg-agent"]).stdin(Stdio::null());
            match cmd.output() {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                _ => return,
            }
        }
    });
}

/// Échec de signature GPG qui vaut d'être réessayé tout seul : l'agent pas encore prêt
/// (souvent au premier commit). Pas une clé introuvable, expirée, une phrase refusée ou une
/// saisie annulée — ni une signature SSH, dont la phrase serait redemandée.
pub fn is_transient_gpg_error(stderr: &str) -> bool {
    let s = stderr.to_lowercase();
    s.contains("gpg failed to sign")
        && !["no secret key", "cancel", "bad passphrase", "expired", "revoked", "unusable", "not found", "ssh-keygen"]
            .iter()
            .any(|p| s.contains(p))
}

/// Signature d'un commit, vérifiée par git (`%G?`).
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitSignature {
    /// `good` (valide), `untrusted` (valide, clé sans confiance), `bad`, `expired` (signature ou
    /// clé expirée), `revoked`, `unknown` (impossible à vérifier : clé absente, signataires
    /// autorisés non configurés), `none` (pas signé).
    pub status: String,
    /// `gpg` ou `ssh` (d'après la signature), `None` sans signature.
    pub kind: Option<String>,
    /// Signataire (`Nom <e-mail>` en GPG, principal en SSH) quand git le donne.
    pub signer: Option<String>,
    /// Clé (identifiant GPG ou empreinte SSH).
    pub key: Option<String>,
}

/// `%G?` de git → état lisible.
fn status_of(code: &str) -> &'static str {
    match code.trim() {
        "G" => "good",
        "U" => "untrusted",
        "B" => "bad",
        "X" | "Y" => "expired",
        "R" => "revoked",
        "E" => "unknown",
        _ => "none",
    }
}

/// Signature du commit `sha` : lue dans l'objet (présente ou non, GPG ou SSH), puis vérifiée.
pub fn commit_signature(path: &std::path::Path, sha: &str) -> Result<CommitSignature, String> {
    crate::history::check_dir(path)?;
    crate::history::check_sha(sha)?;
    let raw = crate::git::run_raw(Some(path), &["cat-file", "commit", sha])?;
    let header = raw.split("\n\n").next().unwrap_or("");
    let kind = if header.contains("-----BEGIN SSH SIGNATURE-----") {
        Some("ssh")
    } else if header.contains("-----BEGIN PGP SIGNATURE-----") {
        Some("gpg")
    } else {
        None
    };
    let Some(kind) = kind else {
        return Ok(CommitSignature { status: "none".into(), kind: None, signer: None, key: None });
    };
    if kind == "gpg" {
        clean_gpg_home();
    }
    let out = crate::git::run(Some(path), &["log", "-1", "--format=%G?%x1f%GS%x1f%GK", sha, "--"]).unwrap_or_default();
    let mut f = out.splitn(3, '\x1f');
    let code = f.next().unwrap_or("");
    let opt = |s: Option<&str>| s.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let status = match status_of(code) {
        // Signé, mais git n'a rien pu en dire (gpg absent…) : impossible à vérifier.
        "none" => "unknown",
        s => s,
    };
    Ok(CommitSignature { status: status.into(), kind: Some(kind.into()), signer: opt(f.next()), key: opt(f.next()) })
}

/// Sortie de `gpg --list-secret-keys --with-colons` → clés (les sous-clés sont ignorées : git
/// signe avec la clé principale ou la sous-clé de signature qu'elle désigne).
fn parse_secret_keys(out: &str) -> Vec<GpgKey> {
    let mut keys: Vec<GpgKey> = Vec::new();
    // Ligne `fpr` : celle de la dernière clé principale vue (avant toute sous-clé).
    let mut want_fpr = false;
    for line in out.lines() {
        let f: Vec<&str> = line.split(':').collect();
        match f.first().copied() {
            Some("sec") => {
                let validity = f.get(1).copied().unwrap_or("");
                // Capacités : en majuscules, celles de la clé entière (sous-clés comprises) ;
                // `S` = signer, `D` = clé désactivée. Absentes (vieux gpg) : on ne conclut rien.
                let caps = f.get(11).copied().unwrap_or("");
                let cannot_sign = !caps.is_empty() && (!caps.contains('S') || caps.contains('D'));
                keys.push(GpgKey {
                    id: f.get(4).copied().unwrap_or("").to_string(),
                    fingerprint: String::new(),
                    uids: Vec::new(),
                    unusable: matches!(validity, "e" | "r" | "d" | "i") || cannot_sign,
                });
                want_fpr = true;
            }
            Some("fpr") if want_fpr => {
                if let Some(k) = keys.last_mut() {
                    k.fingerprint = f.get(9).copied().unwrap_or("").to_string();
                }
                want_fpr = false;
            }
            Some("ssb") => want_fpr = false,
            Some("uid") => {
                let validity = f.get(1).copied().unwrap_or("");
                if let (Some(k), false) = (keys.last_mut(), matches!(validity, "r" | "e")) {
                    // Les `:` et `\` sont échappés en `\x3a` / `\x5c` par gpg.
                    let uid = f.get(9).copied().unwrap_or("").replace("\\x3a", ":").replace("\\x5c", "\\");
                    if !uid.is_empty() {
                        k.uids.push(uid);
                    }
                }
            }
            _ => {}
        }
    }
    keys
}

/// Clés GPG secrètes de l'utilisateur.
pub fn gpg_keys() -> Result<Vec<GpgKey>, String> {
    let out = run_gpg_with(&["--batch", "--list-secret-keys", "--with-colons"], &[], |_| {})?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(parse_secret_keys(&String::from_utf8_lossy(&out.stdout)))
}

/// Clé GPG du profil : celle désignée (identifiant long ou empreinte), sinon la première clé
/// utilisable dont une identité porte l'e-mail du profil (comme gpg la choisirait).
pub fn resolve_key(keys: &[GpgKey], wanted: Option<&str>, email: &str) -> Option<GpgKey> {
    match wanted.map(|w| w.trim().trim_start_matches("0x").to_ascii_uppercase()).filter(|w| !w.is_empty()) {
        Some(w) => keys.iter().find(|k| k.id.eq_ignore_ascii_case(&w) || k.fingerprint.eq_ignore_ascii_case(&w) || k.fingerprint.to_ascii_uppercase().ends_with(&w)).cloned(),
        None => {
            let email = format!("<{}>", email.trim().to_lowercase());
            keys.iter().find(|k| !k.unusable && k.uids.iter().any(|u| u.to_lowercase().contains(&email))).cloned()
        }
    }
}

/// Clé publique armurée (`-----BEGIN PGP PUBLIC KEY BLOCK-----`), à donner au provider.
pub fn export_public(fingerprint: &str) -> Result<String, String> {
    if fingerprint.is_empty() || !fingerprint.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("gpg_key_not_found".into());
    }
    let out = run_gpg_with(&["--batch", "--armor", "--export", fingerprint], &[], |_| {})?;
    let armored = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.status.success() || !armored.starts_with("-----BEGIN PGP PUBLIC KEY BLOCK-----") {
        return Err("gpg_key_not_found".into());
    }
    Ok(armored)
}

/// Empreintes (clé principale et sous-clés) d'un bloc armuré, lu sans rien importer.
pub fn fingerprints_in(armored: &str) -> Vec<String> {
    let args = ["--batch", "--with-colons", "--import-options", "show-only", "--import"];
    let Ok(out) = run_gpg_with(&args, armored.as_bytes(), |_| {}) else { return Vec::new() };
    let out = String::from_utf8_lossy(&out.stdout);
    out.lines().filter_map(|l| l.strip_prefix("fpr:")).filter_map(|l| l.split(':').nth(8)).map(str::to_ascii_uppercase).collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::git::tests::{set_identity, temp_repo};
    use crate::git::{run, Identity, Signing};

    /// Le gpg de Git pour Windows (msys) ne démarre son agent qu'avec un `GNUPGHOME` en chemin
    /// msys (`/c/…`) ; ailleurs, le chemin tel quel.
    fn msys_path(p: &Path) -> String {
        let s = p.to_string_lossy().replace('\\', "/");
        let b = s.as_bytes();
        if cfg!(windows) && b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            format!("/{}{}", (b[0] as char).to_ascii_lowercase(), &s[2..])
        } else {
            s
        }
    }

    /// gpg sur un trousseau jetable.
    fn run_gpg(args: &[&str], home: &Path) -> Result<std::process::Output, String> {
        run_gpg_with(args, &[], |cmd| {
            cmd.env("GNUPGHOME", msys_path(home));
        })
    }

    #[test]
    fn dead_sockets_are_removed() {
        let home = tempfile::tempdir().unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let content = format!("!<socket >{port} s 01234567-89ABCDEF-01234567-89ABCDEF\0");
        let (agent, keyboxd) = (home.path().join("S.gpg-agent"), home.path().join("S.keyboxd"));
        std::fs::write(&agent, &content).unwrap();
        // Autre format (GnuPG pour Windows) : laissé tel quel.
        std::fs::write(&keyboxd, format!("{port}\n0123456789abcdef")).unwrap();
        remove_dead_sockets(home.path());
        assert!(agent.exists(), "socket écoutée : gardée");
        drop(listener);
        remove_dead_sockets(home.path());
        assert!(!agent.exists() && keyboxd.exists());
        assert_eq!(msys_socket_port(b"!<socket >60057 s 0123"), Some(60057));
        assert_eq!(msys_socket_port(b"!<socket >"), None);
        assert_eq!(windows_path("/c/Users/x/.gnupg"), "c:/Users/x/.gnupg");
        assert_eq!(windows_path("C:/Users/x"), "C:/Users/x");
    }

    #[test]
    fn stuck_command_is_stopped() {
        let mut stuck = if cfg!(windows) { quiet_command("ping") } else { quiet_command("sleep") };
        stuck.args(if cfg!(windows) { &["-n", "30", "127.0.0.1"][..] } else { &["30"][..] });
        let start = Instant::now();
        assert_eq!(output_within(&mut stuck, &[], Duration::from_millis(300)).unwrap_err().kind(), std::io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(10));
        // Entrée transmise, sortie lue.
        let out = output_within(quiet_command("git").args(["hash-object", "--stdin"]), b"a", GPG_TIMEOUT).unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "2e65efe2a145dda7ee51d1741299f848e5bf752e");
    }

    #[test]
    fn profile_gpg_key_is_resolved() {
        let key = |id: &str, fpr: &str, uid: &str, unusable: bool| GpgKey { id: id.into(), fingerprint: fpr.into(), uids: vec![uid.into()], unusable };
        let keys = [
            key("1111222233334444", "AAAA1111222233334444", "Ancienne <camille@exemple.fr>", true),
            key("5E8B7C4CFAC5417C", "CD44BED45E8B7C4CFAC5417C", "Camille <Camille@Exemple.fr>", false),
        ];
        let pick = |wanted: Option<&str>, email: &str| resolve_key(&keys, wanted, email).map(|k| k.id);
        // Désignée : identifiant long, empreinte, `0x…`, casse ignorée.
        assert_eq!(pick(Some("0x1111222233334444"), "x"), Some("1111222233334444".into()));
        assert_eq!(pick(Some("cd44bed45e8b7c4cfac5417c"), "x"), Some("5E8B7C4CFAC5417C".into()));
        assert_eq!(pick(Some("FFFF"), "camille@exemple.fr"), None);
        // Sinon : la première utilisable portant l'e-mail du profil.
        assert_eq!(pick(None, "camille@exemple.fr"), Some("5E8B7C4CFAC5417C".into()));
        assert_eq!(pick(Some("  "), "autre@exemple.fr"), None);
        assert_eq!(export_public("pas-hexa").unwrap_err(), "gpg_key_not_found");
    }

    #[test]
    fn parses_secret_keys() {
        let out = "sec:u:4096:1:5E8B7C4CFAC5417C:1757280836:1820352836::u:::scESCA:::+:::23::0:\n\
                   fpr:::::::::CD44BED4A958CD21393CB06C5E8B7C4CFAC5417C:\n\
                   grp:::::::::18818F93A8CA0E6118CF14B1AD6225FDEB729C7E:\n\
                   uid:u::::1757280836::A1::Camille Dupont <camille@exemple.fr>::::::::::0:\n\
                   uid:r::::1757280836::A2::Ancienne <old\\x3aname@exemple.fr>::::::::::0:\n\
                   ssb:u:4096:1:AAAABBBBCCCCDDDD:1757280836::::::e:::+:::23:\n\
                   fpr:::::::::0000000000000000000000000000000000000000:\n\
                   sec:e:255:22:1111222233334444:1600000000:1600000001::u:::scESCA:::+:::ed25519:::0:\n\
                   fpr:::::::::99999999999999999999999911112222333344445:\n\
                   uid:e::::1600000000::A3::Expirée <exp@exemple.fr>::::::::::0:\n";
        let keys = parse_secret_keys(out);
        assert_eq!(keys.len(), 2);
        assert_eq!(keys[0].id, "5E8B7C4CFAC5417C");
        assert_eq!(keys[0].fingerprint, "CD44BED4A958CD21393CB06C5E8B7C4CFAC5417C");
        assert_eq!(keys[0].uids, ["Camille Dupont <camille@exemple.fr>"]);
        assert!(!keys[0].unusable);
        assert!(keys[1].unusable && keys[1].uids.is_empty());
        // Clé de chiffrement seule, ou désactivée : rien pour signer.
        let caps = |c: &str| parse_secret_keys(&format!("sec:u:255:22:AAAA000011112222:1700000000:::u:::{c}:::+:::cv25519:::0:\n"))[0].unusable;
        assert!(caps("eE") && caps("scESCD"));
        assert!(!caps("scSC") && !caps(""));
    }

    /// Trousseau GPG jetable avec une clé de signature sans phrase de passe ; renvoie le
    /// dossier et l'empreinte. `None` si gpg est absent (test sauté).
    pub(crate) fn temp_gpg() -> Option<(tempfile::TempDir, String)> {
        let home = tempfile::tempdir().unwrap();
        let created = run_gpg(
            &["--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-gen-key", "Signe <signe@exemple.fr>", "ed25519", "sign", "never"],
            home.path(),
        )
        .ok()?;
        assert!(created.status.success(), "{}", String::from_utf8_lossy(&created.stderr));
        let list = run_gpg(&["--batch", "--list-secret-keys", "--with-colons"], home.path()).unwrap();
        let fpr = parse_secret_keys(&String::from_utf8_lossy(&list.stdout)).pop()?.fingerprint;
        Some((home, fpr))
    }

    /// git doit trouver ce trousseau : `gpg.program` du dépôt = petit script qui pose GNUPGHOME.
    fn use_gpg_home(repo: &Path, home: &Path) {
        let script = repo.join(".git").join("gpg-test.sh");
        let h = msys_path(home);
        std::fs::write(&script, format!("#!/bin/sh\nGNUPGHOME='{h}' exec gpg \"$@\"\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        run(Some(repo), &["config", "gpg.program", &script.to_string_lossy().replace('\\', "/")]).unwrap();
    }

    /// Arrête l'agent du trousseau jetable (`gpgconf`, à côté de gpg).
    fn stop_agent(home: &Path) {
        for program in gpg_candidates() {
            let agent = program.with_file_name(if cfg!(windows) && program.extension().is_some() { "gpgconf.exe" } else { "gpgconf" });
            let ok = quiet_command(&agent).args(["--kill", "gpg-agent"]).env("GNUPGHOME", msys_path(home)).output().is_ok();
            if ok {
                return;
            }
        }
    }

    fn identity(signing: Signing) -> Option<Identity> {
        Some(Identity { name: "Signe".into(), email: "signe@exemple.fr".into(), ssh_key: None, signing })
    }

    fn raw_head(repo: &Path) -> String {
        run(Some(repo), &["cat-file", "commit", "HEAD"]).unwrap()
    }

    #[test]
    fn gpg_signing_from_the_profile() {
        let Some((home, fpr)) = temp_gpg() else {
            eprintln!("gpg introuvable : test sauté");
            return;
        };
        let repo = temp_repo();
        let p = repo.path();
        use_gpg_home(p, home.path());
        set_identity(p, identity(Signing::Gpg(Some(fpr.clone()))));
        crate::git::tests::commit_file(p, "a.txt", "1");
        assert!(raw_head(p).contains("-----BEGIN PGP SIGNATURE-----"), "{}", raw_head(p));
        let verify = run(Some(p), &["verify-commit", "--raw", "HEAD"]);
        assert!(verify.is_ok(), "{verify:?}");

        // Clé introuvable : erreur traduite, pas de commit.
        set_identity(p, identity(Signing::Gpg(Some("0000DEADBEEF0000".into()))));
        std::fs::write(p.join("b.txt"), "1").unwrap();
        run(Some(p), &["add", "b.txt"]).unwrap();
        assert_eq!(crate::worktree::commit(p, "b", false, false).unwrap_err(), "sign_failed");

        // « Ne pas signer » l'emporte sur commit.gpgsign de la config.
        run(Some(p), &["config", "commit.gpgsign", "true"]).unwrap();
        set_identity(p, identity(Signing::Off));
        crate::worktree::commit(p, "b", false, false).unwrap();
        assert!(!raw_head(p).contains("SIGNATURE"));
        set_identity(p, None);
        stop_agent(home.path());
    }

    #[test]
    fn reads_commit_signatures() {
        let repo = temp_repo();
        let p = repo.path();
        crate::git::tests::commit_file(p, "a.txt", "1");
        let head = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(super::commit_signature(p, &head).unwrap().status, "none");
        // Signé en SSH : sans signataires autorisés configurés, git ne peut pas conclure.
        let keys = tempfile::tempdir().unwrap();
        let key = keys.path().join("sign_ed25519").to_string_lossy().to_string();
        crate::profiles::generate_key(&key, "signe@exemple.fr", None).unwrap();
        set_identity(p, identity(Signing::Ssh(key.clone())));
        crate::git::tests::commit_file(p, "b.txt", "1");
        let signed = run(Some(p), &["rev-parse", "HEAD"]).unwrap();
        let s = super::commit_signature(p, &signed).unwrap();
        assert_eq!(s.kind.as_deref(), Some("ssh"));
        assert_ne!(s.status, "none");
        // Tags : annoté, signé comme les commits ; léger, sans signature ni éditeur.
        crate::branches::create_tag(p, "v1", None, Some("version 1")).unwrap();
        assert!(run(Some(p), &["cat-file", "tag", "v1"]).unwrap().contains("-----BEGIN SSH SIGNATURE-----"));
        crate::branches::create_tag(p, "leger", None, None).unwrap();
        assert_eq!(run(Some(p), &["cat-file", "-t", "leger"]).unwrap(), "commit");
        set_identity(p, None);
        assert_eq!(super::status_of("G"), "good");
        assert_eq!(super::status_of("Y"), "expired");
    }

    #[test]
    fn transient_gpg_errors() {
        use super::is_transient_gpg_error as t;
        assert!(t("error: gpg failed to sign the data
fatal: failed to write commit object"));
        assert!(t("gpg: signing failed: No agent running
error: gpg failed to sign the data"));
        assert!(!t("gpg: skipped \"x\": No secret key
gpg: signing failed: No secret key
error: gpg failed to sign the data"));
        assert!(!t("gpg: signing failed: Operation cancelled
error: gpg failed to sign the data"));
        assert!(!t("error: Couldn't load public key /k/x
fatal: failed to write commit object"));
    }

    #[test]
    fn ssh_signing_from_the_profile() {
        let repo = temp_repo();
        let p = repo.path();
        // Le programme de signature de Git, pas celui que la config globale de la machine
        // pourrait imposer (qui signerait sans regarder la clé).
        run(Some(p), &["config", "gpg.ssh.program", "ssh-keygen"]).unwrap();
        let keys = tempfile::tempdir().unwrap();
        let key = keys.path().join("sign_ed25519").to_string_lossy().to_string();
        crate::profiles::generate_key(&key, "signe@exemple.fr", None).unwrap();
        set_identity(p, identity(Signing::Ssh(key.clone())));
        crate::git::tests::commit_file(p, "a.txt", "1");
        assert!(raw_head(p).contains("-----BEGIN SSH SIGNATURE-----"), "{}", raw_head(p));
        // `log.showSignature` ne se glisse pas dans ce que lit l'historique.
        run(Some(p), &["config", "log.showSignature", "true"]).unwrap();
        let commits = crate::history::log(p, 0, 10).unwrap();
        assert_eq!(commits.len(), 1);
        assert!(commits[0].sha.len() == 40 && commits[0].sha.chars().all(|c| c.is_ascii_hexdigit()), "{:?}", commits[0].sha);
        assert_eq!(crate::history::details(p, &commits[0].sha).unwrap().subject, "test");
        assert_eq!(crate::worktree::head_message(p).unwrap(), "test");
        // La `.pub` indiquée à la place de la clé privée marche aussi.
        set_identity(p, identity(Signing::Ssh(format!("{key}.pub"))));
        crate::git::tests::commit_file(p, "b.txt", "1");
        assert!(raw_head(p).contains("-----BEGIN SSH SIGNATURE-----"));
        // Clé absente : erreur traduite.
        set_identity(p, identity(Signing::Ssh(format!("{key}-absente"))));
        std::fs::write(p.join("c.txt"), "1").unwrap();
        run(Some(p), &["add", "c.txt"]).unwrap();
        assert_eq!(crate::worktree::commit(p, "c", false, false).unwrap_err(), "sign_failed");
        set_identity(p, None);
    }
}
