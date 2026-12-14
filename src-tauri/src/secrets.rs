//! Secrets de GitGR : jamais dans `state.json`.
//!
//! - la phrase de passe des clés SSH, rangée par fichier de clé (une clé partagée par deux
//!   profils n'a qu'une phrase de passe) ;
//! - le token des comptes providers (GitHub, GitLab), rangé par compte, toujours dans le
//!   trousseau de l'OS.
//!
//! Pour les phrases de passe (ce dont Git a besoin), deux rangements au choix de l'utilisateur
//! (réglage `secretStorage`, demandé à la première phrase de passe saisie) : le **trousseau de l'OS** (Gestionnaire d'identification sous Windows, Secret
//! Service sous Linux, trousseau sous macOS), retrouvé au redémarrage ; ou la **mémoire de
//! l'application** seulement, jamais écrite sur le disque et oubliée à la fermeture : un secret
//! qui manque est alors redemandé à l'interface au premier usage (`passphrase_or_ask`). Tant
//! que rien n'est choisi, le trousseau (secrets d'une version précédente). Les copies de GitGR
//! lancées par ssh et git (askpass, gestionnaire d'identifiants) demandent les secrets au
//! processus principal par un canal local (cf. `channel`).

use crate::git::{expand_home, repo_key};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, OnceLock, RwLock};
use std::time::Duration;

const SERVICE: &str = "fr.gitgr.app";

/// Où sont rangés les secrets.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Storage {
    Keyring,
    Memory,
}

impl Storage {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "keyring" => Some(Storage::Keyring),
            "memory" => Some(Storage::Memory),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Storage::Keyring => "keyring",
            Storage::Memory => "memory",
        }
    }
}

/// Rangement choisi (`None` : pas encore choisi, le trousseau).
static STORAGE: RwLock<Option<Storage>> = RwLock::new(None);
/// Secrets en mémoire, par nom d'entrée (même nom que dans le trousseau).
static MEMORY: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

pub fn storage() -> Option<Storage> {
    *STORAGE.read().unwrap_or_else(|e| e.into_inner())
}

/// Rangement lu dans l'état au démarrage (sans rien déplacer ; cf. `switch`).
pub fn set_storage(storage: Option<Storage>) {
    *STORAGE.write().unwrap_or_else(|e| e.into_inner()) = storage;
}

fn memory() -> std::sync::MutexGuard<'static, HashMap<String, String>> {
    MEMORY.lock().unwrap_or_else(|e| e.into_inner())
}

/// Nom de l'entrée d'une clé : son chemin absolu normalisé (`~` développé, `/`, casse ignorée
/// sous Windows), pour que `~/.ssh/id` et `C:\Users\x\.ssh\id` désignent la même entrée.
fn account(key: &str) -> String {
    format!("ssh-key:{}", repo_key(&expand_home(key.trim())))
}

/// Nom de l'entrée du token d'un compte, par identifiant de compte (cf. `providers::account_id`).
fn token_name(account: &str) -> String {
    format!("token:{account}")
}

// --- Trousseau ---------------------------------------------------------------------

/// Index des phrases de passe que GitGR a écrites dans le trousseau (noms d'entrée, une par
/// ligne, jamais de secret) : le trousseau ne se parcourt pas, et une clé qu'aucun profil ne
/// cite plus doit quand même le quitter au passage en mémoire. Pas de fichier : pas d'index.
static INDEX_FILE: OnceLock<std::path::PathBuf> = OnceLock::new();
static INDEX_LOCK: Mutex<()> = Mutex::new(());

pub fn set_index_file(file: std::path::PathBuf) {
    let _ = INDEX_FILE.set(file);
}

fn index_read() -> Vec<String> {
    let Some(file) = INDEX_FILE.get() else { return Vec::new() };
    std::fs::read_to_string(file).unwrap_or_default().lines().map(str::trim).filter(|l| l.starts_with("ssh-key:")).map(str::to_string).collect()
}

/// Ajoute (`true`) ou retire `name` de l'index. Seules les phrases de passe y entrent.
fn index_update(name: &str, present: bool) {
    let Some(file) = INDEX_FILE.get() else { return };
    if !name.starts_with("ssh-key:") {
        return;
    }
    let _guard = INDEX_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut names = index_read();
    let had = names.iter().any(|n| n == name);
    if had == present {
        return;
    }
    if present {
        names.push(name.to_string());
    } else {
        names.retain(|n| n != name);
    }
    let text: String = names.iter().map(|n| format!("{n}\n")).collect();
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(file, text);
}

