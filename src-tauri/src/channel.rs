//! Canal local entre GitGR et ses copies lancées par ssh (askpass, cf. `askpass`) et par git
//! (gestionnaire d'identifiants, cf. `credential`).
//!
//! Ces copies n'ont pas les secrets gardés en mémoire par l'app (cf. `secrets`) : elles les
//! demandent au processus principal, qui écoute sur `127.0.0.1` (port choisi par le système).
//! L'adresse et un jeton aléatoire, tiré au démarrage, passent aux commandes git dans
//! `GITGR_SECRETS` (cf. `git::git_command`) ; jamais un secret lui-même, ni dans une variable
//! d'environnement ni dans un fichier. Une demande sans le bon jeton n'a pas de réponse. Le
//! processus principal répond comme il le ferait pour lui-même : secret du rangement choisi,
//! demandé à l'utilisateur s'il manque en mémoire.
//!
//! Une ligne JSON dans chaque sens : `{"auth": …, "op": "askpass" | "credential", …}`, puis
//! `{"value": "…" | null}`.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::OnceLock;
use std::time::Duration;

/// Variable posée sur les commandes git : `<adresse> <jeton>`.
pub const VAR: &str = "GITGR_SECRETS";

/// Taille maximale d'une demande (une question de ssh, une demande de git).
const MAX_REQUEST: u64 = 64 * 1024;
/// Attente de la réponse : le temps que l'utilisateur donne le secret (cf. `secrets`).
const ANSWER_TIMEOUT: Duration = Duration::from_secs(150);

/// `<adresse> <jeton>`, une fois le canal ouvert.
static ENDPOINT: OnceLock<String> = OnceLock::new();

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Request {
    /// Question de ssh et clés candidates, une par ligne (cf. `askpass::answer`).
    Askpass { prompt: String, keys: String },
    /// Demande `get` de git pour ce compte (cf. `credential::answer`).
    Credential { account: String, input: String },
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    auth: String,
    #[serde(flatten)]
    request: Request,
}

#[derive(Serialize, Deserialize)]
struct Reply {
    value: Option<String>,
}

/// Jeton aléatoire (32 octets, en hexadécimal).
fn new_token() -> Option<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Comparaison en temps constant (le jeton ne se devine pas octet par octet).
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Ouvre le canal (au démarrage de l'app) ; `answer` répond à chaque demande authentifiée.
pub fn start(answer: fn(Request) -> Option<String>) -> std::io::Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let addr = listener.local_addr()?;
    let token = new_token().ok_or_else(|| std::io::Error::other("no randomness"))?;
    let _ = ENDPOINT.set(format!("{addr} {token}"));
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let token = token.clone();
            // Une demande peut attendre l'utilisateur : chacune son fil.
            std::thread::spawn(move || serve(stream, &token, answer));
        }
    });
    Ok(())
}

fn serve(stream: TcpStream, token: &str, answer: fn(Request) -> Option<String>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut line = String::new();
    if BufReader::new((&stream).take(MAX_REQUEST)).read_line(&mut line).is_err() {
        return;
    }
    let Ok(envelope) = serde_json::from_str::<Envelope>(&line) else { return };
    if !same(&envelope.auth, token) {
        return;
    }
    let reply = Reply { value: answer(envelope.request) };
    let Ok(mut out) = serde_json::to_string(&reply) else { return };
    out.push('\n');
    let _ = (&stream).write_all(out.as_bytes()).and_then(|_| (&stream).flush());
}

/// Réponse de l'app : celle qu'elle se donnerait à elle-même (cf. `askpass`, `credential`),
/// secret demandé à l'utilisateur s'il manque en mémoire.
pub fn answer_from_app(request: Request) -> Option<String> {
    match request {
        Request::Askpass { prompt, keys } => crate::askpass::answer_with(&prompt, &keys, crate::secrets::passphrase, crate::secrets::passphrase_or_ask),
        Request::Credential { account, input } => crate::credential::answer(&account, &input, crate::secrets::token_or_ask),
    }
}

