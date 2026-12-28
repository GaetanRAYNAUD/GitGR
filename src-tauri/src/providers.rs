//! Comptes providers : GitHub (github.com, GitHub Enterprise) et GitLab (gitlab.com, instances
//! self-hosted), connectés par **token personnel**.
//!
//! Un compte est lié à un profil (`store::Profile::accounts`) : dans un dépôt, chaque remote
//! utilise le compte de son propre profil dont l'instance est celle du remote. Le token est
//! rangé dans le trousseau de l'OS (`secrets`), jamais dans `state.json`.
//!
//! L'adresse d'instance est aussi lue par l'interface (`src/lib/providers.ts`, pour ouvrir la
//! page de création du token) : les deux côtés partagent les mêmes cas de test
//! (`src/lib/providerUrls.cases.json`).

use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    GitHub,
    GitLab,
}

impl Kind {
    pub fn parse(kind: &str) -> Result<Self, String> {
        match kind {
            "github" => Ok(Self::GitHub),
            "gitlab" => Ok(Self::GitLab),
            _ => Err("unknown_provider".into()),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::GitHub => "github",
            Self::GitLab => "gitlab",
        }
    }
}

/// Un compte connecté. Le token n'est pas ici : il est dans le trousseau, sous `id`.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Account {
    /// `<kind>|<url>|<login>` : le même compte lié à deux profils n'a qu'un token.
    pub id: String,
    /// "github" | "gitlab"
    pub kind: String,
    /// Adresse de l'instance (`https://github.com`, `https://gitlab.exemple.fr`).
    pub url: String,
    pub login: String,
    /// Nom affiché sur le provider, s'il est renseigné.
    pub name: Option<String>,
    /// Droits que le token n'a pas et dont GitGR a besoin (`repo`, `read:org`, `api`), lus à la
    /// connexion et à chaque vérification. Vide aussi quand la forge ne les dit pas (token
    /// GitHub « fine-grained », token OAuth de GitLab).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing_scopes: Vec<String>,
}

pub fn account_id(kind: Kind, url: &str, login: &str) -> String {
    format!("{}|{url}|{}", kind.as_str(), login.to_lowercase())
}

// ---------------------------------------------------------------------------
// Adresse de l'instance
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct Instance {
    /// Adresse de l'instance, sans `/` final (`https://gitlab.exemple.fr`).
    pub url: String,
    /// Racine de son API REST.
    pub api: String,
}

/// Lit l'adresse saisie : vide → github.com / gitlab.com ; `hôte`, `hôte:port`, `hôte/chemin`
/// (GitLab sous un sous-chemin) ou une URL `http(s)://…`. Sans schéma : https. Même lecture que
/// `instance` (lib/providers.ts).
pub fn instance(kind: Kind, input: &str) -> Result<Instance, String> {
    let invalid = || "invalid_instance_url".to_string();
    let input = input.trim();
    if input.is_empty() {
        return Ok(match kind {
            Kind::GitHub => Instance { url: "https://github.com".into(), api: "https://api.github.com".into() },
            Kind::GitLab => Instance { url: "https://gitlab.com".into(), api: "https://gitlab.com/api/v4".into() },
        });
    }
    // ASCII imprimable seulement (ni blanc, ni caractère de contrôle, ni accent).
    if input.contains(|c: char| !c.is_ascii_graphic() || "?#@\\".contains(c)) {
        return Err(invalid());
    }
    let (scheme, rest) = match input.split_once("://") {
        Some((scheme, rest)) => (scheme.to_ascii_lowercase(), rest),
        None => ("https".to_string(), input),
    };
    if scheme != "http" && scheme != "https" {
        return Err(invalid());
    }
    let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
    let authority = authority.to_ascii_lowercase();
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority.as_str(), None),
    };
    let host_ok = !host.is_empty() && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    let port_ok = port.is_none_or(|p| !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()));
    if !host_ok || !port_ok {
        return Err(invalid());
    }
    let mut host = host.strip_prefix("www.").unwrap_or(host);
    if kind == Kind::GitHub && host == "api.github.com" {
        host = "github.com";
    }
    if host.is_empty() {
        return Err(invalid());
    }
    let authority = match port {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    };
    // GitHub Enterprise n'est jamais sous un sous-chemin : un chemin collé avec l'adresse
    // (`github.com/moi`) est ignoré.
    let path = if kind == Kind::GitHub { "" } else { path.trim_matches('/') };
    let url = if path.is_empty() { format!("{scheme}://{authority}") } else { format!("{scheme}://{authority}/{path}") };
    let api = match kind {
        Kind::GitHub if authority == "github.com" => "https://api.github.com".to_string(),
        Kind::GitHub => format!("{url}/api/v3"),
        Kind::GitLab => format!("{url}/api/v4"),
    };
    Ok(Instance { url, api })
}

// ---------------------------------------------------------------------------
// Appels à l'API
// ---------------------------------------------------------------------------

/// Réponses lues en entier : au-delà, ce n'est pas l'API attendue.
const MAX_BODY: u64 = 1024 * 1024;

pub(crate) fn agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig};
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        // Les codes d'erreur sont lus ici (401 : token refusé…).
        .http_status_as_error(false)
        // Jamais de redirection suivie : le token ne part que vers l'adresse saisie.
        .max_redirects(0)
        .max_redirects_will_error(false)
        // Certificats du système : une instance d'entreprise signée par une autorité interne
        // est acceptée si l'OS lui fait confiance.
        .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
        .user_agent(concat!("GitGR/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

/// Token utilisable dans un en-tête : non vide, sans blanc ni caractère de contrôle.
pub(crate) fn check_token(token: &str) -> Result<(), String> {
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_graphic()) {
        return Err("token_invalid".into());
    }
    Ok(())
}

/// `GET <api><path>` authentifié ; renvoie le JSON de la réponse.
fn get(kind: Kind, api: &str, path: &str, token: &str) -> Result<serde_json::Value, String> {
    get_limited(kind, api, path, token, MAX_BODY)
}

/// En-têtes communs : token (jamais dans l'URL), format de réponse et version d'API.
pub(crate) fn headers<B>(kind: Kind, request: ureq::RequestBuilder<B>, token: &str) -> ureq::RequestBuilder<B> {
    let request = request.header("Authorization", format!("Bearer {token}"));
    match kind {
        Kind::GitHub => request.header("Accept", "application/vnd.github+json").header("X-GitHub-Api-Version", "2022-11-28"),
        Kind::GitLab => request.header("Accept", "application/json"),
    }
}

// ---------------------------------------------------------------------------
// Limite de requêtes
// ---------------------------------------------------------------------------

/// Attente quand le provider ne dit pas combien de temps (GitHub : « au moins une minute »).
const DEFAULT_WAIT: Duration = Duration::from_secs(60);
/// Attente au plus, même si le provider annonce plus (horloge locale décalée…).
const MAX_WAIT: Duration = Duration::from_secs(3600);

/// Fin de la pause, par instance, par token (les limites sont comptées par token, et par adresse
/// IP sans token) et par budget (`core` : REST, `graphql` : GitHub les compte à part ; `*` : tous,
/// pour la limite secondaire) : rien n'est envoyé avant.
static COOLDOWN: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>> = std::sync::LazyLock::new(Default::default);

/// Une requête à la fois par instance et par token : GitHub demande des requêtes en série pour
/// un même compte (des requêtes simultanées déclenchent sa limite secondaire). Le verrou couvre
/// l'envoi et la lecture des en-têtes, pas celle du corps.
static IN_SERIES: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<std::sync::Mutex<()>>>>> = std::sync::LazyLock::new(Default::default);

/// Corps d'un 403 lu au plus pour y chercher la limite secondaire (un message d'erreur).
const DENIED_BODY_MAX: u64 = 64 * 1024;

fn limit_key(api: &str, token: Option<&str>) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    token.hash(&mut hasher);
    format!("{api}|{:016x}", hasher.finish())
}

/// Attente jusqu'à la remise à zéro annoncée (`retry-after` en secondes, sinon
/// `x-ratelimit-reset` de GitHub ou `ratelimit-reset` de GitLab en secondes Unix) ; sinon une
/// minute.
fn announced_wait(header: &impl Fn(&str) -> Option<String>, now_unix: u64) -> Duration {
    let number = |name: &str| header(name).and_then(|v| v.trim().parse::<u64>().ok());
    let wait = number("retry-after")
        .or_else(|| number("x-ratelimit-reset").or_else(|| number("ratelimit-reset")).map(|reset| reset.saturating_sub(now_unix)))
        .map_or(DEFAULT_WAIT, Duration::from_secs);
    wait.clamp(Duration::from_secs(1), MAX_WAIT)
}

/// La réponse dit-elle que la limite de requêtes est atteinte ? Renvoie alors l'attente.
/// 429 (GitLab, GitHub) ; 403 de GitHub avec `x-ratelimit-remaining: 0` ou `retry-after`.
fn rate_limit_wait(status: u16, header: impl Fn(&str) -> Option<String>, now_unix: u64) -> Option<Duration> {
    let number = |name: &str| header(name).and_then(|v| v.trim().parse::<u64>().ok());
    let limited = status == 429 || (status == 403 && (number("x-ratelimit-remaining") == Some(0) || number("retry-after").is_some()));
    limited.then(|| announced_wait(&header, now_unix))
}

/// Réponse acceptée mais dernière requête permise (`x-ratelimit-remaining: 0` chez GitHub,
/// `ratelimit-remaining: 0` chez GitLab) : attente jusqu'à la remise à zéro, pour ne pas
/// envoyer la requête suivante qui serait refusée.
fn spent_wait(status: u16, header: impl Fn(&str) -> Option<String>, now_unix: u64) -> Option<Duration> {
    let number = |name: &str| header(name).and_then(|v| v.trim().parse::<u64>().ok());
    let spent = (200..400).contains(&status) && (number("x-ratelimit-remaining") == Some(0) || number("ratelimit-remaining") == Some(0));
    spent.then(|| announced_wait(&header, now_unix))
}

/// Message d'un 403 de GitHub qui annonce sa limite secondaire (ou l'ancienne « abuse
/// detection ») quand aucun en-tête ne le dit.
fn secondary_limit(body: &[u8]) -> bool {
    let text = String::from_utf8_lossy(body).to_lowercase();
    text.contains("secondary rate limit") || text.contains("abuse detection") || text.contains("api rate limit exceeded")
}