fn keyring_entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name).map_err(|_| "keyring_unavailable".to_string())
}

fn keyring_get(name: &str) -> Option<String> {
    keyring_entry(name).ok()?.get_password().ok()
}

fn keyring_set(name: &str, value: &str) -> Result<(), String> {
    keyring_entry(name)?.set_password(value).map_err(|_| "keyring_unavailable".to_string())?;
    index_update(name, true);
    Ok(())
}

fn keyring_delete(name: &str) -> Result<(), String> {
    match keyring_entry(name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {
            index_update(name, false);
            Ok(())
        }
        Err(_) => Err("keyring_unavailable".into()),
    }
}

/// Le trousseau répond-il ? (Linux sans Secret Service : non.) Une lecture seulement, rien
/// n'est écrit.
pub fn keyring_available() -> bool {
    let Ok(entry) = keyring::Entry::new(SERVICE, "probe") else { return false };
    matches!(entry.get_password(), Ok(_) | Err(keyring::Error::NoEntry))
}

// --- Lecture et écriture selon le rangement -----------------------------------------

fn read(name: &str) -> Option<String> {
    match storage() {
        Some(Storage::Memory) => memory().get(name).cloned(),
        _ => keyring_get(name),
    }
}

fn write(name: &str, value: &str) -> Result<(), String> {
    match storage() {
        Some(Storage::Memory) => {
            memory().insert(name.to_string(), value.to_string());
        }
        _ => keyring_set(name, value)?,
    }
    declined().remove(name);
    Ok(())
}

fn remove(name: &str) -> Result<(), String> {
    match storage() {
        Some(Storage::Memory) => {
            memory().remove(name);
            Ok(())
        }
        _ => keyring_delete(name),
    }
}

/// Phrase de passe enregistrée pour cette clé (`None` : aucune, ou trousseau indisponible).
pub fn passphrase(key: &str) -> Option<String> {
    read(&account(key))
}

pub fn has_passphrase(key: &str) -> bool {
    passphrase(key).is_some()
}

pub fn set_passphrase(key: &str, value: &str) -> Result<(), String> {
    write(&account(key), value)
}

/// Oublie la phrase de passe (rien à faire si elle n'était pas enregistrée).
pub fn delete_passphrase(key: &str) -> Result<(), String> {
    remove(&account(key))
}

/// Token enregistré pour ce compte (`None` : aucun, ou trousseau indisponible). Toujours dans
/// le trousseau, quel que soit le rangement des phrases de passe.
pub fn token(account: &str) -> Option<String> {
    keyring_get(&token_name(account))
}

pub fn set_token(account: &str, value: &str) -> Result<(), String> {
    keyring_set(&token_name(account), value)
}

/// Oublie le token (rien à faire s'il n'était pas enregistré).
pub fn delete_token(account: &str) -> Result<(), String> {
    keyring_delete(&token_name(account))
}

// --- Changement de rangement --------------------------------------------------------

/// Noms des entrées que l'état connaît et qui suivent le rangement : phrase de passe de la clé
/// SSH et de la clé de signature SSH de chaque profil (les tokens restent dans le trousseau).
pub fn known_names(profiles: &[crate::store::Profile]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in profiles {
        let keys = p.ssh_key.iter().cloned().chain(match p.signing() {
            crate::git::Signing::Ssh(k) => Some(k),
            _ => None,
        });
        for k in keys.filter(|k| !k.trim().is_empty()) {
            out.push(account(&k));
        }
    }
    out.sort();
    out.dedup();
    out
}

