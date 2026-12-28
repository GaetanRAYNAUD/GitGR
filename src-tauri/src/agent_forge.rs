//! Outils PR / MR et CI des agents (cf. mcp.rs) : quel remote, quel compte, quelle branche, puis
//! la requête à la forge et la réponse à l'agent.
//!
//! Rien ici ne dépend de la fenêtre. L'autorisation et le niveau d'accès sont vérifiés avant
//! (agent_rules.rs) ; l'interface demande les confirmations et met ses vues à jour. Une action se
//! fait donc en deux temps : un plan (`ci_plan`, `pull_plan`), vérifié et montré à l'utilisateur,
//! puis son exécution (`run_ci`, `create_pull`), qui fait exactement ce qui a été montré même si la
//! branche courante a changé.

use crate::history::RefsInfo;
use crate::providers::{self, Kind};
use crate::pulls::{NewPull, Person};
use crate::remotes::Remote;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// Appel refusé : code de GitGR (ou message brut), et précisions pour l'agent.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Refusal {
    pub error: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<Value>,
}

impl From<String> for Refusal {
    fn from(error: String) -> Self {
        Self { error, extra: None }
    }
}
impl From<&str> for Refusal {
    fn from(error: &str) -> Self {
        error.to_string().into()
    }
}

pub(crate) fn refuse(error: &str, extra: Value) -> Refusal {
    Refusal { error: error.into(), extra: Some(extra) }
}

type Res<T> = Result<T, Refusal>;

// ---------------------------------------------------------------------------
// Arguments de l'agent
// ---------------------------------------------------------------------------

/// Chaîne non vide, sans blancs autour.
pub(crate) fn text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty())
}

/// Plus grand entier exact des deux côtés (`Number.MAX_SAFE_INTEGER`).
const MAX_ID: f64 = 9_007_199_254_740_991.0;

/// Identifiant d'exécution ou de job : entier positif ; `None` s'il est absent, une erreur s'il
/// est donné sans en être un.
fn id(args: &Value, key: &str) -> Res<Option<u64>> {
    let Some(v) = args.get(key) else { return Ok(None) };
    match v.as_f64() {
        Some(n) if n.fract() == 0.0 && n > 0.0 && n <= MAX_ID => Ok(Some(n as u64)),
        _ => Err("invalid_argument".into()),
    }
}

/// Nombre, ou texte qui en est un (accepté des outils de lecture).
fn number(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(|v| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()))
}

/// Identifiant obligatoire d'un outil de lecture.
fn read_id(args: &Value, key: &str) -> Res<u64> {
    number(args, key).filter(|n| n.fract() == 0.0 && *n > 0.0 && *n <= MAX_ID).map(|n| n as u64).ok_or_else(|| "invalid_argument".into())
}

/// Objet « nom → valeur », vide s'il est absent.
fn record(args: &Value, key: &str) -> Res<Map<String, Value>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(Map::new()),
        Some(Value::Object(m)) => Ok(m.clone()),
        Some(_) => Err("invalid_argument".into()),
    }
}

/// Valeur d'un paramètre de CI en texte.
fn as_text(v: &Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), str::to_string)
}

/// Texte montré dans une confirmation, ses caractères invisibles écrits (`\\u{202e}`).
fn explicit(v: &str) -> String {
    v.chars().map(|c| if crate::agent_rules::is_hidden(c) { c.escape_unicode().to_string() } else { c.to_string() }).collect()
}

/// Date UTC au format ISO 8601 d'un instant Unix.
fn iso(secs: i64) -> String {
    let (days, s) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Jours depuis le 1er mars de l'an 0, par ères de 400 ans (algorithme « civil_from_days »).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z", s / 3600, s / 60 % 60, s % 60)
}

// ---------------------------------------------------------------------------
// Forge d'un remote
// ---------------------------------------------------------------------------

/// Un remote reconnu (GitHub / GitLab) et le compte de son profil : le `PullContext` de
/// l'interface. Le compte sert aux requêtes, jamais montré à l'agent.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Forge {
    pub remote: String,
    /// "github" | "gitlab"
    pub kind: String,
    /// Adresse de l'instance.
    pub url: String,
    /// `propriétaire/nom`.
    pub repo: String,
    pub account: String,
}

/// Accès à l'API d'une forge, avec le token du compte.
struct Access {
    kind: Kind,
    api: String,
    token: String,
}

/// Branches et remotes du dépôt ; une erreur connue de git devient un code de GitGR.
fn refs_of(root: &Path) -> Res<RefsInfo> {
    crate::history::refs(root).map_err(|e| crate::git::classify_error(&e).map_or(e.clone(), str::to_string).into())
}

/// Forge d'un remote du dépôt (par défaut origin, sinon le premier).
fn forge(root: &Path, remotes: &[Remote], remote: Option<&str>) -> Res<Forge> {
    let found = match remote {
        Some(name) => remotes.iter().find(|r| r.name == name).ok_or("unknown_remote")?,
        None => remotes.iter().find(|r| r.name == "origin").or(remotes.first()).ok_or("no_remote")?,
    };
    let mark = crate::remotes::forge_of(root, found).ok_or("no_forge")?;
    let account = mark.account.ok_or("no_account")?;
    Ok(Forge { remote: found.name.clone(), kind: mark.kind.as_str().into(), url: mark.url, repo: mark.repo, account })
}

/// Le token ne part que vers l'instance de son compte.
fn access(forge: &Forge) -> Res<Access> {
    let kind = Kind::parse(&forge.kind)?;
    let instance = providers::instance(kind, &forge.url)?;
    let account = crate::remotes::account(&forge.account).filter(|a| a.kind == forge.kind && a.url == instance.url).ok_or("account_missing")?;
    let token = crate::secrets::token(&account.id).ok_or("token_missing")?;
    Ok(Access { kind, api: instance.api, token })
}

// ---------------------------------------------------------------------------
// Branche source
// ---------------------------------------------------------------------------

/// Branche locale, et où elle est (ou sera) poussée. Même lecture que `pullSource`
/// (lib/pulls.ts) ; les deux côtés partagent les cas de pullSource.cases.json.
#[derive(Debug, PartialEq)]
struct Source {
    /// Remote de sa branche suivie ; sans suivi : `origin`, sinon le premier remote.
    remote: Option<String>,
    /// Nom de la branche sur ce remote.
    remote_branch: String,
    /// À pousser d'abord : pas de suivi, branche suivie disparue, ou commits pas encore poussés.
    needs_push: bool,
}

