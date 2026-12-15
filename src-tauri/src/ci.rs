//! Exécutions de CI d'un dépôt (toutes, pas seulement celles des PR / MR) : workflows GitHub
//! Actions, pipelines GitLab ; relance des jobs en échec.

use crate::providers::Kind;
use crate::pulls::{check_ref, check_repo, enc, project, refused, request, Method};
use serde::Serialize;
use serde_json::{json, Value};

/// Exécutions lues au plus (une page).
const PER_PAGE: u32 = 50;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiRun {
    pub id: u64,
    /// Numéro de l'exécution dans son workflow (GitHub `run_number`, « CI #437 ») ; GitLab : aucun
    /// (le pipeline se nomme par son identifiant).
    pub number: Option<u64>,
    /// Workflow (GitHub) ; « Pipeline #id » côté interface pour GitLab (vide ici).
    pub name: String,
    /// Titre de l'exécution (message du commit, de la PR) quand le provider le donne.
    pub title: Option<String>,
    /// `success`, `failure`, `running`, `pending`, `canceled`, `skipped`, `manual`, `neutral`.
    pub state: String,
    pub branch: Option<String>,
    pub sha: String,
    /// Déclencheur : `push`, `pull_request`, `schedule`, `workflow_dispatch`, `web`, `merge_request_event`…
    pub event: Option<String>,
    pub url: Option<String>,
    /// Création (secondes Unix).
    pub created: i64,
    /// Dernière mise à jour (secondes Unix).
    pub updated: i64,
}

fn time_of(v: &Value) -> i64 {
    v.as_str().and_then(crate::pull_view::iso_time).unwrap_or(0)
}

fn gh_state(status: &str, conclusion: Option<&str>) -> &'static str {
    match status {
        "completed" => match conclusion.unwrap_or("") {
            "success" => "success",
            "failure" | "timed_out" | "startup_failure" => "failure",
            "cancelled" => "canceled",
            "skipped" => "skipped",
            "action_required" => "manual",
            _ => "neutral",
        },
        "in_progress" => "running",
        _ => "pending",
    }
}

fn gl_state(status: &str) -> &'static str {
    match status {
        "success" => "success",
        "failed" => "failure",
        "running" => "running",
        "canceled" | "canceling" => "canceled",
        "skipped" => "skipped",
        "manual" => "manual",
        "created" | "waiting_for_resource" | "preparing" | "pending" | "scheduled" | "waiting_for_callback" => "pending",
        _ => "neutral",
    }
}