/// Passe au rangement `to` en y déplaçant les secrets. Vers la mémoire : les entrées `known`
/// du trousseau et celles de l'index (clés qu'aucun profil ne cite plus) y sont lues puis
/// retirées du trousseau. Vers le trousseau : tout ce qui est en mémoire y est écrit, puis la mémoire est
/// vidée ; trousseau indisponible : `keyring_unavailable`, rien n'a changé.
pub fn switch(to: Storage, known: &[String]) -> Result<(), String> {
    if storage() == Some(to) {
        return Ok(());
    }
    match to {
        Storage::Memory => {
            let mut names: Vec<String> = known.to_vec();
            for n in index_read() {
                if !names.contains(&n) {
                    names.push(n);
                }
            }
            let found: Vec<(String, String)> = names.iter().filter_map(|n| keyring_get(n).map(|v| (n.clone(), v))).collect();
            memory().extend(found.iter().cloned());
            for (name, _) in &found {
                let _ = keyring_delete(name);
            }
        }
        Storage::Keyring => {
            if !keyring_available() {
                return Err("keyring_unavailable".into());
            }
            let entries: Vec<(String, String)> = memory().iter().map(|(n, v)| (n.clone(), v.clone())).collect();
            // Ce que le trousseau avait sous ces noms (une clé qu'aucun profil ne cite y est
            // restée) : remis tel quel si une écriture échoue.
            let before: Vec<Option<String>> = entries.iter().map(|(n, _)| keyring_get(n)).collect();
            for (i, (name, value)) in entries.iter().enumerate() {
                if let Err(e) = keyring_set(name, value) {
                    for ((done, _), old) in entries[..i].iter().zip(&before) {
                        let _ = match old {
                            Some(v) => keyring_set(done, v),
                            None => keyring_delete(done),
                        };
                    }
                    return Err(e);
                }
            }
            memory().clear();
        }
    }
    set_storage(Some(to));
    declined().clear();
    Ok(())
}

// --- Demande à l'interface ----------------------------------------------------------

/// Phrase de passe à demander à l'utilisateur (sujet : le fichier de la clé).
#[derive(serde::Serialize, Clone, Debug)]
pub struct Prompt {
    pub id: u64,
    pub subject: String,
    /// La réponse précédente n'ouvrait pas la clé : redemandée.
    pub wrong: bool,
}

/// Essais pour une même demande : une phrase fausse est redemandée, jamais gardée.
const PROMPT_ATTEMPTS: usize = 3;

/// Ce que l'interface reçoit : une demande à afficher, ou à fermer (délai dépassé).
pub enum PromptEvent<'a> {
    Open(&'a Prompt),
    Close(u64),
}

type Prompter = Box<dyn Fn(PromptEvent) -> bool + Send + Sync>;

static PROMPTER: OnceLock<Prompter> = OnceLock::new();
static WAITING: LazyLock<Mutex<HashMap<u64, std::sync::mpsc::Sender<Option<String>>>>> = LazyLock::new(Default::default);
/// Une demande à la fois (`true` : une fenêtre est ouverte) : la suivante attend son tour, puis
/// relit d'abord la mémoire (le même secret a pu être donné entre-temps).
static ASKING: Mutex<bool> = Mutex::new(false);
static ASKING_DONE: std::sync::Condvar = std::sync::Condvar::new();
/// Secrets que l'utilisateur n'a pas voulu donner : plus redemandés jusqu'à ce qu'il les
/// enregistre lui-même (Profils et comptes) ou change de rangement.
static DECLINED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
static SEQ: AtomicU64 = AtomicU64::new(1);

/// Délai de réponse, attente de son tour comprise : un serveur SSH coupe une connexion qui ne
/// s'authentifie pas en deux minutes (`LoginGraceTime`), et la copie askpass n'attend pas plus
/// (`channel::ANSWER_TIMEOUT`).
const PROMPT_TIMEOUT: Duration = Duration::from_secs(110);
/// En dessous, plus le temps de répondre : pas de fenêtre (redemandée au prochain usage).
const MIN_PROMPT_TIME: Duration = Duration::from_secs(10);

/// Attend son tour jusqu'à `deadline` ; `None` : trop tard. Le tour est rendu à la fin (`Drop`).
struct Turn;

impl Turn {
    fn wait(deadline: std::time::Instant) -> Option<Turn> {
        let busy = ASKING.lock().unwrap_or_else(|e| e.into_inner());
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        let (mut busy, _) = ASKING_DONE.wait_timeout_while(busy, left, |b| *b).unwrap_or_else(|e| e.into_inner());
        if *busy {
            return None;
        }
        *busy = true;
        Some(Turn)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        *ASKING.lock().unwrap_or_else(|e| e.into_inner()) = false;
        ASKING_DONE.notify_one();
    }
}