fn source_of(refs: &RefsInfo, branch: &str) -> Option<Source> {
    let local = refs.refs.iter().find(|r| r.kind == "local" && r.short == branch)?;
    let mut names: Vec<&str> = refs.remotes.iter().map(|r| r.name.as_str()).collect();
    names.extend(refs.refs.iter().filter(|r| r.kind == "remote").filter_map(|r| r.short.split_once('/')).map(|(name, _)| name));
    if let Some(upstream) = &local.upstream {
        // Le nom le plus long : un remote peut contenir un `/`.
        let tracked = names.iter().filter_map(|n| Some((*n, upstream.strip_prefix(n)?.strip_prefix('/')?))).max_by_key(|(n, _)| n.len());
        if let Some((remote, remote_branch)) = tracked {
            // Suivi disparu sur le serveur : le push recrée la même branche distante (suivi gardé).
            return Some(Source { remote: Some(remote.into()), remote_branch: remote_branch.into(), needs_push: local.gone || local.ahead > 0 });
        }
    }
    let remote = if names.contains(&"origin") { Some("origin".to_string()) } else { refs.remotes.first().map(|r| r.name.clone()) };
    Some(Source { remote, remote_branch: branch.into(), needs_push: true })
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

/// `pulls`, `ci_runs`, `ci_jobs`, `ci_log`.
pub fn read(root: &Path, tool: &str, args: &Value) -> Res<Value> {
    match tool {
        "pulls" => {
            let f = forge(root, &crate::remotes::list(root), text(args, "remote"))?;
            pulls(&f, &access(&f)?)
        }
        "ci_runs" => {
            let refs = refs_of(root)?;
            let sha = text(args, "sha");
            let mut branch = text(args, "branch").map(str::to_string);
            let mut remote = text(args, "remote").map(str::to_string);
            // Par défaut : la branche courante, telle qu'elle est sur son remote.
            if branch.is_none() && sha.is_none() {
                let source = refs.head_branch.as_deref().and_then(|b| source_of(&refs, b)).ok_or("detached_head")?;
                branch = Some(source.remote_branch);
                remote = remote.or(source.remote);
            }
            let f = forge(root, &refs.remotes, remote.as_deref())?;
            ci_runs(&f, &access(&f)?, branch.as_deref(), sha)
        }
        "ci_jobs" => {
            let run = read_id(args, "run")?;
            let f = forge(root, &crate::remotes::list(root), text(args, "remote"))?;
            ci_jobs(&f, &access(&f)?, run)
        }
        "ci_log" => {
            let job = read_id(args, "job")?;
            let offset = number(args, "offset").map_or(0, |n| n.max(0.0) as usize);
            let f = forge(root, &crate::remotes::list(root), text(args, "remote"))?;
            ci_log(&f, &access(&f)?, job, offset)
        }
        _ => Err("unknown_tool".into()),
    }
}

fn pulls(f: &Forge, a: &Access) -> Res<Value> {
    let list = crate::pull_view::list(a.kind, &a.api, &a.token, &f.repo)?;
    let pulls: Vec<Value> = list
        .pulls
        .iter()
        .map(|p| {
            json!({
                "number": p.number,
                "title": p.title,
                "url": p.url,
                "state": p.state,
                "author": p.author.as_ref().map(|x| &x.login),
                "source": p.source_branch,
                "fork": p.fork,
                "target": p.target_branch,
                "headSha": p.head_sha,
                "review": p.review,
                "checks": p.checks,
                "reviewers": p.reviewers.iter().map(|x| &x.login).collect::<Vec<_>>(),
                "labels": p.labels.iter().map(|l| &l.name).collect::<Vec<_>>(),
            })
        })
        .collect();
    Ok(json!({ "remote": f.remote, "pulls": pulls, "truncated": list.truncated }))
}

fn ci_runs(f: &Forge, a: &Access, branch: Option<&str>, sha: Option<&str>) -> Res<Value> {
    let runs: Vec<Value> = crate::ci::runs(a.kind, &a.api, &a.token, &f.repo, branch, sha)?
        .iter()
        .map(|r| {
            json!({
                "id": r.id,
                "name": r.name,
                "title": r.title,
                "state": r.state,
                "branch": r.branch,
                "sha": r.sha,
                "event": r.event,
                "url": r.url,
                "updated": iso(r.updated),
            })
        })
        .collect();
    Ok(json!({ "remote": f.remote, "branch": branch, "runs": runs }))
}

fn ci_jobs(f: &Forge, a: &Access, run: u64) -> Res<Value> {
    let jobs: Vec<Value> = crate::ci::jobs(a.kind, &a.api, &a.token, &f.repo, run)?
        .iter()
        .map(|j| {
            let steps: Vec<Value> = j.steps.iter().map(|s| json!({ "name": s.name, "state": s.state })).collect();
            json!({ "id": j.id, "name": j.name, "stage": j.stage, "state": j.state, "url": j.url, "steps": steps })
        })
        .collect();
    Ok(json!({ "jobs": jobs }))
}

fn ci_log(f: &Forge, a: &Access, job: u64, offset: usize) -> Res<Value> {
    let log = crate::ci::job_log(a.kind, &a.api, &a.token, &f.repo, job)?;
    let head = if log.truncated { "[only the end of a very long log]\n" } else { "" };
    Ok(crate::mcp::page(&format!("{head}{}", log.text), offset))
}

// ---------------------------------------------------------------------------
// Attendre la fin d'une exécution ou d'un job
// ---------------------------------------------------------------------------

/// Les forges n'envoient rien à une app de bureau : l'état est relu à ce rythme.
const TICK: Duration = Duration::from_secs(20);
/// Lectures ratées de suite avant d'abandonner (réseau coupé un moment : on continue).
const MAX_ERRORS: u32 = 5;
/// Attente par défaut et au plus (secondes).
const WAIT_DEFAULT: f64 = 600.0;
const WAIT_MAX: f64 = 780.0;

/// Arrêt demandé d'une attente (annulée par l'agent, accès coupé).
#[derive(Default)]
struct Stop {
    stopped: Mutex<bool>,
    changed: Condvar,
}

impl Stop {
    fn stop(&self) {
        *self.stopped.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.changed.notify_all();
    }
    /// Attend `time` au plus ; `true` si l'arrêt est demandé.
    fn wait(&self, time: Duration) -> bool {
        let guard = self.stopped.lock().unwrap_or_else(|e| e.into_inner());
        *self.changed.wait_timeout_while(guard, time, |stopped| !*stopped).unwrap_or_else(|e| e.into_inner()).0
    }
}

/// Attentes en cours, par numéro d'appel.
static WAITS: Mutex<Option<HashMap<u64, Arc<Stop>>>> = Mutex::new(None);

fn stop_of(call: u64) -> Arc<Stop> {
    let mut waits = WAITS.lock().unwrap_or_else(|e| e.into_inner());
    let waits = waits.get_or_insert_with(HashMap::new);
    if waits.len() >= 200 && !waits.contains_key(&call) {
        // Arrêts jamais réclamés (attente refusée avant de commencer) ; une attente en cours
        // tient aussi son `Stop`.
        waits.retain(|_, s| Arc::strong_count(s) > 1);
    }
    waits.entry(call).or_default().clone()
}

/// Arrête l'attente de l'appel `call` ; pas encore commencée (deux commandes, deux fils), elle
/// s'arrêtera aussitôt.
pub fn stop_wait(call: u64) {
    stop_of(call).stop();
}

/// Arrête toutes les attentes en cours : page rechargée, plus personne n'attend leur réponse ni
/// ne surveille l'accès de l'agent.
pub fn stop_all_waits() {
    for stop in WAITS.lock().unwrap_or_else(|e| e.into_inner()).iter().flat_map(HashMap::values) {
        stop.stop();
    }
}

/// `ci_wait` ; `None` si l'attente a été arrêtée. `left` : temps qu'il reste à l'appel.
pub fn wait(call: u64, root: &Path, args: &Value, left: Duration, on_progress: impl FnMut(&str)) -> Res<Option<Value>> {
    let stop = stop_of(call);
    let result = wait_until(&stop, root, args, left, on_progress);
    WAITS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).remove(&call);
    result
}

