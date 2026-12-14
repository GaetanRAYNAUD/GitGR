//! Releases GitHub / GitLab d'un tag : les commits depuis le tag précédent (pour les notes,
//! mises en forme par l'interface), et la création de la release sur le provider.

use crate::git::run;
use crate::history::check_dir;
use crate::providers::Kind;
use crate::pulls::{check_repo, enc, message, parse_person, project, refused, request, text, Method, Person};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;

/// Au plus, commits lus pour les notes d'une release.
const NOTES_LIMIT: &str = "--max-count=500";

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteCommit {
    pub sha: String,
    pub subject: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseDraft {
    /// Tag précédent (le plus proche avant celui-ci), `None` pour le premier.
    pub previous: Option<String>,
    /// Commits du tag précédent (exclu) à ce tag, du plus récent au plus ancien, sans les merges.
    pub commits: Vec<NoteCommit>,
    /// PR / MR fusionnées dans la même plage, lues dans les commits de merge (« Merge pull
    /// request #12 », « See merge request g/p!12 »), de la plus récente à la plus ancienne.
    pub pulls: Vec<NotePull>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotePull {
    pub number: u64,
    pub title: String,
    /// `#` (GitHub) ou `!` (GitLab) : comme la forge l'écrit, pour qu'elle en fasse un lien.
    pub mark: String,
}

/// PR / MR d'un commit de merge (sujet, corps), si son message en vient. Titre : la première
/// ligne du corps qui n'est pas la référence (GitHub y met le titre de la PR, GitLab aussi).
fn pull_of_merge(subject: &str, body: &str) -> Option<NotePull> {
    let mut lines = body.lines().map(str::trim).filter(|l| !l.is_empty());
    let digits = |s: &str| -> Option<u64> {
        let n: String = s.chars().take_while(char::is_ascii_digit).collect();
        n.parse().ok()
    };
    if let Some(rest) = subject.strip_prefix("Merge pull request #") {
        let number = digits(rest)?;
        let title = lines.next().unwrap_or(subject).to_string();
        return Some(NotePull { number, title, mark: "#".into() });
    }
    let reference = body.lines().map(str::trim).find_map(|l| l.strip_prefix("See merge request "))?;
    let number = digits(reference.rsplit_once('!')?.1)?;
    let title = lines.find(|l| !l.starts_with("See merge request ")).unwrap_or(subject).to_string();
    Some(NotePull { number, title, mark: "!".into() })
}

fn check_tag(tag: &str) -> Result<(), String> {
    if tag.is_empty() || tag.starts_with('-') || tag.contains(['\n', '\r', ' ']) {
        return Err("invalid_tag_name".into());
    }
    Ok(())
}

/// Commits de la release `tag` : depuis le tag précédent (`git describe --tags --abbrev=0 tag^`).
/// Le tag sur le remote (`git ls-remote`) : `absent`, `same` (le même que le tag local) ou
/// `other` (un tag du même nom, mais un autre objet).
pub fn remote_tag(path: &Path, remote: &str, tag: &str) -> Result<&'static str, String> {
    check_dir(path)?;
    let local = run(Some(path), &["rev-parse", "-q", "--verify", &format!("refs/tags/{tag}")]).unwrap_or_default();
    let refname = format!("refs/tags/{tag}");
    let out = run(Some(path), &["ls-remote", "--tags", "--", remote, &refname])?;
    let remote_sha = out.lines().find_map(|l| l.split_once('\t').filter(|(_, r)| *r == refname).map(|(sha, _)| sha.trim().to_string()));
    Ok(match remote_sha {
        None => "absent",
        Some(sha) if sha == local.trim() => "same",
        Some(_) => "other",
    })
}

pub fn draft(path: &Path, tag: &str) -> Result<ReleaseDraft, String> {
    check_dir(path)?;
    check_tag(tag)?;
    let full = format!("refs/tags/{tag}");
    run(Some(path), &["rev-parse", "-q", "--verify", &format!("{full}^{{commit}}")]).map_err(|_| "tag_not_found".to_string())?;
    let previous = run(Some(path), &["describe", "--tags", "--abbrev=0", &format!("{full}^")]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let range = match &previous {
        Some(p) => format!("refs/tags/{p}..{full}"),
        None => full.clone(),
    };
    let out = run(Some(path), &["log", "--no-merges", NOTES_LIMIT, "--format=%H%x1f%s", &range, "--"])?;
    let commits = out
        .lines()
        .filter_map(|l| l.split_once('\x1f'))
        .map(|(sha, subject)| NoteCommit { sha: sha.to_string(), subject: subject.to_string() })
        .collect();
    let merges = run(Some(path), &["log", "--merges", NOTES_LIMIT, "--format=%s%x1f%b%x1e", &range, "--"])?;
    let mut pulls: Vec<NotePull> = Vec::new();
    for p in merges.split('\x1e').filter_map(|m| m.trim_start_matches('\n').split_once('\x1f')).filter_map(|(s, b)| pull_of_merge(s, b)) {
        if !pulls.iter().any(|x| x.number == p.number && x.mark == p.mark) {
            pulls.push(p);
        }
    }
    Ok(ReleaseDraft { previous, commits, pulls })
}

#[derive(serde::Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NewRelease {
    pub repo: String,
    pub tag: String,
    pub name: String,
    pub body: String,
    pub draft: bool,
    pub prerelease: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreatedRelease {
    /// Page de la release.
    pub url: String,
    /// Ce qui n'a pas pu être fait (GitLab : brouillon et pré-version n'existent pas).
    pub warnings: Vec<String>,
}

/// Crée la release du tag (déjà poussé) sur le provider.
pub fn create(kind: Kind, api: &str, token: &str, r: &NewRelease) -> Result<CreatedRelease, String> {
    check_repo(&r.repo)?;
    check_tag(&r.tag)?;
    let name = if r.name.trim().is_empty() { r.tag.clone() } else { r.name.trim().to_string() };
    let (path, body, warnings) = match kind {
        Kind::GitHub => (
            format!("{}/releases", project(kind, &r.repo)),
            json!({ "tag_name": r.tag, "name": name, "body": r.body, "draft": r.draft, "prerelease": r.prerelease }),
            Vec::new(),
        ),
        Kind::GitLab => {
            let mut w = Vec::new();
            if r.draft {
                w.push("release_draft_unsupported".to_string());
            }
            if r.prerelease {
                w.push("release_prerelease_unsupported".to_string());
            }
            (format!("{}/releases", project(kind, &r.repo)), json!({ "tag_name": r.tag, "name": name, "description": r.body }), w)
        }
    };
    let (status, v): (u16, Value) = crate::pulls::post(kind, api, &path, token, &body)?;
    if (200..300).contains(&status) {
        let url = match kind {
            Kind::GitHub => v["html_url"].as_str(),
            Kind::GitLab => v["_links"]["self"].as_str(),
        }
        .unwrap_or_default()
        .to_string();
        return Ok(CreatedRelease { url, warnings });
    }
    let text = message(&v);
    if text.contains("already_exists") || text.contains("already exists") || status == 409 {
        return Err("release_exists".into());
    }
    // GitHub : 422 « tag_name … invalid » si le tag n'est pas sur le dépôt distant (et pas de
    // branche cible pour le créer) ; GitLab : 422 / 400 « Ref is not specified ».
    if (status == 422 || status == 400) && (text.contains("tag") || text.contains("ref")) {
        return Err("release_tag_missing".into());
    }
    Err(refused(status))
}

/// Au plus, releases lues pour la section (les plus récentes).
const LIST_LIMIT: u32 = 30;

/// Une release du dépôt, pour la section « Releases ».
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseSummary {
    /// Identifiant pour lire, modifier ou supprimer la release : son numéro (GitHub, seul moyen
    /// d'atteindre un brouillon), son tag (GitLab).
    pub id: String,
    pub name: String,
    pub tag: String,
    pub url: String,
    /// "published", "draft" (GitHub), "prerelease" (GitHub), "upcoming" (GitLab : date de
    /// sortie à venir).
    pub state: String,
    /// Publication (ou création d'un brouillon), secondes Unix.
    pub at: Option<i64>,
    pub author: Option<String>,
}

/// Releases du dépôt, les plus récentes d'abord (une page de `LIST_LIMIT`).
pub fn list(kind: Kind, api: &str, token: &str, repo: &str) -> Result<Vec<ReleaseSummary>, String> {
    check_repo(repo)?;
    let r = request(kind, api, &format!("{}/releases?per_page={LIST_LIMIT}", project(kind, repo)), token, Method::Get)?;
    if !(200..300).contains(&r.status) {
        return Err(if r.status == 404 { "pull_repo_not_found".into() } else { refused(r.status) });
    }
    let time = |v: &Value| v.as_str().and_then(crate::pull_view::iso_time);
    Ok(r.json
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            let tag = text(v, "tag_name")?;
            let name = text(v, "name").filter(|n| !n.trim().is_empty()).unwrap_or_else(|| tag.clone());
            Some(match kind {
                Kind::GitHub => ReleaseSummary {
                    id: v["id"].as_u64().map(|n| n.to_string()).unwrap_or_else(|| tag.clone()),
                    state: if v["draft"].as_bool() == Some(true) {
                        "draft"
                    } else if v["prerelease"].as_bool() == Some(true) {
                        "prerelease"
                    } else {
                        "published"
                    }
                    .into(),
                    at: time(&v["published_at"]).or_else(|| time(&v["created_at"])),
                    url: text(v, "html_url").unwrap_or_default(),
                    author: text(&v["author"], "login"),
                    name,
                    tag,
                },
                Kind::GitLab => ReleaseSummary {
                    id: tag.clone(),
                    state: if v["upcoming_release"].as_bool() == Some(true) { "upcoming" } else { "published" }.into(),
                    at: time(&v["released_at"]).or_else(|| time(&v["created_at"])),
                    url: text(&v["_links"], "self").unwrap_or_default(),
                    author: text(&v["author"], "username"),
                    name,
                    tag,
                },
            })
        })
        .collect())
}