fn declined() -> std::sync::MutexGuard<'static, HashSet<String>> {
    DECLINED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Branche l'interface (au démarrage de l'app) : `false` si l'évènement n'a pas pu partir.
pub fn set_prompter(f: impl Fn(PromptEvent) -> bool + Send + Sync + 'static) {
    let _ = PROMPTER.set(Box::new(f));
}

/// Réponse de l'interface à la demande `id` (`None` : refusée). `false` : plus attendue.
pub fn answer_prompt(id: u64, value: Option<String>) -> bool {
    match WAITING.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
        Some(tx) => tx.send(value).is_ok(),
        None => false,
    }
}

/// Le secret `name`, demandé à l'interface s'il manque — en mémoire seulement : dans le
/// trousseau, un secret absent l'est volontairement.
fn read_or_ask(name: &str, subject: &str, opens: impl Fn(&str) -> Option<bool>) -> Option<String> {
    if let Some(v) = read(name) {
        return Some(v);
    }
    if storage() != Some(Storage::Memory) || declined().contains(name) {
        return None;
    }
    let prompter = PROMPTER.get()?;
    let deadline = std::time::Instant::now() + PROMPT_TIMEOUT;
    // Sans tour à temps (une autre fenêtre reste ouverte) : redemandée au prochain usage.
    let _turn = Turn::wait(deadline)?;
    if let Some(v) = read(name) {
        return Some(v);
    }
    if declined().contains(name) {
        return None;
    }
    let mut wrong = false;
    for _ in 0..PROMPT_ATTEMPTS {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        if left < MIN_PROMPT_TIME {
            return None;
        }
        let prompt = Prompt { id: SEQ.fetch_add(1, Ordering::Relaxed), subject: subject.to_string(), wrong };
        let (tx, rx) = std::sync::mpsc::channel();
        WAITING.lock().unwrap_or_else(|e| e.into_inner()).insert(prompt.id, tx);
        // `Some(réponse)` : l'utilisateur a répondu (`None` : refusé) ; `None` : pas de réponse
        // (délai dépassé, interface absente).
        let answer = if prompter(PromptEvent::Open(&prompt)) { rx.recv_timeout(left).ok() } else { None };
        if WAITING.lock().unwrap_or_else(|e| e.into_inner()).remove(&prompt.id).is_some() {
            // Délai dépassé : la fenêtre se ferme.
            prompter(PromptEvent::Close(prompt.id));
        }
        match answer {
            // Fausse : ni gardée ni donnée à ssh, redemandée.
            Some(Some(v)) if !v.is_empty() && opens(&v) == Some(false) => wrong = true,
            Some(Some(v)) if !v.is_empty() => {
                if storage() == Some(Storage::Memory) {
                    memory().insert(name.to_string(), v.clone());
                }
                return Some(v);
            }
            // Refusé : plus redemandé (cf. `DECLINED`).
            Some(None) => {
                declined().insert(name.to_string());
                return None;
            }
            // Validé vide (Entrée trop tôt) ou sans réponse (utilisateur absent) : redemandé au
            // prochain usage.
            _ => return None,
        }
    }
    // Fausse à chaque essai : rien de gardé, redemandée au prochain usage.
    None
}