fn wait_until(stop: &Stop, root: &Path, args: &Value, left: Duration, on_progress: impl FnMut(&str)) -> Res<Option<Value>> {
    let (target, seconds) = wait_args(args)?;
    let f = forge(root, &crate::remotes::list(root), text(args, "remote"))?;
    // Marge sur la limite de l'appel : la demande d'autorisation a pu en prendre une part.
    let time = Duration::from_secs_f64(seconds).min(left.saturating_sub(Duration::from_secs(30)));
    ci_wait(&f, || access(&f), target, time, TICK, stop, on_progress)
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Target {
    Run(u64),
    Job(u64),
}

fn wait_args(args: &Value) -> Res<(Target, f64)> {
    let (run, job) = (id(args, "run")?, id(args, "job")?);
    let seconds = match args.get("timeout") {
        None | Some(Value::Null) => WAIT_DEFAULT,
        Some(_) => number(args, "timeout").filter(|n| *n >= 0.0).ok_or("invalid_argument")?,
    };
    let target = match (run, job) {
        (Some(run), None) => Target::Run(run),
        (None, Some(job)) => Target::Job(job),
        _ => return Err("run_or_job".into()),
    };
    Ok((target, seconds.min(WAIT_MAX)))
}

fn is_live(state: &str) -> bool {
    state == "running" || state == "pending"
}

/// `access` : redemandé à chaque lecture ; un compte déconnecté pendant l'attente ne sert plus.
fn ci_wait(f: &Forge, access: impl Fn() -> Res<Access>, target: Target, time: Duration, tick: Duration, stop: &Stop, mut on_progress: impl FnMut(&str)) -> Res<Option<Value>> {
    let until = Instant::now() + time;
    let (n, is_job) = match target {
        Target::Run(n) => (n, false),
        Target::Job(n) => (n, true),
    };
    let mut errors = 0;
    let mut last = None;
    let status = loop {
        if stop.wait(Duration::ZERO) {
            return Ok(None);
        }
        let read = access().and_then(|a| Ok(crate::ci::state(a.kind, &a.api, &a.token, &f.repo, n, is_job)?));
        match read {
            Ok(status) => {
                errors = 0;
                if !is_live(&status.state) {
                    break status;
                }
                on_progress(&format!("CI is still {}.", status.state));
                last = Some(status);
            }
            Err(e) => {
                errors += 1;
                // Première lecture ratée (numéro inconnu…) : une erreur, sans réessayer.
                if last.is_none() || errors >= MAX_ERRORS {
                    return Err(e);
                }
            }
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero()
            && let Some(status) = last.take()
        {
            break status;
        }
        stop.wait(left.min(tick));
    };
    if stop.wait(Duration::ZERO) {
        return Ok(None);
    }
    let mut out = json!({ "ended": !is_live(&status.state), "state": status.state, "url": status.url });
    out[if is_job { "job" } else { "run" }] = json!(n);
    if !status.name.is_empty() {
        out["name"] = json!(status.name);
    }
    if !is_job && status.state == "failure" {
        // L'état est connu : une lecture des jobs ratée ne le fait pas perdre.
        let jobs = access().and_then(|a| Ok(crate::ci::jobs(a.kind, &a.api, &a.token, &f.repo, n)?)).unwrap_or_default();
        let failed: Vec<Value> = jobs.iter().filter(|j| j.state == "failure").map(|j| json!({ "id": j.id, "name": j.name })).collect();
        if !failed.is_empty() {
            out["failedJobs"] = json!(failed);
        }
    }
    Ok(Some(out))
}

// ---------------------------------------------------------------------------
// Actions sur la CI
// ---------------------------------------------------------------------------

/// Ce qui sera fait, et de quoi le dire à l'utilisateur (l'interface écrit la phrase).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CiAction {
    RetryRun { run: u64 },
    /// Job en échec ou annulé, nommé par la forge.
    RetryJob { job: u64, name: String },
    /// Job manuel de GitLab.
    Play { run: u64, job: u64, name: String },
    /// `name`, `number`, `branch` : si l'exécution est parmi les dernières.
    Cancel { run: u64, name: Option<String>, number: Option<u64>, branch: Option<String> },
    /// Workflow GitHub (`workflow` : son fichier, `name` : son nom) ou pipeline GitLab (vides).
    /// `params` : paramètres et variables pour la confirmation, un par ligne et en entier.
    Dispatch { workflow: String, name: String, branch: String, inputs: BTreeMap<String, Value>, variables: BTreeMap<String, String>, params: String },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct CiPlan {
    pub forge: Forge,
    pub action: CiAction,
    /// Réponse à l'agent une fois l'action faite.
    pub data: Value,
}

/// Action sur la CI, vérifiée avant d'être demandée à l'utilisateur ou lancée.
pub fn ci_plan(root: &Path, tool: &str, args: &Value) -> Res<CiPlan> {
    if tool == "ci_dispatch" {
        return dispatch_plan(root, args);
    }
    let action = ci_args(tool, args)?;
    let f = forge(root, &crate::remotes::list(root), text(args, "remote"))?;
    match action {
        CiAction::RetryRun { run } => Ok(CiPlan { forge: f, action, data: json!({ "retried": { "run": run } }) }),
        CiAction::RetryJob { job, .. } => {
            let a = access(&f)?;
            retry_job_plan(f, &a, job)
        }
        CiAction::Play { run, job, .. } => {
            if f.kind != "gitlab" {
                return Err("manual_jobs_gitlab_only".into());
            }
            let a = access(&f)?;
            play_plan(f, &a, run, job)
        }
        CiAction::Cancel { run, .. } => {
            let a = access(&f)?;
            Ok(cancel_plan(f, &a, run))
        }
        CiAction::Dispatch { .. } => Err("unknown_tool".into()),
    }
}

/// Exécution et job visés, avant toute requête.
fn ci_args(tool: &str, args: &Value) -> Res<CiAction> {
    let (run, job) = (id(args, "run")?, id(args, "job")?);
    match (tool, run, job) {
        ("ci_retry", Some(run), None) => Ok(CiAction::RetryRun { run }),
        ("ci_retry", None, Some(job)) => Ok(CiAction::RetryJob { job, name: String::new() }),
        ("ci_retry", ..) => Err("run_or_job".into()),
        ("ci_play", Some(run), Some(job)) => Ok(CiAction::Play { run, job, name: String::new() }),
        ("ci_cancel", Some(run), _) => Ok(CiAction::Cancel { run, name: None, number: None, branch: None }),
        ("ci_play" | "ci_cancel", ..) => Err("missing_argument".into()),
        _ => Err("unknown_tool".into()),
    }
}

/// Seulement un job qui n'a pas abouti : en relancer un réussi referait un vieux déploiement.
fn retry_job_plan(f: Forge, a: &Access, job: u64) -> Res<CiPlan> {
    let found = crate::ci::state(a.kind, &a.api, &a.token, &f.repo, job, true)?;
    if !["failure", "canceled"].contains(&found.state.as_str()) {
        return Err("job_not_failed".into());
    }
    let data = json!({ "retried": { "job": job, "name": found.name } });
    Ok(CiPlan { forge: f, action: CiAction::RetryJob { job, name: found.name }, data })
}

fn play_plan(f: Forge, a: &Access, run: u64, job: u64) -> Res<CiPlan> {
    let found = crate::ci::jobs(a.kind, &a.api, &a.token, &f.repo, run)?.into_iter().find(|j| j.id == job).ok_or("unknown_job")?;
    if found.state != "manual" {
        return Err("job_not_manual".into());
    }
    let data = json!({ "started": { "run": run, "job": job, "name": found.name } });
    Ok(CiPlan { forge: f, action: CiAction::Play { run, job, name: found.name }, data })
}

/// Nom et branche si l'exécution est parmi les dernières : le numéro seul ne dit rien.
fn cancel_plan(f: Forge, a: &Access, run: u64) -> CiPlan {
    let known = crate::ci::runs(a.kind, &a.api, &a.token, &f.repo, None, None).unwrap_or_default().into_iter().find(|r| r.id == run);
    let (name, number, branch) = known.map_or((None, None, None), |r| (Some(r.name), r.number, r.branch));
    CiPlan { forge: f, action: CiAction::Cancel { run, name, number, branch }, data: json!({ "canceled": run }) }
}

/// Workflow GitHub ou pipeline GitLab à lancer sur une branche, telle qu'elle est sur le remote.
fn dispatch_plan(root: &Path, args: &Value) -> Res<CiPlan> {
    let inputs = record(args, "inputs")?;
    let variables = record(args, "variables")?;
    let refs = refs_of(root)?;
    let asked = text(args, "branch");
    // Branche donnée : le remote que suit la locale du même nom, s'il y en a une.
    let source = asked.or(refs.head_branch.as_deref()).and_then(|b| source_of(&refs, b));
    let branch = asked.map(str::to_string).or_else(|| source.as_ref().map(|s| s.remote_branch.clone())).ok_or("detached_head")?;
    // `@{-1}` est un nom que git accepte et remplace par une autre branche ; `refs/heads/x` serait
    // lu autrement ici et par la forge.
    if branch.contains("@{") || branch.starts_with("refs/") {
        return Err("invalid_branch_name".into());
    }
    crate::branches::check_branch_name(root, &branch)?;
    let followed = source.filter(|s| s.remote_branch == branch).and_then(|s| s.remote);
    let f = forge(root, &refs.remotes, text(args, "remote").or(followed.as_deref()))?;
    let workflow = text(args, "workflow");
    let github = f.kind == "github";
    let (file, name) = if github {
        if !variables.is_empty() {
            return Err("variables_gitlab_only".into());
        }
        // Sans elle, les workflows seraient lus ailleurs que sur la branche qui sera lancée.
        if crate::git::run(Some(root), &["show-ref", "--verify", "-q", &format!("refs/remotes/{}/{branch}", f.remote)]).is_err() {
            return Err(refuse("unknown_ref", json!({ "branch": branch, "hint": "This branch is not known on the remote: `fetch` first, or push it." })));
        }
        let available = crate::ci::dispatch_workflows(root, &f.remote, &branch);
        let found = available.iter().find(|w| Some(w.file.as_str()) == workflow).or_else(|| available.iter().find(|w| Some(w.name.as_str()) == workflow));
        let Some(found) = found else { return Err(refuse("unknown_workflow", json!({ "branch": branch, "available": available }))) };
        (found.file.clone(), found.name.clone())
    } else if workflow.is_some() {
        return Err("workflow_github_only".into());
    } else {
        Default::default()
    };
    // GitHub ne prend que du texte ; GitLab, des valeurs typées.
    let inputs: BTreeMap<String, Value> = inputs.into_iter().map(|(k, v)| if github { (k, json!(as_text(&v))) } else { (k, v) }).collect();
    let variables: BTreeMap<String, String> = variables.iter().map(|(k, v)| (k.clone(), as_text(v))).collect();
    let shown = inputs.iter().map(|(k, v)| (k, v.clone())).chain(variables.iter().map(|(k, v)| (k, json!(v))));
    let params = shown.map(|(k, v)| format!("{} = {}", explicit(k), explicit(&v.to_string()))).collect::<Vec<_>>().join("\n");

    let mut started = json!({ "branch": branch, "remote": f.remote });
    if !file.is_empty() {
        started["workflow"] = json!(file);
    }
    let mut data = json!({ "started": started, "next": "The run appears in `ci_runs` after a few seconds." });
    // Commits locaux que la forge ne verra pas.
    let upstream = format!("{}/{branch}", f.remote);
    if let Some(local) = refs.refs.iter().find(|r| r.kind == "local" && r.upstream.as_deref() == Some(upstream.as_str())).filter(|r| r.ahead > 0) {
        data["warning"] = json!(format!("{} local commit(s) of {branch} are not pushed: the run does not include them.", local.ahead));
    }
    Ok(CiPlan { forge: f, action: CiAction::Dispatch { workflow: file, name, branch, inputs, variables, params }, data })
}

/// Fait ce que dit le plan, et rend la réponse à l'agent.
pub fn run_ci(plan: CiPlan) -> Res<Value> {
    let a = access(&plan.forge)?;
    launch(&plan, &a)?;
    Ok(plan.data)
}

fn launch(plan: &CiPlan, a: &Access) -> Result<(), String> {
    let (kind, api, token, repo) = (a.kind, a.api.as_str(), a.token.as_str(), plan.forge.repo.as_str());
    match &plan.action {
        CiAction::RetryRun { run } => crate::ci::retry(kind, api, token, repo, *run),
        CiAction::RetryJob { job, .. } => crate::ci::retry_job(kind, api, token, repo, *job),
        CiAction::Play { job, .. } => crate::ci::play_job(kind, api, token, repo, *job),
        CiAction::Cancel { run, .. } => crate::ci::cancel(kind, api, token, repo, *run),
        CiAction::Dispatch { workflow, branch, inputs, variables, .. } => crate::ci::dispatch(kind, api, token, repo, workflow, branch, inputs, variables),
    }
}

// ---------------------------------------------------------------------------
// Ouvrir une PR / MR
// ---------------------------------------------------------------------------

/// Push à faire avant d'ouvrir la PR / MR (par la file d'opérations de l'app).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PullPush {
    pub branch: String,
    /// Remote à nommer ; `None` : celui de la branche suivie.
    pub remote: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PullPlan {
    pub forge: Forge,
    pub request: NewPull,
    pub push: Option<PullPush>,
}

/// PR / MR à ouvrir pour une branche du dépôt, vérifiée avant de pousser quoi que ce soit.
pub fn pull_plan(root: &Path, args: &Value) -> Res<PullPlan> {
    let title = text(args, "title").ok_or("missing_argument")?;
    let refs = refs_of(root)?;
    let branch = text(args, "branch").or(refs.head_branch.as_deref()).ok_or("detached_head")?;
    let source = source_of(&refs, branch).ok_or("unknown_ref")?;
    let remote = source.remote.as_deref().ok_or("no_remote")?;
    let f = forge(root, &refs.remotes, Some(remote))?;
    let a = access(&f)?;
    let reviewers = reviewers(&f, &a, args)?;
    let target = match text(args, "target") {
        Some(t) => t.to_string(),
        None => crate::pulls::default_branch(a.kind, &a.api, &f.repo, &a.token)
            .map_err(|_| refuse("missing_argument", json!({ "hint": "Give `target`: the remote's default branch could not be read." })))?,
    };
    if target == source.remote_branch {
        return Err("same_branch".into());
    }
    let push = source.needs_push.then(|| {
        let tracked = refs.refs.iter().any(|r| r.kind == "local" && r.short == branch && r.upstream.is_some());
        PullPush { branch: branch.into(), remote: (!tracked).then(|| remote.to_string()) }
    });
    let request = NewPull {
        source_repo: f.repo.clone(),
        source_branch: source.remote_branch,
        target_repo: f.repo.clone(),
        target_branch: target,
        title: title.into(),
        body: text(args, "body").unwrap_or_default().into(),
        draft: args["draft"] == json!(true),
        assignees: vec![],
        reviewers,
        labels: vec![],
    };
    Ok(PullPlan { forge: f, request, push })
}

/// Relecteurs demandés, parmi les personnes connues du dépôt (GitLab veut leur identifiant).
fn reviewers(f: &Forge, a: &Access, args: &Value) -> Res<Vec<Person>> {
    let asked: Vec<&str> = args.get("reviewers").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).map(str::trim).filter(|l| !l.is_empty()).collect()).unwrap_or_default();
    if asked.is_empty() {
        return Ok(vec![]);
    }
    let url = providers::instance(a.kind, &f.url)?.url;
    let options = match crate::pulls::cached_options(a.kind, &url, &f.repo).filter(|o| !o.from_owner) {
        Some(o) => o,
        None => crate::pulls::refresh_options(a.kind, &a.api, &url, &f.repo, &a.token)?,
    };
    pick(&asked, &options.people)
}

