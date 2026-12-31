//! Issues GitHub / GitLab d'un dépôt : liste (ouvertes, les miennes), détail avec commentaires,
//! et ce qu'on y fait depuis GitGR (créer, modifier, commenter, fermer, rouvrir, s'assigner, se
//! retirer), avec les modèles d'issue du dépôt.

use crate::providers::Kind;
use crate::pull_view::{iso_time, Comment};
use crate::git::run;
use crate::pulls::{check_repo, parse_label, parse_person, project, refused, request, show, text, Label, Method, Person};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IssueSummary {
    pub number: u64,
    pub title: String,
    /// `open` ou `closed`.
    pub state: String,
    pub author: Option<Person>,
    pub assignees: Vec<Person>,
    pub labels: Vec<Label>,
    pub comments: u64,
    pub url: String,
    pub updated: i64,
    /// Titre du jalon.
    pub milestone: Option<String>,
    /// Jalon tel que l'API l'attend pour le poser (numéro chez GitHub, identifiant chez GitLab).
    pub milestone_id: Option<u64>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    #[serde(flatten)]
    pub issue: IssueSummary,
    pub body: String,
    pub created: i64,
    pub comments_list: Vec<Comment>,
}

fn time_of(v: &Value) -> i64 {
    v.as_str().and_then(iso_time).unwrap_or(0)
}

fn summary(kind: Kind, v: &Value) -> Option<IssueSummary> {
    let (number, state, url, comments) = match kind {
        Kind::GitHub => {
            // L'API des issues de GitHub rend aussi les PR : écartées.
            if !v["pull_request"].is_null() {
                return None;
            }
            (v["number"].as_u64()?, v["state"].as_str().unwrap_or("open"), v["html_url"].as_str().unwrap_or(""), v["comments"].as_u64().unwrap_or(0))
        }
        Kind::GitLab => (
            v["iid"].as_u64()?,
            if v["state"].as_str() == Some("closed") { "closed" } else { "open" },
            v["web_url"].as_str().unwrap_or(""),
            v["user_notes_count"].as_u64().unwrap_or(0),
        ),
    };
    let people = |a: &Value| a.as_array().map(|x| x.iter().filter_map(|p| parse_person(kind, p)).collect()).unwrap_or_default();
    Some(IssueSummary {
        number,
        title: v["title"].as_str().unwrap_or("").to_string(),
        state: state.into(),
        author: parse_person(kind, &v[if kind == Kind::GitHub { "user" } else { "author" }]),
        assignees: people(&v["assignees"]),
        labels: v["labels"].as_array().map(|a| a.iter().filter_map(parse_label).collect()).unwrap_or_default(),
        comments,
        url: url.to_string(),
        updated: time_of(&v["updated_at"]),
        milestone: text(&v["milestone"], "title"),
        milestone_id: v["milestone"][if kind == Kind::GitHub { "number" } else { "id" }].as_u64(),
    })
}

fn get(kind: Kind, api: &str, path: &str, token: &str) -> Result<Value, String> {
    let r = request(kind, api, path, token, Method::Get)?;
    if !(200..300).contains(&r.status) {
        return Err(refused(r.status));
    }
    Ok(r.json)
}

/// Issues du dépôt (100 au plus, les plus récemment modifiées d'abord), ouvertes ou fermées
/// (`closed`) ; `assignee` : seulement celles de ce login ; `mentioned` : celles où ce login est
/// mentionné (GitHub : filtre exact ; GitLab n'en a pas : « @login » cherché dans le titre et la
/// description, les commentaires ne sont pas lus).
pub fn list(kind: Kind, api: &str, token: &str, repo: &str, assignee: Option<&str>, mentioned: Option<&str>, closed: bool) -> Result<Vec<IssueSummary>, String> {
    check_repo(repo)?;
    let who = |key: &str| assignee.map(|a| format!("&{key}={}", crate::pulls::enc(a))).unwrap_or_default();
    let mention = |key: &str, at: &str| mentioned.map(|m| format!("&{key}={}", crate::pulls::enc(&format!("{at}{m}")))).unwrap_or_default();
    let path = match kind {
        Kind::GitHub => format!(
            "{}/issues?state={}&sort=updated&per_page=100{}{}",
            project(kind, repo),
            if closed { "closed" } else { "open" },
            who("assignee"),
            mention("mentioned", "")
        ),
        Kind::GitLab => format!(
            "{}/issues?state={}&order_by=updated_at&with_labels_details=true&per_page=100{}{}",
            project(kind, repo),
            if closed { "closed" } else { "opened" },
            who("assignee_username"),
            mention("search", "@")
        ),
    };
    let v = get(kind, api, &path, token)?;
    Ok(v.as_array().map(|a| a.iter().filter_map(|i| summary(kind, i)).collect()).unwrap_or_default())
}