/// Phrase de passe de la clé ; en mémoire, demandée à l'utilisateur si elle manque.
pub fn passphrase_or_ask(key: &str) -> Option<String> {
    read_or_ask(&account(key), key.trim(), |v| crate::profiles::passphrase_opens(key, v))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Retire ces entrées du trousseau à la fin du test, même s'il échoue.
    pub(crate) struct Cleanup(pub Vec<String>);

    impl Drop for Cleanup {
        fn drop(&mut self) {
            for key in &self.0 {
                let _ = delete_passphrase(key);
            }
        }
    }

    #[test]
    fn tokens_are_stored_per_account() {
        // Avant tout le reste : relâché en dernier, après le nettoyage du trousseau.
        let _keyring = keyring_lock();
        if !keyring_available(&_keyring) {
            eprintln!("trousseau indisponible : test sauté");
            return;
        }
        let account = format!("github|https://tests.invalid/{}|moi", std::process::id());
        let _cleanup = ForgetToken(account.clone());
        assert!(token(&account).is_none());
        set_token(&account, "ghp_secret").unwrap();
        assert_eq!(token(&account).as_deref(), Some("ghp_secret"));
        // Une phrase de passe de clé ne se confond pas avec un token.
        assert!(passphrase(&account).is_none());
        delete_token(&account).unwrap();
        assert!(token(&account).is_none());
        delete_token(&account).unwrap();
    }

    /// Retire le token de ce compte du trousseau à la fin du test, même s'il échoue.
    pub(crate) struct ForgetToken(pub String);

    impl Drop for ForgetToken {
        fn drop(&mut self) {
            let _ = delete_token(&self.0);
        }
    }

    /// Les tests qui écrivent dans le trousseau passent un par un : en parallèle, le gestionnaire
    /// d'identifiants de Windows garde parfois une entrée pourtant supprimée (une fuite par
    /// lancement de `cargo test`).
    pub(crate) fn keyring_lock() -> std::sync::MutexGuard<'static, ()> {
        static KEYRING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        KEYRING.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Trousseau utilisable ? (pas de Secret Service sur un runner Linux sans session) — les
    /// tests qui en ont besoin sont alors sautés. Demande le verrou des tests du trousseau
    /// (`keyring_lock`) : un test qui l'oublie ne compile pas. Une entrée sonde par appel.
    pub(crate) fn keyring_available(_lock: &std::sync::MutexGuard<'static, ()>) -> bool {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let probe = format!("probe-{}-{n}", std::process::id());
        let _cleanup = Cleanup(vec![probe.clone()]);
        set_passphrase(&probe, "x").is_ok() && passphrase(&probe).as_deref() == Some("x")
    }

    /// Remet le rangement « non choisi » (le trousseau) et vide la mémoire à la fin du test.
    /// À prendre après `keyring_lock` : le rangement est global.
    pub(crate) struct ResetStorage;

    impl Drop for ResetStorage {
        fn drop(&mut self) {
            set_storage(None);
            memory().clear();
            declined().clear();
        }
    }

    /// Demandes vues par l'interface simulée des tests.
    static ASKED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    /// Interface simulée : répond `réponse:<sujet>`, sauf aux sujets qui contiennent « refus »
    /// (refusé) ou « vide » (validé vide) ; ceux qui contiennent « absent » ne lui parviennent
    /// pas (pas de réponse).
    fn test_prompter() {
        set_prompter(|event| {
            if let PromptEvent::Open(p) = event {
                ASKED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if p.subject.contains("absent") {
                    return false;
                }
                let (id, subject) = (p.id, p.subject.clone());
                let value = if subject.contains("toujours-fausse") {
                    Some("mauvaise".to_string())
                } else if subject.contains("fausse") {
                    Some(if p.wrong { "bon secret" } else { "mauvaise" }.to_string())
                } else if subject.contains("vide") {
                    Some(String::new())
                } else {
                    (!subject.contains("refus")).then(|| format!("réponse:{subject}"))
                };
                std::thread::spawn(move || answer_prompt(id, value));
            }
            true
        });
    }

    #[test]
    fn memory_storage_never_touches_the_keyring() {
        let _keyring = keyring_lock();
        let _reset = ResetStorage;
        let key = format!("/gitgr-tests/mem-{}/id", std::process::id());
        set_storage(Some(Storage::Memory));
        assert!(!has_passphrase(&key));
        set_passphrase(&key, "en mémoire").unwrap();
        assert_eq!(passphrase(&key).as_deref(), Some("en mémoire"));
        assert!(keyring_get(&account(&key)).is_none());
        delete_passphrase(&key).unwrap();
        assert!(passphrase(&key).is_none());
        // Oubliée à la fermeture : rien ne reste une fois la mémoire vidée.
        set_passphrase(&key, "en mémoire").unwrap();
        memory().clear();
        assert!(passphrase(&key).is_none());
    }

    #[test]
    fn tokens_stay_in_the_keyring_whatever_the_storage() {
        let _keyring = keyring_lock();
        let _reset = ResetStorage;
        set_storage(Some(Storage::Memory));
        let account = format!("github|https://x|mem-{}", std::process::id());
        let _cleanup = ForgetToken(account.clone());
        if set_token(&account, "ghp").is_err() {
            eprintln!("trousseau indisponible : test sauté");
            return;
        }
        assert!(memory().is_empty(), "jamais en mémoire");
        assert_eq!(keyring_get(&token_name(&account)).as_deref(), Some("ghp"));
        // Changer de rangement ne les déplace pas : les noms à déplacer ne citent que les clés.
        let profile = crate::store::Profile {
            ssh_key: Some("/gitgr-tests/k".into()),
            accounts: vec![crate::providers::Account { id: account.clone(), ..Default::default() }],
            ..Default::default()
        };
        let known = known_names(&[profile]);
        assert_eq!(known, [self::account("/gitgr-tests/k")]);
        switch(Storage::Keyring, &known).unwrap();
        switch(Storage::Memory, &known).unwrap();
        assert!(memory().is_empty());
        assert_eq!(token(&account).as_deref(), Some("ghp"));
    }

    #[test]
    fn keys_no_profile_cites_leave_the_keyring_too() {
        let _keyring = keyring_lock();
        let _reset = ResetStorage;
        if !keyring_available(&_keyring) {
            eprintln!("trousseau indisponible : test sauté");
            return;
        }
        // Index propre aux tests (global : posé une fois pour le processus).
        let file = std::env::temp_dir().join(format!("gitgr-tests-keyring-index-{}.txt", std::process::id()));
        set_index_file(file.clone());
        let orphan = format!("/gitgr-tests/orpheline-{}/id", std::process::id());
        let _cleanup = Cleanup(vec![orphan.clone()]);
        set_passphrase(&orphan, "oubliée").unwrap();
        assert!(index_read().contains(&account(&orphan)));
        // Aucun profil ne la cite : elle part quand même du trousseau, et reste utilisable.
        switch(Storage::Memory, &[]).unwrap();
        assert!(keyring_get(&account(&orphan)).is_none());
        assert_eq!(passphrase(&orphan).as_deref(), Some("oubliée"));
        assert!(!index_read().contains(&account(&orphan)));
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn wrong_passphrase_is_asked_again_and_never_kept() {
        let _keyring = keyring_lock();
        let _reset = ResetStorage;
        test_prompter();
        set_storage(Some(Storage::Memory));
        let dir = tempfile::tempdir().unwrap();
        let keygen = |name: &str| {
            let p = dir.path().join(name).to_string_lossy().to_string();
            let out = crate::git::quiet_command("ssh-keygen").args(["-q", "-t", "ed25519", "-N", "bon secret", "-C", "c", "-f", &p]).output();
            out.is_ok_and(|o| o.status.success()).then_some(p)
        };
        let Some(key) = keygen("fausse") else {
            eprintln!("ssh-keygen introuvable : test sauté");
            return;
        };
        // Fausse puis bonne : seule la bonne est donnée et gardée.
        let before = ASKED.load(Ordering::SeqCst);
        assert_eq!(passphrase_or_ask(&key).as_deref(), Some("bon secret"));
        assert_eq!(ASKED.load(Ordering::SeqCst), before + 2);
        assert_eq!(passphrase(&key).as_deref(), Some("bon secret"));
        // Fausse à chaque essai : rien de gardé, ni refusé pour la suite.
        let key = keygen("toujours-fausse").unwrap();
        let before = ASKED.load(Ordering::SeqCst);
        assert!(passphrase_or_ask(&key).is_none());
        assert_eq!(ASKED.load(Ordering::SeqCst), before + PROMPT_ATTEMPTS);
        assert!(passphrase(&key).is_none());
        assert!(!declined().contains(&account(&key)));
    }

    #[test]
    fn missing_secret_is_asked_once_in_memory_only() {
        let _keyring = keyring_lock();
        let _reset = ResetStorage;
        test_prompter();
        let pid = std::process::id();
        let key = format!("/gitgr-tests/ask-{pid}/id");
        // Trousseau (ou rien de choisi) : un secret absent n'est pas demandé.
        let before = ASKED.load(std::sync::atomic::Ordering::SeqCst);
        assert!(passphrase_or_ask(&key).is_none());
        assert_eq!(ASKED.load(std::sync::atomic::Ordering::SeqCst), before);

        set_storage(Some(Storage::Memory));
        assert_eq!(passphrase_or_ask(&key), Some(format!("réponse:{key}")));
        // Gardée : pas redemandée.
        assert_eq!(passphrase_or_ask(&key), Some(format!("réponse:{key}")));
        assert_eq!(ASKED.load(std::sync::atomic::Ordering::SeqCst), before + 1);

        // Refusée : plus redemandée, jusqu'à ce que l'utilisateur l'enregistre lui-même.
        let refused = format!("/gitgr-tests/refus-{pid}/id");
        assert!(passphrase_or_ask(&refused).is_none());
        assert!(passphrase_or_ask(&refused).is_none());
        assert_eq!(ASKED.load(std::sync::atomic::Ordering::SeqCst), before + 2);
        set_passphrase(&refused, "donnée").unwrap();
        assert_eq!(passphrase_or_ask(&refused).as_deref(), Some("donnée"));

        // Sans réponse (délai dépassé, interface absente) : pas un refus, redemandée ensuite.
        let silent = format!("/gitgr-tests/absent-{pid}/id");
        assert!(passphrase_or_ask(&silent).is_none());
        assert!(passphrase_or_ask(&silent).is_none());
        assert_eq!(ASKED.load(std::sync::atomic::Ordering::SeqCst), before + 4);

        // Validée vide (Entrée trop tôt) : pas un refus non plus, redemandée ensuite.
        let empty = format!("/gitgr-tests/vide-{pid}/id");
        assert!(passphrase_or_ask(&empty).is_none());
        assert!(passphrase_or_ask(&empty).is_none());
        assert_eq!(ASKED.load(std::sync::atomic::Ordering::SeqCst), before + 6);

        // Une autre fenêtre ouverte : son tour attendu jusqu'à l'échéance seulement ; ensuite, la demande.
        let late = format!("/gitgr-tests/tard-{pid}/id");
        {
            let _open = Turn::wait(std::time::Instant::now()).unwrap();
            assert!(Turn::wait(std::time::Instant::now() + Duration::from_millis(50)).is_none());
        }
        assert_eq!(passphrase_or_ask(&late), Some(format!("réponse:{late}")));
        assert_eq!(ASKED.load(std::sync::atomic::Ordering::SeqCst), before + 7);
    }

    #[test]
    fn switch_moves_known_secrets_both_ways() {
        let _keyring = keyring_lock();
        if !keyring_available(&_keyring) {
            eprintln!("trousseau indisponible : test sauté");
            return;
        }
        let _reset = ResetStorage;
        let key = format!("/gitgr-tests/switch-{}/id", std::process::id());
        let _cleanup = Cleanup(vec![key.clone()]);
        set_passphrase(&key, "phrase").unwrap();
        let known = vec![account(&key)];
        switch(Storage::Memory, &known).unwrap();
        assert_eq!(storage(), Some(Storage::Memory));
        assert_eq!(passphrase(&key).as_deref(), Some("phrase"));
        assert!(keyring_get(&account(&key)).is_none(), "retirée du trousseau");
        // Retour au trousseau : tout y est écrit, la mémoire est vidée.
        switch(Storage::Keyring, &known).unwrap();
        assert!(memory().is_empty());
        assert_eq!(passphrase(&key).as_deref(), Some("phrase"));
    }

    #[test]
    fn same_key_written_differently_is_one_entry() {
        let home = crate::git::home_dir().unwrap();
        let full = home.join(".ssh").join("id_test").to_string_lossy().to_string();
        assert_eq!(account("~/.ssh/id_test"), account(&full));
        assert_eq!(account(" /k/id "), account("/k/id"));
    }

    #[test]
    fn stores_reads_and_forgets() {
        // Avant tout le reste : relâché en dernier, après le nettoyage du trousseau.
        let _keyring = keyring_lock();
        if !keyring_available(&_keyring) {
            eprintln!("trousseau indisponible : test sauté");
            return;
        }
        let key = format!("/gitgr-tests/{}/id", std::process::id());
        let _cleanup = Cleanup(vec![key.clone()]);
        assert!(!has_passphrase(&key));
        set_passphrase(&key, "pa ss'phrase").unwrap();
        assert_eq!(passphrase(&key).as_deref(), Some("pa ss'phrase"));
        delete_passphrase(&key).unwrap();
        assert!(passphrase(&key).is_none());
        // Oublier une phrase absente n'est pas une erreur.
        delete_passphrase(&key).unwrap();
    }
}
