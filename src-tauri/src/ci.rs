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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::tests::serve;

    #[test]
    fn reads_github_runs() {
        let (url, requests) = serve(vec![(
            200,
            r#"{"workflow_runs":[
              {"id":11,"name":"CI","display_title":"Ajoute b","status":"completed","conclusion":"failure","head_branch":"main","head_sha":"abc","event":"push","html_url":"https://g/r/11","created_at":"2026-11-28T08:00:00Z","updated_at":"2026-11-28T08:05:00Z"},
              {"id":12,"name":"CI","status":"in_progress","conclusion":null,"head_branch":"feat","head_sha":"def","event":"pull_request","created_at":"2026-11-28T09:00:00Z"},
              {"id":13,"name":"Nuit","status":"queued","head_sha":"aaa","event":"schedule"}
            ]}"#,
        )]);
        let list = runs(Kind::GitHub, &url, "t", "o/r", Some("main"), None).unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/actions/runs?per_page=50&branch=main "));
        assert_eq!(list.iter().map(|r| r.state.as_str()).collect::<Vec<_>>(), ["failure", "running", "pending"]);
        assert_eq!(list[0].title.as_deref(), Some("Ajoute b"));
        assert!(list[0].created > 0 && list[0].updated > list[0].created);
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