/// Une issue, avec ses commentaires (sans les notes système de GitLab).
pub fn detail(kind: Kind, api: &str, token: &str, repo: &str, number: u64) -> Result<IssueDetail, String> {
    check_repo(repo)?;
    let base = format!("{}/issues/{number}", project(kind, repo));
    let v = get(kind, api, &format!("{base}{}", if kind == Kind::GitLab { "?with_labels_details=true" } else { "" }), token)?;
    let issue = summary(kind, &v).ok_or("issue_not_found")?;
    let notes = match kind {
        Kind::GitHub => get(kind, api, &format!("{base}/comments?per_page=100"), token)?,
        Kind::GitLab => get(kind, api, &format!("{base}/notes?sort=asc&order_by=created_at&per_page=100"), token)?,
    };
    let comments_list = notes
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|n| !n["system"].as_bool().unwrap_or(false))
                .map(|n| Comment {
                    suggestions: Vec::new(),
                    id: n["id"].to_string(),
                    author: parse_person(kind, &n[if kind == Kind::GitHub { "user" } else { "author" }]),
                    body: n["body"].as_str().unwrap_or("").to_string(),
                    at: time_of(&n["created_at"]),
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(IssueDetail {
        body: text(&v, if kind == Kind::GitHub { "body" } else { "description" }).unwrap_or_default(),
        created: time_of(&v["created_at"]),
        issue,
        comments_list,
    })
}

#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum IssueAction {
    Comment { body: String },
    Close,
    Reopen,
    /// S'assigner (le login du compte), sans retirer les autres assignés.
    Assign { login: String },
    /// Se retirer des assignés (le login du compte), sans toucher aux autres.
    Unassign { login: String },
    /// Titre, description, assignés et étiquettes, d'un bloc (les listes remplacent celles de
    /// l'issue).
    Edit {
        title: String,
        body: String,
        #[serde(default)]
        assignees: Vec<Person>,
        #[serde(default)]
        labels: Vec<String>,
        /// Jalon : absent, inchangé ; `null`, retiré ; sinon celui-ci (cf. `Milestone::id`).
        #[serde(default, deserialize_with = "present")]
        milestone: Option<Option<u64>>,
    },
    /// Supprimer l'issue (GitLab : propriétaire du projet ; GitHub : administrateur du dépôt,
    /// par GraphQL, l'API REST ne le permet pas).
    Delete,
}

/// Un champ présent (même `null`) devient `Some` : distingue « retirer » de « ne pas toucher ».
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<u64>>, D::Error> {
    Option::<u64>::deserialize(d).map(Some)
}