/// Envoie une requête à l'API `api` (`send`), sauf pendant une pause due à la limite de
/// requêtes : `rate_limited` sans rien envoyer. Une réponse qui annonce la limite pose la pause
/// et donne `rate_limited` ; une réponse qui dit avoir usé la dernière requête permise pose la
/// pause et est rendue. Les requêtes d'un même token partent une à une.
pub(crate) fn send_api(api: &str, token: Option<&str>, send: impl FnOnce() -> Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<ureq::http::Response<ureq::Body>, String> {
    send_api_in(api, "core", token, send)
}

/// Comme [`send_api`], en comptant la requête dans le budget `bucket` (`graphql` : API GraphQL
/// de GitHub, dont la limite est à part). La limite secondaire (sans `remaining: 0`) met en pause
/// tous les budgets du compte ; la file reste commune.
pub(crate) fn send_api_in(api: &str, bucket: &str, token: Option<&str>, send: impl FnOnce() -> Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<ureq::http::Response<ureq::Body>, String> {
    let key = limit_key(api, token);
    let (in_bucket, everywhere) = (format!("{key}|{bucket}"), format!("{key}|*"));
    let series = IN_SERIES.lock().unwrap_or_else(|e| e.into_inner()).entry(key.clone()).or_default().clone();
    let _one_at_a_time = series.lock().unwrap_or_else(|e| e.into_inner());
    // Vérifiée après l'attente du verrou : la requête d'avant a pu poser la pause.
    let now = std::time::Instant::now();
    {
        let mut cooldown = COOLDOWN.lock().unwrap_or_else(|e| e.into_inner());
        for k in [&in_bucket, &everywhere] {
            match cooldown.get(k) {
                Some(until) if *until > now => return Err("rate_limited".into()),
                Some(_) => {
                    cooldown.remove(k);
                }
                None => {}
            }
        }
    }
    let pause = |k: &String, wait: Duration| {
        COOLDOWN.lock().unwrap_or_else(|e| e.into_inner()).insert(k.clone(), std::time::Instant::now() + wait);
    };
    let response = send().map_err(|_| "provider_unreachable".to_string())?;
    let status = response.status().as_u16();
    let header = |name: &str| response.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let now_unix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    if let Some(wait) = rate_limit_wait(status, header, now_unix) {
        // Budget épuisé : ce budget-là ; sinon (`retry-after`, 429 seul) limite secondaire : tous.
        let spent = ["x-ratelimit-remaining", "ratelimit-remaining"].iter().any(|h| header(h).is_some_and(|v| v.trim() == "0"));
        pause(if spent { &in_bucket } else { &everywhere }, wait);
        return Err("rate_limited".into());
    }
    if let Some(wait) = spent_wait(status, header, now_unix) {
        pause(&in_bucket, wait);
    }
    if status != 403 {
        return Ok(response);
    }
    // 403 sans en-tête de limite : le message dit si c'est la limite secondaire de GitHub
    // (attendre au moins une minute) ou un vrai refus (rendu à l'appelant, corps compris).
    let (parts, body) = response.into_parts();
    // Début du corps seulement (un message d'erreur tient dans les premiers Ko) : gardé pour
    // l'appelant même si le corps est plus long.
    let mut bytes = Vec::new();
    let _ = std::io::Read::read_to_end(&mut std::io::Read::take(body.into_reader(), DENIED_BODY_MAX), &mut bytes);
    if secondary_limit(&bytes) {
        pause(&everywhere, DEFAULT_WAIT);
        return Err("rate_limited".into());
    }
    let mut rebuilt = ureq::Body::builder();
    if let Some(mime) = parts.headers.get("content-type").and_then(|v| v.to_str().ok()) {
        rebuilt = rebuilt.mime_type(mime.split(';').next().unwrap_or("").trim());
    }
    Ok(ureq::http::Response::from_parts(parts, rebuilt.data(bytes)))
}

fn get_limited(kind: Kind, api: &str, path: &str, token: &str, limit: u64) -> Result<serde_json::Value, String> {
    get_explained(kind, api, path, token, limit).map_err(|e| if e.starts_with("token_rejected:") { "token_invalid".into() } else { e })
}

/// Message d'un refus du provider (`{"message": …}`), sur une ligne et court ; à défaut, le code.
fn refusal_message(status: u16, body: &str) -> String {
    let message = serde_json::from_str::<serde_json::Value>(body).ok().and_then(|v| v["message"].as_str().map(str::to_string)).unwrap_or_default();
    let message: String = message.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
    if message.is_empty() { format!("HTTP {status}") } else { message }
}

/// Comme [`get_limited`], mais un 401 dit ce que le provider a répondu
/// (`token_rejected:<message>`), pour la vérification d'un compte.
fn get_explained(kind: Kind, api: &str, path: &str, token: &str, limit: u64) -> Result<serde_json::Value, String> {
    get_with_header(kind, api, path, token, limit, None).map(|(v, _)| v)
}

/// Comme [`get_explained`], avec la valeur de l'en-tête `header` de la réponse.
fn get_with_header(kind: Kind, api: &str, path: &str, token: &str, limit: u64, header: Option<&str>) -> Result<(serde_json::Value, Option<String>), String> {
    check_token(token)?;
    let request = headers(kind, agent().get(format!("{api}{path}")), token);
    let mut response = send_api(api, Some(token), || request.call())?;
    match response.status().as_u16() {
        200..=299 => {}
        401 => {
            let body = response.body_mut().with_config().limit(DENIED_BODY_MAX).read_to_string().unwrap_or_default();
            return Err(format!("token_rejected:{}", refusal_message(401, &body)));
        }
        403 => return Err("token_forbidden".into()),
        // Redirection ou page absente : ce n'est pas l'API de ce provider à cette adresse.
        300..=399 | 404 => return Err("provider_not_found".into()),
        _ => return Err("provider_error".into()),
    }
    let value = header.and_then(|h| response.headers().get(h)).and_then(|v| v.to_str().ok()).map(str::to_string);
    let body = response.body_mut().with_config().limit(limit).read_to_string().map_err(|_| "provider_unexpected".to_string())?;
    serde_json::from_str(&body).map(|v| (v, value)).map_err(|_| "provider_unexpected".into())
}

/// Utilisateur du token : (login, nom affiché). Un refus garde le message du provider
/// (`token_rejected:…`, cf. [`get_explained`]).
fn fetch_user(kind: Kind, api: &str, token: &str) -> Result<(String, Option<String>, Option<String>), String> {
    // GitHub dit les droits d'un token classique ou OAuth dans `X-OAuth-Scopes`.
    let (user, scopes) = get_with_header(kind, api, "/user", token, MAX_BODY, Some("x-oauth-scopes"))?;
    let text = |key: &str| user[key].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let login = text(match kind {
        Kind::GitHub => "login",
        Kind::GitLab => "username",
    })
    .ok_or("provider_unexpected")?;
    Ok((login, text("name"), scopes))
}

/// Droits nécessaires que le token n'a pas. GitHub : `repo` (dépôts privés, PR, CI) et
/// `read:org` (dépôts des organisations), d'après `X-OAuth-Scopes` ; GitLab : `api`, d'après
/// `/personal_access_tokens/self`. Les droits pour enregistrer des clés ne sont demandés qu'au
/// moment de le faire. Sans réponse lisible : rien (on ne sait pas).
fn missing_scopes(kind: Kind, api: &str, token: &str, github_header: Option<&str>) -> Option<Vec<String>> {
    let granted: Vec<String> = match kind {
        Kind::GitHub => match github_header {
            Some(h) => h.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
            None => return Some(Vec::new()),
        },
        // Une requête de plus : seulement à la connexion (`None` sinon : inchangés).
        Kind::GitLab if api.is_empty() => return None,
        Kind::GitLab => match get_explained(kind, api, "/personal_access_tokens/self", token, MAX_BODY) {
            Ok(v) => match v["scopes"].as_array() {
                Some(a) => a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect(),
                None => return Some(Vec::new()),
            },
            Err(_) => return Some(Vec::new()),
        },
    };
    let has = |any: &[&str]| any.iter().any(|s| granted.iter().any(|g| g == s));
    let needed: &[(&str, &[&str])] = match kind {
        Kind::GitHub => &[("repo", &["repo"]), ("read:org", &["read:org", "write:org", "admin:org"])],
        Kind::GitLab => &[("api", &["api"])],
    };
    Some(needed.iter().filter(|(_, any)| !has(any)).map(|(name, _)| name.to_string()).collect())
}

/// Vérifie le token auprès de l'instance, sans rien enregistrer. Un refus : `token_rejected:<message
/// du provider>`.
fn verify(kind: Kind, input: &str, token: &str) -> Result<Account, String> {
    verify_with(kind, input, token, true)
}

/// `gitlab_scopes` : lire aussi les droits d'un token GitLab (une requête de plus ; sinon
/// `missing_scopes` reste vide, à reprendre du compte connu).
fn verify_with(kind: Kind, input: &str, token: &str, gitlab_scopes: bool) -> Result<Account, String> {
    let instance = instance(kind, input)?;
    let (login, name, header) = fetch_user(kind, &instance.api, token.trim())?;
    let api = if gitlab_scopes { instance.api.as_str() } else { "" };
    let missing_scopes = missing_scopes(kind, api, token.trim(), header.as_deref()).unwrap_or_default();
    Ok(Account { id: account_id(kind, &instance.url, &login), kind: kind.as_str().into(), url: instance.url, login, name, missing_scopes })
}

/// Connecte un compte : le token est vérifié (il donne le compte), puis rangé dans le trousseau.
/// Un token refusé à la connexion reste `token_invalid` (on vient de le saisir).
pub fn connect(kind: &str, url: &str, token: &str) -> Result<Account, String> {
    let account = verify(Kind::parse(kind)?, url, token).map_err(|e| if e.starts_with("token_rejected:") { "token_invalid".into() } else { e })?;
    crate::secrets::set_token(&account.id, token.trim())?;
    Ok(account)
}

/// Le token enregistré ouvre-t-il encore ce compte ? Renvoie le compte, nom à jour. Chaque
/// échec dit sa cause, pour qu'un compte qui « tombe » se diagnostique : `token_missing` (plus
/// de token dans le trousseau), `token_unreadable` (token lu vide ou abîmé),
/// `token_rejected:<message du provider>` (401), `token_other_account:<login>` (le token ouvre
/// un autre compte).
pub fn check(account: &Account) -> Result<Account, String> {
    let token = crate::secrets::token(&account.id).ok_or("token_missing")?;
    if check_token(token.trim()).is_err() {
        return Err("token_unreadable".into());
    }
    let kind = Kind::parse(&account.kind)?;
    let mut fresh = verify_with(kind, &account.url, &token, false)?;
    if fresh.id != account.id {
        return Err(format!("token_other_account:{}", fresh.login));
    }
    // GitLab : droits lus à la connexion seulement.
    if kind == Kind::GitLab {
        fresh.missing_scopes = account.missing_scopes.clone();
    }
    Ok(fresh)
}

// ---------------------------------------------------------------------------
// Connexion OAuth à GitHub (device flow)
// ---------------------------------------------------------------------------

/// Application OAuth « GitGR » enregistrée chez GitHub (github.com seulement). L'identifiant
/// client est public ; il n'y a pas de secret (device flow), et les tokens n'expirent pas.
pub const GITHUB_CLIENT_ID: &str = "Ov23liiwlIwhFUANbgAw";
/// Droits demandés : les mêmes qu'au token personnel (cf. `GITHUB_SCOPES`, lib/providers.ts).
const GITHUB_SCOPES: &str = "repo read:user read:org admin:public_key admin:ssh_signing_key write:gpg_key";
pub const GITHUB_LOGIN: &str = "https://github.com";

/// Ce que l'utilisateur voit : le code à saisir sur la page de GitHub.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    pub user_code: String,
    pub verification_uri: String,
    /// Validité du code, en secondes.
    pub expires_in: u64,
    /// Délai minimal entre deux demandes du token, en secondes.
    pub interval: u64,
}

/// Une connexion en cours : le code de l'appareil reste côté Rust.
#[derive(Clone, Debug, PartialEq)]
pub struct DeviceFlow {
    pub device_code: String,
    pub code: DeviceCode,
}

#[derive(Debug, PartialEq)]
pub enum DevicePoll {
    /// L'utilisateur n'a pas encore validé.
    Pending,
    /// Trop de demandes : attendre plus longtemps (nouvel intervalle, en secondes).
    SlowDown(u64),
    Token(String),
}

/// Encodage `application/x-www-form-urlencoded` d'une valeur.
fn form_value(v: &str) -> String {
    v.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b' ' => "+".to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// `POST` d'un formulaire à la page de connexion de GitHub ; réponse JSON (GitHub répond 200
/// même pour « en attente » : le champ `error` le dit).
fn post_form(url: &str, form: &[(&str, &str)]) -> Result<serde_json::Value, String> {
    let body = form.iter().map(|(k, v)| format!("{k}={}", form_value(v))).collect::<Vec<_>>().join("&");
    let mut response = agent()
        .post(url)
        .header("Accept", "application/json")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .send(body)
        .map_err(|_| "provider_unreachable".to_string())?;
    if !response.status().is_success() {
        return Err("provider_error".into());
    }
    let text = response.body_mut().with_config().limit(MAX_BODY).read_to_string().map_err(|_| "provider_unexpected".to_string())?;
    serde_json::from_str(&text).map_err(|_| "provider_unexpected".into())
}

/// Demande un code à saisir sur GitHub. `login` : `https://github.com` (un faux serveur en test).
pub fn device_start_with(login: &str) -> Result<DeviceFlow, String> {
    let v = post_form(&format!("{login}/login/device/code"), &[("client_id", GITHUB_CLIENT_ID), ("scope", GITHUB_SCOPES)])?;
    let text = |k: &str| v[k].as_str().map(str::to_string).ok_or_else(|| "provider_unexpected".to_string());
    if v["error"].as_str() == Some("device_flow_disabled") {
        return Err("provider_error".into());
    }
    Ok(DeviceFlow {
        device_code: text("device_code")?,
        code: DeviceCode {
            user_code: text("user_code")?,
            verification_uri: text("verification_uri")?,
            expires_in: v["expires_in"].as_u64().unwrap_or(900),
            interval: v["interval"].as_u64().unwrap_or(5).max(1),
        },
    })
}

/// Le token est-il prêt ? `device_expired` : code expiré ; `device_denied` : refusé sur GitHub.
pub fn device_poll_with(login: &str, device_code: &str) -> Result<DevicePoll, String> {
    let v = post_form(
        &format!("{login}/login/oauth/access_token"),
        &[("client_id", GITHUB_CLIENT_ID), ("device_code", device_code), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code")],
    )?;
    if let Some(token) = v["access_token"].as_str().filter(|t| !t.is_empty()) {
        return Ok(DevicePoll::Token(token.to_string()));
    }
    match v["error"].as_str() {
        Some("authorization_pending") => Ok(DevicePoll::Pending),
        Some("slow_down") => Ok(DevicePoll::SlowDown(v["interval"].as_u64().unwrap_or(10))),
        Some("expired_token") => Err("device_expired".into()),
        Some("access_denied") => Err("device_denied".into()),
        _ => Err("provider_error".into()),
    }
}

// ---------------------------------------------------------------------------
// Dépôts d'un compte (à cloner)
// ---------------------------------------------------------------------------

/// Un dépôt du compte, tel que la fenêtre de clone le liste.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRepo {
    /// `propriétaire/nom` (GitLab : avec les sous-groupes).
    pub full_name: String,
    pub name: String,
    pub description: Option<String>,
    pub private: bool,
    pub fork: bool,
    pub archived: bool,
    pub http_url: String,
    pub ssh_url: Option<String>,
    /// Dernière activité (ISO 8601).
    pub updated_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RepoList {
    pub repos: Vec<ProviderRepo>,
    /// Plus de dépôts que ceux lus (limite de pages atteinte).
    pub truncated: bool,
    /// Organisations GitHub dont les dépôts sont cachés au token : application OAuth non
    /// approuvée par l'organisation (`oauth`), ou SSO (SAML) non autorisé pour le token (`saml`).
    pub restricted: Vec<RestrictedOrg>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestrictedOrg {
    pub org: String,
    pub reason: String,
}

/// Dépôts par page (maximum des deux API), et pages lues au plus.
const PER_PAGE: usize = 100;
const MAX_PAGES: usize = 10;
/// Une page de 100 dépôts GitLab complets dépasse le Mo.
const MAX_LIST_BODY: u64 = 16 * 1024 * 1024;

/// Adresse SSH d'un dépôt (`ssh://…`, `git@hôte:chemin`) : ni chemin local ou réseau, ni
/// `transport::…`, que git ouvrirait ou lancerait.
fn is_ssh_url(url: &str) -> bool {
    let plain = |host: &str| host.len() > 1 && !host.starts_with('-') && host.chars().all(|c| c.is_ascii_alphanumeric() || "@.-_[]:".contains(c));
    match url.strip_prefix("ssh://") {
        Some(rest) => plain(rest.split('/').next().unwrap_or("")),
        None => url.split_once(':').is_some_and(|(host, path)| plain(host) && !path.starts_with(':') && !path.starts_with("//")),
    }
}

/// Dépôt décrit par l'instance ; `None` s'il manque l'essentiel, ou si son adresse n'est pas en
/// HTTP(S) : elle devient un remote sans que l'utilisateur la voie.
fn parse_repo(kind: Kind, v: &serde_json::Value) -> Option<ProviderRepo> {
    let text = |key: &str| v[key].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let http = |key: &str| text(key).filter(|u| crate::remotes::http_origin(u).is_some());
    let repo = match kind {
        Kind::GitHub => ProviderRepo {
            full_name: text("full_name")?,
            name: text("name")?,
            description: text("description"),
            private: v["private"].as_bool().unwrap_or(false),
            fork: v["fork"].as_bool().unwrap_or(false),
            archived: v["archived"].as_bool().unwrap_or(false),
            http_url: http("clone_url")?,
            ssh_url: text("ssh_url").filter(|u| is_ssh_url(u)),
            updated_at: text("pushed_at").or_else(|| text("updated_at")),
        },
        Kind::GitLab => ProviderRepo {
            full_name: text("path_with_namespace")?,
            name: text("name")?,
            description: text("description"),
            private: text("visibility").is_some_and(|vis| vis != "public"),
            fork: v["forked_from_project"].is_object(),
            archived: v["archived"].as_bool().unwrap_or(false),
            http_url: http("http_url_to_repo")?,
            ssh_url: text("ssh_url_to_repo").filter(|u| is_ssh_url(u)),
            updated_at: text("last_activity_at"),
        },
    };
    Some(repo)
}

/// Dépôts accessibles au compte (les siens, ceux de ses organisations / groupes, ceux où il
/// collabore), les plus récemment actifs d'abord ; `MAX_PAGES` pages au plus.
fn list_repos_with(kind: Kind, api: &str, token: &str) -> Result<RepoList, String> {
    let mut list = RepoList::default();
    for page in 1..=MAX_PAGES {
        let path = match kind {
            Kind::GitHub => format!("/user/repos?per_page={PER_PAGE}&page={page}&sort=pushed&affiliation=owner,collaborator,organization_member"),
            Kind::GitLab => format!("/projects?membership=true&per_page={PER_PAGE}&page={page}&order_by=last_activity_at&sort=desc"),
        };
        let body = get_limited(kind, api, &path, token, MAX_LIST_BODY)?;
        let items = body.as_array().ok_or("provider_unexpected")?;
        list.repos.extend(items.iter().filter_map(|v| parse_repo(kind, v)));
        if items.len() < PER_PAGE {
            if kind == Kind::GitHub {
                list.restricted = restricted_orgs(api, token, &list.repos);
            }
            return Ok(list);
        }
    }
    list.truncated = true;
    Ok(list)
}

/// Organisations du compte dont aucun dépôt n'est venu, et que GitHub refuse au token
/// (application OAuth non approuvée, SSO non autorisé). Sans réponse claire : rien.
fn restricted_orgs(api: &str, token: &str, repos: &[ProviderRepo]) -> Vec<RestrictedOrg> {
    let Ok(orgs) = get_limited(Kind::GitHub, api, "/user/orgs?per_page=100", token, MAX_LIST_BODY) else { return Vec::new() };
    let mut out = Vec::new();
    for org in orgs.as_array().into_iter().flatten().filter_map(|o| o["login"].as_str()).take(30) {
        let prefix = format!("{}/", org.to_lowercase());
        if repos.iter().any(|r| r.full_name.to_lowercase().starts_with(&prefix)) {
            continue;
        }
        let Ok(r) = crate::pulls::request(Kind::GitHub, api, &format!("/orgs/{}/repos?per_page=1", crate::pulls::enc(org)), token, crate::pulls::Method::Get) else { continue };
        if r.status != 403 {
            continue;
        }
        let text = r.json.to_string().to_lowercase();
        let reason = if text.contains("oauth app access restrictions") {
            "oauth"
        } else if text.contains("saml") {
            "saml"
        } else {
            continue;
        };
        out.push(RestrictedOrg { org: org.to_string(), reason: reason.into() });
    }
    out
}

/// Dépôts du compte, avec son token du trousseau.
pub fn list_repos(account: &Account) -> Result<RepoList, String> {
    let token = crate::secrets::token(&account.id).ok_or("token_missing")?;
    let kind = Kind::parse(&account.kind)?;
    let instance = instance(kind, &account.url)?;
    list_repos_with(kind, &instance.api, &token)
}

// ---------------------------------------------------------------------------
// Publier un dépôt local : créer le dépôt distant
// ---------------------------------------------------------------------------

/// Où créer le dépôt : le compte lui-même, une de ses organisations (GitHub) ou un de ses
/// groupes (GitLab).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Namespace {
    /// GitHub : login de l'organisation (vide pour le compte) ; GitLab : identifiant numérique.
    pub id: String,
    /// Chemin affiché, et préfixe du dépôt (`moi`, `mon-org`, `groupe/sous-groupe`).
    pub path: String,
    /// "user" | "org" | "group"
    pub kind: String,
}

/// Nom de dépôt accepté par les deux providers (GitLab : aussi le chemin du projet) : lettres
/// ASCII, chiffres, `.`, `_`, `-` ; ni `.` ni `-` en tête, ni `.git` / `.atom` à la fin. Même
/// règle que `validRepoName` (lib/publish.ts).
pub fn valid_repo_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !name.starts_with(['.', '-'])
        && !name.ends_with(".git")
        && !name.ends_with(".atom")
}

fn list_namespaces_with(kind: Kind, api: &str, token: &str) -> Result<Vec<Namespace>, String> {
    let text = |v: &serde_json::Value, key: &str| v[key].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let mut out = Vec::new();
    match kind {
        Kind::GitHub => {
            let (login, _, _) = fetch_user(kind, api, token)?;
            out.push(Namespace { id: String::new(), path: login, kind: "user".into() });
            let orgs = get(kind, api, &format!("/user/orgs?per_page={PER_PAGE}"), token)?;
            for o in orgs.as_array().ok_or("provider_unexpected")? {
                if let Some(login) = text(o, "login") {
                    out.push(Namespace { id: login.clone(), path: login, kind: "org".into() });
                }
            }
        }
        Kind::GitLab => {
            let all = get_limited(kind, api, &format!("/namespaces?per_page={PER_PAGE}"), token, MAX_LIST_BODY)?;
            for n in all.as_array().ok_or("provider_unexpected")? {
                let (Some(id), Some(path)) = (n["id"].as_u64(), text(n, "full_path")) else { continue };
                let kind = if text(n, "kind").as_deref() == Some("user") { "user" } else { "group" };
                out.push(Namespace { id: id.to_string(), path, kind: kind.into() });
            }
            // Le compte d'abord, puis les groupes par chemin.
            out.sort_by_key(|n| (n.kind != "user", n.path.to_lowercase()));
        }
    }
    Ok(out)
}

/// Où le compte peut créer un dépôt : lui-même d'abord, puis ses organisations / groupes.
pub fn list_namespaces(account: &Account) -> Result<Vec<Namespace>, String> {
    let token = crate::secrets::token(&account.id).ok_or("token_missing")?;
    let kind = Kind::parse(&account.kind)?;
    list_namespaces_with(kind, &instance(kind, &account.url)?.api, &token)
}

/// Le dépôt à créer.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NewRepo {
    /// `Namespace::id` ; vide : le compte lui-même.
    pub namespace: String,
    pub name: String,
    pub description: String,
    pub private: bool,
}

fn create_repo_with(kind: Kind, api: &str, token: &str, repo: &NewRepo) -> Result<ProviderRepo, String> {
    use serde_json::json;
    check_token(token)?;
    if !valid_repo_name(&repo.name) {
        return Err("invalid_repo_name".into());
    }
    let description = repo.description.trim();
    let ns = repo.namespace.trim();
    let (path, body) = match kind {
        Kind::GitHub => {
            // Login d'organisation : lettres, chiffres et `-` (il va dans l'adresse).
            if !ns.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                return Err("invalid_namespace".into());
            }
            let path = if ns.is_empty() { "/user/repos".to_string() } else { format!("/orgs/{ns}/repos") };
            (path, json!({ "name": repo.name, "description": description, "private": repo.private, "auto_init": false }))
        }
        Kind::GitLab => {
            let visibility = if repo.private { "private" } else { "public" };
            let mut body = json!({ "name": repo.name, "path": repo.name, "description": description, "visibility": visibility });
            if !ns.is_empty() {
                body["namespace_id"] = json!(ns.parse::<u64>().map_err(|_| "invalid_namespace")?);
            }
            ("/projects".to_string(), body)
        }
    };
    let request = headers(kind, agent().post(format!("{api}{path}")), token).header("Content-Type", "application/json");
    let mut response = send_api(api, Some(token), || request.send(body.to_string()))?;
    let status = response.status().as_u16();
    let text = response.body_mut().with_config().limit(MAX_BODY).read_to_string().unwrap_or_default();
    let lower = text.to_lowercase();
    match status {
        200..=299 => {}
        401 => return Err("token_invalid".into()),
        // Pas le droit de créer ici (organisation, groupe), ou token sans le droit `repo` / `api`.
        403 | 404 => return Err("repo_create_forbidden".into()),
        400 | 409 | 422 if ["already exists", "already been taken"].iter().any(|w| lower.contains(w)) => return Err("repo_exists".into()),
        300..=399 => return Err("provider_not_found".into()),
        _ => return Err("provider_error".into()),
    }
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|_| "provider_unexpected")?;
    parse_repo(kind, &v).ok_or_else(|| "provider_unexpected".into())
}

