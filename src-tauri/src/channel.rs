//! Canal local entre GitGR et ses copies lancées par ssh (askpass, cf. `askpass`) et par git
//! (gestionnaire d'identifiants, cf. `credential`).
//!
//! Ces copies n'ont pas les phrases de passe gardées en mémoire par l'app (cf. `secrets`) : elles les
//! demandent au processus principal, qui écoute sur `127.0.0.1` (port choisi par le système).
//! L'adresse et un jeton aléatoire passent dans `GITGR_SECRETS`, posé seulement sur les
//! commandes git qui en ont besoin (cf. `git::injected`, `clone`) ; jamais un secret lui-même,
//! ni dans une variable d'environnement ni dans un fichier. Chaque jeton (`grant`) ne vaut que
//! pour les clés SSH et les comptes de sa commande : un programme lancé par git (hook…) qui le
//! lirait n'obtiendrait rien d'autre. Une demande sans jeton connu n'a pas de réponse. Le
//! processus principal répond comme il le ferait pour lui-même : phrase de passe du rangement
//! choisi, demandée à l'utilisateur si elle manque en mémoire ; token du trousseau.
//!
//! Une ligne JSON dans chaque sens : `{"auth": …, "op": "askpass" | "credential", …}`, puis
//! `{"value": "…" | null}`.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// Variable posée sur les commandes git : `<adresse> <jeton>`.
pub const VAR: &str = "GITGR_SECRETS";

/// Taille maximale d'une demande (une question de ssh, une demande de git).
const MAX_REQUEST: u64 = 64 * 1024;
/// Attente de la réponse : le temps que l'utilisateur donne le secret (cf. `secrets`).
const ANSWER_TIMEOUT: Duration = Duration::from_secs(150);

/// Adresse du canal, une fois ouvert.
static ENDPOINT: OnceLock<SocketAddr> = OnceLock::new();

/// Ce qu'un jeton permet de demander : les clés SSH candidates de sa commande (une par
/// ligne, cf. `askpass::answer`) et ses comptes (identifiants, cf. `credential`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Grant {
    pub keys: String,
    pub accounts: Vec<String>,
    /// Phrase de passe donnée telle quelle à `ssh-keygen` (cf. [`grant_once`]).
    pub secret: Option<String>,
}

/// Jetons tirés, chacun avec ce qu'il permet. Un même ensemble de clés et de comptes garde son
/// jeton : la liste ne grandit qu'avec les combinaisons distinctes (quelques-unes par dépôt).
static GRANTS: Mutex<Vec<(String, Grant)>> = Mutex::new(Vec::new());

fn grants() -> std::sync::MutexGuard<'static, Vec<(String, Grant)>> {
    GRANTS.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Request {
    /// Question de ssh (les clés candidates sont celles du jeton).
    Askpass { prompt: String },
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

type Answer = fn(&Grant, Request) -> Option<String>;

/// Ouvre le canal (au démarrage de l'app) ; `answer` répond à chaque demande authentifiée,
/// dans les limites de son jeton.
pub fn start(answer: Answer) -> std::io::Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let _ = ENDPOINT.set(listener.local_addr()?);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            // Une demande peut attendre l'utilisateur : chacune son fil.
            std::thread::spawn(move || serve(stream, answer));
        }
    });
    Ok(())
}

/// Ce que permet le jeton `auth` (comparé en entier à chaque jeton tiré).
fn granted(auth: &str) -> Option<Grant> {
    grants().iter().filter(|(t, _)| same(t, auth)).map(|(_, g)| g.clone()).next()
}

fn serve(stream: TcpStream, answer: Answer) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut line = String::new();
    if BufReader::new((&stream).take(MAX_REQUEST)).read_line(&mut line).is_err() {
        return;
    }
    let Ok(envelope) = serde_json::from_str::<Envelope>(&line) else { return };
    let Some(grant) = granted(&envelope.auth) else { return };
    let reply = Reply { value: answer(&grant, envelope.request) };
    let Ok(mut out) = serde_json::to_string(&reply) else { return };
    out.push('\n');
    let _ = (&stream).write_all(out.as_bytes()).and_then(|_| (&stream).flush());
}

/// Réponse de l'app : celle qu'elle se donnerait à elle-même (cf. `askpass`, `credential`),
/// phrase de passe demandée à l'utilisateur si elle manque en mémoire. Seulement pour les clés
/// et les comptes du jeton.
pub fn answer_from_app(grant: &Grant, request: Request) -> Option<String> {
    match request {
        Request::Askpass { prompt } => match &grant.secret {
            // `ssh-keygen` seul a ce jeton : aucun serveur ne peut poser la question.
            Some(secret) => prompt.contains("passphrase").then(|| secret.clone()),
            None => crate::askpass::answer_with(&prompt, &grant.keys, crate::secrets::passphrase, crate::secrets::passphrase_or_ask),
        },
        Request::Credential { account, input } => {
            grant.accounts.contains(&account).then(|| crate::credential::answer(&account, &input, crate::secrets::token)).flatten()
        }
    }
}