/// Ce qu'on fait sur une issue ; une action refusée par le provider rend `issue_forbidden`.
pub fn act(kind: Kind, api: &str, token: &str, repo: &str, number: u64, action: &IssueAction) -> Result<(), String> {
    check_repo(repo)?;
    let base = format!("{}/issues/{number}", project(kind, repo));
    if matches!(action, IssueAction::Delete) {
        return delete(kind, api, token, &base);
    }
    let (path, body, method) = match (kind, action) {
        (_, IssueAction::Delete) => unreachable!(),
        (_, IssueAction::Comment { body }) => {
            let body = body.trim();
            if body.is_empty() {
                return Err("comment_empty".into());
            }
            let path = if kind == Kind::GitHub { format!("{base}/comments") } else { format!("{base}/notes") };
            (path, json!({ "body": body }), "post")
        }
        (Kind::GitHub, IssueAction::Close) => (base, json!({ "state": "closed" }), "patch"),
        (Kind::GitHub, IssueAction::Reopen) => (base, json!({ "state": "open" }), "patch"),
        (Kind::GitLab, IssueAction::Close) => (base, json!({ "state_event": "close" }), "put"),
        (Kind::GitLab, IssueAction::Reopen) => (base, json!({ "state_event": "reopen" }), "put"),
        (Kind::GitHub, IssueAction::Assign { login }) => (format!("{base}/assignees"), json!({ "assignees": [login] }), "post"),
        (Kind::GitHub, IssueAction::Unassign { login }) => (format!("{base}/assignees"), json!({ "assignees": [login] }), "delete"),
        (Kind::GitLab, IssueAction::Assign { .. } | IssueAction::Unassign { .. }) => {
            // GitLab remplace la liste entière : celle de l'issue, avec ou sans le compte du token
            // (l'interface ne connaît que son login).
            let me = get(kind, api, "/user", token)?["id"].as_u64().ok_or("provider_unexpected")?;
            let mut ids: Vec<u64> = get(kind, api, &base, token)?["assignees"].as_array().map(|a| a.iter().filter_map(|p| p["id"].as_u64()).collect()).unwrap_or_default();
            ids.retain(|&id| id != me);
            if matches!(action, IssueAction::Assign { .. }) {
                ids.push(me);
            }
            (base, json!({ "assignee_ids": ids }), "put")
        }
        (_, IssueAction::Edit { title, body, assignees, labels, milestone }) => {
            let title = title.trim();
            if title.is_empty() {
                return Err("issue_title_missing".into());
            }
            let mut edit = match kind {
                Kind::GitHub => json!({ "title": title, "body": body, "assignees": logins(assignees), "labels": labels }),
                // Liste vide : `[0]` retire tout le monde (une liste vide n'est pas comprise partout).
                Kind::GitLab => json!({ "title": title, "description": body, "assignee_ids": if assignees.is_empty() { vec![0] } else { ids(assignees) }, "labels": labels.join(",") }),
            };
            // Jalon retiré : `null` chez GitHub, `0` chez GitLab.
            if let Some(m) = milestone {
                match kind {
                    Kind::GitHub => edit["milestone"] = json!(m),
                    Kind::GitLab => edit["milestone_id"] = json!(m.unwrap_or(0)),
                }
            }
            (base, edit, if kind == Kind::GitHub { "patch" } else { "put" })
        }
    };
    let method = match method {
        "post" => Method::Post(&body),
        "delete" => Method::DeleteWith(&body),
        "patch" => Method::Patch(&body),
        _ => Method::Put(&body),
    };
    let r = request(kind, api, &path, token, method)?;
    match r.status {
        200..=299 => Ok(()),
        403 | 404 => Err("issue_forbidden".into()),
        s => Err(refused(s)),
    }
}

/// Suppression : `DELETE` chez GitLab, mutation `deleteIssue` chez GitHub (par l'identifiant
/// global de l'issue). Pas le droit : `issue_delete_forbidden`.
fn delete(kind: Kind, api: &str, token: &str, base: &str) -> Result<(), String> {
    let forbidden = || Err("issue_delete_forbidden".to_string());
    match kind {
        Kind::GitLab => {
            let r = request(kind, api, base, token, Method::Delete)?;
            match r.status {
                200..=299 => Ok(()),
                403 | 404 => forbidden(),
                s => Err(refused(s)),
            }
        }
        Kind::GitHub => {
            let node = get(kind, api, base, token)?["node_id"].as_str().ok_or("provider_unexpected")?.to_string();
            // GraphQL : `/graphql` sur api.github.com, `/api/graphql` sur GitHub Enterprise (`/api/v3`).
            let root = api.trim_end_matches('/');
            let root = root.strip_suffix("/v3").unwrap_or(root);
            let query = json!({ "query": "mutation($id: ID!) { deleteIssue(input: {issueId: $id}) { clientMutationId } }", "variables": { "id": node } });
            let r = request(kind, root, "/graphql", token, Method::Post(&query))?;
            match r.status {
                // Refus dans la réponse (`errors`), avec un statut 200.
                200..=299 if r.json["errors"].as_array().is_some_and(|e| !e.is_empty()) => forbidden(),
                200..=299 => Ok(()),
                401 | 403 | 404 => forbidden(),
                s => Err(refused(s)),
            }
        }
    }
}

fn logins(people: &[Person]) -> Vec<String> {
    people.iter().map(|p| p.login.clone()).collect()
}

fn ids(people: &[Person]) -> Vec<u64> {
    people.iter().map(|p| p.id).collect()
}

/// Demande de création, telle que l'interface la remplit.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NewIssue {
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub assignees: Vec<Person>,
    /// Noms des étiquettes.
    #[serde(default)]
    pub labels: Vec<String>,
    /// Jalon (cf. `Milestone::id`).
    #[serde(default)]
    pub milestone: Option<u64>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreatedIssue {
    pub number: u64,
    pub url: String,
}