/// Variable à poser sur une commande git, si le canal est ouvert.
pub fn env() -> Option<(&'static str, String)> {
    ENDPOINT.get().map(|e| (VAR, e.clone()))
}

/// Côté copie (askpass, gestionnaire d'identifiants) : demande au processus principal.
/// `None` sans canal (GitGR lancé autrement) ou s'il ne répond pas ; `Some(réponse)` sinon.
pub fn ask(request: Request) -> Option<Option<String>> {
    let endpoint = std::env::var(VAR).ok()?;
    ask_at(&endpoint, request)
}

fn ask_at(endpoint: &str, request: Request) -> Option<Option<String>> {
    let (addr, auth) = endpoint.split_once(' ')?;
    let addr: SocketAddr = addr.parse().ok()?;
    let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(ANSWER_TIMEOUT)).ok()?;
    let mut line = serde_json::to_string(&Envelope { auth: auth.to_string(), request }).ok()?;
    line.push('\n');
    (&stream).write_all(line.as_bytes()).ok()?;
    let mut reply = String::new();
    BufReader::new((&stream).take(MAX_REQUEST)).read_line(&mut reply).ok()?;
    serde_json::from_str::<Reply>(&reply).ok().map(|r| r.value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn echo(request: Request) -> Option<String> {
        match request {
            Request::Askpass { prompt, keys } => Some(format!("{prompt}|{keys}")),
            Request::Credential { account, .. } => (account != "aucun").then(|| account.to_uppercase()),
        }
    }

    #[test]
    fn answers_only_with_the_token() {
        start(echo).unwrap();
        let (_, endpoint) = env().unwrap();
        let (addr, token) = endpoint.split_once(' ').unwrap();
        assert_eq!(token.len(), 64);
        let ask = |e: &str, r| ask_at(e, r);
        assert_eq!(ask(&endpoint, Request::Askpass { prompt: "p".into(), keys: "/k".into() }), Some(Some("p|/k".into())));
        assert_eq!(ask(&endpoint, Request::Credential { account: "moi".into(), input: String::new() }), Some(Some("MOI".into())));
        assert_eq!(ask(&endpoint, Request::Credential { account: "aucun".into(), input: String::new() }), Some(None));
        // Mauvais jeton : pas de réponse.
        let wrong = format!("{addr} {}", "0".repeat(64));
        assert_eq!(ask(&wrong, Request::Askpass { prompt: "p".into(), keys: "/k".into() }), None);
        assert_eq!(ask("pas une adresse", Request::Askpass { prompt: "p".into(), keys: "/k".into() }), None);
    }

    /// L'app répond aux copies askpass et gestionnaire d'identifiants depuis sa mémoire.
    #[test]
    fn the_app_answers_from_memory() {
        let _keyring = crate::secrets::tests::keyring_lock();
        let _reset = crate::secrets::tests::ResetStorage;
        crate::secrets::set_storage(Some(crate::secrets::Storage::Memory));
        let key = format!("/gitgr-tests/channel-{}/id", std::process::id());
        crate::secrets::set_passphrase(&key, "en mémoire").unwrap();
        let prompt = format!("Enter passphrase for key '{key}': ");
        assert_eq!(answer_from_app(Request::Askpass { prompt, keys: key.clone() }).as_deref(), Some("en mémoire"));
        assert_eq!(answer_from_app(Request::Askpass { prompt: "Are you sure (yes/no)? ".into(), keys: key }), None);
        let account = "github|https://github.com|moi";
        crate::secrets::set_token(account, "ghp_t").unwrap();
        let input = "protocol=https\nhost=github.com\n".to_string();
        assert_eq!(answer_from_app(Request::Credential { account: account.into(), input }).as_deref(), Some("username=moi\npassword=ghp_t\n"));
    }

    #[test]
    fn tokens_are_random_and_compared_whole() {
        assert_ne!(new_token(), new_token());
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "abcd"));
    }
}