/// État d'une release tel que l'interface l'affiche.
fn state_of(kind: Kind, v: &Value) -> &'static str {
    match kind {
        Kind::GitHub if v["draft"].as_bool() == Some(true) => "draft",
        Kind::GitHub if v["prerelease"].as_bool() == Some(true) => "prerelease",
        Kind::GitLab if v["upcoming_release"].as_bool() == Some(true) => "upcoming",
        _ => "published",
    }
}

/// Un fichier joint à une release, ou une archive des sources (`source`).
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseAsset {
    pub name: String,
    /// Lien de téléchargement, ouvert dans le navigateur.
    pub url: String,
    /// Octets (GitHub ; GitLab ne la donne pas).
    pub size: Option<u64>,
    /// Téléchargements (GitHub seulement).
    pub downloads: Option<u64>,
    pub source: bool,
}

/// Une release, pour la vue de détail.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseDetail {
    pub id: String,
    pub name: String,
    pub tag: String,
    pub url: String,
    pub state: String,
    pub at: Option<i64>,
    pub author: Option<Person>,
    /// Pré-version (GitHub), même quand c'est aussi un brouillon (`state` dit alors « draft »).
    pub prerelease: bool,
    /// Notes, en Markdown.
    pub body: String,
    /// Commit du tag selon la forge (GitLab) ; GitHub ne le donne pas (le tag local fait foi).
    pub commit: Option<String>,
    pub assets: Vec<ReleaseAsset>,
}