/// Crée l'issue, avec ses assignés et étiquettes ; un refus du provider rend `issue_forbidden`
/// (pas le droit, ou issues désactivées sur le dépôt).
pub fn create(kind: Kind, api: &str, token: &str, repo: &str, issue: &NewIssue) -> Result<CreatedIssue, String> {
    check_repo(repo)?;
    let title = issue.title.trim();
    if title.is_empty() {
        return Err("issue_title_missing".into());
    }
    let mut body = match kind {
        Kind::GitHub => json!({ "title": title, "body": issue.body }),
        Kind::GitLab => json!({ "title": title, "description": issue.body }),
    };
    if !issue.assignees.is_empty() {
        match kind {
            Kind::GitHub => body["assignees"] = logins(&issue.assignees).into(),
            Kind::GitLab => body["assignee_ids"] = ids(&issue.assignees).into(),
        }
    }
    if !issue.labels.is_empty() {
        body["labels"] = match kind {
            Kind::GitHub => issue.labels.clone().into(),
            Kind::GitLab => issue.labels.join(",").into(),
        };
    }
    if let Some(m) = issue.milestone {
        body[if kind == Kind::GitHub { "milestone" } else { "milestone_id" }] = m.into();
    }
    let r = request(kind, api, &format!("{}/issues", project(kind, repo)), token, Method::Post(&body))?;
    match r.status {
        200..=299 => {
            let (number, url) = match kind {
                Kind::GitHub => (r.json["number"].as_u64(), r.json["html_url"].as_str()),
                Kind::GitLab => (r.json["iid"].as_u64(), r.json["web_url"].as_str()),
            };
            Ok(CreatedIssue { number: number.ok_or("provider_unexpected")?, url: url.unwrap_or_default().to_string() })
        }
        403 | 404 | 410 => Err("issue_forbidden".into()),
        s => Err(refused(s)),
    }
}

/// Modèle d'issue du dépôt.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IssueTemplate {
    /// Nom affiché : `name` de l'en-tête (GitHub), sinon le nom du fichier sans `.md`.
    pub name: String,
    /// Description, sans l'en-tête.
    pub body: String,
    /// Titre proposé (`title` de l'en-tête GitHub, souvent un préfixe comme « [Bug] »).
    pub title: String,
    /// Étiquettes proposées (`labels` de l'en-tête GitHub).
    pub labels: Vec<String>,
}

const GITHUB_ISSUE_TEMPLATES: &str = ".github/ISSUE_TEMPLATE/";
const GITLAB_ISSUE_TEMPLATES: &str = ".gitlab/issue_templates/";

/// Valeur d'une clé de l'en-tête YAML, sans guillemets.
fn unquote(v: &str) -> String {
    let v = v.trim();
    let v = v.strip_prefix('"').and_then(|x| x.strip_suffix('"')).or_else(|| v.strip_prefix('\'').and_then(|x| x.strip_suffix('\''))).unwrap_or(v);
    v.trim().to_string()
}

/// Sépare l'en-tête (`---` … `---`) d'un modèle GitHub : nom, titre, étiquettes, puis le corps.
/// Seules les formes simples de YAML sont lues (`clé: valeur`, liste `[a, b]`, `a, b` ou `- a`).
fn front_matter(text: &str) -> (Option<String>, String, Vec<String>, String) {
    let Some(rest) = text.strip_prefix("---").filter(|r| r.starts_with('\n') || r.starts_with("\r\n")) else {
        return (None, String::new(), Vec::new(), text.to_string());
    };
    let Some(end) = rest.find("\n---") else { return (None, String::new(), Vec::new(), text.to_string()) };
    let head = &rest[..end];
    let body = rest[end + 4..].trim_start_matches(['\r', '\n']).trim_end().to_string();
    let (mut name, mut title, mut labels) = (None, String::new(), Vec::new());
    let mut in_labels = false;
    for line in head.lines() {
        let trimmed = line.trim();
        if in_labels {
            if let Some(item) = trimmed.strip_prefix("- ") {
                labels.push(unquote(item));
                continue;
            }
            in_labels = false;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        let value = value.trim();
        match key.trim() {
            "name" => name = Some(unquote(value)).filter(|n| !n.is_empty()),
            "title" => title = unquote(value),
            "labels" if value.is_empty() => in_labels = true,
            "labels" => {
                let list = value.trim_start_matches('[').trim_end_matches(']');
                labels.extend(list.split(',').map(unquote).filter(|l| !l.is_empty()));
            }
            _ => {}
        }
    }
    (name, title, labels, body)
}

/// Texte d'une valeur YAML (chaîne, nombre…), vide sinon.
fn yaml_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

/// Liste de noms (`[a, b]` ou `"a, b"`).
fn yaml_list(v: &Value) -> Vec<String> {
    match v {
        Value::Array(a) => a.iter().map(yaml_text).filter(|x| !x.is_empty()).collect(),
        Value::String(s) => s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect(),
        _ => Vec::new(),
    }
}

/// Formulaire d'issue GitHub (`.yml`) mis en Markdown comme GitHub le fait à l'envoi : un titre
/// `### Libellé` par champ, suivi de sa valeur par défaut ; cases à cocher en liste `- [ ]` ;
/// choix d'une liste en commentaire (`<!-- a | b -->`). Les blocs `markdown` (texte d'aide du
/// formulaire) ne sont pas repris. `None` : pas un formulaire (pas de `body`).
fn form_template(text: &str, stem: &str) -> Option<IssueTemplate> {
    let v: Value = serde_norway::from_str(text).ok()?;
    let items = v["body"].as_array()?;
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let a = &item["attributes"];
        let label = yaml_text(&a["label"]);
        let section = match item["type"].as_str().unwrap_or("") {
            "textarea" | "input" => {
                let value = yaml_text(&a["value"]);
                format!("### {label}\n\n{value}").trim_end().to_string()
            }
            "dropdown" => {
                let options = yaml_list(&a["options"]).join(" | ");
                format!("### {label}\n\n<!-- {options} -->")
            }
            "checkboxes" => {
                let boxes: Vec<String> = a["options"].as_array().into_iter().flatten().map(|o| format!("- [ ] {}", yaml_text(&o["label"]))).collect();
                format!("### {label}\n\n{}", boxes.join("\n"))
            }
            _ => continue,
        };
        out.push(section);
    }
    let name = yaml_text(&v["name"]);
    Some(IssueTemplate {
        name: if name.is_empty() { stem.to_string() } else { name },
        body: out.join("\n\n"),
        title: yaml_text(&v["title"]),
        labels: yaml_list(&v["labels"]),
    })
}