/// Crée le dépôt distant (vide) sur le compte ; renvoie ses adresses.
pub fn create_repo(account: &Account, repo: &NewRepo) -> Result<ProviderRepo, String> {
    let token = crate::secrets::token(&account.id).ok_or("token_missing")?;
    let kind = Kind::parse(&account.kind)?;
    create_repo_with(kind, &instance(kind, &account.url)?.api, &token, repo)
}

// ---------------------------------------------------------------------------
// Clés du profil sur le compte (SSH d'authentification, SSH de signature, GPG)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyKind {
    /// Clé SSH d'authentification (clone, push).
    Auth,
    /// Clé SSH de signature des commits.
    Signing,
    /// Clé GPG de signature des commits.
    Gpg,
}

impl KeyKind {
    pub fn parse(kind: &str) -> Result<Self, String> {
        match kind {
            "auth" => Ok(Self::Auth),
            "signing" => Ok(Self::Signing),
            "gpg" => Ok(Self::Gpg),
            _ => Err("unknown_key_kind".into()),
        }
    }
}

/// Une clé du profil, prête à être comparée à celles du compte ou envoyée.
#[derive(Clone, Debug, PartialEq)]
pub struct LocalKey {
    pub kind: KeyKind,
    /// SSH : `type base64 commentaire` ; GPG : bloc armuré.
    pub public: String,
    /// SSH : `type base64` ; GPG : empreinte en majuscules.
    pub id: String,
    /// Affiché : empreinte SSH (`SHA256:…`) ou identifiant long GPG.
    pub label: String,
}