/// Chemin de la release `id` dans l'API (numéro chez GitHub, tag encodé chez GitLab).
fn release_path(kind: Kind, repo: &str, id: &str) -> Result<String, String> {
    check_repo(repo)?;
    match kind {
        Kind::GitHub if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) => Err("release_not_found".into()),
        Kind::GitHub => Ok(format!("{}/releases/{id}", project(kind, repo))),
        Kind::GitLab => {
            check_tag(id)?;
            Ok(format!("{}/releases/{}", project(kind, repo), enc(id)))
        }
    }
}

fn release_refused(status: u16) -> String {
    if status == 404 { "release_not_found".into() } else { refused(status) }
}

fn parse_detail(kind: Kind, v: &Value) -> Option<ReleaseDetail> {
    let tag = text(v, "tag_name")?;
    let name = text(v, "name").filter(|n| !n.trim().is_empty()).unwrap_or_else(|| tag.clone());
    let time = |v: &Value| v.as_str().and_then(crate::pull_view::iso_time);
    let source = |name: String, url: String| ReleaseAsset { name, url, size: None, downloads: None, source: true };
    Some(match kind {
        Kind::GitHub => {
            let url = text(v, "html_url").unwrap_or_default();
            let mut assets: Vec<ReleaseAsset> = v["assets"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|a| Some(ReleaseAsset { name: text(a, "name")?, url: text(a, "browser_download_url")?, size: a["size"].as_u64(), downloads: a["download_count"].as_u64(), source: false }))
                .collect();
            // Archives des sources : liens de la page web, pas de l'API (qui demanderait le jeton).
            if let Some(base) = url.find("/releases/").map(|i| &url[..i]) {
                for ext in ["zip", "tar.gz"] {
                    assets.push(source(format!("{tag}.{ext}"), format!("{base}/archive/refs/tags/{}.{ext}", enc(&tag))));
                }
            }
            ReleaseDetail {
                id: v["id"].as_u64().map(|n| n.to_string()).unwrap_or_default(),
                state: state_of(kind, v).into(),
                at: time(&v["published_at"]).or_else(|| time(&v["created_at"])),
                author: parse_person(kind, &v["author"]),
                prerelease: v["prerelease"].as_bool() == Some(true),
                body: text(v, "body").unwrap_or_default(),
                commit: None,
                assets,
                url,
                name,
                tag,
            }
        }
        Kind::GitLab => {
            let links = v["assets"]["links"].as_array().into_iter().flatten().filter_map(|a| {
                let url = text(a, "direct_asset_url").or_else(|| text(a, "url"))?;
                Some(ReleaseAsset { name: text(a, "name").unwrap_or_else(|| url.clone()), url, size: None, downloads: None, source: false })
            });
            let sources = v["assets"]["sources"].as_array().into_iter().flatten().filter_map(|a| Some(source(format!("{tag}.{}", text(a, "format")?), text(a, "url")?)));
            ReleaseDetail {
                id: tag.clone(),
                state: state_of(kind, v).into(),
                at: time(&v["released_at"]).or_else(|| time(&v["created_at"])),
                author: parse_person(kind, &v["author"]),
                prerelease: false,
                body: text(v, "description").unwrap_or_default(),
                commit: text(&v["commit"], "id"),
                assets: links.chain(sources).collect(),
                url: text(&v["_links"], "self").unwrap_or_default(),
                name,
                tag,
            }
        }
    })
}