/// Modèles d'issue du dépôt, lus sur la branche par défaut du remote (`remote/HEAD`), sinon sur
/// HEAD : Markdown, et formulaires YAML de GitHub (cf. [`form_template`] ; `config.yml` écarté).
pub fn templates(path: &Path, kind: Kind, remote: Option<&str>) -> Vec<IssueTemplate> {
    let remote_head = remote.filter(|r| !r.is_empty() && !r.starts_with('-') && !r.contains("..")).map(|r| format!("refs/remotes/{r}/HEAD"));
    let rev = remote_head.filter(|r| run(Some(path), &["rev-parse", "--verify", "-q", &format!("{r}^{{commit}}")]).is_ok()).unwrap_or_else(|| "HEAD".into());
    let dir = if kind == Kind::GitHub { GITHUB_ISSUE_TEMPLATES } else { GITLAB_ISSUE_TEMPLATES };
    // `-z` : noms accentués tels quels (sans les guillemets de `core.quotePath`).
    let Ok(names) = run(Some(path), &["ls-tree", "-z", "--name-only", &rev, dir]) else { return Vec::new() };
    let mut out: Vec<IssueTemplate> = names
        .split(' ')
        .filter_map(|file| {
            let lower = file.to_lowercase();
            let base = lower.rsplit('/').next().unwrap_or(&lower);
            let yaml = kind == Kind::GitHub && (base.ends_with(".yml") || base.ends_with(".yaml")) && base != "config.yml" && base != "config.yaml";
            if !yaml && !lower.ends_with(".md") {
                return None;
            }
            let text = show(path, &rev, file)?;
            let stem = file.rsplit('/').next().unwrap_or(file);
            let stem = stem[..stem.rfind('.').unwrap_or(stem.len())].to_string();
            if yaml {
                return form_template(&text, &stem);
            }
            let (name, title, labels, body) = if kind == Kind::GitHub { front_matter(&text) } else { (None, String::new(), Vec::new(), text) };
            Some(IssueTemplate { name: name.unwrap_or(stem), body, title, labels })
        })
        .collect();
    out.sort_by_key(|t| t.name.to_lowercase());
    out
}

