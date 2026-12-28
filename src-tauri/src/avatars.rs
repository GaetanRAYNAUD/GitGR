//! Avatars des propriétaires de dépôts (utilisateur, organisation GitHub, groupe GitLab) :
//! devant chaque remote de la barre latérale et dans la fenêtre de clone. Et avatars des
//! auteurs de commits, dans le graphe (cf. [`author_avatars`]).
//!
//! L'adresse de l'image est demandée à l'API du provider (avec le token du compte s'il y en a
//! un : un groupe privé n'est visible qu'ainsi), l'image téléchargée puis gardée en data URL
//! dans le dossier de config (`avatars/`), un jour. Le token ne part jamais vers un autre hôte
//! que celui de l'instance (les images de GitHub sont servies par `avatars.githubusercontent.com`).

use crate::providers::{agent, instance, Kind};
use base64::Engine;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

/// Durée de validité d'un avatar en cache.
const TTL: Duration = Duration::from_secs(24 * 3600);
/// Image au-delà de laquelle on renonce (un avatar fait quelques Ko).
const MAX_IMAGE: u64 = 512 * 1024;
/// Marque d'un propriétaire sans avatar (introuvable) : pas de nouvel essai avant un jour.
const NONE: &str = "none";

static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Dossier du cache (dans le dossier de config de l'app).
pub fn set_cache_dir(dir: PathBuf) {
    let _ = DIR.set(dir);
}

/// Fichier du cache. Avec ou sans token, deux entrées : un groupe privé introuvable sans
/// compte ne doit pas le rester une fois le compte connecté.
fn cache_file(kind: Kind, url: &str, owner: &str, authed: bool) -> Option<PathBuf> {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (kind.as_str(), url, owner.to_lowercase(), authed).hash(&mut hasher);
    Some(DIR.get()?.join(format!("{:016x}.txt", hasher.finish())))
}

fn read_cache(file: &PathBuf) -> Option<Option<String>> {
    let fresh = std::fs::metadata(file).and_then(|m| m.modified()).ok()?.elapsed().is_ok_and(|age| age < TTL);
    if !fresh {
        return None;
    }
    let text = std::fs::read_to_string(file).ok()?;
    Some((text != NONE).then_some(text))
}

fn write_cache(file: &PathBuf, value: Option<&str>) {
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(file, value.unwrap_or(NONE));
}

/// Nom de propriétaire utilisable dans un chemin d'API : `org`, `groupe/sous-groupe`.
fn valid_owner(owner: &str) -> bool {
    !owner.is_empty() && !owner.starts_with('/') && !owner.ends_with('/') && owner.split('/').all(|p| !p.is_empty() && p != "." && p != ".." && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)))
}

/// `GET` JSON sur l'API, avec le token s'il y en a un. `Ok(None)` : propriétaire introuvable.
fn api_get(kind: Kind, api: &str, path: &str, token: Option<&str>) -> Result<Option<serde_json::Value>, String> {
    let mut request = agent().get(format!("{api}{path}"));
    let token = token.filter(|t| !t.is_empty() && t.chars().all(|c| c.is_ascii_graphic()));
    if let Some(token) = token {
        request = crate::providers::headers(kind, request, token);
    }
    let mut response = crate::providers::send_api(api, token, || request.call())?;
    match response.status().as_u16() {
        200..=299 => {}
        404 => return Ok(None),
        401 => return Err("token_invalid".into()),
        403 => return Err("token_forbidden".into()),
        _ => return Err("provider_error".into()),
    }
    let body = response.body_mut().with_config().limit(1024 * 1024).read_to_string().map_err(|_| "provider_unexpected".to_string())?;
    serde_json::from_str(&body).map(Some).map_err(|_| "provider_unexpected".into())
}