impl LocalKey {
    pub fn ssh(kind: KeyKind, public: &str, fingerprint: &str) -> Self {
        Self { kind, public: public.trim().to_string(), id: ssh_id(public), label: fingerprint.to_string() }
    }

    pub fn gpg(armored: &str, fingerprint: &str) -> Self {
        let fpr = fingerprint.to_ascii_uppercase();
        let long = fpr[fpr.len().saturating_sub(16)..].to_string();
        Self { kind: KeyKind::Gpg, public: armored.to_string(), id: fpr, label: long }
    }
}

/// Une clé SSH se compare sur son type et son contenu, sans le commentaire.
fn ssh_id(public: &str) -> String {
    public.split_whitespace().take(2).collect::<Vec<_>>().join(" ")
}

/// Clé du profil et sa présence sur le compte.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeyEntry {
    pub kind: KeyKind,
    pub label: String,
    pub present: bool,
    /// La clé du profil n'a pas pu être lue (`key_not_found`, `gpg_key_not_found`…).
    pub error: Option<String>,
}

/// Les droits du token ne couvrent pas les clés : GitHub répond 404 (ou 403 pour un token
/// *fine-grained*), GitLab 403.
fn scope_error(e: String) -> String {
    match e.as_str() {
        "token_forbidden" | "provider_not_found" => "token_scope_missing".into(),
        _ => e,
    }
}

/// Clés SSH du compte : (identifiant `type base64`, sert à l'authentification, sert à la
/// signature). GitHub range les clés de signature à part ; GitLab donne l'usage de chacune.
fn remote_ssh_keys(kind: Kind, api: &str, token: &str, signing: bool) -> Result<Vec<(String, bool, bool)>, String> {
    let list = |path: &str| -> Result<Vec<serde_json::Value>, String> {
        let body = get(kind, api, path, token).map_err(scope_error)?;
        Ok(body.as_array().cloned().unwrap_or_default())
    };
    let key = |v: &serde_json::Value| v["key"].as_str().map(ssh_id);
    Ok(match kind {
        Kind::GitHub => {
            let mut keys: Vec<(String, bool, bool)> = list("/user/keys?per_page=100")?.iter().filter_map(key).map(|k| (k, true, false)).collect();
            if signing {
                keys.extend(list("/user/ssh_signing_keys?per_page=100")?.iter().filter_map(key).map(|k| (k, false, true)));
            }
            keys
        }
        Kind::GitLab => list("/user/keys?per_page=100")?
            .iter()
            .filter_map(|v| {
                // Sans `usage_type` (GitLab avant 15.7) : authentification et signature.
                let usage = v["usage_type"].as_str().unwrap_or("auth_and_signing");
                Some((key(v)?, usage != "signing", usage != "auth"))
            })
            .collect(),
    })
}

/// Empreintes des clés GPG du compte (GitHub donne les identifiants longs ; GitLab, le bloc
/// armuré, lu par gpg).
fn remote_gpg_keys(kind: Kind, api: &str, token: &str) -> Result<Vec<String>, String> {
    let body = get(kind, api, "/user/gpg_keys?per_page=100", token).map_err(scope_error)?;
    let items = body.as_array().cloned().unwrap_or_default();
    Ok(match kind {
        Kind::GitHub => items
            .iter()
            .flat_map(|v| {
                let subkeys = v["subkeys"].as_array().cloned().unwrap_or_default();
                std::iter::once(v["key_id"].clone()).chain(subkeys.into_iter().map(|s| s["key_id"].clone())).collect::<Vec<_>>()
            })
            .filter_map(|id| id.as_str().map(str::to_ascii_uppercase))
            .collect(),
        Kind::GitLab => items.iter().filter_map(|v| v["key"].as_str()).flat_map(crate::signing::fingerprints_in).collect(),
    })
}