/// Nom de branche proposé pour une issue : `12-titre-court` (minuscules, sans accents ni signes,
/// six mots au plus), avec un préfixe éventuel (`feature/`).
pub fn branch_name(number: u64, title: &str, prefix: &str) -> String {
    let words: Vec<String> = title
        .chars()
        .map(|c| match c {
            'à' | 'â' | 'ä' | 'À' | 'Â' | 'Ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => 'e',
            'î' | 'ï' | 'Î' | 'Ï' => 'i',
            'ô' | 'ö' | 'Ô' | 'Ö' => 'o',
            'ù' | 'û' | 'ü' | 'Ù' | 'Û' | 'Ü' => 'u',
            'ç' | 'Ç' => 'c',
            c => c,
        })
        .collect::<String>()
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(6)
        .map(str::to_string)
        .collect();
    let slug = words.join("-");
    let name = if slug.is_empty() { number.to_string() } else { format!("{number}-{slug}") };
    format!("{prefix}{name}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::tests::serve;

    #[test]
    fn lists_github_issues_without_pull_requests() {
        let (url, requests) = serve(vec![(
            200,
            r#"[{"number":3,"title":"Bug","state":"open","user":{"login":"max"},"assignees":[{"login":"camille"}],"labels":[{"name":"bug","color":"D73A4A"}],"comments":2,"html_url":"https://g/o/r/issues/3","updated_at":"2026-11-28T08:00:00Z"},
               {"number":4,"title":"PR","state":"open","pull_request":{"url":"x"},"user":{"login":"max"}}]"#,
        )]);
        let list = list(Kind::GitHub, &url, "t", "o/r", Some("camille"), None, false).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/issues?state=open&sort=updated&per_page=100&assignee=camille "));
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].number, list[0].comments, list[0].labels[0].color.as_deref()), (3, 2, Some("d73a4a")));
    }

    #[test]
    fn mentioned_filter_on_github_and_gitlab() {
        let (url, requests) = serve(vec![(200, "[]"), (200, "[]")]);
        list(Kind::GitHub, &url, "t", "o/r", None, Some("camille"), false).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/issues?state=open&sort=updated&per_page=100&mentioned=camille "));
        // GitLab : pas de filtre de mention, « @login » cherché dans le titre et la description.
        list(Kind::GitLab, &url, "t", "g/p", None, Some("camille"), false).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/issues?state=opened&order_by=updated_at&with_labels_details=true&per_page=100&search=%40camille "));
    }

    #[test]
    fn lists_closed_issues() {
        let (url, requests) = serve(vec![(200, "[]"), (200, "[]")]);
        list(Kind::GitHub, &url, "t", "o/r", None, None, true).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/issues?state=closed&"));
        list(Kind::GitLab, &url, "t", "g/p", None, None, true).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/issues?state=closed&"));
    }

    #[test]
    fn gitlab_detail_skips_system_notes_and_closes() {
        let (url, requests) = serve(vec![
            (200, r#"{"iid":5,"title":"Lent","state":"opened","author":{"username":"camille","state":"active"},"description":"Trop lent","assignees":[],"labels":[],"user_notes_count":1,"web_url":"w","created_at":"2026-11-27T08:00:00Z","milestone":{"title":"v1"}}"#),
            (200, r#"[{"id":1,"body":"assigned to @max","system":true,"author":{"username":"bot","state":"active"}},{"id":2,"body":"Je regarde","system":false,"author":{"username":"max","state":"active"},"created_at":"2026-11-28T08:00:00Z"}]"#),
            (200, "{}"),
        ]);
        let d = detail(Kind::GitLab, &url, "t", "g/p", 5).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/issues/5?with_labels_details=true "));
        requests.recv().unwrap();
        assert_eq!((d.body.as_str(), d.issue.milestone.as_deref(), d.comments_list.len()), ("Trop lent", Some("v1"), 1));
        assert_eq!(d.comments_list[0].body, "Je regarde");
        act(Kind::GitLab, &url, "t", "g/p", 5, &IssueAction::Close).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PUT /projects/g%2Fp/issues/5 ") && r.contains(r#""state_event":"close""#), "{r}");
    }

    #[test]
    fn gitlab_assign_keeps_the_others() {
        let (url, requests) = serve(vec![
            (200, r#"{"id":7,"username":"camille"}"#),
            (200, r#"{"iid":5,"assignees":[{"id":3,"username":"max"}]}"#),
            (200, "{}"),
            (200, r#"{"id":7,"username":"camille"}"#),
            (200, r#"{"iid":5,"assignees":[{"id":3,"username":"max"},{"id":7,"username":"camille"}]}"#),
            (200, "{}"),
        ]);
        act(Kind::GitLab, &url, "t", "g/p", 5, &IssueAction::Assign { login: "camille".into() }).unwrap();
        requests.recv().unwrap();
        requests.recv().unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PUT /projects/g%2Fp/issues/5 ") && r.contains(r#""assignee_ids":[3,7]"#), "{r}");
        act(Kind::GitLab, &url, "t", "g/p", 5, &IssueAction::Unassign { login: "camille".into() }).unwrap();
        requests.recv().unwrap();
        requests.recv().unwrap();
        let r = requests.recv().unwrap();
        assert!(r.contains(r#""assignee_ids":[3]"#), "{r}");
    }

    #[test]
    fn github_unassign_deletes() {
        let (url, requests) = serve(vec![(200, "{}")]);
        act(Kind::GitHub, &url, "t", "o/r", 5, &IssueAction::Unassign { login: "camille".into() }).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("DELETE /repos/o/r/issues/5/assignees ") && r.contains(r#""assignees":["camille"]"#), "{r}");
    }

    fn person(id: u64, login: &str) -> Person {
        Person { id, login: login.into(), name: None, avatar: None }
    }

    #[test]
    fn creates_on_github_and_gitlab() {
        let (url, requests) = serve(vec![
            (201, r#"{"number":9,"html_url":"https://g/o/r/issues/9"}"#),
            (201, r#"{"iid":4,"web_url":"https://l/g/p/-/issues/4"}"#),
            (410, r#"{"message":"Issues are disabled for this repo"}"#),
        ]);
        let new = NewIssue { title: " Bug ".into(), body: "Corps".into(), assignees: vec![person(7, "camille")], labels: vec!["bug".into(), "ui".into()], milestone: Some(3) };
        assert_eq!(create(Kind::GitHub, &url, "t", "o/r", &new).unwrap(), CreatedIssue { number: 9, url: "https://g/o/r/issues/9".into() });
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /repos/o/r/issues ") && r.contains(r#""title":"Bug""#) && r.contains(r#""assignees":["camille"]"#) && r.contains(r#""labels":["bug","ui"]"#) && r.contains(r#""milestone":3"#), "{r}");
        assert_eq!(create(Kind::GitLab, &url, "t", "g/p", &new).unwrap().number, 4);
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /projects/g%2Fp/issues ") && r.contains(r#""description":"Corps""#) && r.contains(r#""assignee_ids":[7]"#) && r.contains(r#""labels":"bug,ui""#) && r.contains(r#""milestone_id":3"#), "{r}");
        assert_eq!(create(Kind::GitHub, &url, "t", "o/r", &new).unwrap_err(), "issue_forbidden");
        let blank = NewIssue { title: "  ".into(), body: String::new(), assignees: vec![], labels: vec![], milestone: None };
        assert_eq!(create(Kind::GitHub, "http://127.0.0.1:9", "t", "o/r", &blank).unwrap_err(), "issue_title_missing");
    }

    #[test]
    fn edits_in_one_request() {
        let (url, requests) = serve(vec![(200, "{}"), (200, "{}")]);
        let edit = IssueAction::Edit { title: "T".into(), body: "D".into(), assignees: vec![person(7, "camille")], labels: vec!["a".into(), "b".into()], milestone: Some(Some(3)) };
        act(Kind::GitHub, &url, "t", "o/r", 5, &edit).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PATCH /repos/o/r/issues/5 ") && r.contains(r#""body":"D""#) && r.contains(r#""assignees":["camille"]"#) && r.contains(r#""labels":["a","b"]"#) && r.contains(r#""milestone":3"#), "{r}");
        let clear = IssueAction::Edit { title: "T".into(), body: "D".into(), assignees: vec![], labels: vec![], milestone: Some(None) };
        act(Kind::GitLab, &url, "t", "g/p", 5, &clear).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PUT /projects/g%2Fp/issues/5 ") && r.contains(r#""assignee_ids":[0]"#) && r.contains(r#""labels":"""#) && r.contains(r#""description":"D""#) && r.contains(r#""milestone_id":0"#), "{r}");
        // Sans `milestone` dans la demande : le jalon n'est pas touché.
        let keep: IssueAction = serde_json::from_str(r#"{"type":"edit","title":"T","body":"D"}"#).unwrap();
        assert!(matches!(keep, IssueAction::Edit { milestone: None, .. }));
        let gone: IssueAction = serde_json::from_str(r#"{"type":"edit","title":"T","body":"D","milestone":null}"#).unwrap();
        assert!(matches!(gone, IssueAction::Edit { milestone: Some(None), .. }));
        let blank = IssueAction::Edit { title: " ".into(), body: String::new(), assignees: vec![], labels: vec![], milestone: None };
        assert_eq!(act(Kind::GitLab, "http://127.0.0.1:9", "t", "g/p", 5, &blank).unwrap_err(), "issue_title_missing");
    }

    #[test]
    fn deletes_on_gitlab_and_github() {
        let (url, requests) = serve(vec![
            (204, ""),
            (200, r#"{"number":5,"node_id":"I_abc"}"#),
            (200, r#"{"data":{"deleteIssue":{"clientMutationId":null}}}"#),
            (200, r#"{"number":5,"node_id":"I_abc"}"#),
            (200, r#"{"errors":[{"type":"FORBIDDEN","message":"no"}]}"#),
        ]);
        act(Kind::GitLab, &url, "t", "g/p", 5, &IssueAction::Delete).unwrap();
        assert!(requests.recv().unwrap().starts_with("DELETE /projects/g%2Fp/issues/5 "));
        act(Kind::GitHub, &url, "t", "o/r", 5, &IssueAction::Delete).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/issues/5 "));
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /graphql ") && r.contains("deleteIssue") && r.contains(r#""id":"I_abc""#), "{r}");
        assert_eq!(act(Kind::GitHub, &url, "t", "o/r", 5, &IssueAction::Delete).unwrap_err(), "issue_delete_forbidden");
    }

    #[test]
    fn reads_github_front_matter() {
        let (name, title, labels, body) = front_matter("---\nname: Signaler un bug\nabout: Quelque chose ne marche pas\ntitle: \"[Bug] \"\nlabels: bug, 'à trier'\n---\n\n## Étapes\n");
        assert_eq!((name.as_deref(), title.as_str(), labels, body.as_str()), (Some("Signaler un bug"), "[Bug]", vec!["bug".to_string(), "à trier".to_string()], "## Étapes"));
        let (_, _, labels, _) = front_matter("---\nname: X\nlabels:\n  - bug\n  - \"ui\"\nassignees: max\n---\nCorps");
        assert_eq!(labels, ["bug", "ui"]);
        assert_eq!(front_matter("## Sans en-tête").3, "## Sans en-tête");
    }

    #[test]
    fn lists_issue_templates() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        run(Some(p), &["init", "-q", "-b", "main"]).unwrap();
        std::fs::create_dir_all(p.join(".github/ISSUE_TEMPLATE")).unwrap();
        std::fs::create_dir_all(p.join(".gitlab/issue_templates")).unwrap();
        std::fs::write(p.join(".github/ISSUE_TEMPLATE/bug.md"), "---\nname: Bug\nlabels: [bug]\n---\n## Étapes\n").unwrap();
        std::fs::write(p.join(".github/ISSUE_TEMPLATE/config.yml"), "blank_issues_enabled: false\n").unwrap();
        std::fs::write(
            p.join(".github/ISSUE_TEMPLATE/idee.yml"),
            "name: Proposer une idée\ntitle: \"[Idée] \"\nlabels: [idée, à trier]\nbody:\n  - type: markdown\n    attributes:\n      value: Merci !\n  - type: textarea\n    id: besoin\n    attributes:\n      label: Le besoin\n  - type: input\n    attributes:\n      label: Version\n      value: \"0.3\"\n  - type: dropdown\n    attributes:\n      label: Plateforme\n      options: [Windows, Linux]\n  - type: checkboxes\n    attributes:\n      label: Vérifications\n      options:\n        - label: J'ai cherché les doublons\n",
        )
        .unwrap();
        std::fs::write(p.join(".gitlab/issue_templates/Idée.md"), "## Idée\n").unwrap();
        run(Some(p), &["add", "."]).unwrap();
        run(Some(p), &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "m"]).unwrap();
        let gh = templates(p, Kind::GitHub, Some("origin"));
        assert_eq!(gh.len(), 2);
        assert_eq!(gh[0], IssueTemplate { name: "Bug".into(), body: "## Étapes".into(), title: String::new(), labels: vec!["bug".into()] });
        assert_eq!(
            gh[1],
            IssueTemplate {
                name: "Proposer une idée".into(),
                body: "### Le besoin\n\n### Version\n\n0.3\n\n### Plateforme\n\n<!-- Windows | Linux -->\n\n### Vérifications\n\n- [ ] J'ai cherché les doublons".into(),
                title: "[Idée]".into(),
                labels: vec!["idée".into(), "à trier".into()],
            }
        );
        // GitLab n'a pas de formulaires : les `.yml` ne sont pas lus.
        assert!(templates(p, Kind::GitLab, None).iter().all(|t| t.name != "Proposer une idée"));
        let gl = templates(p, Kind::GitLab, None);
        assert_eq!((gl.len(), gl[0].name.as_str(), gl[0].body.as_str()), (1, "Idée", "## Idée"));
    }

    #[test]
    fn proposes_branch_names() {
        assert_eq!(branch_name(12, "Écran d'accueil : trop lent !", ""), "12-ecran-d-accueil-trop-lent");
        assert_eq!(branch_name(3, "a b c d e f g h", "feature/"), "feature/3-a-b-c-d-e-f");
        assert_eq!(branch_name(7, "!!!", ""), "7");
    }
}