/// Une release du dépôt.
pub fn detail(kind: Kind, api: &str, token: &str, repo: &str, id: &str) -> Result<ReleaseDetail, String> {
    let r = request(kind, api, &release_path(kind, repo, id)?, token, Method::Get)?;
    if !(200..300).contains(&r.status) {
        return Err(release_refused(r.status));
    }
    parse_detail(kind, &r.json).ok_or("provider_unexpected".into())
}

/// Ce que « Modifier » enregistre.
#[derive(serde::Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseEdit {
    pub name: String,
    pub body: String,
    /// GitHub seulement (ignorés chez GitLab).
    pub draft: bool,
    pub prerelease: bool,
}

/// Modifie la release ; rend la release relue.
pub fn update(kind: Kind, api: &str, token: &str, repo: &str, id: &str, edit: &ReleaseEdit) -> Result<ReleaseDetail, String> {
    let path = release_path(kind, repo, id)?;
    let r = match kind {
        Kind::GitHub => {
            let mut body = json!({ "body": edit.body, "draft": edit.draft, "prerelease": edit.prerelease });
            // `name` est une chaîne chez GitHub (jamais `null`) : vide, il n'est pas envoyé et reste
            // tel quel (l'interface envoie le tag à la place d'un nom effacé).
            if !edit.name.trim().is_empty() {
                body["name"] = json!(edit.name.trim());
            }
            request(kind, api, &path, token, Method::Patch(&body))?
        }
        Kind::GitLab => request(kind, api, &path, token, Method::Put(&json!({ "name": edit.name.trim(), "description": edit.body })))?,
    };
    if !(200..300).contains(&r.status) {
        return Err(release_refused(r.status));
    }
    parse_detail(kind, &r.json).ok_or("provider_unexpected".into())
}