fn parse_github(v: &Value) -> Vec<CiRun> {
    v["workflow_runs"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|r| {
                    Some(CiRun {
                        id: r["id"].as_u64()?,
                        number: r["run_number"].as_u64(),
                        name: r["name"].as_str().unwrap_or("").to_string(),
                        title: r["display_title"].as_str().map(str::to_string),
                        state: gh_state(r["status"].as_str().unwrap_or(""), r["conclusion"].as_str()).into(),
                        branch: r["head_branch"].as_str().map(str::to_string),
                        sha: r["head_sha"].as_str().unwrap_or("").to_string(),
                        event: r["event"].as_str().map(str::to_string),
                        url: r["html_url"].as_str().map(str::to_string),
                        created: time_of(&r["created_at"]),
                        updated: time_of(&r["updated_at"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_gitlab(v: &Value) -> Vec<CiRun> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|r| {
                    Some(CiRun {
                        id: r["id"].as_u64()?,
                        number: None,
                        name: String::new(),
                        title: None,
                        state: gl_state(r["status"].as_str().unwrap_or("")).into(),
                        branch: r["ref"].as_str().map(str::to_string),
                        sha: r["sha"].as_str().unwrap_or("").to_string(),
                        event: r["source"].as_str().map(str::to_string),
                        url: r["web_url"].as_str().map(str::to_string),
                        created: time_of(&r["created_at"]),
                        updated: time_of(&r["updated_at"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Dernières exécutions du dépôt, la plus récente d'abord ; `branch` : seulement celles-là ;
/// `sha` : seulement celles de ce commit (SHA complet).
pub fn runs(kind: Kind, api: &str, token: &str, repo: &str, branch: Option<&str>, sha: Option<&str>) -> Result<Vec<CiRun>, String> {
    check_repo(repo)?;
    if let Some(b) = branch {
        check_ref(b)?;
    }
    if sha.is_some_and(|s| s.len() < 7 || !s.chars().all(|c| c.is_ascii_hexdigit())) {
        return Err("invalid_ref".into());
    }
    let by_sha = |key: &str| sha.map(|s| format!("&{key}={s}")).unwrap_or_default();
    let path = match kind {
        Kind::GitHub => format!(
            "{}/actions/runs?per_page={PER_PAGE}{}{}",
            project(kind, repo),
            branch.map(|b| format!("&branch={}", enc(b))).unwrap_or_default(),
            by_sha("head_sha")
        ),
        Kind::GitLab => format!(
            "{}/pipelines?per_page={PER_PAGE}&order_by=id&sort=desc{}{}",
            project(kind, repo),
            branch.map(|b| format!("&ref={}", enc(b))).unwrap_or_default(),
            by_sha("sha")
        ),
    };
    let r = request(kind, api, &path, token, Method::Get)?;
    if !(200..300).contains(&r.status) {
        return Err(refused(r.status));
    }
    Ok(match kind {
        Kind::GitHub => parse_github(&r.json),
        Kind::GitLab => parse_gitlab(&r.json),
    })
}

/// Relance les jobs en échec d'une exécution (GitHub : `rerun-failed-jobs` ; GitLab : `retry`).
pub fn retry(kind: Kind, api: &str, token: &str, repo: &str, id: u64) -> Result<(), String> {
    check_repo(repo)?;
    let path = match kind {
        Kind::GitHub => format!("{}/actions/runs/{id}/rerun-failed-jobs", project(kind, repo)),
        Kind::GitLab => format!("{}/pipelines/{id}/retry", project(kind, repo)),
    };
    let r = request(kind, api, &path, token, Method::Post(&json!({})))?;
    if (200..300).contains(&r.status) {
        Ok(())
    } else {
        Err(refused(r.status))
    }
}

// ---------------------------------------------------------------------------
// Jobs d'une exécution, étapes, journal
// ---------------------------------------------------------------------------

/// Étape d'un job (GitHub seulement : GitLab les écrit dans le journal, en sections).
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiStep {
    pub number: u64,
    pub name: String,
    pub state: String,
    /// Début et fin (secondes Unix), 0 si inconnus.
    pub started: i64,
    pub finished: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiJob {
    pub id: u64,
    pub name: String,
    /// Étape du pipeline (GitLab).
    pub stage: Option<String>,
    pub state: String,
    pub started: i64,
    pub finished: i64,
    pub url: Option<String>,
    pub steps: Vec<CiStep>,
}

/// Journal d'un job : texte brut (horodatages GitHub et codes ANSI compris, mis en forme par
/// l'interface). Un très long journal n'en garde que la fin (`truncated`).
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiLog {
    pub text: String,
    pub truncated: bool,
    /// Lecture arrêtée avant la fin (journal de plus de 64 Mo) : ce n'est pas la fin.
    pub cut: bool,
}

/// Fin du journal gardée au plus (la fin : c'est là que sont les erreurs).
const LOG_KEEP: usize = 4 * 1024 * 1024;
/// Au-delà, la lecture s'arrête (un journal sans fin ne retient pas la fenêtre).
const LOG_READ_MAX: usize = 64 * 1024 * 1024;

fn check_id(id: u64) -> Result<(), String> {
    if id == 0 { Err("provider_unexpected".into()) } else { Ok(()) }
}

fn parse_github_jobs(v: &Value) -> Vec<CiJob> {
    v["jobs"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|j| {
                    let steps = j["steps"]
                        .as_array()
                        .map(|s| {
                            s.iter()
                                .map(|st| CiStep {
                                    number: st["number"].as_u64().unwrap_or(0),
                                    name: st["name"].as_str().unwrap_or("").to_string(),
                                    state: gh_state(st["status"].as_str().unwrap_or(""), st["conclusion"].as_str()).into(),
                                    started: time_of(&st["started_at"]),
                                    finished: time_of(&st["completed_at"]),
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(CiJob {
                        id: j["id"].as_u64()?,
                        name: j["name"].as_str().unwrap_or("").to_string(),
                        stage: None,
                        state: gh_state(j["status"].as_str().unwrap_or(""), j["conclusion"].as_str()).into(),
                        started: time_of(&j["started_at"]),
                        finished: time_of(&j["completed_at"]),
                        url: j["html_url"].as_str().map(str::to_string),
                        steps,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_gitlab_jobs(v: &Value) -> Vec<CiJob> {
    let mut jobs: Vec<CiJob> = v
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|j| {
                    Some(CiJob {
                        id: j["id"].as_u64()?,
                        name: j["name"].as_str().unwrap_or("").to_string(),
                        stage: j["stage"].as_str().map(str::to_string),
                        state: gl_state(j["status"].as_str().unwrap_or("")).into(),
                        started: time_of(&j["started_at"]),
                        finished: time_of(&j["finished_at"]),
                        url: j["web_url"].as_str().map(str::to_string),
                        steps: Vec::new(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    // GitLab les rend du plus récent au plus ancien : dans l'ordre du pipeline.
    jobs.reverse();
    jobs
}

/// Jobs d'une exécution (dernière tentative), dans l'ordre d'exécution.
pub fn jobs(kind: Kind, api: &str, token: &str, repo: &str, run: u64) -> Result<Vec<CiJob>, String> {
    check_repo(repo)?;
    check_id(run)?;
    let path = match kind {
        Kind::GitHub => format!("{}/actions/runs/{run}/jobs?per_page=100&filter=latest", project(kind, repo)),
        Kind::GitLab => format!("{}/pipelines/{run}/jobs?per_page=100", project(kind, repo)),
    };
    let r = request(kind, api, &path, token, Method::Get)?;
    if !(200..300).contains(&r.status) {
        return Err(refused(r.status));
    }
    Ok(match kind {
        Kind::GitHub => parse_github_jobs(&r.json),
        Kind::GitLab => parse_gitlab_jobs(&r.json),
    })
}

/// Où en est une exécution ou un job ; `name` : le workflow (vide chez GitLab) ou le job.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiStatus {
    pub state: String,
    pub name: String,
    pub url: Option<String>,
}

/// État d'une exécution, ou d'un job (`job`) : une petite requête, pour attendre la fin.
pub fn state(kind: Kind, api: &str, token: &str, repo: &str, id: u64, job: bool) -> Result<CiStatus, String> {
    check_repo(repo)?;
    check_id(id)?;
    let what = match (kind, job) {
        (Kind::GitHub, false) => "actions/runs",
        (Kind::GitHub, true) => "actions/jobs",
        (Kind::GitLab, false) => "pipelines",
        (Kind::GitLab, true) => "jobs",
    };
    let r = request(kind, api, &format!("{}/{what}/{id}", project(kind, repo)), token, Method::Get)?;
    if !(200..300).contains(&r.status) {
        return Err(refused(r.status));
    }
    // Sans état : pas la réponse attendue. Le dire, plutôt qu'une fin qui n'a pas eu lieu.
    let status = r.json["status"].as_str().ok_or("provider_unexpected")?;
    let (state, url) = match kind {
        Kind::GitHub => (gh_state(status, r.json["conclusion"].as_str()), &r.json["html_url"]),
        Kind::GitLab => (gl_state(status), &r.json["web_url"]),
    };
    let named = job || matches!(kind, Kind::GitHub);
    Ok(CiStatus {
        state: state.into(),
        name: r.json["name"].as_str().filter(|_| named).unwrap_or("").to_string(),
        url: url.as_str().map(str::to_string),
    })
}

/// Lit un corps de réponse en ne gardant que ses `LOG_KEEP` derniers octets (coupés au début
/// d'une ligne).
fn read_tail(mut reader: impl std::io::Read) -> CiLog {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    let mut total = 0usize;
    let mut dropped = false;
    let mut cut = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                total += n;
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 2 * LOG_KEEP {
                    buf.drain(..buf.len() - LOG_KEEP);
                    dropped = true;
                }
                if total > LOG_READ_MAX {
                    cut = true;
                    break;
                }
            }
        }
    }
    if buf.len() > LOG_KEEP {
        buf.drain(..buf.len() - LOG_KEEP);
        dropped = true;
    }
    if let Some(i) = buf.iter().position(|&b| b == b'\n').filter(|_| dropped) {
        buf.drain(..=i);
    }
    CiLog { text: String::from_utf8_lossy(&buf).into_owned(), truncated: dropped, cut }
}

/// Journal d'un job. GitHub répond par une redirection vers un lien de téléchargement
/// temporaire, suivie ici **sans** le token ; il n'existe qu'une fois le job fini
/// (`ci_log_pending` avant). GitLab donne le journal en cours.
pub fn job_log(kind: Kind, api: &str, token: &str, repo: &str, job: u64) -> Result<CiLog, String> {
    check_repo(repo)?;
    check_id(job)?;
    crate::providers::check_token(token)?;
    let path = match kind {
        Kind::GitHub => format!("{}/actions/jobs/{job}/logs", project(kind, repo)),
        Kind::GitLab => format!("{}/jobs/{job}/trace", project(kind, repo)),
    };
    let url = format!("{api}{path}");
    let mut response = crate::providers::send_api(api, Some(token), || crate::providers::headers(kind, crate::providers::agent().get(&url), token).call())?;
    let status = response.status().as_u16();
    match status {
        200..=299 => Ok(read_tail(response.body_mut().as_reader())),
        300..=399 if kind == Kind::GitHub => {
            let location = response.headers().get("location").and_then(|v| v.to_str().ok()).map(str::to_string).ok_or("provider_unexpected")?;
            // Lien signé, hors de l'API : pas de token, en HTTPS seulement.
            // (Serveur local des tests seulement en HTTP.)
            if !location.starts_with("https://") && !(cfg!(test) && location.starts_with("http://127.0.0.1")) {
                return Err("provider_unexpected".into());
            }
            let mut log = crate::providers::agent().get(&location).call().map_err(|_| "provider_unreachable".to_string())?;
            if !(200..300).contains(&log.status().as_u16()) {
                return Err("ci_log_pending".into());
            }
            Ok(read_tail(log.body_mut().as_reader()))
        }
        401 => Err("token_invalid".into()),
        // GitHub : pas encore de journal pour un job en cours.
        404 if kind == Kind::GitHub => Err("ci_log_pending".into()),
        _ => Err(refused(status)),
    }
}

/// Lance un job manuel (GitLab seulement).
pub fn play_job(kind: Kind, api: &str, token: &str, repo: &str, job: u64) -> Result<(), String> {
    check_repo(repo)?;
    check_id(job)?;
    if !matches!(kind, Kind::GitLab) {
        return Err("unsupported".into());
    }
    let r = request(kind, api, &format!("{}/jobs/{job}/play", project(kind, repo)), token, Method::Post(&json!({})))?;
    if (200..300).contains(&r.status) {
        Ok(())
    } else {
        Err(refused(r.status))
    }
}

/// Relance un job (GitHub : `rerun` du job ; GitLab : `retry`, qui crée un nouveau job).
pub fn retry_job(kind: Kind, api: &str, token: &str, repo: &str, job: u64) -> Result<(), String> {
    check_repo(repo)?;
    check_id(job)?;
    let path = match kind {
        Kind::GitHub => format!("{}/actions/jobs/{job}/rerun", project(kind, repo)),
        Kind::GitLab => format!("{}/jobs/{job}/retry", project(kind, repo)),
    };
    let r = request(kind, api, &path, token, Method::Post(&json!({})))?;
    if (200..300).contains(&r.status) { Ok(()) } else { Err(refused(r.status)) }
}

/// Annule une exécution en cours.
pub fn cancel(kind: Kind, api: &str, token: &str, repo: &str, run: u64) -> Result<(), String> {
    check_repo(repo)?;
    check_id(run)?;
    let path = match kind {
        Kind::GitHub => format!("{}/actions/runs/{run}/cancel", project(kind, repo)),
        Kind::GitLab => format!("{}/pipelines/{run}/cancel", project(kind, repo)),
    };
    let r = request(kind, api, &path, token, Method::Post(&json!({})))?;
    // GitHub : 409 si l'exécution est déjà finie.
    match r.status {
        200..=299 => Ok(()),
        409 => Err("ci_not_running".into()),
        s => Err(refused(s)),
    }
}

// ---------------------------------------------------------------------------
// Lancer à la main : workflow GitHub (`workflow_dispatch`), pipeline GitLab
// ---------------------------------------------------------------------------

/// Paramètre d'un workflow lancé à la main (`on.workflow_dispatch.inputs`).
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DispatchInput {
    pub name: String,
    pub description: String,
    /// `string`, `choice`, `boolean`, `number` ou `environment`.
    pub kind: String,
    pub required: bool,
    pub default: Option<String>,
    /// Choix possibles (`choice`).
    pub options: Vec<String>,
}

/// Workflow GitHub qui se lance à la main.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DispatchWorkflow {
    /// Nom du fichier (`ci.yml`) : l'identifiant que prend l'API.
    pub file: String,
    pub name: String,
    pub inputs: Vec<DispatchInput>,
}

const WORKFLOWS_DIR: &str = ".github/workflows/";

fn yaml_text(v: &serde_norway::Value) -> Option<String> {
    use serde_norway::Value as Y;
    match v {
        Y::String(s) => Some(s.clone()),
        Y::Number(n) => Some(n.to_string()),
        Y::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// Paramètres de `workflow_dispatch` si le workflow se lance à la main, `None` sinon. `on`
/// peut être un nom, une liste de noms ou une table d'événements.
fn dispatch_of(text: &str) -> Option<(String, Vec<DispatchInput>)> {
    use serde_norway::Value as Y;
    let doc: Y = serde_norway::from_str(text).ok()?;
    let name = doc.get("name").and_then(yaml_text);
    let on = doc.get("on").or_else(|| doc.get(Y::Bool(true)))?;
    let trigger = match on {
        Y::String(s) => (s == "workflow_dispatch").then_some(Y::Null),
        Y::Sequence(list) => list.iter().any(|x| x.as_str() == Some("workflow_dispatch")).then_some(Y::Null),
        Y::Mapping(m) => m.get("workflow_dispatch").cloned(),
        _ => None,
    }?;
    let mut inputs = Vec::new();
    if let Some(Y::Mapping(m)) = trigger.get("inputs") {
        for (k, v) in m {
            let Some(key) = yaml_text(k) else { continue };
            let text = |f: &str| v.get(f).and_then(yaml_text);
            inputs.push(DispatchInput {
                description: text("description").unwrap_or_default().trim().to_string(),
                kind: text("type").unwrap_or_else(|| "string".into()),
                required: v.get("required").and_then(Y::as_bool).unwrap_or(false),
                default: text("default"),
                options: v.get("options").and_then(Y::as_sequence).map(|o| o.iter().filter_map(yaml_text).collect()).unwrap_or_default(),
                name: key,
            });
        }
    }
    Some((name.unwrap_or_default(), inputs))
}

/// Révision où lire les workflows : la branche sur le remote, sinon sa branche par défaut,
/// sinon HEAD.
fn workflows_rev(path: &std::path::Path, remote: &str, branch: &str) -> String {
    let ok = |r: &str| crate::git::run(Some(path), &["rev-parse", "--verify", "-q", &format!("{r}^{{commit}}")]).is_ok();
    let safe = |x: &str| !x.is_empty() && !x.starts_with('-') && !x.contains("..");
    if safe(remote) {
        if safe(branch) {
            let r = format!("refs/remotes/{remote}/{branch}");
            if ok(&r) {
                return r;
            }
        }
        let r = format!("refs/remotes/{remote}/HEAD");
        if ok(&r) {
            return r;
        }
    }
    "HEAD".into()
}

/// Workflows GitHub du dépôt qui se lancent à la main, lus dans `.github/workflows` de la
/// branche choisie (telle que sur le remote : c'est cette version que GitHub lancera).
pub fn dispatch_workflows(path: &std::path::Path, remote: &str, branch: &str) -> Vec<DispatchWorkflow> {
    let rev = workflows_rev(path, remote, branch);
    let Ok(names) = crate::git::run(Some(path), &["ls-tree", "-z", "--name-only", &rev, WORKFLOWS_DIR]) else { return Vec::new() };
    let mut out: Vec<DispatchWorkflow> = names
        .split('\0')
        .filter(|f| {
            let l = f.to_lowercase();
            l.ends_with(".yml") || l.ends_with(".yaml")
        })
        .filter_map(|f| {
            let text = crate::pulls::show(path, &rev, f)?;
            let (name, inputs) = dispatch_of(&text)?;
            let file = f.rsplit('/').next().unwrap_or(f).to_string();
            Some(DispatchWorkflow { name: if name.is_empty() { file.clone() } else { name }, file, inputs })
        })
        .collect();
    out.sort_by_key(|w| w.name.to_lowercase());
    out
}

const GITLAB_CI: &str = ".gitlab-ci.yml";

/// Paramètres `spec:inputs` d'un `.gitlab-ci.yml` : l'en-tête (premier document YAML, avant
/// `---`) qui déclare `spec: inputs:`. Un paramètre sans `default` est obligatoire ; `options`
/// en fait un choix ; types `string`, `number`, `boolean`, `array`.
fn gitlab_spec_of(text: &str) -> Vec<DispatchInput> {
    use serde::Deserialize;
    use serde_norway::Value as Y;
    let Some(first) = serde_norway::Deserializer::from_str(text).next() else { return Vec::new() };
    let Ok(doc) = Y::deserialize(first) else { return Vec::new() };
    let Some(Y::Mapping(m)) = doc.get("spec").and_then(|s| s.get("inputs")) else { return Vec::new() };
    let mut out = Vec::new();
    for (k, v) in m {
        let Some(name) = yaml_text(k) else { continue };
        let text = |f: &str| v.get(f).and_then(yaml_text);
        let options: Vec<String> = v.get("options").and_then(Y::as_sequence).map(|o| o.iter().filter_map(yaml_text).collect()).unwrap_or_default();
        let default = match v.get("default") {
            Some(Y::Sequence(list)) => Some(serde_json::to_string(&list.iter().filter_map(yaml_text).collect::<Vec<_>>()).unwrap_or_default()),
            Some(d) => yaml_text(d),
            None => None,
        };
        let kind = if !options.is_empty() { "choice".to_string() } else { text("type").unwrap_or_else(|| "string".into()) };
        out.push(DispatchInput {
            description: text("description").unwrap_or_default().trim().to_string(),
            required: v.get("default").is_none(),
            default,
            options,
            kind,
            name,
        });
    }
    out
}

/// Paramètres `spec:inputs` du `.gitlab-ci.yml` de la branche (telle que sur le remote), en
/// un « workflow » sans nom ; aucun si le fichier n'en déclare pas.
pub fn gitlab_spec_inputs(path: &std::path::Path, remote: &str, branch: &str) -> Vec<DispatchWorkflow> {
    let rev = workflows_rev(path, remote, branch);
    let Some(text) = crate::pulls::show(path, &rev, GITLAB_CI) else { return Vec::new() };
    let inputs = gitlab_spec_of(&text);
    if inputs.is_empty() {
        return Vec::new();
    }
    vec![DispatchWorkflow { file: GITLAB_CI.into(), name: String::new(), inputs }]
}

/// Lance un workflow (GitHub : `workflow` = son fichier, `inputs` ses paramètres, en texte) ou
/// un pipeline (GitLab : `inputs` = ses `spec:inputs`, typés ; `variables` en plus) sur la
/// branche `git_ref`.
#[allow(clippy::too_many_arguments)]
pub fn dispatch(
    kind: Kind,
    api: &str,
    token: &str,
    repo: &str,
    workflow: &str,
    git_ref: &str,
    inputs: &std::collections::BTreeMap<String, Value>,
    variables: &std::collections::BTreeMap<String, String>,
) -> Result<(), String> {
    check_repo(repo)?;
    check_ref(git_ref)?;
    let (path, body) = match kind {
        Kind::GitHub => {
            let file_ok = !workflow.is_empty() && !workflow.contains(['/', '\\']) && !workflow.starts_with('.');
            if !file_ok {
                return Err("provider_unexpected".into());
            }
            (format!("{}/actions/workflows/{}/dispatches", project(kind, repo), enc(workflow)), json!({ "ref": git_ref, "inputs": inputs }))
        }
        Kind::GitLab => {
            let variables: Vec<Value> = variables.iter().map(|(k, v)| json!({ "key": k, "value": v })).collect();
            let mut body = json!({ "ref": git_ref, "variables": variables });
            // `inputs` seulement s'il y en a : une instance GitLab ancienne ne le connaît pas.
            if !inputs.is_empty() {
                body["inputs"] = json!(inputs);
            }
            (format!("{}/pipeline", project(kind, repo)), body)
        }
    };
    let r = request(kind, api, &path, token, Method::Post(&body))?;
    match r.status {
        200..=299 => Ok(()),
        // GitHub : workflow sans `workflow_dispatch` sur cette branche, paramètre refusé ;
        // GitLab : pas de `.gitlab-ci.yml`, configuration invalide, branche inconnue.
        400 | 422 => {
            let msg = r.json["message"].as_str().map(str::to_string).or_else(|| r.json["message"]["base"][0].as_str().map(str::to_string)).or_else(|| r.json["error"].as_str().map(str::to_string));
            Err(match msg {
                Some(m) if !m.is_empty() => format!("ci_dispatch_refused:{m}"),
                _ => "ci_dispatch_refused".into(),
            })
        }
        s => Err(refused(s)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::tests::serve;

    #[test]
    fn reads_dispatch_triggers_and_inputs() {
        assert_eq!(dispatch_of("on: push\njobs: {}"), None);
        assert_eq!(dispatch_of("name: A\non: [push, workflow_dispatch]"), Some(("A".into(), vec![])));
        assert_eq!(dispatch_of("on: workflow_dispatch"), Some((String::new(), vec![])));
        let text = "name: Nouvelle version\non:\n  push:\n    branches: [main]\n  workflow_dispatch:\n    inputs:\n      level:\n        description: Niveau\n        type: choice\n        required: true\n        default: patch\n        options: [patch, minor, major]\n      dry:\n        type: boolean\n        default: false\n      note:\n        description: Texte libre\n";
        let (name, inputs) = dispatch_of(text).unwrap();
        assert_eq!(name, "Nouvelle version");
        assert_eq!(inputs.len(), 3);
        assert_eq!(inputs[0], DispatchInput { name: "level".into(), description: "Niveau".into(), kind: "choice".into(), required: true, default: Some("patch".into()), options: vec!["patch".into(), "minor".into(), "major".into()] });
        assert_eq!((inputs[1].kind.as_str(), inputs[1].default.as_deref()), ("boolean", Some("false")));
        assert_eq!((inputs[2].kind.as_str(), inputs[2].required), ("string", false));
    }

    #[test]
    fn lists_workflows_of_the_branch_on_the_remote() {
        use crate::git::tests::{commit_file, temp_repo};
        let repo = temp_repo();
        let p = repo.path();
        std::fs::create_dir_all(p.join(".github/workflows")).unwrap();
        commit_file(p, ".github/workflows/ci.yml", "name: CI\non: [push]\n");
        commit_file(p, ".github/workflows/release.yml", "name: Release\non:\n  workflow_dispatch:\n    inputs:\n      level:\n        type: choice\n        options: [patch, minor]\n");
        commit_file(p, ".github/workflows/notes.md", "on: workflow_dispatch");
        let list = dispatch_workflows(p, "origin", "main");
        assert_eq!(list.iter().map(|w| (w.file.as_str(), w.name.as_str())).collect::<Vec<_>>(), [("release.yml", "Release")]);
        assert_eq!(list[0].inputs[0].options, ["patch", "minor"]);
        // Une autre version sur le remote : c'est elle qui compte.
        commit_file(p, ".github/workflows/ci.yml", "name: CI\non: [push, workflow_dispatch]\n");
        crate::git::run(Some(p), &["update-ref", "refs/remotes/origin/main", "HEAD"]).unwrap();
        commit_file(p, ".github/workflows/ci.yml", "name: CI\non: [push]\n");
        assert_eq!(dispatch_workflows(p, "origin", "main").len(), 2);
        assert_eq!(dispatch_workflows(p, "", "main").len(), 1);
    }

    #[test]
    fn dispatches_a_workflow_or_a_pipeline() {
        let (url, requests) = serve(vec![(204, ""), (422, r#"{"message":"Workflow does not have 'workflow_dispatch' trigger"}"#), (201, r#"{"id":5}"#), (201, r#"{"id":6}"#)]);
        let mut inputs = std::collections::BTreeMap::new();
        inputs.insert("level".to_string(), json!("minor"));
        let none = std::collections::BTreeMap::new();
        dispatch(Kind::GitHub, &url, "t", "o/r", "release.yml", "main", &inputs, &none).unwrap();
        let req = requests.recv().unwrap();
        assert!(req.starts_with("POST /repos/o/r/actions/workflows/release.yml/dispatches "));
        assert!(req.contains(r#""inputs":{"level":"minor"}"#) && req.contains(r#""ref":"main""#));
        assert_eq!(
            dispatch(Kind::GitHub, &url, "t", "o/r", "ci.yml", "main", &inputs, &none),
            Err("ci_dispatch_refused:Workflow does not have 'workflow_dispatch' trigger".to_string())
        );
        requests.recv().unwrap();
        let mut vars = std::collections::BTreeMap::new();
        vars.insert("LEVEL".to_string(), "minor".to_string());
        dispatch(Kind::GitLab, &url, "t", "g/p", "", "main", &std::collections::BTreeMap::new(), &vars).unwrap();
        let req = requests.recv().unwrap();
        assert!(req.starts_with("POST /projects/g%2Fp/pipeline "));
        assert!(req.contains(r#""variables":[{"key":"LEVEL","value":"minor"}]"#) && !req.contains("inputs"));
        // `spec:inputs` typés, avec les variables.
        let mut typed = std::collections::BTreeMap::new();
        typed.insert("dry".to_string(), json!(true));
        typed.insert("jobs".to_string(), json!(4));
        dispatch(Kind::GitLab, &url, "t", "g/p", "", "main", &typed, &vars).unwrap();
        let req = requests.recv().unwrap();
        assert!(req.contains(r#""inputs":{"dry":true,"jobs":4}"#));
        assert_eq!(dispatch(Kind::GitHub, &url, "t", "o/r", "../x.yml", "main", &inputs, &none), Err("provider_unexpected".to_string()));
    }

    #[test]
    fn reads_gitlab_spec_inputs_in_the_header() {
        let text = "spec:
  inputs:
    env:
      options: [staging, prod]
      default: staging
    dry:
      type: boolean
      default: false
    tag:
      description: Version
    hosts:
      type: array
      default: [a, b]
---
build:
  script: echo
";
        let inputs = gitlab_spec_of(text);
        let short: Vec<_> = inputs.iter().map(|i| (i.name.as_str(), i.kind.as_str(), i.required, i.default.as_deref())).collect();
        assert_eq!(
            short,
            [("env", "choice", false, Some("staging")), ("dry", "boolean", false, Some("false")), ("tag", "string", true, None), ("hosts", "array", false, Some(r#"["a","b"]"#))]
        );
        assert_eq!(inputs[0].options, ["staging", "prod"]);
        assert_eq!(inputs[2].description, "Version");
        // Sans en-tête `spec` : rien.
        assert!(gitlab_spec_of("build:
  script: echo
").is_empty());
        assert!(gitlab_spec_of("").is_empty());
    }

    #[test]
    fn reads_github_runs() {
        let (url, requests) = serve(vec![(
            200,
            r#"{"workflow_runs":[
              {"id":11,"run_number":437,"name":"CI","display_title":"Ajoute b","status":"completed","conclusion":"failure","head_branch":"main","head_sha":"abc","event":"push","html_url":"https://g/r/11","created_at":"2026-11-28T08:00:00Z","updated_at":"2026-11-28T08:05:00Z"},
              {"id":12,"name":"CI","status":"in_progress","conclusion":null,"head_branch":"feat","head_sha":"def","event":"pull_request","created_at":"2026-11-28T09:00:00Z"},
              {"id":13,"name":"Nuit","status":"queued","head_sha":"aaa","event":"schedule"}
            ]}"#,
        )]);
        let list = runs(Kind::GitHub, &url, "t", "o/r", Some("main"), None).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/actions/runs?per_page=50&branch=main "));
        assert_eq!(list.iter().map(|r| r.state.as_str()).collect::<Vec<_>>(), ["failure", "running", "pending"]);
        assert_eq!(list[0].title.as_deref(), Some("Ajoute b"));
        assert_eq!((list[0].number, list[1].number), (Some(437), None));
        assert!(list[0].created > 0 && list[0].updated > list[0].created);
    }

    #[test]
    fn reads_the_state_of_one_run_or_job() {
        let (url, requests) = serve(vec![
            (200, r#"{"id":11,"name":"CI","status":"in_progress","conclusion":null,"html_url":"https://g/r/11"}"#),
            (200, r#"{"id":5,"name":"test","status":"completed","conclusion":"failure"}"#),
            (200, r#"{"id":77,"name":"Nom du pipeline","status":"success","web_url":"https://gl/77"}"#),
            (200, r#"{"id":8,"name":"deploy","status":"pending"}"#),
            (404, "{}"),
            (200, "{}"),
        ]);
        let first = |r: String| r.lines().next().unwrap_or("").to_string();
        let run = state(Kind::GitHub, &url, "t", "o/r", 11, false).unwrap();
        assert_eq!(run, CiStatus { state: "running".into(), name: "CI".into(), url: Some("https://g/r/11".into()) });
        assert!(first(requests.recv().unwrap()).starts_with("GET /repos/o/r/actions/runs/11 "));
        assert_eq!(state(Kind::GitHub, &url, "t", "o/r", 5, true).unwrap().state, "failure");
        assert!(first(requests.recv().unwrap()).starts_with("GET /repos/o/r/actions/jobs/5 "));
        let pipeline = state(Kind::GitLab, &url, "t", "g/p", 77, false).unwrap();
        assert_eq!((pipeline.state.as_str(), pipeline.name.as_str()), ("success", ""));
        assert!(first(requests.recv().unwrap()).starts_with("GET /projects/g%2Fp/pipelines/77 "));
        assert_eq!(state(Kind::GitLab, &url, "t", "g/p", 8, true).unwrap().state, "pending");
        assert!(first(requests.recv().unwrap()).starts_with("GET /projects/g%2Fp/jobs/8 "));
        assert!(state(Kind::GitLab, &url, "t", "g/p", 9, false).is_err());
        assert_eq!(state(Kind::GitLab, &url, "t", "g/p", 9, false), Err("provider_unexpected".to_string()));
        assert!(state(Kind::GitLab, &url, "t", "g/p", 0, false).is_err());
    }

    #[test]
    fn reads_gitlab_pipelines_and_retries() {
        let (url, requests) = serve(vec![
            (200, r#"[{"id":77,"status":"failed","ref":"main","sha":"abc","source":"push","web_url":"https://gl/p/-/pipelines/77","created_at":"2026-11-28T08:00:00Z","updated_at":"2026-11-28T08:01:00Z"},{"id":78,"status":"manual","ref":"main","sha":"abd"}]"#),
            (201, "{}"),
        ]);
        let list = runs(Kind::GitLab, &url, "t", "g/p", None, None).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/pipelines?per_page=50&order_by=id&sort=desc "));
        assert_eq!(list.iter().map(|r| (r.id, r.state.as_str())).collect::<Vec<_>>(), [(77, "failure"), (78, "manual")]);
        retry(Kind::GitLab, &url, "t", "g/p", 77).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/pipelines/77/retry "));
    }

    #[test]
    fn runs_of_one_commit() {
        let (url, requests) = serve(vec![(200, r#"{"workflow_runs":[]}"#), (200, "[]")]);
        let sha = "0123456789abcdef0123456789abcdef01234567";
        runs(Kind::GitHub, &url, "t", "o/r", None, Some(sha)).unwrap();
        assert!(requests.recv().unwrap().starts_with(&format!("GET /repos/o/r/actions/runs?per_page=50&head_sha={sha} ")));
        runs(Kind::GitLab, &url, "t", "g/p", None, Some(sha)).unwrap();
        assert!(requests.recv().unwrap().starts_with(&format!("GET /projects/g%2Fp/pipelines?per_page=50&order_by=id&sort=desc&sha={sha} ")));
        // Pas un SHA : refusé avant toute requête.
        assert_eq!(runs(Kind::GitHub, &url, "t", "o/r", None, Some("main&x=1")), Err("invalid_ref".to_string()));
    }

    #[test]
    fn reads_github_jobs_and_steps() {
        let (url, requests) = serve(vec![(
            200,
            r#"{"jobs":[{"id":5,"name":"build","status":"completed","conclusion":"failure","started_at":"2026-11-28T08:00:00Z","completed_at":"2026-11-28T08:02:00Z","html_url":"https://g/j/5",
              "steps":[{"number":1,"name":"Set up job","status":"completed","conclusion":"success","started_at":"2026-11-28T08:00:00Z","completed_at":"2026-11-28T08:00:05Z"},
                       {"number":2,"name":"Test","status":"completed","conclusion":"failure"}]}]}"#,
        )]);
        let list = jobs(Kind::GitHub, &url, "t", "o/r", 11).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/actions/runs/11/jobs?per_page=100&filter=latest "));
        assert_eq!((list[0].id, list[0].state.as_str(), list[0].steps.len()), (5, "failure", 2));
        assert_eq!(list[0].steps[1].state, "failure");
    }

    #[test]
    fn reads_gitlab_jobs_in_pipeline_order() {
        let (url, _r) = serve(vec![(200, r#"[{"id":9,"name":"test","stage":"test","status":"running"},{"id":8,"name":"build","stage":"build","status":"success"}]"#)]);
        let list = jobs(Kind::GitLab, &url, "t", "g/p", 77).unwrap();
        assert_eq!(list.iter().map(|j| j.name.as_str()).collect::<Vec<_>>(), ["build", "test"]);
        assert_eq!(list[1].stage.as_deref(), Some("test"));
    }

    #[test]
    fn job_log_follows_github_redirect_without_token_and_reads_gitlab_trace() {
        // Le lien de téléchargement : servi par un second serveur, qui doit recevoir la requête
        // sans en-tête Authorization.
        let (blob, blob_requests) = serve(vec![(200, "2026-11-28T08:00:00Z hello\n")]);
        let (url, requests) = crate::providers::tests::serve_raw(vec![format!("HTTP/1.1 302 Found\r\nLocation: {blob}/log.txt\r\nContent-Length: 0\r\n\r\n")]);
        let log = job_log(Kind::GitHub, &url, "secret-token", "o/r", 5).unwrap();
        assert_eq!(log.text, "2026-11-28T08:00:00Z hello\n");
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/actions/jobs/5/logs "));
        let sent = blob_requests.recv().unwrap();
        assert!(sent.starts_with("GET /log.txt ") && !sent.to_lowercase().contains("authorization"), "{sent}");

        let (url, requests) = serve(vec![(200, "section_start:1:build\r\u{1b}[0KBuild\nok\n"), (404, "{}")]);
        assert!(job_log(Kind::GitLab, &url, "t", "g/p", 9).unwrap().text.contains("ok"));
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/jobs/9/trace "));
        // GitHub sans journal encore (job en cours) : `ci_log_pending`.
        let (url, _r) = serve(vec![(404, "{}")]);
        assert_eq!(job_log(Kind::GitHub, &url, "t", "o/r", 5), Err("ci_log_pending".to_string()));
    }

    #[test]
    fn long_log_keeps_its_end() {
        let text: String = (0..600_000).map(|i| format!("ligne {i}\n")).collect();
        let log = read_tail(text.as_bytes());
        assert!(log.truncated && log.text.len() <= LOG_KEEP);
        assert!(log.text.starts_with("ligne ") && log.text.ends_with("ligne 599999\n"));
    }

    #[test]
    fn plays_a_manual_gitlab_job() {
        let (url, requests) = serve(vec![(200, "{}"), (403, "{}")]);
        play_job(Kind::GitLab, &url, "t", "g/p", 9).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/jobs/9/play "));
        assert!(play_job(Kind::GitLab, &url, "t", "g/p", 9).is_err());
        // GitHub n'a pas de job manuel : rien n'est envoyé.
        assert_eq!(play_job(Kind::GitHub, &url, "t", "o/r", 9), Err("unsupported".to_string()));
    }

    #[test]
    fn retries_a_job_and_cancels_a_run() {
        let (url, requests) = serve(vec![(201, "{}"), (202, "{}"), (409, "{}"), (200, "{}")]);
        retry_job(Kind::GitHub, &url, "t", "o/r", 5).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /repos/o/r/actions/jobs/5/rerun "));
        cancel(Kind::GitHub, &url, "t", "o/r", 11).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /repos/o/r/actions/runs/11/cancel "));
        assert_eq!(cancel(Kind::GitHub, &url, "t", "o/r", 11), Err("ci_not_running".to_string()));
        requests.recv().unwrap();
        cancel(Kind::GitLab, &url, "t", "g/p", 77).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/pipelines/77/cancel "));
    }
}