/// Adresse de l'avatar du propriétaire : GitHub `/users/<owner>` (utilisateur comme
/// organisation), GitLab `/namespaces/<chemin>` (groupe, sous-groupe ou utilisateur).
fn avatar_url(kind: Kind, instance_url: &str, api: &str, owner: &str, token: Option<&str>) -> Result<Option<String>, String> {
    let path = match kind {
        Kind::GitHub => format!("/users/{owner}"),
        Kind::GitLab => format!("/namespaces/{}", owner.replace('/', "%2F")),
    };
    let Some(body) = api_get(kind, api, &path, token)? else { return Ok(None) };
    let Some(url) = body["avatar_url"].as_str().map(str::trim).filter(|u| !u.is_empty()) else { return Ok(None) };
    // GitLab donne parfois un chemin relatif à l'instance (`/uploads/-/system/group/avatar/…`).
    let url = if url.starts_with('/') { format!("{instance_url}{url}") } else { url.to_string() };
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Ok(None);
    }
    // Petite taille demandée à GitHub (l'image d'origine fait 460 px).
    Ok(Some(match kind {
        Kind::GitHub => format!("{url}{}s=64", if url.contains('?') { '&' } else { '?' }),
        Kind::GitLab => url,
    }))
}

fn host_of(url: &str) -> String {
    url.split_once("://").map_or(url, |(_, rest)| rest).split(['/', '?', '#']).next().unwrap_or("").to_ascii_lowercase()
}

/// Adresse d'où une image peut venir : l'instance elle-même et, pour GitHub, son serveur
/// d'avatars (`*.githubusercontent.com`, `avatars.<instance>` d'un GitHub Enterprise). Une autre,
/// que l'API rendrait, ferait appeler par GitGR un service du réseau local.
fn allowed_image(url: &str, instance_url: &str, kind: Kind) -> bool {
    let origin = crate::remotes::http_origin(url);
    if origin.is_some() && origin == crate::remotes::http_origin(instance_url) {
        return true;
    }
    let host = host_of(url);
    kind == Kind::GitHub
        && url.starts_with("https://")
        && !host.contains(['@', ':', '\\'])
        && (host.ends_with(".githubusercontent.com") || host == format!("avatars.{}", host_of(instance_url)))
}

/// Télécharge l'image en data URL. Le token n'est joint que pour l'hôte de l'instance (avatar
/// d'un groupe d'une instance privée) ; aucune redirection n'est suivie.
fn download(url: &str, instance_url: &str, kind: Kind, token: Option<&str>) -> Result<Option<String>, String> {
    // Une instance derrière un proxy HTTPS donne parfois ses images en `http://` : en HTTPS aussi,
    // sinon le token passerait en clair.
    let secure = url.strip_prefix("http://").filter(|_| instance_url.starts_with("https://") && host_of(url) == host_of(instance_url)).map(|rest| format!("https://{rest}"));
    let url = secure.as_deref().unwrap_or(url);
    if !allowed_image(url, instance_url, kind) {
        return Ok(None);
    }
    let origin = crate::remotes::http_origin(url);
    let same_origin = origin.is_some() && origin == crate::remotes::http_origin(instance_url);
    let response = match token.filter(|_| same_origin) {
        Some(token) => crate::providers::headers(kind, agent().get(url), token).call(),
        None => agent().get(url).call(),
    };
    let mut response = response.map_err(|_| "provider_unreachable".to_string())?;
    if !response.status().is_success() {
        return Ok(None);
    }
    let mime = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if !mime.starts_with("image/") || mime.contains("svg") {
        // Une image SVG pourrait porter du script : écartée.
        return Ok(None);
    }
    let bytes = response.body_mut().with_config().limit(MAX_IMAGE).read_to_vec().map_err(|_| "provider_unexpected".to_string())?;
    Ok(Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))))
}

/// Avatar du propriétaire `owner` sur l'instance `url` du provider `kind`, en data URL ;
/// `None` s'il n'en a pas. `token` : celui du compte qui voit ce propriétaire, s'il y en a un.
pub fn owner_avatar(kind: &str, url: &str, owner: &str, token: Option<&str>) -> Result<Option<String>, String> {
    let kind = Kind::parse(kind)?;
    let inst = instance(kind, url)?;
    if !valid_owner(owner) {
        return Ok(None);
    }
    let file = cache_file(kind, &inst.url, owner, token.is_some());
    if let Some(cached) = file.as_ref().and_then(read_cache) {
        return Ok(cached);
    }
    let found = match avatar_url(kind, &inst.url, &inst.api, owner, token)? {
        Some(image) => download(&image, &inst.url, kind, token)?,
        None => None,
    };
    // Seuls un avatar trouvé et un propriétaire introuvable sont gardés : une erreur (réseau,
    // token) sera réessayée.
    if let Some(file) = &file {
        write_cache(file, found.as_deref());
    }
    Ok(found)
}