/// Supprime la release (le tag reste, sur le dépôt distant comme en local).
pub fn delete(kind: Kind, api: &str, token: &str, repo: &str, id: &str) -> Result<(), String> {
    let r = request(kind, api, &release_path(kind, repo, id)?, token, Method::Delete)?;
    if !(200..300).contains(&r.status) {
        return Err(release_refused(r.status));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};

    fn req(repo: &str, draft: bool) -> NewRelease {
        NewRelease { repo: repo.into(), tag: "v1.0.0".into(), name: " ".into(), body: "Notes".into(), draft, prerelease: false }
    }

    #[test]
    fn tag_on_the_remote_is_found() {
        let dir = temp_repo();
        let repo = dir.path();
        commit_file(repo, "a.txt", "a");
        let remote = tempfile::tempdir().unwrap();
        run(Some(remote.path()), &["init", "-q", "--bare", "-b", "main"]).unwrap();
        run(Some(repo), &["remote", "add", "origin", &remote.path().to_string_lossy()]).unwrap();
        run(Some(repo), &["tag", "-a", "v1", "-m", "v1"]).unwrap();
        assert_eq!(remote_tag(repo, "origin", "v1").unwrap(), "absent");
        run(Some(repo), &["push", "-q", "origin", "v1"]).unwrap();
        assert_eq!(remote_tag(repo, "origin", "v1").unwrap(), "same");
        // Même nom, autre tag : refait en local.
        commit_file(repo, "b.txt", "b");
        run(Some(repo), &["tag", "-f", "-a", "v1", "-m", "v1 bis"]).unwrap();
        assert_eq!(remote_tag(repo, "origin", "v1").unwrap(), "other");
    }

    #[test]
    fn creates_on_github_and_gitlab() {
        let (url, requests) = crate::providers::tests::serve(vec![
            (201, r#"{"html_url":"https://github.com/o/r/releases/tag/v1.0.0"}"#),
            (201, r#"{"_links":{"self":"https://gitlab.com/o/r/-/releases/v1.0.0"}}"#),
        ]);
        let gh = create(Kind::GitHub, &url, "t", &req("o/r", true)).unwrap();
        assert_eq!(gh.url, "https://github.com/o/r/releases/tag/v1.0.0");
        assert!(gh.warnings.is_empty());
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /repos/o/r/releases "), "{r}");
        // Sans nom : celui du tag.
        assert!(r.contains(r#""name":"v1.0.0""#) && r.contains(r#""draft":true"#), "{r}");
        let gl = create(Kind::GitLab, &url, "t", &req("o/r", true)).unwrap();
        assert_eq!(gl.url, "https://gitlab.com/o/r/-/releases/v1.0.0");
        assert_eq!(gl.warnings, ["release_draft_unsupported"]);
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /projects/o%2Fr/releases "), "{r}");
        assert!(r.contains(r#""description":"Notes""#), "{r}");
    }

    #[test]
    fn lists_releases_on_github_and_gitlab() {
        let (url, requests) = crate::providers::tests::serve(vec![
            (
                200,
                r#"[{"tag_name":"v2.0.0","name":"","draft":true,"prerelease":false,"published_at":null,"created_at":"2026-11-17T09:30:00Z","html_url":"https://g/v2","author":{"login":"max"}},
                    {"tag_name":"v1.1.0-rc1","name":"RC","draft":false,"prerelease":true,"published_at":"2026-11-10T00:00:00Z","html_url":"https://g/rc"},
                    {"tag_name":"v1.0.0","name":"Première","draft":false,"prerelease":false,"published_at":"2026-11-01T00:00:00Z","html_url":"https://g/v1"}]"#,
            ),
            (200, r#"[{"tag_name":"v3","name":"Trois","released_at":"2030-01-01T00:00:00Z","upcoming_release":true,"_links":{"self":"https://gl/v3"},"author":{"username":"zoe"}}]"#),
        ]);
        let gh = list(Kind::GitHub, &url, "t", "o/r").unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/releases?per_page=30 "));
        assert_eq!(gh.iter().map(|r| (r.name.as_str(), r.state.as_str())).collect::<Vec<_>>(), [("v2.0.0", "draft"), ("RC", "prerelease"), ("Première", "published")]);
        assert_eq!((gh[0].at, gh[0].author.as_deref(), gh[2].url.as_str()), (Some(1_794_907_800), Some("max"), "https://g/v1"));
        let gl = list(Kind::GitLab, &url, "t", "o/r").unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /projects/o%2Fr/releases?per_page=30 "));
        assert_eq!((gl[0].state.as_str(), gl[0].url.as_str(), gl[0].author.as_deref()), ("upcoming", "https://gl/v3", Some("zoe")));
    }

    #[test]
    fn reads_a_release_on_github_and_gitlab() {
        let (url, requests) = crate::providers::tests::serve(vec![
            (
                200,
                r#"{"id":77,"tag_name":"v1.0.0","name":"Un","draft":false,"prerelease":true,"published_at":"2026-11-01T00:00:00Z","html_url":"https://github.com/o/r/releases/tag/v1.0.0","body":"- a","author":{"id":3,"login":"max","avatar_url":"https://a/3"},
                   "assets":[{"name":"app.msi","browser_download_url":"https://github.com/o/r/releases/download/v1.0.0/app.msi","size":2048,"download_count":12}]}"#,
            ),
            (
                200,
                r#"{"tag_name":"v2","name":"","description":null,"released_at":"2026-11-02T00:00:00Z","_links":{"self":"https://gl/r/v2"},"commit":{"id":"abc"},"author":{"id":5,"username":"zoe"},
                   "assets":{"links":[{"name":"bin","url":"https://gl/l","direct_asset_url":"https://gl/d"}],"sources":[{"format":"zip","url":"https://gl/s.zip"}]}}"#,
            ),
            (404, "{}"),
        ]);
        let gh = detail(Kind::GitHub, &url, "t", "o/r", "77").unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/releases/77 "));
        assert_eq!((gh.id.as_str(), gh.state.as_str(), gh.body.as_str(), gh.author.as_ref().map(|p| p.login.as_str())), ("77", "prerelease", "- a", Some("max")));
        assert!(gh.prerelease);
        assert_eq!(gh.assets[0], ReleaseAsset { name: "app.msi".into(), url: "https://github.com/o/r/releases/download/v1.0.0/app.msi".into(), size: Some(2048), downloads: Some(12), source: false });
        // Archives des sources, liens de la page web.
        assert_eq!(gh.assets.iter().filter(|a| a.source).map(|a| a.url.as_str()).collect::<Vec<_>>(), ["https://github.com/o/r/archive/refs/tags/v1.0.0.zip", "https://github.com/o/r/archive/refs/tags/v1.0.0.tar.gz"]);
        let gl = detail(Kind::GitLab, &url, "t", "g/p", "v2").unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/releases/v2 "));
        assert_eq!((gl.id.as_str(), gl.name.as_str(), gl.body.as_str(), gl.commit.as_deref()), ("v2", "v2", "", Some("abc")));
        assert_eq!(gl.assets.iter().map(|a| (a.name.as_str(), a.url.as_str(), a.source)).collect::<Vec<_>>(), [("bin", "https://gl/d", false), ("v2.zip", "https://gl/s.zip", true)]);
        assert_eq!(detail(Kind::GitHub, &url, "t", "o/r", "77").unwrap_err(), "release_not_found");
        // Un numéro GitHub, rien d'autre ne part dans l'URL.
        assert_eq!(detail(Kind::GitHub, &url, "t", "o/r", "../x").unwrap_err(), "release_not_found");
    }

    #[test]
    fn updates_and_deletes_a_release() {
        let (url, requests) = crate::providers::tests::serve(vec![
            (200, r#"{"id":77,"tag_name":"v1","name":null,"draft":false,"html_url":"https://g/r/releases/tag/v1"}"#),
            (200, r#"{"tag_name":"v2","name":"Deux","_links":{"self":"https://gl/v2"}}"#),
            (204, ""),
            (403, "{}"),
        ]);
        let edit = ReleaseEdit { name: " ".into(), body: "Notes".into(), draft: false, prerelease: false };
        let gh = update(Kind::GitHub, &url, "t", "o/r", "77", &edit).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PATCH /repos/o/r/releases/77 "), "{r}");
        assert!(!r.contains(r#""name""#) && r.contains(r#""draft":false"#), "{r}");
        assert_eq!(gh.name, "v1");
        update(Kind::GitLab, &url, "t", "g/p", "v2", &ReleaseEdit { name: "Deux".into(), ..edit.clone() }).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PUT /projects/g%2Fp/releases/v2 ") && r.contains(r#""description":"Notes""#), "{r}");
        delete(Kind::GitHub, &url, "t", "o/r", "77").unwrap();
        assert!(requests.recv().unwrap().starts_with("DELETE /repos/o/r/releases/77 "));
        assert_eq!(delete(Kind::GitHub, &url, "t", "o/r", "77").unwrap_err(), "pull_forbidden");
    }

    #[test]
    fn release_errors() {
        let (url, _r) = crate::providers::tests::serve(vec![
            (422, r#"{"errors":[{"code":"already_exists","field":"tag_name"}]}"#),
            (422, r#"{"message":"Validation Failed","errors":[{"field":"tag_name","code":"invalid"}]}"#),
            (403, "{}"),
        ]);
        assert_eq!(create(Kind::GitHub, &url, "t", &req("o/r", false)).unwrap_err(), "release_exists");
        assert_eq!(create(Kind::GitHub, &url, "t", &req("o/r", false)).unwrap_err(), "release_tag_missing");
        assert_eq!(create(Kind::GitHub, &url, "t", &req("o/r", false)).unwrap_err(), "pull_forbidden");
    }

    #[test]
    fn draft_lists_commits_since_the_previous_tag() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1");
        run(Some(p), &["tag", "v0.1.0"]).unwrap();
        commit_file(p, "a.txt", "2");
        run(Some(p), &["commit", "-q", "--amend", "-m", "feat: deux"]).unwrap();
        commit_file(p, "a.txt", "3");
        run(Some(p), &["commit", "-q", "--amend", "-m", "fix(ui): trois"]).unwrap();
        run(Some(p), &["tag", "-a", "v0.2.0", "-m", "deux"]).unwrap();
        let d = draft(p, "v0.2.0").unwrap();
        assert_eq!(d.previous.as_deref(), Some("v0.1.0"));
        assert_eq!(d.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["fix(ui): trois", "feat: deux"]);
        let first = draft(p, "v0.1.0").unwrap();
        assert_eq!(first.previous, None);
        assert_eq!(first.commits.len(), 1);
        assert_eq!(draft(p, "absent").unwrap_err(), "tag_not_found");
    }

    #[test]
    fn pulls_are_read_from_merge_commits() {
        let gh = pull_of_merge("Merge pull request #42 from o/feat/x", "Ajoute le rideau\n").unwrap();
        assert_eq!(gh, NotePull { number: 42, title: "Ajoute le rideau".into(), mark: "#".into() });
        let gl = pull_of_merge("Merge branch 'feat' into 'main'", "Corrige le fetch\n\nSee merge request g/p!7").unwrap();
        assert_eq!(gl, NotePull { number: 7, title: "Corrige le fetch".into(), mark: "!".into() });
        // Sans titre dans le corps : le sujet.
        assert_eq!(pull_of_merge("Merge pull request #3 from o/b", "").unwrap().title, "Merge pull request #3 from o/b");
        assert_eq!(pull_of_merge("Merge branch 'a'", "rien"), None);

        // Dans une vraie plage : le merge de la branche est lu, pas les autres commits.
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1");
        run(Some(p), &["tag", "v1.0.0"]).unwrap();
        run(Some(p), &["switch", "-q", "-c", "feat"]).unwrap();
        commit_file(p, "b.txt", "1");
        run(Some(p), &["switch", "-q", "-"]).unwrap();
        run(Some(p), &["merge", "-q", "--no-ff", "feat", "-m", "Merge pull request #5 from o/feat", "-m", "Nouvelle option"]).unwrap();
        run(Some(p), &["tag", "v1.1.0"]).unwrap();
        let d = draft(p, "v1.1.0").unwrap();
        assert_eq!(d.pulls, vec![NotePull { number: 5, title: "Nouvelle option".into(), mark: "#".into() }]);
    }
}