fn pick(asked: &[&str], people: &[Person]) -> Res<Vec<Person>> {
    let find = |login: &str| people.iter().find(|p| p.login.to_lowercase() == login.to_lowercase());
    let unknown: Vec<&str> = asked.iter().copied().filter(|l| find(l).is_none()).collect();
    if !unknown.is_empty() {
        return Err(refuse("unknown_reviewer", json!({ "unknown": unknown })));
    }
    Ok(asked.iter().filter_map(|l| find(l)).cloned().collect())
}

/// Ouvre la PR / MR du plan (sa branche déjà poussée), et rend la réponse à l'agent.
pub fn create_pull(plan: &PullPlan) -> Res<Value> {
    open_pull(plan, &access(&plan.forge)?)
}

fn open_pull(plan: &PullPlan, a: &Access) -> Res<Value> {
    let pull = crate::pulls::create(a.kind, &a.api, &a.token, &plan.request)?;
    let mut out = json!({
        "number": pull.number,
        "url": pull.url,
        "title": pull.title,
        "existing": pull.existing,
        "pushedFirst": plan.push.is_some(),
        "source": plan.request.source_branch,
        "target": plan.request.target_branch,
    });
    if !pull.warnings.is_empty() {
        out["warnings"] = json!(pull.warnings);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::run;
    use crate::git::tests::{commit_file, temp_repo};
    use crate::providers::tests::serve;

    fn forge_for(kind: &str) -> Forge {
        Forge { remote: "origin".into(), kind: kind.into(), url: format!("https://{kind}.com"), repo: "g/p".into(), account: "a".into() }
    }
    fn access_to(kind: Kind, api: &str) -> Access {
        Access { kind, api: api.into(), token: "t".into() }
    }
    fn code<T: std::fmt::Debug>(r: Res<T>) -> String {
        r.unwrap_err().error
    }
    /// Dépôt dont `origin` est sur l'instance propre au test ; le compte connecté y est ajouté
    /// à la table des profils (partagée par les tests, cf. `remotes::add_test_account`).
    fn repo_on(kind: &str, host: &str) -> tempfile::TempDir {
        let dir = temp_repo();
        commit_file(dir.path(), "a.txt", "a\n");
        run(Some(dir.path()), &["remote", "add", "origin", &format!("git@{host}:G/P.git")]).unwrap();
        crate::remotes::tests::add_test_account(kind, host);
        dir
    }

    #[test]
    fn dates_are_iso() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_709_210_096), "2024-02-29T12:34:56.000Z");
        let s = "2026-12-27T23:59:59Z";
        assert_eq!(iso(crate::pull_view::iso_time(s).unwrap()), "2026-12-27T23:59:59.000Z");
    }

    #[test]
    fn ids_are_positive_integers() {
        let args = json!({ "run": 12, "zero": 0, "text": "12", "half": 1.5, "null": null, "float": 12.0 });
        assert_eq!(id(&args, "run"), Ok(Some(12)));
        assert_eq!(id(&args, "float"), Ok(Some(12)));
        assert_eq!(id(&args, "absent"), Ok(None));
        for bad in ["zero", "text", "half", "null"] {
            assert_eq!(code(id(&args, bad)), "invalid_argument", "{bad}");
        }
        assert_eq!((read_id(&args, "run"), read_id(&args, "text")), (Ok(12), Ok(12)));
        for bad in ["zero", "half", "null", "absent"] {
            assert_eq!(code(read_id(&args, bad)), "invalid_argument", "{bad}");
        }
    }

    /// Cas partagés avec l'interface (lib/pulls.test.ts) : mêmes résultats des deux côtés.
    #[test]
    fn source_branch_is_read_like_the_interface() {
        let cases: Value = serde_json::from_str(include_str!("../../src/lib/pullSource.cases.json")).unwrap();
        for case in cases["cases"].as_array().unwrap() {
            let mut refs = RefsInfo::default();
            for r in case["remotes"].as_array().unwrap() {
                refs.remotes.push(Remote { name: r.as_str().unwrap().into(), ..Default::default() });
            }
            for r in case["refs"].as_array().unwrap() {
                refs.refs.push(crate::history::GitRef {
                    name: String::new(),
                    short: r["short"].as_str().unwrap().into(),
                    kind: r["kind"].as_str().unwrap().into(),
                    target: String::new(),
                    upstream: r["upstream"].as_str().map(Into::into),
                    ahead: r["ahead"].as_u64().unwrap_or(0) as u32,
                    behind: 0,
                    gone: r["gone"] == json!(true),
                });
            }
            let got = source_of(&refs, case["branch"].as_str().unwrap()).map(|s| json!({ "remote": s.remote, "remoteBranch": s.remote_branch, "needsPush": s.needs_push }));
            assert_eq!(got.unwrap_or(Value::Null), case["source"], "{}", case["name"]);
        }
    }

    #[test]
    fn forge_needs_a_known_remote_and_an_account() {
        let dir = repo_on("gitlab", "gitlab.agent-forge.test");
        let p = dir.path();
        run(Some(p), &["remote", "add", "sans-compte", "git@github.com:o/r.git"]).unwrap();
        run(Some(p), &["remote", "add", "ailleurs", "git@exemple.agent-forge.test:o/r.git"]).unwrap();
        let remotes = crate::remotes::list(p);
        let f = forge(p, &remotes, None).unwrap();
        assert_eq!((f.remote.as_str(), f.kind.as_str(), f.url.as_str(), f.repo.as_str()), ("origin", "gitlab", "https://gitlab.agent-forge.test", "g/p"));
        assert_eq!(code(forge(p, &remotes, Some("absent"))), "unknown_remote");
        assert_eq!(code(forge(p, &remotes, Some("sans-compte"))), "no_account");
        assert_eq!(code(forge(p, &remotes, Some("ailleurs"))), "no_forge");
        assert_eq!(code(forge(p, &[], None)), "no_remote");
    }

    #[test]
    fn the_token_only_goes_to_the_instance_of_its_account() {
        let dir = repo_on("gitlab", "gitlab.agent-token.test");
        let f = forge(dir.path(), &crate::remotes::list(dir.path()), None).unwrap();
        assert_eq!(code(access(&Forge { url: "https://ailleurs.test".into(), ..f.clone() }).map(|_| ())), "account_missing");
        assert_eq!(code(access(&Forge { kind: "github".into(), ..f.clone() }).map(|_| ())), "account_missing");
        assert_eq!(code(access(&Forge { account: "inconnu".into(), ..f }).map(|_| ())), "account_missing");
    }

    #[test]
    fn ci_arguments_are_checked_before_any_request() {
        let check = |tool: &str, args: Value| ci_args(tool, &args);
        assert_eq!(check("ci_retry", json!({ "run": 12 })), Ok(CiAction::RetryRun { run: 12 }));
        assert_eq!(check("ci_retry", json!({ "job": 34 })), Ok(CiAction::RetryJob { job: 34, name: String::new() }));
        assert_eq!(code(check("ci_retry", json!({}))), "run_or_job");
        assert_eq!(code(check("ci_retry", json!({ "run": 12, "job": 34 }))), "run_or_job");
        assert_eq!(code(check("ci_retry", json!({ "run": "12" }))), "invalid_argument");
        assert_eq!(code(check("ci_play", json!({ "job": 2 }))), "missing_argument");
        assert_eq!(code(check("ci_cancel", json!({}))), "missing_argument");
        assert_eq!(wait_args(&json!({ "run": 1 })), Ok((Target::Run(1), 600.0)));
        assert_eq!(wait_args(&json!({ "job": 1, "timeout": null })), Ok((Target::Job(1), 600.0)));
        assert_eq!(wait_args(&json!({ "job": 1, "timeout": 5000 })), Ok((Target::Job(1), 780.0)));
        assert_eq!(wait_args(&json!({ "job": 1, "timeout": "60" })), Ok((Target::Job(1), 60.0)));
        assert_eq!(code(wait_args(&json!({ "run": 1, "job": 2 }))), "run_or_job");
        assert_eq!(code(wait_args(&json!({ "run": 1, "timeout": -1 }))), "invalid_argument");
    }

    #[test]
    fn plays_only_a_manual_job_and_names_it() {
        let jobs = r#"[{"id":1,"name":"test","status":"success"},{"id":2,"name":"deploy","status":"manual"}]"#;
        let (url, requests) = serve(vec![(200, jobs), (200, jobs), (200, jobs), (200, "{}")]);
        let a = access_to(Kind::GitLab, &url);
        assert_eq!(code(play_plan(forge_for("gitlab"), &a, 9, 3)), "unknown_job");
        assert_eq!(code(play_plan(forge_for("gitlab"), &a, 9, 1)), "job_not_manual");
        let plan = play_plan(forge_for("gitlab"), &a, 9, 2).unwrap();
        assert_eq!(plan.action, CiAction::Play { run: 9, job: 2, name: "deploy".into() });
        assert_eq!(plan.data, json!({ "started": { "run": 9, "job": 2, "name": "deploy" } }));
        // Le plan passe par l'interface et en revient tel quel.
        let back: CiPlan = serde_json::from_value(serde_json::to_value(&plan).unwrap()).unwrap();
        assert_eq!(back, plan);
        launch(&back, &a).unwrap();
        assert!(requests.iter().nth(3).unwrap().starts_with("POST /projects/g%2Fp/jobs/2/play "));
    }

    #[test]
    fn manual_jobs_are_for_gitlab_only() {
        let dir = repo_on("github", "github.agent-play.test");
        assert_eq!(code(ci_plan(dir.path(), "ci_play", &json!({ "run": 1, "job": 2 }))), "manual_jobs_gitlab_only");
        let plan = ci_plan(dir.path(), "ci_retry", &json!({ "run": 2 })).unwrap();
        assert_eq!(plan.data, json!({ "retried": { "run": 2 } }));
    }

    #[test]
    fn retries_only_a_job_that_did_not_succeed() {
        let (url, _r) = serve(vec![(200, r#"{"id":5,"name":"deploy","status":"success"}"#), (200, r#"{"id":5,"name":"deploy","status":"failed"}"#)]);
        let a = access_to(Kind::GitLab, &url);
        assert_eq!(code(retry_job_plan(forge_for("gitlab"), &a, 5)), "job_not_failed");
        assert_eq!(retry_job_plan(forge_for("gitlab"), &a, 5).unwrap().action, CiAction::RetryJob { job: 5, name: "deploy".into() });
    }

    #[test]
    fn cancel_names_a_recent_run_or_keeps_its_number() {
        let (url, _r) = serve(vec![(200, r#"{"workflow_runs":[{"id":11,"run_number":437,"name":"CI","status":"in_progress","head_branch":"main","head_sha":"abc"}]}"#), (500, "{}")]);
        let a = access_to(Kind::GitHub, &url);
        let named = cancel_plan(forge_for("github"), &a, 11);
        assert_eq!(named.action, CiAction::Cancel { run: 11, name: Some("CI".into()), number: Some(437), branch: Some("main".into()) });
        let bare = cancel_plan(forge_for("github"), &a, 11);
        assert_eq!(bare.action, CiAction::Cancel { run: 11, name: None, number: None, branch: None });
    }

    #[test]
    fn dispatch_lists_the_workflows_then_plans_what_will_run() {
        let dir = repo_on("github", "github.agent-dispatch.test");
        let p = dir.path();
        std::fs::create_dir_all(p.join(".github/workflows")).unwrap();
        commit_file(p, ".github/workflows/release.yml", "name: Nouvelle version\non:\n  workflow_dispatch:\n");
        run(Some(p), &["update-ref", "refs/remotes/origin/main", "HEAD~1"]).unwrap();
        run(Some(p), &["config", "branch.main.remote", "origin"]).unwrap();
        run(Some(p), &["config", "branch.main.merge", "refs/heads/main"]).unwrap();
        // Le workflow n'est pas encore poussé : la forge ne l'a pas.
        assert_eq!(dispatch_plan(p, &json!({ "workflow": "release.yml" })).unwrap_err(), refuse("unknown_workflow", json!({ "branch": "main", "available": [] })));
        run(Some(p), &["update-ref", "refs/remotes/origin/main", "HEAD"]).unwrap();
        commit_file(p, "b.txt", "b\n");

        let none = dispatch_plan(p, &json!({})).unwrap_err();
        assert_eq!((none.error.as_str(), &none.extra.unwrap()["available"][0]["file"]), ("unknown_workflow", &json!("release.yml")));
        assert_eq!(code(dispatch_plan(p, &json!({ "workflow": "release.yml", "variables": { "A": "1" } }))), "variables_gitlab_only");
        assert_eq!(code(dispatch_plan(p, &json!({ "inputs": [1] }))), "invalid_argument");
        assert_eq!(code(dispatch_plan(p, &json!({ "branch": "a..b" }))), "invalid_branch_name");
        assert_eq!(code(dispatch_plan(p, &json!({ "branch": "@{-1}" }))), "invalid_branch_name");
        assert_eq!(code(dispatch_plan(p, &json!({ "branch": "refs/heads/main" }))), "invalid_branch_name");
        // Pas sur le remote : jamais lue dans la copie locale.
        assert_eq!(code(dispatch_plan(p, &json!({ "branch": "locale", "workflow": "release.yml" }))), "unknown_ref");

        let long = "x".repeat(300);
        let plan = dispatch_plan(p, &json!({ "workflow": "Nouvelle version", "inputs": { "dry": true, "level": "minor", "note": long } })).unwrap();
        let CiAction::Dispatch { workflow, name, branch, inputs, params, .. } = &plan.action else { panic!("{plan:?}") };
        assert_eq!((workflow.as_str(), name.as_str(), branch.as_str()), ("release.yml", "Nouvelle version", "main"));
        // GitHub ne prend que du texte ; la confirmation montre la valeur entière, qui part.
        assert_eq!((&inputs["dry"], &inputs["note"]), (&json!("true"), &json!(long)));
        assert_eq!(params, &format!("dry = \"true\"\nlevel = \"minor\"\nnote = \"{long}\""));
        assert_eq!(explicit("a\u{202e}b"), "a\\u{202e}b");
        assert_eq!(plan.data["started"], json!({ "workflow": "release.yml", "branch": "main", "remote": "origin" }));
        assert!(plan.data["warning"].as_str().unwrap().starts_with("1 local commit(s) of main"));
    }

    #[test]
    fn dispatch_follows_the_remote_of_the_branch() {
        let dir = repo_on("gitlab", "gitlab.agent-follow.test");
        let p = dir.path();
        run(Some(p), &["remote", "add", "amont", "git@gitlab.agent-follow.test:equipe/p.git"]).unwrap();
        run(Some(p), &["update-ref", "refs/remotes/amont/main", "HEAD"]).unwrap();
        run(Some(p), &["config", "branch.main.remote", "amont"]).unwrap();
        run(Some(p), &["config", "branch.main.merge", "refs/heads/main"]).unwrap();
        for args in [json!({}), json!({ "branch": "main" })] {
            assert_eq!(dispatch_plan(p, &args).unwrap().forge.repo, "equipe/p");
        }
        assert_eq!(dispatch_plan(p, &json!({ "branch": "autre" })).unwrap().forge.repo, "g/p");
        assert_eq!(dispatch_plan(p, &json!({ "remote": "origin" })).unwrap().forge.repo, "g/p");
        assert_eq!(code(dispatch_plan(p, &json!({ "workflow": "x.yml" }))), "workflow_github_only");
        // GitLab garde les valeurs typées.
        let plan = dispatch_plan(p, &json!({ "inputs": { "n": 4 }, "variables": { "V": true } })).unwrap();
        let CiAction::Dispatch { inputs, variables, params, .. } = &plan.action else { panic!("{plan:?}") };
        assert_eq!((&inputs["n"], variables["V"].as_str(), params.as_str()), (&json!(4), "true", "n = 4\nV = \"true\""));
    }

    #[test]
    fn waits_for_the_end_and_names_the_failed_jobs() {
        let (url, _r) = serve(vec![
            (200, r#"{"id":7,"status":"running"}"#),
            // Réseau coupé un moment : l'attente continue.
            (500, "{}"),
            (200, r#"{"id":7,"status":"failed","web_url":"https://gl/7"}"#),
            (200, r#"[{"id":71,"name":"test","status":"failed"},{"id":70,"name":"build","status":"success"}]"#),
        ]);
        let mut seen = vec![];
        let tick = Duration::from_millis(5);
        let got = ci_wait(&forge_for("gitlab"), || Ok(access_to(Kind::GitLab, &url)), Target::Run(7), Duration::from_secs(60), tick, &Stop::default(), |m| seen.push(m.to_string()));
        assert_eq!(got.unwrap().unwrap(), json!({ "run": 7, "ended": true, "state": "failure", "url": "https://gl/7", "failedJobs": [{ "id": 71, "name": "test" }] }));
        assert_eq!(seen, ["CI is still running."]);
    }

    #[test]
    fn a_wait_can_run_out_fail_at_once_or_be_stopped() {
        let (url, _r) = serve(vec![(200, r#"{"id":8,"name":"deploy","status":"running"}"#), (404, "{}"), (200, r#"{"id":8,"name":"deploy","status":"running"}"#)]);
        let f = forge_for("gitlab");
        let wait = |stop: &Stop, time| ci_wait(&f, || Ok(access_to(Kind::GitLab, &url)), Target::Job(8), time, TICK, stop, |_| {});
        // Toujours en cours à la fin de l'attente : dit, pas une erreur.
        assert_eq!(wait(&Stop::default(), Duration::ZERO).unwrap().unwrap(), json!({ "job": 8, "ended": false, "state": "running", "name": "deploy", "url": null }));
        assert!(wait(&Stop::default(), Duration::from_secs(60)).is_err());
        // Arrêtée pendant la pause de 20 s : elle rend la main tout de suite.
        let stop = stop_of(990_001);
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(200));
            stop_wait(990_001);
        });
        let start = Instant::now();
        assert_eq!(wait(&stop, Duration::from_secs(60)), Ok(None));
        assert!(start.elapsed() < Duration::from_secs(10));
        // Arrêt arrivé avant l'attente : rien n'est lu (plus de réponse du faux serveur).
        stop_wait(990_002);
        assert_eq!(wait(&stop_of(990_002), Duration::from_secs(60)), Ok(None));
    }

    #[test]
    fn a_disconnected_account_ends_the_wait() {
        let (url, requests) = serve(vec![(200, r#"{"id":7,"status":"running"}"#)]);
        let calls = std::cell::Cell::new(0);
        let access = || {
            calls.set(calls.get() + 1);
            if calls.get() == 1 { Ok(access_to(Kind::GitLab, &url)) } else { Err("account_missing".into()) }
        };
        let got = ci_wait(&forge_for("gitlab"), access, Target::Run(7), Duration::from_secs(60), Duration::from_millis(5), &Stop::default(), |_| {});
        assert_eq!((code(got), calls.get()), ("account_missing".into(), 1 + MAX_ERRORS));
        assert_eq!(requests.iter().count(), 1);
    }

    #[test]
    fn a_page_reload_stops_every_wait() {
        let stop = stop_of(990_003);
        assert!(!stop.wait(Duration::ZERO));
        stop_all_waits();
        assert!(stop.wait(Duration::ZERO));
    }

    #[test]
    fn unreadable_repositories_give_a_known_code() {
        let missing = std::env::temp_dir().join("gitgr-absent-agent-forge");
        let expected = crate::history::refs(&missing).unwrap_err();
        assert_eq!(code(refs_of(&missing)), expected);
        assert_eq!(crate::git::classify_error("fatal: detected dubious ownership in repository"), Some("dubious_ownership"));
    }

    #[test]
    fn reviewers_are_among_the_known_people() {
        let camille = Person { id: 5, login: "Camille".into(), name: None, avatar: None };
        assert_eq!(pick(&["camille"], std::slice::from_ref(&camille)), Ok(vec![camille.clone()]));
        assert_eq!(pick(&["camille", "inconnu"], &[camille]), Err(refuse("unknown_reviewer", json!({ "unknown": ["inconnu"] }))));
    }

    #[test]
    fn opens_the_planned_pull() {
        let (url, requests) = serve(vec![(201, r#"{"iid":5,"web_url":"https://gl/5","title":"Ajout"}"#)]);
        let request = NewPull {
            source_repo: "g/p".into(),
            source_branch: "sujet".into(),
            target_repo: "g/p".into(),
            target_branch: "main".into(),
            title: "Ajout".into(),
            body: "Pourquoi".into(),
            draft: false,
            assignees: vec![],
            reviewers: vec![],
            labels: vec![],
        };
        let plan = PullPlan { forge: forge_for("gitlab"), request, push: Some(PullPush { branch: "sujet".into(), remote: None }) };
        let back: PullPlan = serde_json::from_value(serde_json::to_value(&plan).unwrap()).unwrap();
        assert_eq!(back, plan);
        let data = open_pull(&back, &access_to(Kind::GitLab, &url)).unwrap();
        assert_eq!(data, json!({ "number": 5, "url": "https://gl/5", "title": "Ajout", "existing": false, "pushedFirst": true, "source": "sujet", "target": "main" }));
        assert!(requests.recv().unwrap().contains(r#""source_branch":"sujet""#));
    }

    #[test]
    fn a_pull_needs_a_title_a_branch_and_a_remote() {
        let dir = temp_repo();
        let p = dir.path();
        commit_file(p, "a.txt", "a\n");
        assert_eq!(code(pull_plan(p, &json!({}))), "missing_argument");
        assert_eq!(code(pull_plan(p, &json!({ "title": "T", "branch": "absente" }))), "unknown_ref");
        assert_eq!(code(pull_plan(p, &json!({ "title": "T" }))), "no_remote");
        run(Some(p), &["checkout", "-q", "--detach"]).unwrap();
        assert_eq!(code(pull_plan(p, &json!({ "title": "T" }))), "detached_head");
    }
}