// ---------------------------------------------------------------------------
// Avatars des auteurs de commits
// ---------------------------------------------------------------------------

/// Avatars demandés en une fois au plus (ceux des lignes visibles du graphe).
const MAX_EMAILS: usize = 60;
/// Téléchargements en parallèle.
const PARALLEL: usize = 8;

/// Contexte du dépôt : provider de son remote `origin`, instance, chemin `propriétaire/nom` et
/// token du compte (s'il y en a un, de cette instance).
pub struct RepoContext<'a> {
    pub kind: Kind,
    pub url: &'a str,
    pub repo: Option<&'a str>,
    pub token: Option<&'a str>,
}

/// Adresse e-mail plausible (pas de blanc, une `@`, assez courte) : sinon rien n'est demandé.
fn valid_email(email: &str) -> bool {
    email.len() <= 254 && email.matches('@').count() == 1 && !email.starts_with('@') && !email.ends_with('@') && !email.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Adresse « noreply » de GitHub (`12345+login@users.noreply.github.com`, ou l'ancienne forme
/// `login@users.noreply.github.com`) : l'avatar se déduit sans appel à l'API.
fn github_noreply(email: &str) -> Option<String> {
    let local = email.strip_suffix("@users.noreply.github.com")?;
    let ok = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    match local.split_once('+') {
        Some((id, _)) if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) => Some(format!("https://avatars.githubusercontent.com/u/{id}?s=64")),
        None if ok(local) => Some(format!("https://avatars.githubusercontent.com/{local}?s=64")),
        _ => None,
    }
}

/// Durée de la liste des auteurs lue, et d'un échec (dépôt invisible sans compte, réseau,
/// limite de requêtes) : pas de nouvel essai avant.
const AUTHORS_TTL: Duration = Duration::from_secs(3600);
const AUTHORS_FAILED_TTL: Duration = Duration::from_secs(600);

/// Auteurs des 100 derniers commits d'un dépôt GitHub (adresse → adresse de l'avatar), lus une
/// fois par heure : chaque paquet d'adresses du graphe en a besoin, la réponse est la même. Un
/// échec (`None`) est gardé dix minutes ; deux paquets arrivés ensemble ne font qu'un appel.
fn repo_authors(api: &str, repo: &str, token: Option<&str>) -> Option<Vec<(String, String)>> {
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};
    use std::time::Instant;
    type Authors = Vec<(String, String)>;
    /// (lu à, valable pendant, auteurs ; `None` : échec).
    type Entry = (Instant, Duration, Option<Authors>);
    static CACHE: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Default::default);
    /// Un appel à la fois : le suivant trouve la réponse en cache.
    static FETCHING: Mutex<()> = Mutex::new(());
    let key = format!("{api}|{repo}|{}", token.is_some());
    let cached = || {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        cache.get(&key).filter(|(at, ttl, _)| at.elapsed() < *ttl).map(|(_, _, authors)| authors.clone())
    };
    if let Some(authors) = cached() {
        return authors;
    }
    let _one_at_a_time = FETCHING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(authors) = cached() {
        return authors;
    }
    let (ttl, found) = match api_get(Kind::GitHub, api, &format!("/repos/{repo}/commits?per_page=100"), token) {
        Ok(Some(body)) => {
            let mut found: Authors = Vec::new();
            for c in body.as_array().into_iter().flatten() {
                let (Some(email), Some(url)) = (c["commit"]["author"]["email"].as_str(), c["author"]["avatar_url"].as_str()) else { continue };
                let email = email.to_lowercase();
                if !found.iter().any(|(e, _)| *e == email) {
                    found.push((email, format!("{url}{}s=64", if url.contains('?') { '&' } else { '?' })));
                }
            }
            (AUTHORS_TTL, Some(found))
        }
        _ => (AUTHORS_FAILED_TTL, None),
    };
    CACHE.lock().unwrap_or_else(|e| e.into_inner()).insert(key, (Instant::now(), ttl, found.clone()));
    found
}