/// Présence de chaque clé du profil sur le compte (`token` et `api` : ceux du compte).
fn key_entries_with(kind: Kind, api: &str, token: &str, keys: &[LocalKey]) -> Result<Vec<KeyEntry>, String> {
    let wants = |k: KeyKind| keys.iter().any(|l| l.kind == k);
    let ssh = if wants(KeyKind::Auth) || wants(KeyKind::Signing) { remote_ssh_keys(kind, api, token, wants(KeyKind::Signing))? } else { Vec::new() };
    let gpg = if wants(KeyKind::Gpg) { remote_gpg_keys(kind, api, token)? } else { Vec::new() };
    Ok(keys
        .iter()
        .map(|l| {
            let present = match l.kind {
                KeyKind::Auth => ssh.iter().any(|(id, auth, _)| *auth && *id == l.id),
                KeyKind::Signing => ssh.iter().any(|(id, _, signing)| *signing && *id == l.id),
                // GitHub ne donne que l'identifiant long : comparé à la fin de l'empreinte.
                KeyKind::Gpg => gpg.iter().any(|g| l.id.ends_with(g.as_str()) && g.len() >= 16),
            };
            KeyEntry { kind: l.kind, label: l.label.clone(), present, error: None }
        })
        .collect())
}

pub fn key_entries(account: &Account, keys: &[LocalKey]) -> Result<Vec<KeyEntry>, String> {
    let token = crate::secrets::token(&account.id).ok_or("token_missing")?;
    let kind = Kind::parse(&account.kind)?;
    key_entries_with(kind, &instance(kind, &account.url)?.api, &token, keys)
}

/// `POST <api><path>` d'un corps JSON. Une clé déjà enregistrée (sur ce compte ou, chez GitHub,
/// sur un autre) donne `key_in_use`.
fn post(kind: Kind, api: &str, path: &str, token: &str, body: &serde_json::Value) -> Result<(), String> {
    check_token(token)?;
    let request = headers(kind, agent().post(format!("{api}{path}")), token).header("Content-Type", "application/json");
    let mut response = send_api(api, Some(token), || request.send(body.to_string()))?;
    let status = response.status().as_u16();
    let text = response.body_mut().with_config().limit(MAX_BODY).read_to_string().unwrap_or_default().to_lowercase();
    match status {
        200..=299 => Ok(()),
        401 => Err("token_invalid".into()),
        403 | 404 => Err("token_scope_missing".into()),
        400 | 409 | 422 if ["already", "taken", "in use"].iter().any(|w| text.contains(w)) => Err("key_in_use".into()),
        300..=399 => Err("provider_not_found".into()),
        _ => Err("provider_error".into()),
    }
}

/// Ajoute la clé au compte. `all` : toutes les clés du profil — chez GitLab, une même clé SSH
/// d'authentification et de signature est envoyée une fois, pour les deux usages.
fn add_key_with(kind: Kind, api: &str, token: &str, key: &LocalKey, all: &[LocalKey], title: &str) -> Result<(), String> {
    use serde_json::json;
    let twin = |other: KeyKind| all.iter().any(|l| l.kind == other && l.id == key.id);
    match (kind, key.kind) {
        (Kind::GitHub, KeyKind::Auth) => post(kind, api, "/user/keys", token, &json!({ "title": title, "key": key.public })),
        (Kind::GitHub, KeyKind::Signing) => post(kind, api, "/user/ssh_signing_keys", token, &json!({ "title": title, "key": key.public })),
        (Kind::GitHub, KeyKind::Gpg) => post(kind, api, "/user/gpg_keys", token, &json!({ "name": title, "armored_public_key": key.public })),
        (Kind::GitLab, KeyKind::Auth | KeyKind::Signing) => {
            let usage = match key.kind {
                KeyKind::Auth if twin(KeyKind::Signing) => "auth_and_signing",
                KeyKind::Signing if twin(KeyKind::Auth) => "auth_and_signing",
                KeyKind::Auth => "auth",
                _ => "signing",
            };
            post(kind, api, "/user/keys", token, &json!({ "title": title, "key": key.public, "usage_type": usage }))
        }
        (Kind::GitLab, KeyKind::Gpg) => post(kind, api, "/user/gpg_keys", token, &json!({ "key": key.public })),
    }
}