/// Variable à poser sur une commande git qui peut demander la phrase de passe de `keys` (une
/// par ligne, cf. `askpass`) ou le token de `accounts` : un jeton qui ne vaut que pour eux.
/// `None` si le canal n'est pas ouvert, ou s'il n'y a rien à demander.
pub fn grant(keys: &[String], accounts: &[String]) -> Option<(&'static str, String)> {
    if keys.is_empty() && accounts.is_empty() {
        return None;
    }
    let addr = ENDPOINT.get()?;
    let mut accounts = accounts.to_vec();
    accounts.sort();
    accounts.dedup();
    let wanted = Grant { keys: keys.join("\n"), accounts, secret: None };
    let mut list = grants();
    let token = match list.iter().find(|(_, g)| *g == wanted) {
        Some((t, _)) => t.clone(),
        None => {
            let t = new_token()?;
            list.push((t.clone(), wanted));
            t
        }
    };
    Some((VAR, format!("{addr} {token}")))
}

/// Jeton d'une seule commande, retiré avec elle.
pub struct Once(String);

impl Drop for Once {
    fn drop(&mut self) {
        grants().retain(|(t, _)| *t != self.0);
    }
}

/// Variable à poser sur un `ssh-keygen` qui doit recevoir `secret` (clé à créer, phrase de passe
/// à vérifier) : sur la ligne de commande, les autres programmes de la session la liraient.
pub fn grant_once(secret: &str) -> Option<((&'static str, String), Once)> {
    let addr = ENDPOINT.get()?;
    let token = new_token()?;
    grants().push((token.clone(), Grant { secret: Some(secret.to_string()), ..Grant::default() }));
    Some(((VAR, format!("{addr} {token}")), Once(token)))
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

    fn echo(grant: &Grant, request: Request) -> Option<String> {
        match request {
            Request::Askpass { prompt } => Some(format!("{prompt}|{}", grant.keys)),
            Request::Credential { account, .. } => grant.accounts.contains(&account).then(|| account.to_uppercase()),
        }
    }

    #[test]
    fn answers_only_with_a_token_and_within_it() {
        start(echo).unwrap();
        assert_eq!(grant(&[], &[]), None, "rien à demander : pas de jeton");
        let (var, endpoint) = grant(&["/k".into()], &["moi".into()]).unwrap();
        assert_eq!(var, VAR);
        let (addr, token) = endpoint.split_once(' ').unwrap();
        assert_eq!(token.len(), 64);
        // Mêmes clés et comptes : même jeton ; autres : un autre.
        assert_eq!(grant(&["/k".into()], &["moi".into()]).unwrap().1, endpoint);
        let (_, other) = grant(&["/autre".into()], &[]).unwrap();
        assert_ne!(other, endpoint);
        let ask = |e: &str, r| ask_at(e, r);
        assert_eq!(ask(&endpoint, Request::Askpass { prompt: "p".into() }), Some(Some("p|/k".into())));
        assert_eq!(ask(&other, Request::Askpass { prompt: "p".into() }), Some(Some("p|/autre".into())));
        assert_eq!(ask(&endpoint, Request::Credential { account: "moi".into(), input: String::new() }), Some(Some("MOI".into())));
        // Un compte que le jeton ne cite pas : pas de token.
        assert_eq!(ask(&other, Request::Credential { account: "moi".into(), input: String::new() }), Some(None));
        // Jeton d'une seule commande : connu tant qu'elle dure.
        let ((_, once), held) = grant_once("secret").unwrap();
        let (_, auth) = once.split_once(' ').unwrap();
        let given = granted(auth).unwrap();
        assert_eq!(answer_from_app(&given, Request::Askpass { prompt: "Enter same passphrase again: ".into() }).as_deref(), Some("secret"));
        assert_eq!(answer_from_app(&given, Request::Askpass { prompt: "Are you sure (yes/no)? ".into() }), None);
        drop(held);
        assert_eq!(granted(auth), None);
        // Mauvais jeton : pas de réponse.
        let wrong = format!("{addr} {}", "0".repeat(64));
        assert_eq!(ask(&wrong, Request::Askpass { prompt: "p".into() }), None);
        assert_eq!(ask("pas une adresse", Request::Askpass { prompt: "p".into() }), None);
    }

    /// L'app répond aux copies askpass depuis sa mémoire, pour les clés du jeton seulement.
    #[test]
    fn the_app_answers_from_memory() {
        let _keyring = crate::secrets::tests::keyring_lock();
        let _reset = crate::secrets::tests::ResetStorage;
        crate::secrets::set_storage(Some(crate::secrets::Storage::Memory));
        let key = format!("/gitgr-tests/channel-{}/id", std::process::id());
        crate::secrets::set_passphrase(&key, "en mémoire").unwrap();
        let prompt = format!("Enter passphrase for key '{key}': ");
        let mine = Grant { keys: key.clone(), ..Grant::default() };
        assert_eq!(answer_from_app(&mine, Request::Askpass { prompt: prompt.clone() }).as_deref(), Some("en mémoire"));
        assert_eq!(answer_from_app(&mine, Request::Askpass { prompt: "Are you sure (yes/no)? ".into() }), None);
        let other = Grant { keys: "/gitgr-tests/autre/id".into(), ..Grant::default() };
        assert_eq!(answer_from_app(&other, Request::Askpass { prompt }), None, "clé hors du jeton");
        assert_eq!(answer_from_app(&other, Request::Credential { account: "github|https://github.com|moi".into(), input: String::new() }), None);
        crate::secrets::delete_passphrase(&key).unwrap();
    }

    #[test]
    fn tokens_are_random_and_compared_whole() {
        assert_ne!(new_token(), new_token());
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "abcd"));
    }
}