/// GitHub : auteurs des 100 derniers commits du dépôt (l'API rattache leur adresse à un compte).
/// GitLab : `/avatar?email=` pour chaque adresse. Renvoie (adresse, adresse de l'image) ;
/// `None` : la liste des auteurs n'a pas pu être lue (rien n'est à garder comme « sans avatar »).
fn provider_avatar_urls(ctx: &RepoContext, emails: &[String]) -> Option<Vec<(String, String)>> {
    let Ok(inst) = instance(ctx.kind, ctx.url) else { return Some(Vec::new()) };
    Some(match ctx.kind {
        Kind::GitHub => {
            let Some(repo) = ctx.repo.filter(|r| valid_owner(r) && r.matches('/').count() == 1) else { return Some(Vec::new()) };
            let known = repo_authors(&inst.api, repo, ctx.token)?;
            emails.iter().filter_map(|e| known.iter().find(|(k, _)| k == e).cloned()).collect()
        }
        Kind::GitLab => emails
            .iter()
            .filter_map(|email| {
                let path = format!("/avatar?email={}&size=64", email.replace('%', "%25").replace('+', "%2B").replace('@', "%40"));
                let body = api_get(ctx.kind, &inst.api, &path, ctx.token).ok()??;
                let url = body["avatar_url"].as_str()?.trim();
                // Utilisateur inconnu de l'instance : GitLab renvoie une adresse Gravatar.
                if host_of(url).ends_with("gravatar.com") {
                    return None;
                }
                let url = if url.starts_with('/') { format!("{}{url}", inst.url) } else { url.to_string() };
                Some((email.clone(), url))
            })
            .collect(),
    })
}