pub fn add_key(account: &Account, key: &LocalKey, all: &[LocalKey], title: &str) -> Result<(), String> {
    let token = crate::secrets::token(&account.id).ok_or("token_missing")?;
    let kind = Kind::parse(&account.kind)?;
    add_key_with(kind, &instance(kind, &account.url)?.api, &token, key, all, title)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc::{Receiver, channel};

    /// Faux provider : répond aux requêtes, dans l'ordre, par ces (code, corps) ; renvoie son
    /// adresse (`http://127.0.0.1:port`) et les requêtes reçues (ligne de requête et en-têtes).
    pub(crate) fn serve(responses: Vec<(u16, &'static str)>) -> (String, Receiver<String>) {
        serve_raw(
            responses
                .into_iter()
                .map(|(status, body)| format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()))
                .collect(),
        )
    }

    /// Comme [`serve`], avec des réponses HTTP écrites telles quelles (en-têtes compris).
    pub(crate) fn serve_raw(responses: Vec<String>) -> (String, Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for response in responses {
                let Ok((mut stream, _)) = listener.accept() else { return };
                let mut request = Vec::new();
                let mut buf = [0u8; 1024];
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut buf) {
                        Ok(n) if n > 0 => request.extend_from_slice(&buf[..n]),
                        _ => break,
                    }
                }
                // Corps d'un POST lu en entier : laissé dans le tampon, sa fermeture ferait
                // couper la connexion avant que le client n'ait lu la réponse.
                let head_len = request.windows(4).position(|w| w == b"\r\n\r\n").map_or(request.len(), |i| i + 4);
                let length = String::from_utf8_lossy(&request[..head_len])
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok()))
                    .unwrap_or(0);
                while request.len() < head_len + length {
                    match stream.read(&mut buf) {
                        Ok(n) if n > 0 => request.extend_from_slice(&buf[..n]),
                        _ => break,
                    }
                }
                let _ = tx.send(String::from_utf8_lossy(&request).to_string());
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (url, rx)
    }

    /// Cas partagés avec l'interface (lib/providers.test.ts) : mêmes résultats des deux côtés.
    #[test]
    fn a_repository_address_is_never_a_local_or_network_path() {
        let repo = |http: &str, ssh: &str| parse_repo(Kind::GitLab, &serde_json::json!({ "path_with_namespace": "g/p", "name": "p", "http_url_to_repo": http, "ssh_url_to_repo": ssh }));
        for bad in [r"\\evil\s\p.git", "//evil/s/p.git", "file:///c/x", "ext::sh -c x", "C:/x"] {
            assert!(repo(bad, "git@h.fr:g/p.git").is_none(), "{bad}");
            assert_eq!(repo("https://h.fr/g/p.git", bad).unwrap().ssh_url, None, "{bad}");
        }
        for ssh in ["git@h.fr:g/p.git", "ssh://git@h.fr:2222/g/p.git", "gitlab:g/p.git"] {
            assert_eq!(repo("http://h.fr/g/p.git", ssh).unwrap().ssh_url.as_deref(), Some(ssh));
        }
    }

    #[test]
    fn instances_are_read_like_the_interface() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../src/lib/providerUrls.cases.json")).unwrap();
        for case in cases["cases"].as_array().unwrap() {
            let kind = Kind::parse(case["kind"].as_str().unwrap()).unwrap();
            let input = case["input"].as_str().unwrap();
            let got = instance(kind, input);
            match case["url"].as_str() {
                None => assert_eq!(got, Err("invalid_instance_url".to_string()), "« {input} »"),
                Some(url) => assert_eq!(got, Ok(Instance { url: url.into(), api: case["api"].as_str().unwrap().into() }), "« {input} »"),
            }
        }
    }

    #[test]
    fn unknown_provider_is_refused() {
        assert_eq!(Kind::parse("bitbucket"), Err("unknown_provider".to_string()));
        assert_eq!(connect("bitbucket", "", "x"), Err("unknown_provider".to_string()));
    }

    #[test]
    fn github_token_gives_the_account() {
        let (url, requests) = serve(vec![(200, r#"{"login":"Octo-Demo","name":"Octo Démo","id":1}"#)]);
        let account = verify(Kind::GitHub, &url, " ghp_abc123 ").unwrap();
        assert_eq!(account, Account { id: format!("github|{url}|octo-demo"), kind: "github".into(), url: url.clone(), login: "Octo-Demo".into(), name: Some("Octo Démo".into()), ..Default::default() });
        let request = requests.recv().unwrap().to_lowercase();
        // GitHub Enterprise : API sous /api/v3 ; token en en-tête, jamais dans l'URL.
        assert!(request.starts_with("get /api/v3/user http/1.1"), "{request}");
        assert!(request.contains("authorization: bearer ghp_abc123\r\n"), "{request}");
        assert!(request.contains("user-agent: gitgr/"), "{request}");
        assert!(request.contains("x-github-api-version: 2022-11-28"), "{request}");
    }

    #[test]
    fn missing_token_scopes_are_reported() {
        let ok = |scopes: &str| {
            format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-OAuth-Scopes: {scopes}\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{{\"login\":\"o\"}}")
        };
        let (url, _) = serve_raw(vec![ok("repo, admin:org"), ok("read:user"), "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{\"login\":\"o\"}".into()]);
        assert!(verify(Kind::GitHub, &url, "ghp_a").unwrap().missing_scopes.is_empty());
        assert_eq!(verify(Kind::GitHub, &url, "ghp_b").unwrap().missing_scopes, ["repo", "read:org"]);
        // Token « fine-grained » : pas d'en-tête, on ne sait pas.
        assert!(verify(Kind::GitHub, &url, "github_pat_c").unwrap().missing_scopes.is_empty());
        // GitLab : les droits du token lui-même.
        let (url, requests) = serve(vec![(200, r#"{"username":"camille"}"#), (200, r#"{"scopes":["read_api","read_user"]}"#)]);
        assert_eq!(verify(Kind::GitLab, &url, "glpat").unwrap().missing_scopes, ["api"]);
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().to_lowercase().starts_with("get /api/v4/personal_access_tokens/self "));
    }

    #[test]
    fn gitlab_token_gives_the_account() {
        let (url, requests) = serve(vec![(200, r#"{"id":7,"username":"camille","name":""}"#)]);
        let account = verify(Kind::GitLab, &format!("{url}/"), "glpat-xyz").unwrap();
        assert_eq!(account, Account { id: format!("gitlab|{url}|camille"), kind: "gitlab".into(), url: url.clone(), login: "camille".into(), name: None, ..Default::default() });
        let request = requests.recv().unwrap().to_lowercase();
        assert!(request.starts_with("get /api/v4/user http/1.1"), "{request}");
        assert!(request.contains("authorization: bearer glpat-xyz\r\n"), "{request}");
    }

    #[test]
    fn refusals_are_classified() {
        let answer = |status: u16, body: &'static str| {
            let (url, _requests) = serve(vec![(status, body)]);
            verify(Kind::GitLab, &url, "glpat-xyz").unwrap_err()
        };
        assert_eq!(answer(401, r#"{"message":"401 Unauthorized"}"#), "token_rejected:401 Unauthorized");
        assert_eq!(answer(403, r#"{"message":"403 Forbidden"}"#), "token_forbidden");
        assert_eq!(answer(404, "<html>introuvable</html>"), "provider_not_found");
        // Redirection (page de connexion d'un autre site) : jamais suivie.
        assert_eq!(answer(302, ""), "provider_not_found");
        assert_eq!(answer(500, "oups"), "provider_error");
        // Une page web répond 200 à cette adresse : ce n'est pas l'API.
        assert_eq!(answer(200, "<html>bonjour</html>"), "provider_unexpected");
        assert_eq!(answer(200, r#"{"login":"compte-github"}"#), "provider_unexpected");
    }

    #[test]
    fn rate_limit_is_read_from_the_answer() {
        let at = |status: u16, headers: &'static [(&'static str, &'static str)]| {
            rate_limit_wait(status, |name| headers.iter().find(|(n, _)| *n == name).map(|(_, v)| v.to_string()), 1_000)
        };
        let secs = Duration::from_secs;
        // 403 de droits (sans en-tête de limite) : pas une limite.
        assert_eq!(at(403, &[]), None);
        assert_eq!(at(403, &[("x-ratelimit-remaining", "12")]), None);
        assert_eq!(at(200, &[("x-ratelimit-remaining", "0")]), None);
        // GitHub, limite principale : jusqu'à `x-ratelimit-reset`.
        assert_eq!(at(403, &[("x-ratelimit-remaining", "0"), ("x-ratelimit-reset", "1090")]), Some(secs(90)));
        // GitHub, limite secondaire : `retry-after` l'emporte.
        assert_eq!(at(403, &[("retry-after", "30"), ("x-ratelimit-reset", "1090")]), Some(secs(30)));
        // GitLab : 429 et `ratelimit-reset`.
        assert_eq!(at(429, &[("ratelimit-reset", "1005")]), Some(secs(5)));
        // Sans durée : une minute ; durée bornée.
        assert_eq!(at(429, &[]), Some(DEFAULT_WAIT));
        assert_eq!(at(429, &[("retry-after", "999999")]), Some(MAX_WAIT));
        assert_eq!(at(429, &[("x-ratelimit-reset", "10")]), Some(secs(1)));
    }

    #[test]
    fn nothing_is_sent_while_rate_limited() {
        let (url, requests) = serve(vec![(429, "{}"), (200, r#"{"username":"camille"}"#)]);
        assert_eq!(verify(Kind::GitLab, &url, "glpat-xyz").unwrap_err(), "rate_limited");
        requests.recv().unwrap();
        // Pendant la pause : rien n'est envoyé.
        assert_eq!(verify(Kind::GitLab, &url, "glpat-xyz").unwrap_err(), "rate_limited");
        assert!(requests.recv_timeout(Duration::from_millis(300)).is_err());
        // La pause est propre au token : un autre token passe.
        assert_eq!(verify(Kind::GitLab, &url, "glpat-autre").unwrap().login, "camille");
    }

    #[test]
    fn last_allowed_request_pauses_the_next_ones() {
        let secs = Duration::from_secs;
        let at = |status: u16, headers: &[(&str, &str)]| spent_wait(status, |name| headers.iter().find(|(n, _)| *n == name).map(|(_, v)| v.to_string()), 1_000);
        assert_eq!(at(200, &[("x-ratelimit-remaining", "0"), ("x-ratelimit-reset", "1090")]), Some(secs(90)));
        assert_eq!(at(304, &[("x-ratelimit-remaining", "0"), ("x-ratelimit-reset", "1090")]), Some(secs(90)));
        assert_eq!(at(200, &[("ratelimit-remaining", "0"), ("ratelimit-reset", "1005")]), Some(secs(5)));
        assert_eq!(at(200, &[("x-ratelimit-remaining", "1")]), None);
        assert_eq!(at(404, &[("x-ratelimit-remaining", "0")]), None);

        // La réponse est rendue, la suivante n'est pas envoyée.
        let reset = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() + 600;
        let body = r#"{"username":"camille"}"#;
        let (url, requests) = serve_raw(vec![
            format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nRateLimit-Remaining: 0\r\nRateLimit-Reset: {reset}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()),
            format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()),
        ]);
        assert_eq!(verify(Kind::GitLab, &url, "glpat-xyz").unwrap().login, "camille");
        requests.recv().unwrap();
        assert_eq!(verify(Kind::GitLab, &url, "glpat-xyz").unwrap_err(), "rate_limited");
        assert!(requests.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    fn github_secondary_limit_without_headers_pauses() {
        assert!(secondary_limit(br#"{"message":"You have exceeded a secondary rate limit. Please wait a few minutes before you try again."}"#));
        assert!(secondary_limit(br#"{"message":"You have triggered an abuse detection mechanism."}"#));
        assert!(!secondary_limit(br#"{"message":"Resource not accessible by personal access token"}"#));

        let (url, requests) = serve(vec![(403, r#"{"message":"You have exceeded a secondary rate limit."}"#), (200, r#"{"login":"camille"}"#)]);
        assert_eq!(verify(Kind::GitHub, &url, "ghp_xyz").unwrap_err(), "rate_limited");
        requests.recv().unwrap();
        assert_eq!(verify(Kind::GitHub, &url, "ghp_xyz").unwrap_err(), "rate_limited");
        assert!(requests.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    fn graphql_budget_is_paused_apart_from_rest() {
        let reset = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() + 600;
        let fake = |status: u16, headers: Vec<(&'static str, String)>| {
            move || {
                let mut r = ureq::http::Response::builder().status(status);
                for (n, v) in headers {
                    r = r.header(n, v);
                }
                Ok(r.body(ureq::Body::builder().data(Vec::new())).unwrap())
            }
        };
        let ok = || fake(200, Vec::new());
        let api = format!("http://budgets-{:?}", std::thread::current().id());
        // GraphQL épuisé : GraphQL en pause, REST continue.
        assert!(send_api_in(&api, "graphql", Some("ghp_b"), fake(200, vec![("x-ratelimit-remaining", "0".into()), ("x-ratelimit-reset", reset.to_string())])).is_ok());
        assert_eq!(send_api_in(&api, "graphql", Some("ghp_b"), ok()).unwrap_err(), "rate_limited");
        assert!(send_api(&api, Some("ghp_b"), ok()).is_ok());
        // Limite secondaire (`retry-after` sans budget épuisé) : tout le compte attend.
        assert_eq!(send_api(&api, Some("ghp_c"), fake(403, vec![("retry-after", "60".into())])).unwrap_err(), "rate_limited");
        assert_eq!(send_api_in(&api, "graphql", Some("ghp_c"), ok()).unwrap_err(), "rate_limited");
        assert_eq!(send_api(&api, Some("ghp_c"), ok()).unwrap_err(), "rate_limited");
    }

    #[test]
    fn long_refusal_keeps_the_start_of_its_body() {
        let api = format!("http://long-{:?}", std::thread::current().id());
        let body = format!("{{\"message\":\"Interdit\"}}{}", " ".repeat(200 * 1024));
        let r = send_api(&api, Some("ghp_long"), || Ok(ureq::http::Response::builder().status(403).body(ureq::Body::builder().data(body.into_bytes())).unwrap())).unwrap();
        let mut text = String::new();
        std::io::Read::read_to_string(&mut r.into_body().into_reader(), &mut text).unwrap();
        assert!(text.starts_with(r#"{"message":"Interdit"}"#));
        assert_eq!(text.len(), DENIED_BODY_MAX as usize);
    }

    #[test]
    fn plain_refusal_keeps_its_body() {
        let (url, _requests) = serve(vec![(403, r#"{"message":"Must have admin rights to Repository."}"#), (200, r#"{"login":"camille"}"#)]);
        let r = crate::pulls::request(Kind::GitHub, &url, "/repos/o/r/hooks", "ghp_refus", crate::pulls::Method::Get).unwrap();
        assert_eq!(r.status, 403);
        assert_eq!(r.json["message"], "Must have admin rights to Repository.");
        // Pas de pause : la requête suivante part.
        assert_eq!(verify(Kind::GitHub, &url, "ghp_refus").unwrap().login, "camille");
    }

    #[test]
    fn requests_of_one_token_go_one_at_a_time() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        let (now, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let api = format!("http://series-{:?}", std::thread::current().id());
        let run = |token: &'static str| {
            let (now, most, api) = (now.clone(), most.clone(), api.clone());
            std::thread::spawn(move || {
                send_api(&api, Some(token), || {
                    let n = now.fetch_add(1, Ordering::SeqCst) + 1;
                    most.fetch_max(n, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(40));
                    now.fetch_sub(1, Ordering::SeqCst);
                    Ok(ureq::http::Response::builder().status(200).body(ureq::Body::builder().data(Vec::new())).unwrap())
                })
                .unwrap();
            })
        };
        let same: Vec<_> = (0..4).map(|_| run("ghp_serie")).collect();
        same.into_iter().for_each(|t| t.join().unwrap());
        assert_eq!(most.load(Ordering::SeqCst), 1);
        // Deux tokens : chacun sa file.
        most.store(0, Ordering::SeqCst);
        let both = [run("ghp_un"), run("ghp_deux")];
        both.into_iter().for_each(|t| t.join().unwrap());
        assert_eq!(most.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn nothing_is_sent_for_a_bad_token_or_address() {
        // Aucun serveur n'écoute : une requête donnerait `provider_unreachable`.
        assert_eq!(verify(Kind::GitHub, "http://127.0.0.1:9", "").unwrap_err(), "token_invalid");
        assert_eq!(verify(Kind::GitHub, "http://127.0.0.1:9", "a b").unwrap_err(), "token_invalid");
        assert_eq!(verify(Kind::GitHub, "http://127.0.0.1:9", "a\r\nX-Injecte: 1").unwrap_err(), "token_invalid");
        assert_eq!(verify(Kind::GitHub, "ftp://exemple.fr", "ghp_x").unwrap_err(), "invalid_instance_url");
    }

    #[test]
    fn unreachable_server() {
        // Port fermé : on vient de le libérer.
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert_eq!(verify(Kind::GitLab, &format!("http://127.0.0.1:{port}"), "glpat-xyz").unwrap_err(), "provider_unreachable");
    }

    #[test]
    fn connect_stores_the_token_and_check_reads_it() {
        // Avant tout le reste : relâché en dernier, après le nettoyage du trousseau.
        let _keyring = crate::secrets::tests::keyring_lock();
        if !crate::secrets::tests::keyring_available(&_keyring) {
            eprintln!("trousseau indisponible : test sauté");
            return;
        }
        let user = r#"{"username":"camille","name":"Camille"}"#;
        let (url, _requests) = serve(vec![
            (200, user),
            (200, r#"{"scopes":["api"]}"#),
            (200, r#"{"username":"camille","name":"Camille D."}"#),
            (401, r#"{"message": "Bad\n  credentials"}"#),
            (401, "pas du JSON"),
            (200, r#"{"username":"autre"}"#),
        ]);
        let _cleanup = crate::secrets::tests::ForgetToken(format!("gitlab|{url}|camille"));
        let account = connect("gitlab", &url, "glpat-xyz").unwrap();
        assert_eq!(crate::secrets::token(&account.id).as_deref(), Some("glpat-xyz"));
        // Nom à jour ; puis token refusé, avec le message du provider (sur une ligne), ou le
        // code à défaut ; puis token devenu celui d'un autre compte ; puis token abîmé.
        assert_eq!(check(&account).unwrap().name.as_deref(), Some("Camille D."));
        assert_eq!(check(&account).unwrap_err(), "token_rejected:Bad credentials");
        assert_eq!(check(&account).unwrap_err(), "token_rejected:HTTP 401");
        assert_eq!(check(&account).unwrap_err(), "token_other_account:autre");
        crate::secrets::set_token(&account.id, "glpat\u{7f}xyz").unwrap();
        assert_eq!(check(&account).unwrap_err(), "token_unreadable");
        crate::secrets::delete_token(&account.id).unwrap();
        assert_eq!(check(&account).unwrap_err(), "token_missing");
    }

    /// Corps de réponse fabriqué à l'exécution, gardé pour toute la durée des tests.
    fn leak(s: String) -> &'static str {
        Box::leak(s.into_boxed_str())
    }

    #[test]
    fn github_repos_are_listed_page_by_page() {
        let repo = |i: usize| format!(r#"{{"full_name":"octo/r{i}","name":"r{i}","private":{},"fork":false,"archived":false,"clone_url":"https://github.com/octo/r{i}.git","ssh_url":"git@github.com:octo/r{i}.git","pushed_at":"2026-11-01T10:00:00Z","description":null}}"#, i.is_multiple_of(2));
        let page1 = leak(format!("[{}]", (0..100).map(repo).collect::<Vec<_>>().join(",")));
        let page2 = leak(format!("[{},{{\"name\":\"sans-url\"}}]", repo(100)));
        let (url, requests) = serve(vec![(200, page1), (200, page2)]);
        let list = list_repos_with(Kind::GitHub, &format!("{url}/api/v3"), "ghp_x").unwrap();
        // Une entrée incomplète est écartée ; la page 2, plus courte, est la dernière.
        assert_eq!(list.repos.len(), 101);
        assert!(!list.truncated);
        assert_eq!(
            list.repos[0],
            ProviderRepo {
                full_name: "octo/r0".into(),
                name: "r0".into(),
                description: None,
                private: true,
                fork: false,
                archived: false,
                http_url: "https://github.com/octo/r0.git".into(),
                ssh_url: Some("git@github.com:octo/r0.git".into()),
                updated_at: Some("2026-11-01T10:00:00Z".into()),
            }
        );
        let first = requests.recv().unwrap();
        assert!(first.starts_with("GET /api/v3/user/repos?per_page=100&page=1&sort=pushed"), "{first}");
        assert!(requests.recv().unwrap().starts_with("GET /api/v3/user/repos?per_page=100&page=2&"));
    }

    #[test]
    fn github_orgs_hiding_their_repos_are_named() {
        let (url, requests) = serve(vec![
            (200, r#"[{"full_name":"moi/a","name":"a","private":false,"clone_url":"https://github.com/moi/a.git"}]"#),
            (200, r#"[{"login":"Libre"},{"login":"Fermee"},{"login":"Sso"}]"#),
            (200, "[]"),
            (403, r#"{"message":"Although you appear to have the correct authorization credentials, the `Fermee` organization has enabled OAuth App access restrictions"}"#),
            (403, r#"{"message":"Resource protected by organization SAML enforcement. You must grant your Personal Access token access to this organization."}"#),
        ]);
        let list = list_repos_with(Kind::GitHub, &url, "t").unwrap();
        for _ in 0..2 {
            requests.recv().unwrap();
        }
        assert!(requests.recv().unwrap().starts_with("GET /orgs/Libre/repos?per_page=1 "));
        assert_eq!(
            list.restricted,
            [RestrictedOrg { org: "Fermee".into(), reason: "oauth".into() }, RestrictedOrg { org: "Sso".into(), reason: "saml".into() }]
        );
    }

    #[test]
    fn gitlab_projects_are_listed() {
        let body = r#"[{"path_with_namespace":"groupe/sous/projet","name":"Projet","visibility":"internal","archived":true,"forked_from_project":{"id":1},
            "http_url_to_repo":"https://gitlab.exemple.fr/groupe/sous/projet.git","ssh_url_to_repo":"git@gitlab.exemple.fr:groupe/sous/projet.git","last_activity_at":"2026-10-01T00:00:00Z","description":" Un projet "},
            {"path_with_namespace":"moi/public","name":"public","visibility":"public","http_url_to_repo":"https://gitlab.exemple.fr/moi/public.git"}]"#;
        let (url, requests) = serve(vec![(200, body)]);
        let list = list_repos_with(Kind::GitLab, &format!("{url}/api/v4"), "glpat-x").unwrap();
        assert_eq!(list.repos.len(), 2);
        let p = &list.repos[0];
        assert_eq!((p.full_name.as_str(), p.private, p.fork, p.archived, p.description.as_deref()), ("groupe/sous/projet", true, true, true, Some("Un projet")));
        assert_eq!((list.repos[1].private, list.repos[1].ssh_url.as_deref()), (false, None));
        assert!(requests.recv().unwrap().starts_with("GET /api/v4/projects?membership=true&per_page=100&page=1&order_by=last_activity_at"));
    }

    #[test]
    fn repo_list_errors() {
        let (url, _r) = serve(vec![(401, "{}")]);
        assert_eq!(list_repos_with(Kind::GitHub, &url, "ghp_x").unwrap_err(), "token_invalid");
        let (url, _r) = serve(vec![(200, r#"{"message":"pas une liste"}"#)]);
        assert_eq!(list_repos_with(Kind::GitLab, &url, "glpat-x").unwrap_err(), "provider_unexpected");
    }

    #[test]
    fn repo_names() {
        for ok in ["gitgr", "Mon_Depot-2.0", "a"] {
            assert!(valid_repo_name(ok), "{ok}");
        }
        let long = "a".repeat(101);
        for bad in ["", "-x", ".x", "a b", "été", "a/b", "x.git", "x.atom", long.as_str()] {
            assert!(!valid_repo_name(bad), "{bad}");
        }
    }

    #[test]
    fn github_namespaces_are_the_account_then_its_orgs() {
        let (url, requests) = serve(vec![(200, r#"{"login":"octo","name":null}"#), (200, r#"[{"login":"mon-org"},{"nope":1}]"#)]);
        let list = list_namespaces_with(Kind::GitHub, &url, "ghp_x").unwrap();
        assert_eq!(
            list,
            vec![
                Namespace { id: "".into(), path: "octo".into(), kind: "user".into() },
                Namespace { id: "mon-org".into(), path: "mon-org".into(), kind: "org".into() },
            ]
        );
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /user/orgs?per_page=100"));
    }

    #[test]
    fn gitlab_namespaces_put_the_user_first() {
        let body = r#"[{"id":7,"full_path":"groupe/sous","kind":"group"},{"id":3,"full_path":"moi","kind":"user"},{"id":5,"full_path":"Autre","kind":"group"},{"full_path":"sans-id"}]"#;
        let (url, _r) = serve(vec![(200, body)]);
        let list = list_namespaces_with(Kind::GitLab, &url, "glpat-x").unwrap();
        let paths: Vec<_> = list.iter().map(|n| (n.id.as_str(), n.path.as_str(), n.kind.as_str())).collect();
        assert_eq!(paths, vec![("3", "moi", "user"), ("5", "Autre", "group"), ("7", "groupe/sous", "group")]);
    }

    #[test]
    fn github_repo_is_created_on_the_account_or_an_org() {
        let created = r#"{"full_name":"octo/neuf","name":"neuf","private":true,"clone_url":"https://github.com/octo/neuf.git","ssh_url":"git@github.com:octo/neuf.git"}"#;
        let (url, requests) = serve(vec![(201, created), (201, created)]);
        let repo = NewRepo { name: "neuf".into(), description: " Un dépôt ".into(), private: true, ..Default::default() };
        let r = create_repo_with(Kind::GitHub, &url, "ghp_x", &repo).unwrap();
        assert_eq!((r.full_name.as_str(), r.ssh_url.as_deref()), ("octo/neuf", Some("git@github.com:octo/neuf.git")));
        let sent = requests.recv().unwrap();
        assert!(sent.starts_with("POST /user/repos "), "{sent}");
        assert!(sent.contains(r#""private":true"#) && sent.contains(r#""description":"Un dépôt""#) && sent.contains(r#""auto_init":false"#), "{sent}");
        create_repo_with(Kind::GitHub, &url, "ghp_x", &NewRepo { namespace: "mon-org".into(), ..repo }).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /orgs/mon-org/repos "));
    }

    #[test]
    fn gitlab_project_is_created_in_its_group() {
        let created = r#"{"path_with_namespace":"groupe/neuf","name":"neuf","visibility":"public","http_url_to_repo":"https://gitlab.exemple.fr/groupe/neuf.git","ssh_url_to_repo":"git@gitlab.exemple.fr:groupe/neuf.git"}"#;
        let (url, requests) = serve(vec![(201, created)]);
        let repo = NewRepo { namespace: "7".into(), name: "neuf".into(), description: String::new(), private: false };
        let r = create_repo_with(Kind::GitLab, &url, "glpat-x", &repo).unwrap();
        assert_eq!((r.full_name.as_str(), r.private), ("groupe/neuf", false));
        let sent = requests.recv().unwrap();
        assert!(sent.starts_with("POST /projects "), "{sent}");
        assert!(sent.contains(r#""namespace_id":7"#) && sent.contains(r#""visibility":"public""#) && sent.contains(r#""path":"neuf""#), "{sent}");
    }

    #[test]
    fn repo_creation_refusals() {
        let repo = NewRepo { name: "neuf".into(), ..Default::default() };
        let (url, _r) = serve(vec![(422, r#"{"message":"Repository creation failed.","errors":[{"message":"name already exists on this account"}]}"#)]);
        assert_eq!(create_repo_with(Kind::GitHub, &url, "ghp_x", &repo).unwrap_err(), "repo_exists");
        let (url, _r) = serve(vec![(400, r#"{"message":{"path":["has already been taken"]}}"#)]);
        assert_eq!(create_repo_with(Kind::GitLab, &url, "glpat-x", &repo).unwrap_err(), "repo_exists");
        let (url, _r) = serve(vec![(403, "{}")]);
        assert_eq!(create_repo_with(Kind::GitHub, &url, "ghp_x", &repo).unwrap_err(), "repo_create_forbidden");
        // Rien n'est envoyé pour un nom ou un espace de noms invalide.
        let bad = NewRepo { name: "a b".into(), ..Default::default() };
        assert_eq!(create_repo_with(Kind::GitHub, "http://127.0.0.1:1", "ghp_x", &bad).unwrap_err(), "invalid_repo_name");
        let bad = NewRepo { namespace: "../x".into(), ..repo.clone() };
        assert_eq!(create_repo_with(Kind::GitHub, "http://127.0.0.1:1", "ghp_x", &bad).unwrap_err(), "invalid_namespace");
        let bad = NewRepo { namespace: "groupe".into(), ..repo };
        assert_eq!(create_repo_with(Kind::GitLab, "http://127.0.0.1:1", "glpat-x", &bad).unwrap_err(), "invalid_namespace");
    }

    #[test]
    fn repo_list_stops_after_max_pages() {
        let page = leak(format!("[{}]", (0..100).map(|i| format!(r#"{{"full_name":"o/r{i}","name":"r{i}","clone_url":"https://h/o/r{i}.git"}}"#)).collect::<Vec<_>>().join(",")));
        let (url, _r) = serve(vec![(200, page); MAX_PAGES]);
        let list = list_repos_with(Kind::GitHub, &url, "ghp_x").unwrap();
        assert_eq!((list.repos.len(), list.truncated), (100 * MAX_PAGES, true));
    }

    #[test]
    fn device_flow_gives_a_code_then_a_token() {
        let (url, requests) = serve(vec![
            (200, r#"{"device_code":"dc-123","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","expires_in":899,"interval":5}"#),
            (200, r#"{"error":"authorization_pending"}"#),
            (200, r#"{"error":"slow_down","interval":10}"#),
            (200, r#"{"access_token":"gho_abc","token_type":"bearer","scope":"repo"}"#),
        ]);
        let flow = device_start_with(&url).unwrap();
        assert_eq!(flow.device_code, "dc-123");
        assert_eq!(flow.code, DeviceCode { user_code: "ABCD-1234".into(), verification_uri: "https://github.com/login/device".into(), expires_in: 899, interval: 5 });
        let start = requests.recv().unwrap();
        assert!(start.starts_with("POST /login/device/code "), "{start}");
        assert!(start.contains(&format!("client_id={GITHUB_CLIENT_ID}&scope=repo+read%3Auser+read%3Aorg+admin%3Apublic_key")), "{start}");
        assert_eq!(device_poll_with(&url, "dc-123").unwrap(), DevicePoll::Pending);
        assert_eq!(device_poll_with(&url, "dc-123").unwrap(), DevicePoll::SlowDown(10));
        assert_eq!(device_poll_with(&url, "dc-123").unwrap(), DevicePoll::Token("gho_abc".into()));
        let poll = requests.recv().unwrap();
        assert!(poll.starts_with("POST /login/oauth/access_token "), "{poll}");
        assert!(poll.contains("device_code=dc-123&grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code"), "{poll}");
    }

    #[test]
    fn device_flow_refusals() {
        let (url, _r) = serve(vec![(200, r#"{"error":"expired_token"}"#), (200, r#"{"error":"access_denied"}"#), (200, r#"{"error":"incorrect_client_credentials"}"#)]);
        assert_eq!(device_poll_with(&url, "x").unwrap_err(), "device_expired");
        assert_eq!(device_poll_with(&url, "x").unwrap_err(), "device_denied");
        assert_eq!(device_poll_with(&url, "x").unwrap_err(), "provider_error");
        let (url, _r) = serve(vec![(200, r#"{"error":"device_flow_disabled"}"#)]);
        assert_eq!(device_start_with(&url).unwrap_err(), "provider_error");
    }

    const ED: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAbc";

    fn keys() -> Vec<LocalKey> {
        vec![
            LocalKey::ssh(KeyKind::Auth, &format!("{ED} moi@pc"), "SHA256:aaa"),
            LocalKey::ssh(KeyKind::Signing, &format!("{ED} moi@pc"), "SHA256:aaa"),
            LocalKey::gpg("-----BEGIN PGP PUBLIC KEY BLOCK-----", "cd44bed4a958cd21393cb06c5e8b7c4cfac5417c"),
        ]
    }

    #[test]
    fn github_keys_are_compared_without_comment() {
        // Clé d'authentification présente (autre commentaire), pas de clé de signature, la
        // sous-clé GPG présente.
        let (url, requests) = serve(vec![
            (200, leak(format!(r#"[{{"id":1,"key":"{ED}"}},{{"id":2,"key":"ssh-rsa AAAAB3 autre"}}]"#))),
            (200, "[]"),
            (200, r#"[{"key_id":"1111222233334444","subkeys":[{"key_id":"5E8B7C4CFAC5417C"}]}]"#),
        ]);
        let entries = key_entries_with(Kind::GitHub, &url, "ghp_x", &keys()).unwrap();
        assert_eq!(entries.iter().map(|e| (e.kind, e.present)).collect::<Vec<_>>(), [(KeyKind::Auth, true), (KeyKind::Signing, false), (KeyKind::Gpg, true)]);
        assert_eq!(entries[2].label, "5E8B7C4CFAC5417C");
        assert!(requests.recv().unwrap().starts_with("GET /user/keys?per_page=100 "));
        assert!(requests.recv().unwrap().starts_with("GET /user/ssh_signing_keys?per_page=100 "));
        assert!(requests.recv().unwrap().starts_with("GET /user/gpg_keys?per_page=100 "));
    }

    #[test]
    fn gitlab_keys_follow_their_usage() {
        let only_ssh = &keys()[..2];
        let (url, _r) = serve(vec![(200, leak(format!(r#"[{{"key":"{ED} x","usage_type":"signing"}}]"#)))]);
        let entries = key_entries_with(Kind::GitLab, &url, "glpat", only_ssh).unwrap();
        assert_eq!(entries.iter().map(|e| e.present).collect::<Vec<_>>(), [false, true]);
        // Sans `usage_type` (ancien GitLab) : les deux.
        let (url, _r) = serve(vec![(200, leak(format!(r#"[{{"key":"{ED}"}}]"#)))]);
        assert!(key_entries_with(Kind::GitLab, &url, "glpat", only_ssh).unwrap().iter().all(|e| e.present));
    }

    #[test]
    fn missing_scope_is_reported() {
        let (url, _r) = serve(vec![(404, r#"{"message":"Not Found"}"#)]);
        assert_eq!(key_entries_with(Kind::GitHub, &url, "ghp_x", &keys()[..1]).unwrap_err(), "token_scope_missing");
        let (url, _r) = serve(vec![(403, "{}")]);
        assert_eq!(add_key_with(Kind::GitLab, &url, "glpat", &keys()[0], &keys(), "t").unwrap_err(), "token_scope_missing");
    }

    #[test]
    fn keys_are_posted_where_each_provider_expects_them() {
        let all = keys();
        let (url, requests) = serve(vec![(201, "{}"), (201, "{}"), (201, "{}")]);
        add_key_with(Kind::GitHub, &url, "ghp_x", &all[0], &all, "GitGR · Perso").unwrap();
        add_key_with(Kind::GitHub, &url, "ghp_x", &all[1], &all, "GitGR · Perso").unwrap();
        add_key_with(Kind::GitHub, &url, "ghp_x", &all[2], &all, "GitGR · Perso").unwrap();
        let first = requests.recv().unwrap();
        assert!(first.starts_with("POST /user/keys "), "{first}");
        assert!(first.to_lowercase().contains("content-type: application/json"), "{first}");
        assert!(requests.recv().unwrap().starts_with("POST /user/ssh_signing_keys "));
        assert!(requests.recv().unwrap().starts_with("POST /user/gpg_keys "));

        // GitLab : la même clé pour les deux usages part une seule fois, `auth_and_signing`.
        let (url, requests) = serve(vec![(201, "{}"), (201, "{}")]);
        add_key_with(Kind::GitLab, &url, "glpat", &all[0], &all, "t").unwrap();
        add_key_with(Kind::GitLab, &url, "glpat", &all[0], &all[..1], "t").unwrap();
        let both = requests.recv().unwrap();
        assert!(both.starts_with("POST /user/keys ") && both.contains(r#""usage_type":"auth_and_signing""#), "{both}");
        let auth = requests.recv().unwrap();
        assert!(auth.contains(r#""usage_type":"auth""#), "{auth}");
    }

    #[test]
    fn key_already_used_is_recognised() {
        let (url, _r) = serve(vec![(422, r#"{"message":"Validation Failed","errors":[{"message":"key is already in use"}]}"#)]);
        assert_eq!(add_key_with(Kind::GitHub, &url, "ghp_x", &keys()[0], &keys(), "t").unwrap_err(), "key_in_use");
        let (url, _r) = serve(vec![(400, r#"{"message":{"fingerprint_sha256":["has already been taken"]}}"#)]);
        assert_eq!(add_key_with(Kind::GitLab, &url, "glpat", &keys()[0], &keys(), "t").unwrap_err(), "key_in_use");
        let (url, _r) = serve(vec![(422, r#"{"message":"key is invalid"}"#)]);
        assert_eq!(add_key_with(Kind::GitHub, &url, "ghp_x", &keys()[0], &keys(), "t").unwrap_err(), "provider_error");
    }
}