/// Avatars des auteurs `emails` (en minuscules dans la réponse), en data URL ; `None` : pas
/// d'avatar (l'interface affiche alors les initiales). Dans l'ordre : cache (un jour), adresse
/// noreply de GitHub, API du provider du dépôt (`ctx`). Jamais Gravatar : l'adresse d'un auteur
/// ne part pas vers un service tiers.
pub fn author_avatars(ctx: Option<&RepoContext>, emails: &[String]) -> Vec<(String, Option<String>)> {
    let mut wanted: Vec<String> = Vec::new();
    for e in emails.iter().map(|e| e.trim().to_lowercase()).filter(|e| valid_email(e)) {
        if !wanted.contains(&e) && wanted.len() < MAX_EMAILS {
            wanted.push(e);
        }
    }
    let scope = ctx.map(|c| (c.kind, c.url.to_string(), c.token.is_some()));
    let file = |email: &str| {
        let (kind, url, authed) = scope.clone().unwrap_or((Kind::GitHub, String::new(), false));
        cache_file(kind, &url, &format!("author:{email}"), authed)
    };
    let mut out: Vec<(String, Option<String>)> = Vec::new();
    let mut todo: Vec<String> = Vec::new();
    for e in wanted {
        match file(&e).as_ref().and_then(read_cache) {
            Some(cached) => out.push((e, cached)),
            None => todo.push(e),
        }
    }
    if todo.is_empty() {
        return out;
    }
    // Adresse de l'image de chaque auteur : noreply, puis API du provider.
    let mut urls: Vec<(String, String)> = todo.iter().filter_map(|e| github_noreply(e).map(|u| (e.clone(), u))).collect();
    let rest: Vec<String> = todo.iter().filter(|e| !urls.iter().any(|(x, _)| x == *e)).cloned().collect();
    let mut known = true;
    if let Some(ctx) = ctx {
        match provider_avatar_urls(ctx, &rest) {
            Some(found) => urls.extend(found),
            None => known = false,
        }
    }
    // Sans avatar connu : gardé comme tel, pour ne pas redemander avant un jour — sauf si la
    // liste des auteurs n'a pas pu être lue (limite de requêtes, réseau) : réessayé plus tard.
    for e in todo.iter().filter(|e| !urls.iter().any(|(x, _)| x == *e)) {
        if known && let Some(f) = file(e) {
            write_cache(&f, None);
        }
        out.push((e.clone(), None));
    }
    // Téléchargements en parallèle, par paquets. Le token n'est joint que pour l'instance.
    let (instance_url, kind) = ctx.and_then(|c| instance(c.kind, c.url).ok().map(|i| (i.url, c.kind))).unwrap_or((String::new(), Kind::GitHub));
    let token = ctx.and_then(|c| c.token);
    for chunk in urls.chunks(PARALLEL) {
        let results: Vec<(String, Result<Option<String>, String>)> = std::thread::scope(|scope| {
            let handles: Vec<_> = chunk.iter().map(|(email, url)| (email.clone(), scope.spawn(|| download(url, &instance_url, kind, token)))).collect();
            handles.into_iter().map(|(email, h)| (email, h.join().unwrap_or_else(|_| Err("panic".into())))).collect()
        });
        for (email, result) in results {
            // Une erreur (réseau) n'est pas gardée : réessayée plus tard.
            if let Ok(found) = result {
                if let Some(f) = file(&email) {
                    write_cache(&f, found.as_deref());
                }
                out.push((email, found));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::tests::serve;

    #[test]
    fn owner_names() {
        for ok in ["octo", "WikiForge-fr", "groupe/sous.groupe", "a_b"] {
            assert!(valid_owner(ok), "{ok}");
        }
        for bad in ["", "/x", "x/", "a//b", "..", "a/../b", "a b", "a?b", "a%2Fb"] {
            assert!(!valid_owner(bad), "{bad}");
        }
    }

    #[test]
    fn github_avatar_url_is_resized() {
        let (url, requests) = serve(vec![(200, r#"{"login":"octo","avatar_url":"https://avatars.githubusercontent.com/u/1?v=4"}"#)]);
        let got = avatar_url(Kind::GitHub, &url, &format!("{url}/api/v3"), "octo", None).unwrap();
        assert_eq!(got.as_deref(), Some("https://avatars.githubusercontent.com/u/1?v=4&s=64"));
        let request = requests.recv().unwrap().to_lowercase();
        assert!(request.starts_with("get /api/v3/users/octo "), "{request}");
        // Sans compte : aucun token envoyé.
        assert!(!request.contains("authorization"), "{request}");
    }

    #[test]
    fn gitlab_namespace_avatar_can_be_relative() {
        let (url, requests) = serve(vec![(200, r#"{"full_path":"groupe/sous","avatar_url":"/uploads/-/system/group/avatar/7/a.png"}"#)]);
        let got = avatar_url(Kind::GitLab, &url, &format!("{url}/api/v4"), "groupe/sous", Some("glpat-x")).unwrap();
        assert_eq!(got, Some(format!("{url}/uploads/-/system/group/avatar/7/a.png")));
        let request = requests.recv().unwrap();
        assert!(request.starts_with("GET /api/v4/namespaces/groupe%2Fsous "), "{request}");
        assert!(request.to_lowercase().contains("authorization: bearer glpat-x"), "{request}");
    }

    #[test]
    fn unknown_owner_has_no_avatar() {
        let (url, _r) = serve(vec![(404, r#"{"message":"Not Found"}"#), (200, r#"{"avatar_url":null}"#)]);
        assert_eq!(avatar_url(Kind::GitHub, &url, &url, "absent", None).unwrap(), None);
        assert_eq!(avatar_url(Kind::GitLab, &url, &url, "moi", None).unwrap(), None);
    }

    #[test]
    fn hosts_are_compared_without_scheme_or_path() {
        assert_eq!(host_of("https://GitLab.exemple.fr:8443/uploads/x.png"), "gitlab.exemple.fr:8443");
        assert_eq!(host_of("https://avatars.githubusercontent.com/u/1?v=4"), "avatars.githubusercontent.com");
        assert_ne!(host_of("https://avatars.githubusercontent.com/u/1"), host_of("https://github.com"));
    }

    #[test]
    fn images_come_from_the_instance_or_github() {
        let gh = "https://github.com";
        assert!(allowed_image("https://avatars.githubusercontent.com/u/1", gh, Kind::GitHub));
        assert!(allowed_image("https://avatars.ghe.exemple.fr/u/1", "https://ghe.exemple.fr", Kind::GitHub));
        assert!(allowed_image("https://gitlab.exemple.fr/uploads/a.png", "https://gitlab.exemple.fr", Kind::GitLab));
        for bad in ["http://avatars.githubusercontent.com/u/1", "http://127.0.0.1:8080/x", "https://x.githubusercontent.com@evil.fr/a", "https://evilgithubusercontent.com/a", "http://169.254.169.254/"] {
            assert!(!allowed_image(bad, gh, Kind::GitHub), "{bad}");
        }
        assert!(!allowed_image("https://avatars.githubusercontent.com/u/1", "https://gitlab.exemple.fr", Kind::GitLab));
    }

    #[test]
    fn author_addresses() {
        assert!(valid_email("camille@exemple.fr"));
        for bad in ["", "sans-arobase", "a@b@c", "@x", "x@", "a b@c.fr"] {
            assert!(!valid_email(bad), "{bad}");
        }
        assert_eq!(github_noreply("12345+octo@users.noreply.github.com").as_deref(), Some("https://avatars.githubusercontent.com/u/12345?s=64"));
        assert_eq!(github_noreply("octo-cat@users.noreply.github.com").as_deref(), Some("https://avatars.githubusercontent.com/octo-cat?s=64"));
        assert_eq!(github_noreply("x/y@users.noreply.github.com"), None);
        assert_eq!(github_noreply("octo@exemple.fr"), None);
    }

    #[test]
    fn github_commit_authors_give_avatars() {
        let (url, requests) = serve(vec![(
            200,
            r#"[{"commit":{"author":{"email":"Camille@Exemple.fr"}},"author":{"avatar_url":"https://avatars.githubusercontent.com/u/7?v=4"}},
                {"commit":{"author":{"email":"inconnu@exemple.fr"}},"author":null},
                {"commit":{"author":{"email":"autre@exemple.fr"}},"author":{"avatar_url":"https://avatars.githubusercontent.com/u/8?v=4"}}]"#,
        )]);
        let ctx = RepoContext { kind: Kind::GitHub, url: &url, repo: Some("octo/depot"), token: None };
        let got = provider_avatar_urls(&ctx, &["camille@exemple.fr".to_string(), "inconnu@exemple.fr".to_string()]).unwrap();
        assert_eq!(got, [("camille@exemple.fr".to_string(), "https://avatars.githubusercontent.com/u/7?v=4&s=64".to_string())]);
        assert!(requests.recv().unwrap().starts_with("GET /api/v3/repos/octo/depot/commits?per_page=100 "));
        // Un autre paquet d'adresses : la liste déjà lue sert, sans nouvel appel.
        let got = provider_avatar_urls(&ctx, &["autre@exemple.fr".to_string()]).unwrap();
        assert_eq!(got.len(), 1);
        assert!(requests.try_recv().is_err());
        // Chemin de dépôt douteux : aucun appel.
        let ctx = RepoContext { kind: Kind::GitHub, url: &url, repo: Some("../x"), token: None };
        assert_eq!(provider_avatar_urls(&ctx, &["a@b.fr".to_string()]), Some(Vec::new()));
    }

    #[test]
    fn github_commit_authors_failure_is_kept() {
        // Dépôt invisible sans compte : 404, gardé ; le paquet suivant ne redemande pas.
        let (url, requests) = serve(vec![(404, "{}"), (200, "[]")]);
        let ctx = RepoContext { kind: Kind::GitHub, url: &url, repo: Some("octo/prive"), token: None };
        // Échec : `None` (les adresses ne sont pas gardées « sans avatar »).
        assert_eq!(provider_avatar_urls(&ctx, &["a@b.fr".to_string()]), None);
        requests.recv().unwrap();
        assert_eq!(provider_avatar_urls(&ctx, &["c@d.fr".to_string()]), None);
        assert!(requests.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    fn github_commit_authors_are_read_once_for_parallel_batches() {
        let (url, requests) = serve(vec![(200, r#"[{"commit":{"author":{"email":"a@b.fr"}},"author":{"avatar_url":"https://avatars.githubusercontent.com/u/7"}}]"#), (200, "[]")]);
        let ctx = RepoContext { kind: Kind::GitHub, url: &url, repo: Some("octo/ensemble"), token: None };
        let found: Vec<usize> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..4).map(|_| s.spawn(|| provider_avatar_urls(&ctx, &["a@b.fr".to_string()]).unwrap().len())).collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        assert_eq!(found, [1, 1, 1, 1]);
        requests.recv().unwrap();
        assert!(requests.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    fn gitlab_avatar_by_email() {
        let (url, requests) = serve(vec![(200, r#"{"avatar_url":"/uploads/-/system/user/avatar/3/a.png"}"#)]);
        let ctx = RepoContext { kind: Kind::GitLab, url: &url, repo: None, token: Some("glpat-x") };
        let got = provider_avatar_urls(&ctx, &["a+b@exemple.fr".to_string()]).unwrap();
        assert_eq!(got, [("a+b@exemple.fr".to_string(), format!("{url}/uploads/-/system/user/avatar/3/a.png"))]);
        let request = requests.recv().unwrap();
        assert!(request.starts_with("GET /api/v4/avatar?email=a%2Bb%40exemple.fr&size=64 "), "{request}");
    }
}

// ---------------------------------------------------------------------------
// Avatars des personnes (PR / MR : auteurs, relecteurs, assignés)
// ---------------------------------------------------------------------------

/// Images demandées en une fois au plus (les lignes affichées).
const MAX_IMAGES: usize = 60;

/// Adresse d'image acceptée : http(s), jamais Gravatar (l'empreinte de l'adresse d'une personne
/// partirait vers un service tiers). Petite taille demandée à GitHub.
fn person_image_url(url: &str) -> Option<String> {
    let url = url.trim();
    if !(url.starts_with("https://") || url.starts_with("http://")) || host_of(url).ends_with("gravatar.com") || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    if host_of(url).ends_with("githubusercontent.com") && !url.contains("s=") {
        return Some(format!("{url}{}s=64", if url.contains('?') { '&' } else { '?' }));
    }
    Some(url.to_string())
}

/// Images des personnes `urls` (adresses données par l'API), en data URL ; `None` : pas
/// d'image utilisable (l'interface montre les initiales). En cache un jour, téléchargées en
/// parallèle ; le token n'est joint que vers l'hôte de l'instance (`instance_url`).
pub fn image_avatars(kind: Kind, instance_url: &str, token: Option<&str>, urls: &[String]) -> Vec<(String, Option<String>)> {
    let mut wanted: Vec<String> = Vec::new();
    for u in urls {
        if !wanted.contains(u) && wanted.len() < MAX_IMAGES {
            wanted.push(u.clone());
        }
    }
    let file = |url: &str| cache_file(kind, instance_url, &format!("image:{url}"), token.is_some());
    let mut out = Vec::new();
    let mut todo = Vec::new();
    for u in wanted {
        let Some(real) = person_image_url(&u) else {
            out.push((u, None));
            continue;
        };
        match file(&u).as_ref().and_then(read_cache) {
            Some(cached) => out.push((u, cached)),
            None => todo.push((u, real)),
        }
    }
    for chunk in todo.chunks(PARALLEL) {
        let results: Vec<(String, Result<Option<String>, String>)> = std::thread::scope(|scope| {
            let handles: Vec<_> = chunk.iter().map(|(key, url)| (key.clone(), scope.spawn(|| download(url, instance_url, kind, token)))).collect();
            handles.into_iter().map(|(key, h)| (key, h.join().unwrap_or_else(|_| Err("panic".into())))).collect()
        });
        for (key, result) in results {
            match result {
                Ok(found) => {
                    if let Some(f) = file(&key) {
                        write_cache(&f, found.as_deref());
                    }
                    out.push((key, found));
                }
                // Erreur réseau : pas gardée, réessayée à la prochaine demande.
                Err(_) => out.push((key, None)),
            }
        }
    }
    out
}

#[cfg(test)]
mod person_tests {
    use super::person_image_url;

    #[test]
    fn person_images_skip_gravatar_and_ask_github_for_a_small_size() {
        assert_eq!(person_image_url("https://www.gravatar.com/avatar/abc?s=80"), None);
        assert_eq!(person_image_url("javascript:alert(1)"), None);
        assert_eq!(person_image_url("https://avatars.githubusercontent.com/u/1?v=4").as_deref(), Some("https://avatars.githubusercontent.com/u/1?v=4&s=64"));
        assert_eq!(person_image_url("https://gitlab.exemple.fr/uploads/-/system/user/avatar/3/a.png").as_deref(), Some("https://gitlab.exemple.fr/uploads/-/system/user/avatar/3/a.png"));
    }
}
