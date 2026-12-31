//! Suivi des pull requests (GitHub) et merge requests (GitLab) : liste des ouvertes, détail
//! (relectures, fils de discussion, checks / pipelines, possibilité de merger) et actions
//! (commenter, répondre, résoudre un fil, relire, fermer / rouvrir, brouillon, merger, mettre à
//! jour la branche).
//!
//! GitHub : GraphQL pour lire (une requête pour la liste, une pour le détail : relectures,
//! fils et checks sont imbriqués), REST pour la plupart des actions, GraphQL pour celles qui
//! n'existent pas en REST (fils, brouillon, auto-merge). GitLab : REST.
//!
//! Les fichiers et le diff d'une PR / MR sont lus en local (`files` / `file_diff`), après avoir
//! récupéré son commit de tête s'il manque (`ensure_head`).

use crate::git::{run, run_raw};
use crate::providers::Kind;
use crate::pulls::{Label, Method, Person, check_ref, check_repo, enc, message, now, parse_label, parse_person, project, refused, request, text};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

// ---------------------------------------------------------------------------
// Modèle commun
// ---------------------------------------------------------------------------

/// Une PR / MR dans la liste.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullSummary {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// "open", "draft", "merged" ou "closed".
    pub state: String,
    pub author: Option<Person>,
    pub source_branch: String,
    /// Branche source dans un autre dépôt (fork).
    pub fork: bool,
    /// Dépôt de la branche source d'un fork (`propriétaire/dépôt`), s'il est connu (GitHub
    /// toujours, GitLab dans le détail).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_repo: Option<String>,
    pub target_branch: String,
    pub head_sha: Option<String>,
    /// Secondes Unix.
    pub created_at: i64,
    pub updated_at: i64,
    /// "approved", "changes" (changements demandés), "required" (relecture attendue) ; absent : rien de connu.
    pub review: Option<String>,
    /// "success", "failure", "pending" ou "neutral" ; absent : pas de checks / pipeline.
    pub checks: Option<String>,
    pub reviewers: Vec<Person>,
    pub assignees: Vec<Person>,
    pub labels: Vec<Label>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullList {
    pub pulls: Vec<PullSummary>,
    pub fetched_at: u64,
    /// Plus de PR / MR ouvertes que la liste n'en montre (100).
    pub truncated: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub author: Person,
    /// "approved", "changes", "commented" ou "pending" (relecture demandée, pas encore faite).
    pub state: String,
    pub at: Option<i64>,
    /// Son auteur peut écrire dans le dépôt : sinon son approbation ne compte pas pour le merge
    /// (n'importe qui peut approuver une PR d'un dépôt public).
    pub counts: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    /// Suggestions de code du commentaire, dans l'ordre (GitHub : une seule, ses lignes valent pour toutes).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub suggestions: Vec<Suggestion>,
    pub id: String,
    pub author: Option<Person>,
    pub body: String,
    pub at: i64,
}

/// Fil de discussion : commentaire général (sans fichier) ou sur une ligne du code.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    /// Peut être résolu / rouvert (fil sur le code ; GitLab : fil de discussion).
    pub resolvable: bool,
    pub resolved: bool,
    /// On peut y répondre (pas un commentaire isolé de GitHub).
    pub replyable: bool,
    pub path: Option<String>,
    pub line: Option<u32>,
    /// Côté de la ligne : `old` (ligne supprimée, numéro de l'ancienne version) ou `new`.
    pub side: Option<String>,
    /// Première ligne d'un fil sur une plage (même côté que `line`).
    pub start_line: Option<u32>,
    pub comments: Vec<Comment>,
}

/// Suggestion de code : remplace les lignes `start` à `line` de la nouvelle version.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    /// Numéro chez GitLab.
    pub id: Option<u64>,
    pub start: u32,
    pub line: u32,
    /// Contenu actuel de ces lignes.
    pub before: Vec<String>,
    pub appliable: bool,
    pub applied: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    /// Mêmes valeurs que `PullSummary::checks`.
    pub state: String,
    pub url: Option<String>,
    /// Exécution GitHub Actions / pipeline GitLab du check, et son job : de quoi lire ses étapes
    /// et son journal dans GitGR. Absents : check d'une autre application (statut externe).
    pub run: Option<u64>,
    pub job: Option<u64>,
}

/// Ce que permet le provider pour le merge.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MergeInfo {
    pub can_merge: bool,
    /// Ce qui empêche le merge : "not_open", "draft", "conflicts", "behind", "changes",
    /// "approvals", "checks", "checks_pending", "threads", "checking", "forbidden", "blocked".
    pub blockers: Vec<String>,
    /// Modes permis par le dépôt : "merge", "squash", "rebase" (le premier est proposé).
    pub methods: Vec<String>,
    /// Supprimer la branche source après le merge, d'office.
    pub delete_branch: bool,
    /// Merge automatique (quand les checks passent) : absent s'il n'est pas permis ; sinon s'il est déjà demandé.
    pub auto_merge: Option<bool>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullDetail {
    #[serde(flatten)]
    pub pull: PullSummary,
    pub body: String,
    pub reviews: Vec<Review>,
    pub threads: Vec<Thread>,
    /// Il manque des relectures, des discussions ou des checks (trop nombreux, ou pas pu être lus).
    pub partial: bool,
    pub checks_list: Vec<Check>,
    pub merge: MergeInfo,
    /// Le compte peut modifier la PR / MR (titre, état…).
    pub can_update: bool,
    /// De quoi relancer les jobs en échec : exécutions de workflow GitHub Actions, pipeline GitLab.
    /// Vide : rien à relancer (ou checks d'une autre application, pas relançables d'ici).
    pub retry: Vec<u64>,
}

/// Une ligne du diff d'une PR / MR : ses numéros dans l'ancienne et la nouvelle version (une
/// ligne supprimée n'a pas de `new`, une ajoutée pas de `old`), et ses positions comptées dans
/// chaque version (`old_pos` / `new_pos` : le numéro qu'elle aurait, ou celui de la ligne qui
/// la suit, comme GitLab compte pour son `line_code`).
#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct LinePos {
    pub old: Option<u32>,
    pub new: Option<u32>,
    #[serde(rename = "oldPos")]
    pub old_pos: u32,
    #[serde(rename = "newPos")]
    pub new_pos: u32,
}

impl LinePos {
    /// Ligne supprimée : commentée côté ancienne version.
    fn old_side(&self) -> bool {
        self.new.is_none()
    }
    fn number(&self) -> u32 {
        self.new.or(self.old).unwrap_or(0)
    }
}

/// Commentaire sur une ligne (ou une plage : `from` → `at`) du diff d'une PR / MR.
#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct LineTarget {
    pub path: String,
    #[serde(rename = "oldPath")]
    pub old_path: Option<String>,
    /// Dernière ligne (la seule pour un commentaire sur une ligne).
    pub at: LinePos,
    /// Première ligne d'une plage, du même côté que `at`.
    pub from: Option<LinePos>,
    pub body: String,
}

/// Action demandée par l'interface (toujours après un clic explicite).
#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PullAction {
    Comment { body: String },
    Reply { thread: String, body: String },
    /// Nouveau fil sur une ligne ou une plage du diff, au commit `sha` (la tête de la PR / MR
    /// affichée). Ligne supprimée : côté ancienne version.
    LineComment {
        #[serde(flatten)]
        target: LineTarget,
        sha: String,
    },
    Resolve { thread: String, resolved: bool },
    /// Applique une suggestion de code : un commit de la forge sur la branche de la PR / MR.
    ApplySuggestion {
        /// Numéro chez GitLab, qui sait l'appliquer seul.
        suggestion: Option<u64>,
        thread: String,
        path: String,
        start: u32,
        line: u32,
        /// Lignes proposées (vide : les lignes sont retirées).
        lines: Vec<String>,
        /// Tête affichée : un commit poussé depuis fait refuser.
        sha: String,
        /// Auteur de la suggestion, cité dans le commit.
        author: Option<Person>,
    },
    /// `event` : "approve", "changes" (GitHub seulement) ou "comment". `comments` : la
    /// relecture en brouillon (commentaires sur des lignes), publiée avec elle, au commit `sha`.
    Review {
        event: String,
        body: String,
        #[serde(default)]
        comments: Vec<LineTarget>,
        #[serde(default)]
        sha: Option<String>,
    },
    /// Retire son approbation (GitLab).
    Unapprove,
    SetOpen { open: bool },
    SetDraft { draft: bool },
    /// Change la branche cible.
    SetBase { branch: String },
    Merge {
        method: String,
        #[serde(rename = "deleteBranch")]
        delete_branch: bool,
        /// Quand les checks passeront (auto-merge / merge when pipeline succeeds).
        auto: bool,
        /// Tête de la PR / MR affichée : un commit poussé depuis n'est pas fusionné sans être vu.
        #[serde(default)]
        sha: Option<String>,
    },
    /// Met la branche à jour avec la cible (GitHub : merge de la cible ; GitLab : rebase).
    UpdateBranch,
    /// Relance les jobs en échec de ces exécutions (GitHub) / de ce pipeline (GitLab).
    RetryFailed { runs: Vec<u64> },
    /// Titre, description, relecteurs, assignés et étiquettes (listes complètes : remplacent les actuelles).
    Edit {
        title: String,
        body: String,
        reviewers: Vec<Person>,
        assignees: Vec<Person>,
        labels: Vec<String>,
    },
}

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------

/// Date ISO 8601 (`2026-11-17T09:30:00Z`, `…+01:00`, fractions de seconde) en secondes Unix.
pub(crate) fn iso_time(s: &str) -> Option<i64> {
    let s = s.trim();
    let num = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    let mut rest = &s[19..];
    if let Some(r) = rest.strip_prefix('.') {
        rest = r.trim_start_matches(|c: char| c.is_ascii_digit());
    }
    let offset = match rest {
        "" | "Z" | "z" => 0,
        o if (o.starts_with('+') || o.starts_with('-')) && o.len() >= 6 => {
            let sign = if o.starts_with('-') { -1 } else { 1 };
            sign * (o.get(1..3)?.parse::<i64>().ok()? * 3600 + o.get(4..6)?.parse::<i64>().ok()? * 60)
        }
        _ => return None,
    };
    // Jours depuis 1970-01-01 (algorithme de H. Hinnant).
    let (y2, m2) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + mi * 60 + se - offset)
}

fn time_of(v: &Value) -> i64 {
    v.as_str().and_then(iso_time).unwrap_or(0)
}

/// `owner/name` d'un dépôt GitHub (exactement deux parties).
fn github_repo(repo: &str) -> Result<(&str, &str), String> {
    check_repo(repo)?;
    match repo.split_once('/') {
        Some((o, n)) if !n.contains('/') => Ok((o, n)),
        _ => Err("pull_repo_invalid".into()),
    }
}

/// Adresse de l'API GraphQL : `https://api.github.com/graphql`, `<instance>/api/graphql`
/// (GitHub Enterprise, dont l'API REST est sous `/api/v3`).
fn graphql_api(api: &str) -> String {
    api.strip_suffix("/v3").unwrap_or(api).to_string()
}

/// Requête GraphQL ; renvoie `data`. Les erreurs du provider sont traduites.
fn graphql(api: &str, token: &str, query: &str, variables: Value) -> Result<Value, String> {
    let body = json!({ "query": query, "variables": variables });
    let r = request(Kind::GitHub, &graphql_api(api), "/graphql", token, Method::Post(&body))?;
    if !(200..300).contains(&r.status) {
        return Err(refused(r.status));
    }
    if let Some(errors) = r.json["errors"].as_array().filter(|e| !e.is_empty()) {
        let has = |t: &str| errors.iter().any(|e| e["type"].as_str() == Some(t));
        // Commit demandé sur une branche qui a bougé (`expectedHeadOid`).
        if has("STALE_DATA") {
            return Err("pull_head_changed".into());
        }
        if has("NOT_FOUND") {
            return Err("pull_not_found".into());
        }
        let text = message(&r.json["errors"]);
        if has("FORBIDDEN") || has("INSUFFICIENT_SCOPES") || text.contains("permission") || text.contains("not authorized") {
            return Err("pull_forbidden".into());
        }
        return Err("provider_error".into());
    }
    Ok(r.json["data"].clone())
}

/// Personne GraphQL (`login avatarUrl name databaseId`).
fn gh_person(v: &Value) -> Option<Person> {
    let login = text(v, "login")?;
    Some(Person { id: v["databaseId"].as_u64().unwrap_or(0), login, name: text(v, "name"), avatar: text(v, "avatarUrl") })
}

/// Équipes demandées en relecture d'une PR GitHub (`@org/équipe`, comme dans les choix). Par
/// l'API REST : en GraphQL, les champs d'une équipe exigent le droit `read:org`, et leur refus
/// ferait échouer toute la requête. Vide si la lecture échoue.
fn github_requested_teams(api: &str, token: &str, repo: &str, number: u64) -> Vec<Person> {
    let owner = repo.split('/').next().unwrap_or("");
    match request(Kind::GitHub, api, &format!("{}/pulls/{number}/requested_reviewers", project(Kind::GitHub, repo)), token, Method::Get) {
        Ok(r) if (200..300).contains(&r.status) => r.json["teams"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| Some(Person { id: t["id"].as_u64().unwrap_or(0), login: format!("@{owner}/{}", text(t, "slug")?), name: text(t, "name"), avatar: None }))
            .collect(),
        _ => Vec::new(),
    }
}

fn gh_people(v: &Value) -> Vec<Person> {
    v["nodes"].as_array().map(|n| n.iter().filter_map(gh_person).collect()).unwrap_or_default()
}

fn gh_checks_state(rollup: &str) -> Option<String> {
    Some(
        match rollup {
            "SUCCESS" => "success",
            "FAILURE" | "ERROR" => "failure",
            "PENDING" | "EXPECTED" => "pending",
            _ => return None,
        }
        .into(),
    )
}

/// État d'un job GitLab dans la liste des checks : un job manuel reste à lancer.
fn gl_job_status(s: &str) -> String {
    if s == "manual" { "manual".into() } else { gl_status(s) }
}

/// État d'un pipeline / job GitLab ramené aux valeurs communes.
fn gl_status(s: &str) -> String {
    match s {
        "success" => "success",
        "failed" => "failure",
        "running" | "pending" | "created" | "waiting_for_resource" | "preparing" | "scheduled" | "waiting_for_callback" => "pending",
        _ => "neutral",
    }
    .into()
}

// ---------------------------------------------------------------------------
// GitHub : lecture
// ---------------------------------------------------------------------------

const GH_FRAGMENTS: &str = r#"
fragment A on Actor { login avatarUrl ... on User { name databaseId } ... on Bot { databaseId } }
fragment P on PullRequest {
  number title url isDraft state createdAt updatedAt isCrossRepository
  headRepository { nameWithOwner }
  headRefName headRefOid baseRefName
  author { ...A }
  reviewDecision
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { ...A } ... on Bot { ...A } } } }
  assignees(first: 10) { nodes { ...A } }
  labels(first: 20) { nodes { name color description } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}"#;

fn gh_summary(v: &Value) -> Option<PullSummary> {
    let state = match v["state"].as_str()? {
        "MERGED" => "merged",
        "CLOSED" => "closed",
        _ if v["isDraft"].as_bool() == Some(true) => "draft",
        _ => "open",
    };
    let review = v["reviewDecision"].as_str().and_then(|d| match d {
        "APPROVED" => Some("approved".to_string()),
        "CHANGES_REQUESTED" => Some("changes".into()),
        "REVIEW_REQUIRED" => Some("required".into()),
        _ => None,
    });
    let rollup = v["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str().unwrap_or("");
    let reviewers = v["reviewRequests"]["nodes"].as_array().map(|n| n.iter().filter_map(|r| gh_person(&r["requestedReviewer"])).collect()).unwrap_or_default();
    let labels = v["labels"]["nodes"].as_array().map(|n| n.iter().filter_map(parse_label).collect()).unwrap_or_default();
    Some(PullSummary {
        number: v["number"].as_u64()?,
        title: v["title"].as_str().unwrap_or_default().into(),
        url: v["url"].as_str().unwrap_or_default().into(),
        state: state.into(),
        author: gh_person(&v["author"]),
        source_branch: v["headRefName"].as_str().unwrap_or_default().into(),
        fork: v["isCrossRepository"].as_bool().unwrap_or(false),
        source_repo: v["isCrossRepository"].as_bool().filter(|&f| f).and_then(|_| text(&v["headRepository"], "nameWithOwner")),
        target_branch: v["baseRefName"].as_str().unwrap_or_default().into(),
        head_sha: text(v, "headRefOid"),
        created_at: time_of(&v["createdAt"]),
        updated_at: time_of(&v["updatedAt"]),
        review,
        checks: gh_checks_state(rollup),
        reviewers,
        assignees: gh_people(&v["assignees"]),
        labels,
    })
}

fn github_list(api: &str, token: &str, repo: &str) -> Result<PullList, String> {
    let (owner, name) = github_repo(repo)?;
    let query = format!(
        "query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ pullRequests(states: OPEN, first: 100, orderBy: {{ field: UPDATED_AT, direction: DESC }}) {{ pageInfo {{ hasNextPage }} nodes {{ ...P }} }} }} }}{GH_FRAGMENTS}"
    );
    let data = graphql(api, token, &query, json!({ "owner": owner, "name": name }))?;
    let prs = &data["repository"]["pullRequests"];
    if data["repository"].is_null() {
        return Err("pull_repo_not_found".into());
    }
    let pulls = prs["nodes"].as_array().map(|n| n.iter().filter_map(gh_summary).collect()).unwrap_or_default();
    Ok(PullList { pulls, fetched_at: now(), truncated: prs["pageInfo"]["hasNextPage"].as_bool().unwrap_or(false) })
}

/// Lignes que remplacent les suggestions d'un commentaire de GitHub (celles du fil), si son texte en
/// a une. `hunk` (son `diffHunk`) finit sur la ligne commentée.
fn gh_suggestion(t: &Value, c: &Value, hunk: &str) -> Option<Suggestion> {
    if !c["body"].as_str()?.contains("```suggestion") || t["diffSide"].as_str() == Some("LEFT") {
        return None;
    }
    // Plage qui commence sur une ligne supprimée : son début est un numéro de l'ancienne version.
    if t["startDiffSide"].as_str() == Some("LEFT") {
        return None;
    }
    // Les deux bouts dans la même version : ceux d'aujourd'hui, sinon ceux d'origine.
    let current = t["line"].is_u64() && (t["startLine"].is_u64() || !t["originalStartLine"].is_u64());
    let (start, line) = if current { (&t["startLine"], &t["line"]) } else { (&t["originalStartLine"], &t["originalLine"]) };
    let line = line.as_u64()? as u32;
    let start = start.as_u64().map_or(line, |n| n as u32).min(line);
    let hunk: Vec<&str> = hunk.lines().skip(1).filter(|l| !l.starts_with(['-', '\\'])).collect();
    let before = hunk[hunk.len().saturating_sub((line - start + 1) as usize)..].iter().map(|l| l.get(1..).unwrap_or_default().to_string()).collect();
    let appliable = current && t["isOutdated"].as_bool() != Some(true);
    Some(Suggestion { id: None, start, line, before, appliable, applied: false })
}

/// `diffHunk` des commentaires qui ont une suggestion, par identifiant. Lus à part : il va du début du
/// bloc à la ligne commentée, et pour chaque commentaire la réponse du détail deviendrait trop grosse.
/// Vide si la lecture échoue : la suggestion s'affiche sans les lignes actuelles.
fn gh_hunks(api: &str, token: &str, threads: &Value) -> std::collections::HashMap<String, String> {
    let ids: Vec<&str> = threads["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|t| t["comments"]["nodes"].as_array().into_iter().flatten().filter(|c| gh_suggestion(t, c, "").is_some()))
        .filter_map(|c| c["id"].as_str())
        .take(100)
        .collect();
    if ids.is_empty() {
        return Default::default();
    }
    let data = graphql(api, token, "query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequestReviewComment { id diffHunk } } }", json!({ "ids": ids })).unwrap_or_default();
    data["nodes"].as_array().into_iter().flatten().filter_map(|c| Some((text(c, "id")?, c["diffHunk"].as_str()?.to_string()))).collect()
}

fn github_detail(api: &str, token: &str, repo: &str, number: u64) -> Result<PullDetail, String> {
    let (owner, name) = github_repo(repo)?;
    let query = format!(
        r#"query($owner: String!, $name: String!, $number: Int!) {{ repository(owner: $owner, name: $name) {{
  mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed deleteBranchOnMerge autoMergeAllowed
  pullRequest(number: $number) {{
    ...P body mergeable mergeStateStatus viewerCanUpdate
    autoMergeRequest {{ enabledAt }}
    reviews(last: 100) {{ pageInfo {{ hasPreviousPage }} nodes {{ id state submittedAt body authorCanPushToRepository author {{ ...A }} }} }}
    latestOpinionatedReviews(first: 100, writersOnly: false) {{ pageInfo {{ hasNextPage }} nodes {{ state submittedAt authorCanPushToRepository author {{ ...A }} }} }}
    comments(last: 100) {{ pageInfo {{ hasPreviousPage }} nodes {{ id body createdAt author {{ ...A }} }} }}
    reviewThreads(first: 100) {{ pageInfo {{ hasNextPage }} nodes {{ id isResolved isOutdated path line originalLine startLine originalStartLine diffSide startDiffSide comments(first: 50) {{ pageInfo {{ hasNextPage }} nodes {{ id body createdAt author {{ ...A }} }} }} }} }}
    lastCommit: commits(last: 1) {{ nodes {{ commit {{ statusCheckRollup {{ state contexts(first: 100) {{ pageInfo {{ hasNextPage }} nodes {{
      __typename
      ... on CheckRun {{ databaseId name status conclusion detailsUrl checkSuite {{ workflowRun {{ databaseId }} }} }}
      ... on StatusContext {{ context state targetUrl }}
    }} }} }} }} }} }}
  }}
}} }}{GH_FRAGMENTS}"#
    );
    let data = graphql(api, token, &query, json!({ "owner": owner, "name": name, "number": number }))?;
    let r = &data["repository"];
    let v = &r["pullRequest"];
    if v.is_null() {
        return Err("pull_not_found".into());
    }
    let mut pull = gh_summary(v).ok_or("provider_unexpected")?;
    pull.reviewers.extend(github_requested_teams(api, token, repo, number));

    // Relectures : la dernière qui compte par personne (un simple commentaire ne remplace pas
    // une approbation ou une demande de changements), puis celles encore attendues.
    let mut reviews: Vec<Review> = Vec::new();
    let mut general: Vec<Thread> = Vec::new();
    for rv in v["reviews"]["nodes"].as_array().into_iter().flatten() {
        let Some(author) = gh_person(&rv["author"]) else { continue };
        let at = rv["submittedAt"].as_str().and_then(iso_time);
        let state = match rv["state"].as_str().unwrap_or("") {
            "APPROVED" => "approved",
            "CHANGES_REQUESTED" => "changes",
            "COMMENTED" => "commented",
            "DISMISSED" => "commented",
            _ => continue, // PENDING : brouillon de relecture, invisible des autres.
        };
        let body = rv["body"].as_str().unwrap_or("").trim();
        if !body.is_empty() {
            let id = rv["id"].as_str().unwrap_or_default().to_string();
            general.push(Thread {
                id: id.clone(),
                resolvable: false,
                resolved: false,
                replyable: false,
                path: None,
                line: None,
                side: None,
                start_line: None,
                comments: vec![Comment { suggestions: Vec::new(), id, author: Some(author.clone()), body: body.into(), at: at.unwrap_or(0) }],
            });
        }
        match reviews.iter_mut().find(|x| x.author.login.eq_ignore_ascii_case(&author.login)) {
            Some(x) if state == "commented" && x.state != "commented" => {}
            Some(x) => {
                x.state = state.into();
                x.at = at;
            }
            None => reviews.push(Review { author, state: state.into(), at, counts: rv["authorCanPushToRepository"].as_bool().unwrap_or(true) }),
        }
    }
    // L'avis en cours de chacun, d'après GitHub : une demande de changements suivie de plus de cent
    // commentaires n'est plus dans la liste ci-dessus.
    for rv in v["latestOpinionatedReviews"]["nodes"].as_array().into_iter().flatten() {
        let Some(author) = gh_person(&rv["author"]) else { continue };
        let state = match rv["state"].as_str() {
            Some("APPROVED") => "approved",
            Some("CHANGES_REQUESTED") => "changes",
            _ => continue,
        };
        let at = rv["submittedAt"].as_str().and_then(iso_time);
        match reviews.iter_mut().find(|x| x.author.login.eq_ignore_ascii_case(&author.login)) {
            Some(x) => {
                x.state = state.into();
                x.at = at;
            }
            None => reviews.push(Review { author, state: state.into(), at, counts: rv["authorCanPushToRepository"].as_bool().unwrap_or(true) }),
        }
    }
    for p in &pull.reviewers {
        match reviews.iter_mut().find(|x| x.author.login.eq_ignore_ascii_case(&p.login)) {
            // Relecture demandée à nouveau : attendue.
            Some(x) => x.state = "pending".into(),
            None => reviews.push(Review { author: p.clone(), state: "pending".into(), at: None, counts: true }),
        }
    }

    let comment = |c: &Value| Comment {
        suggestions: Vec::new(),
        id: c["id"].as_str().unwrap_or_default().into(),
        author: gh_person(&c["author"]),
        body: c["body"].as_str().unwrap_or_default().into(),
        at: time_of(&c["createdAt"]),
    };
    for c in v["comments"]["nodes"].as_array().into_iter().flatten() {
        let c = comment(c);
        general.push(Thread { id: c.id.clone(), resolvable: false, resolved: false, replyable: false, path: None, line: None, side: None, start_line: None, comments: vec![c] });
    }
    let hunks = gh_hunks(api, token, &v["reviewThreads"]);
    let hunk_of = |c: &Value| c["id"].as_str().and_then(|id| hunks.get(id)).map_or("", String::as_str);
    let mut threads: Vec<Thread> = v["reviewThreads"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| Thread {
            id: t["id"].as_str().unwrap_or_default().into(),
            resolvable: true,
            resolved: t["isResolved"].as_bool().unwrap_or(false),
            replyable: true,
            path: text(t, "path"),
            line: t["line"].as_u64().or(t["originalLine"].as_u64()).map(|n| n as u32),
            side: Some(if t["diffSide"].as_str() == Some("LEFT") { "old" } else { "new" }.into()),
            start_line: t["startLine"].as_u64().or(t["originalStartLine"].as_u64()).map(|n| n as u32),
            comments: t["comments"]["nodes"].as_array().into_iter().flatten().map(|c| Comment { suggestions: gh_suggestion(t, c, hunk_of(c)).into_iter().collect(), ..comment(c) }).collect(),
        })
        .filter(|t| !t.comments.is_empty())
        .collect();
    threads.extend(general);
    threads.sort_by_key(|t| t.comments.first().map_or(0, |c| c.at));

    let rollup = &v["lastCommit"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"];
    let contexts = &rollup["nodes"];
    let cut = |list: &Value| ["hasNextPage", "hasPreviousPage"].iter().any(|k| list["pageInfo"][k] == true);
    let partial = [&v["reviews"], &v["latestOpinionatedReviews"], &v["comments"], &v["reviewThreads"], rollup].into_iter().any(cut)
        || v["reviewThreads"]["nodes"].as_array().into_iter().flatten().any(|t| cut(&t["comments"]));
    let checks_list: Vec<Check> = contexts
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            if c["__typename"] == "CheckRun" {
                let state = match (c["status"].as_str().unwrap_or(""), c["conclusion"].as_str().unwrap_or("")) {
                    ("COMPLETED", "SUCCESS") => "success",
                    ("COMPLETED", "FAILURE" | "TIMED_OUT" | "STARTUP_FAILURE" | "ACTION_REQUIRED") => "failure",
                    ("COMPLETED", _) => "neutral",
                    _ => "pending",
                };
                // Un job de GitHub Actions est un check run (même identifiant) de son exécution.
                let run = c["checkSuite"]["workflowRun"]["databaseId"].as_u64();
                Some(Check { name: text(c, "name")?, state: state.into(), url: text(c, "detailsUrl"), run, job: run.and(c["databaseId"].as_u64()) })
            } else {
                let state = match c["state"].as_str().unwrap_or("") {
                    "SUCCESS" => "success",
                    "FAILURE" | "ERROR" => "failure",
                    _ => "pending",
                };
                Some(Check { name: text(c, "context")?, state: state.into(), url: text(c, "targetUrl"), run: None, job: None })
            }
        })
        .collect();

    // Exécutions GitHub Actions ayant un job en échec (relançables).
    let mut retry: Vec<u64> = Vec::new();
    for c in contexts.as_array().into_iter().flatten() {
        let failed = c["__typename"] == "CheckRun" && c["status"] == "COMPLETED" && matches!(c["conclusion"].as_str(), Some("FAILURE" | "TIMED_OUT" | "STARTUP_FAILURE" | "CANCELLED"));
        if let Some(id) = c["checkSuite"]["workflowRun"]["databaseId"].as_u64().filter(|_| failed)
            && !retry.contains(&id)
        {
            retry.push(id);
        }
    }

    // Merge : ce qui le bloque, d'après GitHub.
    let mut blockers: Vec<&str> = Vec::new();
    let status = v["mergeStateStatus"].as_str().unwrap_or("UNKNOWN");
    let unresolved = threads.iter().any(|t| t.resolvable && !t.resolved);
    if pull.state == "merged" || pull.state == "closed" {
        blockers.push("not_open");
    } else if pull.state == "draft" {
        blockers.push("draft");
    } else if v["mergeable"] == "CONFLICTING" || status == "DIRTY" {
        blockers.push("conflicts");
    } else {
        match status {
            "BEHIND" => blockers.push("behind"),
            "BLOCKED" => {
                match pull.review.as_deref() {
                    Some("changes") => blockers.push("changes"),
                    Some("required") => blockers.push("approvals"),
                    _ => {}
                }
                match pull.checks.as_deref() {
                    Some("failure") => blockers.push("checks"),
                    Some("pending") => blockers.push("checks_pending"),
                    _ => {}
                }
                if blockers.is_empty() && unresolved {
                    blockers.push("threads");
                }
                if blockers.is_empty() {
                    blockers.push("blocked");
                }
            }
            "UNKNOWN" => blockers.push("checking"),
            _ => {}
        }
    }
    let can_update = v["viewerCanUpdate"].as_bool().unwrap_or(false);
    if !can_update && !blockers.contains(&"not_open") {
        blockers.push("forbidden");
    }
    let mut methods = Vec::new();
    for (key, m) in [("mergeCommitAllowed", "merge"), ("squashMergeAllowed", "squash"), ("rebaseMergeAllowed", "rebase")] {
        if r[key].as_bool().unwrap_or(false) {
            methods.push(m.to_string());
        }
    }
    let auto_merge = r["autoMergeAllowed"].as_bool().unwrap_or(false).then(|| !v["autoMergeRequest"].is_null());
    Ok(PullDetail {
        body: v["body"].as_str().unwrap_or_default().into(),
        reviews,
        threads,
        partial,
        checks_list,
        merge: MergeInfo {
            can_merge: blockers.is_empty(),
            blockers: blockers.into_iter().map(str::to_string).collect(),
            methods,
            delete_branch: r["deleteBranchOnMerge"].as_bool().unwrap_or(false) && !pull.fork,
            auto_merge,
        },
        can_update,
        retry,
        pull,
    })
}

// ---------------------------------------------------------------------------
// GitLab : lecture
// ---------------------------------------------------------------------------

fn gl_people(v: &Value) -> Vec<Person> {
    v.as_array().map(|a| a.iter().filter_map(|x| parse_person(Kind::GitLab, x)).collect()).unwrap_or_default()
}

fn gl_summary(v: &Value, checks: Option<String>) -> Option<PullSummary> {
    let draft = v["draft"].as_bool().or(v["work_in_progress"].as_bool()).unwrap_or(false);
    let state = match v["state"].as_str()? {
        "merged" => "merged",
        "closed" | "locked" => "closed",
        _ if draft => "draft",
        _ => "open",
    };
    let review = match v["detailed_merge_status"].as_str().unwrap_or("") {
        "not_approved" => Some("required".to_string()),
        "requested_changes" => Some("changes".into()),
        _ => None,
    };
    let labels = v["labels"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|l| match l {
                    Value::String(s) => Some(Label { name: s.clone(), color: None, description: None }),
                    _ => parse_label(l),
                })
                .collect()
        })
        .unwrap_or_default();
    Some(PullSummary {
        number: v["iid"].as_u64()?,
        title: v["title"].as_str().unwrap_or_default().into(),
        url: v["web_url"].as_str().unwrap_or_default().into(),
        state: state.into(),
        author: parse_person(Kind::GitLab, &v["author"]),
        source_branch: v["source_branch"].as_str().unwrap_or_default().into(),
        fork: v["source_project_id"].as_u64().is_some() && v["source_project_id"] != v["target_project_id"],
        source_repo: None,
        target_branch: v["target_branch"].as_str().unwrap_or_default().into(),
        head_sha: text(v, "sha"),
        created_at: time_of(&v["created_at"]),
        updated_at: time_of(&v["updated_at"]),
        review,
        checks,
        reviewers: gl_people(&v["reviewers"]),
        assignees: gl_people(&v["assignees"]),
        labels,
    })
}

fn get_ok(kind: Kind, api: &str, path: &str, token: &str) -> Result<Value, String> {
    let r = request(kind, api, path, token, Method::Get)?;
    if !(200..300).contains(&r.status) {
        return Err(refused(r.status));
    }
    Ok(r.json)
}

/// Pages lues au plus d'une liste GitLab (100 éléments chacune).
const MAX_PAGES: u32 = 10;

/// Liste GitLab lue page par page ; `false` : il en manque (page refusée, ou trop de pages).
fn get_pages(api: &str, path: &str, token: &str) -> (Vec<Value>, bool) {
    let mut all = Vec::new();
    for page in 1..=MAX_PAGES {
        let path = if page == 1 { path.to_string() } else { format!("{path}&page={page}") };
        let Ok(r) = request(Kind::GitLab, api, &path, token, Method::Get) else { return (all, false) };
        let (true, Value::Array(items)) = ((200..300).contains(&r.status), r.json) else { return (all, false) };
        all.extend(items);
        if !r.more {
            return (all, true);
        }
    }
    (all, false)
}

fn gitlab_list(api: &str, token: &str, repo: &str) -> Result<PullList, String> {
    check_repo(repo)?;
    let base = project(Kind::GitLab, repo);
    let list = get_ok(Kind::GitLab, api, &format!("{base}/merge_requests?state=opened&per_page=100&order_by=updated_at&with_labels_details=true"), token)?;
    let items = list.as_array().cloned().ok_or("provider_unexpected")?;
    // État du dernier pipeline de chaque commit de tête (une requête pour toute la liste) ; une
    // erreur (pipelines désactivés, droits) n'empêche pas la liste.
    let pipelines = get_ok(Kind::GitLab, api, &format!("{base}/pipelines?per_page=100&order_by=id&sort=desc"), token).unwrap_or(Value::Null);
    let status_of = |sha: &str| {
        pipelines.as_array().and_then(|p| p.iter().find(|x| x["sha"].as_str() == Some(sha))).and_then(|x| x["status"].as_str()).map(gl_status)
    };
    let pulls = items.iter().filter_map(|v| gl_summary(v, v["sha"].as_str().and_then(status_of))).collect();
    Ok(PullList { pulls, fetched_at: now(), truncated: items.len() >= 100 })
}

fn gitlab_detail(api: &str, token: &str, repo: &str, number: u64) -> Result<PullDetail, String> {
    check_repo(repo)?;
    let kind = Kind::GitLab;
    let base = format!("{}/merge_requests/{number}", project(kind, repo));
    let mr = match request(kind, api, &format!("{base}?with_labels_details=true"), token, Method::Get)? {
        r if r.status == 404 => return Err("pull_not_found".into()),
        r if !(200..300).contains(&r.status) => return Err(refused(r.status)),
        r => r.json,
    };
    let proj = get_ok(kind, api, &project(kind, repo), token).unwrap_or(Value::Null);
    let pipeline = &mr["head_pipeline"];
    let checks = pipeline["status"].as_str().map(gl_status);
    let mut pull = gl_summary(&mr, checks).ok_or("provider_unexpected")?;
    // MR d'un fork : le chemin du projet source (la MR n'en donne que l'identifiant).
    if pull.fork
        && let Some(id) = mr["source_project_id"].as_u64()
    {
        pull.source_repo = get_ok(kind, api, &format!("/projects/{id}"), token).ok().and_then(|p| text(&p, "path_with_namespace"));
    }

    // Relecteurs et leur état (GitLab 16+ : `/reviewers`), approbations sinon.
    let mut reviews: Vec<Review> = Vec::new();
    if let Ok(list) = get_ok(kind, api, &format!("{base}/reviewers"), token) {
        for r in list.as_array().into_iter().flatten() {
            let Some(author) = parse_person(kind, &r["user"]) else { continue };
            let state = match r["state"].as_str().unwrap_or("") {
                "approved" => "approved",
                "requested_changes" => "changes",
                "reviewed" => "commented",
                _ => "pending",
            };
            reviews.push(Review { author, state: state.into(), at: None, counts: true });
        }
    }
    if let Ok(approvals) = get_ok(kind, api, &format!("{base}/approvals"), token) {
        for a in approvals["approved_by"].as_array().into_iter().flatten() {
            let Some(author) = parse_person(kind, &a["user"]) else { continue };
            match reviews.iter_mut().find(|x| x.author.id == author.id) {
                Some(x) => x.state = "approved".into(),
                None => reviews.push(Review { author, state: "approved".into(), at: None, counts: true }),
            }
        }
    }
    if reviews.is_empty() {
        reviews = pull.reviewers.iter().map(|p| Review { author: p.clone(), state: "pending".into(), at: None, counts: true }).collect();
    }

    let (discussions, all_discussions) = get_pages(api, &format!("{base}/discussions?per_page=100"), token);
    let threads: Vec<Thread> = discussions
        .iter()
        .filter_map(|d| {
            let notes: Vec<&Value> = d["notes"].as_array()?.iter().filter(|n| n["system"].as_bool() != Some(true)).collect();
            let first = *notes.first()?;
            let pos = &first["position"];
            Some(Thread {
                id: d["id"].as_str()?.into(),
                resolvable: first["resolvable"].as_bool().unwrap_or(false),
                resolved: first["resolved"].as_bool().unwrap_or(false),
                replyable: d["individual_note"].as_bool() != Some(true) || first["resolvable"].as_bool() == Some(true),
                path: text(pos, "new_path").or_else(|| text(pos, "old_path")),
                line: pos["new_line"].as_u64().or(pos["old_line"].as_u64()).map(|n| n as u32),
                side: pos.is_object().then(|| if pos["new_line"].is_u64() { "new" } else { "old" }.into()),
                start_line: {
                    let start = &pos["line_range"]["start"];
                    if pos["new_line"].is_u64() { start["new_line"].as_u64() } else { start["old_line"].as_u64() }.map(|n| n as u32)
                },
                comments: notes
                    .iter()
                    .map(|n| Comment {
                        suggestions: n["suggestions"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|s| {
                                Some(Suggestion {
                                    id: Some(s["id"].as_u64()?),
                                    start: s["from_line"].as_u64()? as u32,
                                    line: s["to_line"].as_u64()? as u32,
                                    before: s["from_content"].as_str().unwrap_or_default().lines().map(str::to_string).collect(),
                                    appliable: s["appliable"].as_bool().unwrap_or(false),
                                    applied: s["applied"].as_bool().unwrap_or(false),
                                })
                            })
                            .collect(),
                        id: n["id"].as_u64().map(|i| i.to_string()).unwrap_or_default(),
                        author: parse_person(kind, &n["author"]),
                        body: n["body"].as_str().unwrap_or_default().into(),
                        at: time_of(&n["created_at"]),
                    })
                    .collect(),
            })
        })
        .collect();

    let (jobs, all_jobs) = match pipeline["id"].as_u64() {
        Some(id) => get_pages(api, &format!("{}/pipelines/{id}/jobs?per_page=100", project(kind, repo)), token),
        None => (Vec::new(), true),
    };
    let partial = !all_discussions || !all_jobs;
    let checks_list: Vec<Check> = match pipeline["id"].as_u64() {
        Some(id) => jobs
            .iter()
            .filter_map(|j| Some(Check { name: text(j, "name")?, state: gl_job_status(j["status"].as_str().unwrap_or("")), url: text(j, "web_url"), run: Some(id), job: j["id"].as_u64() }))
            .collect(),
        None => Vec::new(),
    };

    let checks_failed = checks_list.iter().any(|c| c.state == "failure") || pipeline["status"] == "failed";
    let mut blockers: Vec<&str> = Vec::new();
    if pull.state == "merged" || pull.state == "closed" {
        blockers.push("not_open");
    } else {
        let b = match mr["detailed_merge_status"].as_str().unwrap_or("") {
            "mergeable" => None,
            "not_approved" => Some("approvals"),
            "requested_changes" => Some("changes"),
            "ci_must_pass" => Some("checks"),
            "ci_still_running" => Some("checks_pending"),
            "discussions_not_resolved" => Some("threads"),
            "draft_status" => Some("draft"),
            "conflict" => Some("conflicts"),
            "need_rebase" => Some("behind"),
            "not_open" => Some("not_open"),
            "checking" | "unchecked" | "preparing" | "approvals_syncing" => Some("checking"),
            // GitLab avant 15.6 : pas de `detailed_merge_status`, seulement `merge_status`.
            "" if pull.state == "draft" => Some("draft"),
            "" if mr["has_conflicts"].as_bool() == Some(true) => Some("conflicts"),
            "" => match mr["merge_status"].as_str().unwrap_or("") {
                "can_be_merged" => None,
                "cannot_be_merged" | "cannot_be_merged_recheck" => Some("conflicts"),
                _ => Some("checking"),
            },
            _ => Some("blocked"),
        };
        blockers.extend(b);
    }
    let can_merge_user = mr["user"]["can_merge"].as_bool().unwrap_or(false);
    if !can_merge_user && !blockers.contains(&"not_open") {
        blockers.push("forbidden");
    }
    let methods: Vec<String> = match proj["squash_option"].as_str().unwrap_or("default_off") {
        "never" => vec!["merge".into()],
        "always" => vec!["squash".into()],
        "default_on" => vec!["squash".into(), "merge".into()],
        _ => vec!["merge".into(), "squash".into()],
    };
    // Merge quand le pipeline passe : seulement pendant un pipeline en cours.
    let auto_merge = blockers.iter().all(|b| *b == "checks_pending").then(|| mr["merge_when_pipeline_succeeds"].as_bool().unwrap_or(false)).filter(|_| pull.checks.as_deref() == Some("pending"));
    Ok(PullDetail {
        body: mr["description"].as_str().unwrap_or_default().into(),
        reviews,
        threads,
        partial,
        checks_list,
        merge: MergeInfo {
            can_merge: blockers.is_empty(),
            blockers: blockers.into_iter().map(str::to_string).collect(),
            methods,
            delete_branch: mr["force_remove_source_branch"].as_bool().or(proj["remove_source_branch_after_merge"].as_bool()).unwrap_or(false),
            auto_merge,
        },
        can_update: can_merge_user,
        retry: pipeline["id"].as_u64().filter(|_| checks_failed).into_iter().collect(),
        pull,
    })
}

// ---------------------------------------------------------------------------
// Points d'entrée
// ---------------------------------------------------------------------------

/// PR / MR ouvertes du dépôt `repo`, les plus récemment mises à jour d'abord (100 au plus).
pub fn list(kind: Kind, api: &str, token: &str, repo: &str) -> Result<PullList, String> {
    match kind {
        Kind::GitHub => github_list(api, token, repo),
        Kind::GitLab => gitlab_list(api, token, repo),
    }
}

pub fn detail(kind: Kind, api: &str, token: &str, repo: &str, number: u64) -> Result<PullDetail, String> {
    match kind {
        Kind::GitHub => github_detail(api, token, repo, number),
        Kind::GitLab => gitlab_detail(api, token, repo, number),
    }
}

fn check_body(body: &str) -> Result<&str, String> {
    let b = body.trim();
    if b.is_empty() {
        return Err("comment_empty".into());
    }
    Ok(b)
}

/// Ligne à commenter : un fichier, une ligne (à partir de 1), un SHA complet.
fn check_head_sha(sha: &str) -> Result<(), String> {
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("comment_line_invalid".into());
    }
    Ok(())
}

/// Tête affichée, à joindre à un merge ou à une approbation (absente : la forge ne l'a pas donnée).
fn shown_head(sha: &Option<String>) -> Result<Option<&str>, String> {
    if let Some(s) = sha {
        check_head_sha(s).map_err(|_| "invalid_sha")?;
    }
    Ok(sha.as_deref())
}

/// Ligne (ou plage) valable : un fichier, des numéros, une plage du même côté et dans l'ordre.
fn check_target(t: &LineTarget) -> Result<(), String> {
    let bad = t.path.is_empty()
        || t.at.number() == 0
        || t.from.as_ref().is_some_and(|f| f.old_side() != t.at.old_side() || f.number() == 0 || f.number() > t.at.number());
    if bad {
        return Err("comment_line_invalid".into());
    }
    Ok(())
}

/// Champs d'un commentaire GitHub sur une ligne ou une plage (`line`, `side`, `start_*`).
fn github_line_fields(t: &LineTarget) -> Value {
    let side = |p: &LinePos| if p.old_side() { "LEFT" } else { "RIGHT" };
    let mut v = json!({ "path": t.path, "line": t.at.number(), "side": side(&t.at) });
    if let Some(f) = t.from.as_ref().filter(|f| f.number() < t.at.number()) {
        v["start_line"] = json!(f.number());
        v["start_side"] = json!(side(f));
    }
    v
}

/// `line_code` de GitLab : SHA-1 du chemin, puis les positions dans l'ancienne et la nouvelle version.
fn gitlab_line_code(path: &str, p: &LinePos) -> String {
    use sha1::{Digest, Sha1};
    let hash: String = Sha1::digest(path.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    format!("{hash}_{}_{}", p.old_pos, p.new_pos)
}

/// Position GitLab d'un commentaire sur une ligne ou une plage du diff (`diff_refs` de la MR).
fn gitlab_position(refs: &Value, sha: &str, t: &LineTarget) -> Value {
    let mut position = json!({
        "position_type": "text",
        "base_sha": refs["base_sha"],
        "start_sha": refs["start_sha"],
        "head_sha": sha,
        "new_path": t.path,
        "old_path": t.old_path.as_deref().unwrap_or(&t.path),
    });
    if let Some(n) = t.at.new {
        position["new_line"] = json!(n);
    }
    if let Some(o) = t.at.old {
        position["old_line"] = json!(o);
    }
    if let Some(f) = t.from.as_ref().filter(|f| f.number() < t.at.number()) {
        let end = |p: &LinePos| {
            json!({
                "line_code": gitlab_line_code(&t.path, p),
                "type": if p.old.is_none() { "new" } else { "old" },
                "old_line": p.old,
                "new_line": p.new,
            })
        };
        position["line_range"] = json!({ "start": end(f), "end": end(&t.at) });
    }
    position
}

/// Erreur d'une action refusée : merge impossible, branche changée entre-temps…
fn action_refused(status: u16, merging: bool) -> String {
    match status {
        405 | 406 | 422 if merging => "pull_not_mergeable".into(),
        409 => "pull_head_changed".into(),
        404 => "pull_not_found".into(),
        s => refused(s),
    }
}

fn send(kind: Kind, api: &str, token: &str, path: &str, method: Method, merging: bool) -> Result<Value, String> {
    let r = request(kind, api, path, token, method)?;
    if !(200..300).contains(&r.status) {
        return Err(action_refused(r.status, merging));
    }
    Ok(r.json)
}

/// Identifiant GraphQL de la PR, et sa branche (pour la supprimer après le merge).
fn github_node(api: &str, token: &str, repo: &str, number: u64) -> Result<(String, String, bool), String> {
    let (owner, name) = github_repo(repo)?;
    let data = graphql(
        api,
        token,
        "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id headRefName isCrossRepository } } }",
        json!({ "owner": owner, "name": name, "number": number }),
    )?;
    let pr = &data["repository"]["pullRequest"];
    Ok((text(pr, "id").ok_or("pull_not_found")?, pr["headRefName"].as_str().unwrap_or_default().into(), pr["isCrossRepository"].as_bool().unwrap_or(false)))
}

/// Fichiers d'une PR GitHub que le compte a cochés « Viewed », et ceux qui ont changé depuis.
#[derive(Debug, Default, Serialize)]
pub struct Viewed {
    pub viewed: Vec<String>,
    pub changed: Vec<String>,
}

pub fn viewed(api: &str, token: &str, repo: &str, number: u64) -> Result<Viewed, String> {
    let (owner, name) = github_repo(repo)?;
    let query = "query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { files(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { path viewerViewedState } } } } }";
    let mut out = Viewed::default();
    let mut after = Value::Null;
    // GitHub ne montre pas plus de 3 000 fichiers par PR.
    for _ in 0..30 {
        let data = graphql(api, token, query, json!({ "owner": owner, "name": name, "number": number, "after": after }))?;
        let pr = &data["repository"]["pullRequest"];
        if pr.is_null() {
            return Err("pull_not_found".into());
        }
        for f in pr["files"]["nodes"].as_array().into_iter().flatten() {
            let Some(path) = text(f, "path") else { continue };
            match f["viewerViewedState"].as_str() {
                Some("VIEWED") => out.viewed.push(path),
                Some("DISMISSED") => out.changed.push(path),
                _ => {}
            }
        }
        let page = &pr["files"]["pageInfo"];
        if !page["hasNextPage"].as_bool().unwrap_or(false) {
            break;
        }
        after = page["endCursor"].clone();
    }
    Ok(out)
}

/// Coche ou décoche « Viewed » sur un fichier d'une PR GitHub. Refusé si la PR a une autre tête que
/// celle affichée : la version lue ne serait pas celle qu'on coche.
pub fn set_viewed(api: &str, token: &str, repo: &str, number: u64, sha: &str, file: &str, on: bool) -> Result<(), String> {
    let (owner, name) = github_repo(repo)?;
    check_head_sha(sha)?;
    let data = graphql(
        api,
        token,
        "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id headRefOid } } }",
        json!({ "owner": owner, "name": name, "number": number }),
    )?;
    let pr = &data["repository"]["pullRequest"];
    let id = text(pr, "id").ok_or("pull_not_found")?;
    if on && pr["headRefOid"].as_str() != Some(sha) {
        return Err("pull_head_changed".into());
    }
    let query = if on {
        "mutation($input: MarkFileAsViewedInput!) { markFileAsViewed(input: $input) { clientMutationId } }"
    } else {
        "mutation($input: UnmarkFileAsViewedInput!) { unmarkFileAsViewed(input: $input) { clientMutationId } }"
    };
    graphql(api, token, query, json!({ "input": { "pullRequestId": id, "path": file } })).map(|_| ())
}

/// `text` avec ses lignes `start` à `line` remplacées par `lines`, dans ses fins de ligne. `None` :
/// ces lignes n'existent pas.
fn replace_lines(text: &[u8], start: u32, line: u32, lines: &[String]) -> Option<Vec<u8>> {
    let old: Vec<&[u8]> = text.split_inclusive(|b| *b == b'\n').collect();
    let (from, to) = ((start as usize).checked_sub(1)?, line as usize);
    if from >= to || to > old.len() {
        return None;
    }
    // Dernière ligne sans fin de ligne : celle d'avant dit laquelle prendre.
    let like = if old[from].ends_with(b"\n") { from } else { from.saturating_sub(1) };
    let eol = if old[like].ends_with(b"\r\n") { "\r\n" } else { "\n" };
    let mut new: Vec<u8> = lines.iter().flat_map(|l| [l.trim_end_matches('\r'), eol]).collect::<String>().into_bytes();
    // Fichier sans fin de ligne au bout : il le reste.
    if !old[to - 1].ends_with(b"\n") && !lines.is_empty() {
        new.truncate(new.len() - eol.len());
    }
    Some([old[..from].concat(), new, old[to..].concat()].concat())
}

/// Applique une suggestion sur GitHub, dont l'API n'a pas d'appel pour ça : le fichier est lu à la
/// tête affichée, puis récrit par un commit que GitHub signe et refuse si la branche a bougé.
#[allow(clippy::too_many_arguments)]
fn github_suggestion(api: &str, token: &str, repo: &str, number: u64, file: &str, range: (u32, u32), lines: &[String], sha: &str, author: Option<&Person>) -> Result<(), String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let (owner, name) = github_repo(repo)?;
    check_head_sha(sha)?;
    let data = graphql(
        api,
        token,
        "query($owner: String!, $name: String!, $number: Int!, $sha: GitObjectID!, $path: String!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid headRefName headRepository { nameWithOwner } } object(oid: $sha) { ... on Commit { file(path: $path) { mode } } } } }",
        json!({ "owner": owner, "name": name, "number": number, "sha": sha, "path": file }),
    )?;
    let pr = &data["repository"]["pullRequest"];
    if pr["headRefOid"].as_str() != Some(sha) {
        return Err("pull_head_changed".into());
    }
    // L'API ne dit pas ce que devient un fichier exécutable ou un lien : on n'y touche pas.
    if data["repository"]["object"]["file"]["mode"].as_u64() != Some(0o100644) {
        return Err("suggestion_mode".into());
    }
    let head = text(&pr["headRepository"], "nameWithOwner").ok_or("pull_forbidden")?;
    let branch = text(pr, "headRefName").ok_or("pull_not_found")?;

    let encoded: Vec<String> = file.split('/').map(enc).collect();
    let r = get_ok(Kind::GitHub, api, &format!("{}/contents/{}?ref={sha}", project(Kind::GitHub, repo), encoded.join("/")), token)?;
    // Au-delà d'un mégaoctet, GitHub ne donne pas le contenu.
    if r["encoding"].as_str() != Some("base64") {
        return Err("suggestion_too_large".into());
    }
    let content: String = r["content"].as_str().unwrap_or_default().split_whitespace().collect();
    let old = STANDARD.decode(content).map_err(|_| "provider_unexpected")?;
    // Les lignes proposées sont en UTF-8 : dans un fichier d'un autre encodage, elles l'abîmeraient.
    if std::str::from_utf8(&old).is_err() && lines.iter().any(|l| !l.is_ascii()) {
        return Err("suggestion_encoding".into());
    }
    let new = replace_lines(&old, range.0, range.1, lines).ok_or("suggestion_outdated")?;
    if new == old {
        return Err("suggestion_same".into());
    }
    // Comme sur le site : l'auteur de la suggestion est co-auteur du commit.
    let body = author
        .filter(|a| a.id > 0 && api.starts_with("https://api.github.com"))
        .map(|a| format!("Co-authored-by: {} <{}+{}@users.noreply.github.com>", a.name.as_deref().unwrap_or(&a.login).replace(['<', '>', '\n', '\r'], ""), a.id, a.login));
    let input = json!({
        "branch": { "repositoryNameWithOwner": head, "branchName": branch },
        "message": { "headline": "Apply suggestion from code review", "body": body.unwrap_or_default() },
        "fileChanges": { "additions": [{ "path": file, "contents": STANDARD.encode(new) }] },
        "expectedHeadOid": sha,
    });
    graphql(api, token, "mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { clientMutationId } }", json!({ "input": input })).map(|_| ())
}

fn github_action(api: &str, token: &str, repo: &str, number: u64, action: &PullAction) -> Result<(), String> {
    let kind = Kind::GitHub;
    github_repo(repo)?;
    let base = project(kind, repo);
    let mutation = |query: &str, input: Value| graphql(api, token, query, json!({ "input": input })).map(|_| ());
    match action {
        PullAction::Comment { body } => send(kind, api, token, &format!("{base}/issues/{number}/comments"), Method::Post(&json!({ "body": check_body(body)? })), false).map(|_| ()),
        PullAction::Reply { thread, body } => mutation(
            "mutation($input: AddPullRequestReviewThreadReplyInput!) { addPullRequestReviewThreadReply(input: $input) { clientMutationId } }",
            json!({ "pullRequestReviewThreadId": thread, "body": check_body(body)? }),
        ),
        PullAction::LineComment { target, sha } => {
            let body = check_body(&target.body)?;
            check_target(target)?;
            check_head_sha(sha)?;
            let mut payload = github_line_fields(target);
            payload["body"] = json!(body);
            payload["commit_id"] = json!(sha);
            let r = request(kind, api, &format!("{base}/pulls/{number}/comments"), token, Method::Post(&payload))?;
            match r.status {
                200..=299 => Ok(()),
                422 => Err("comment_line_refused".into()),
                s => Err(action_refused(s, false)),
            }
        }
        PullAction::Resolve { thread, resolved } => {
            let q = if *resolved {
                "mutation($input: ResolveReviewThreadInput!) { resolveReviewThread(input: $input) { clientMutationId } }"
            } else {
                "mutation($input: UnresolveReviewThreadInput!) { unresolveReviewThread(input: $input) { clientMutationId } }"
            };
            mutation(q, json!({ "threadId": thread }))
        }
        PullAction::ApplySuggestion { thread, path, start, line, lines, sha, author, .. } => {
            github_suggestion(api, token, repo, number, path, (*start, *line), lines, sha, author.as_ref())?;
            // Comme sur le site, le fil est résolu ; le commit est fait, un refus ici ne le défait pas.
            let _ = github_action(api, token, repo, number, &PullAction::Resolve { thread: thread.clone(), resolved: true });
            Ok(())
        }
        PullAction::Review { event, body, comments, sha } => {
            let event = match event.as_str() {
                "approve" => "APPROVE",
                "changes" => "REQUEST_CHANGES",
                "comment" => "COMMENT",
                _ => return Err("review_invalid".into()),
            };
            // Commentaire ou demande de changements : un texte est exigé, sauf une relecture
            // qui porte des commentaires sur des lignes (son texte est alors facultatif).
            let body = if event == "APPROVE" || (event == "COMMENT" && !comments.is_empty()) { body.trim() } else { check_body(body)? };
            let mut payload = json!({ "event": event, "body": body });
            // L'avis porte sur le commit affiché, pas sur un autre poussé entre-temps.
            if comments.is_empty() {
                if let Some(sha) = shown_head(sha)? {
                    payload["commit_id"] = json!(sha);
                }
            }
            if !comments.is_empty() {
                let sha = sha.as_deref().ok_or("comment_line_invalid")?;
                check_head_sha(sha)?;
                let mut list = Vec::new();
                for c in comments {
                    check_target(c)?;
                    let mut v = github_line_fields(c);
                    v["body"] = json!(check_body(&c.body)?);
                    list.push(v);
                }
                payload["commit_id"] = json!(sha);
                payload["comments"] = json!(list);
            }
            let r = request(kind, api, &format!("{base}/pulls/{number}/reviews"), token, Method::Post(&payload))?;
            match r.status {
                200..=299 => Ok(()),
                422 if message(&r.json).contains("own pull request") => Err("review_own_pull".into()),
                422 if !comments.is_empty() => Err("comment_line_refused".into()),
                s => Err(action_refused(s, false)),
            }
        }
        PullAction::Unapprove => Err("review_invalid".into()),
        PullAction::SetOpen { open } => send(kind, api, token, &format!("{base}/pulls/{number}"), Method::Patch(&json!({ "state": if *open { "open" } else { "closed" } })), false).map(|_| ()),
        PullAction::SetBase { branch } => send(kind, api, token, &format!("{base}/pulls/{number}"), Method::Patch(&json!({ "base": branch })), false).map(|_| ()),
        PullAction::SetDraft { draft } => {
            let (id, _, _) = github_node(api, token, repo, number)?;
            let q = if *draft {
                "mutation($input: ConvertPullRequestToDraftInput!) { convertPullRequestToDraft(input: $input) { clientMutationId } }"
            } else {
                "mutation($input: MarkPullRequestReadyForReviewInput!) { markPullRequestReadyForReview(input: $input) { clientMutationId } }"
            };
            mutation(q, json!({ "pullRequestId": id }))
        }
        PullAction::Merge { method, delete_branch, auto, sha } => {
            if !["merge", "squash", "rebase"].contains(&method.as_str()) {
                return Err("merge_method_invalid".into());
            }
            let sha = shown_head(sha)?;
            let (id, branch, fork) = github_node(api, token, repo, number)?;
            if *auto {
                let mut input = json!({ "pullRequestId": id, "mergeMethod": method.to_uppercase() });
                if let Some(sha) = sha {
                    input["expectedHeadOid"] = json!(sha);
                }
                return mutation("mutation($input: EnablePullRequestAutoMergeInput!) { enablePullRequestAutoMerge(input: $input) { clientMutationId } }", input);
            }
            let mut payload = json!({ "merge_method": method });
            if let Some(sha) = sha {
                payload["sha"] = json!(sha);
            }
            send(kind, api, token, &format!("{base}/pulls/{number}/merge"), Method::Put(&payload), true)?;
            if *delete_branch && !fork && !branch.is_empty() {
                // Échec sans conséquence (branche protégée, déjà supprimée par le dépôt) : la PR est fusionnée.
                let path = branch.split('/').map(enc).collect::<Vec<_>>().join("/");
                let _ = request(kind, api, &format!("{base}/git/refs/heads/{path}"), token, Method::Delete);
            }
            Ok(())
        }
        PullAction::Edit { title, body, reviewers, assignees, labels } => {
            let title = title.trim();
            if title.is_empty() {
                return Err("pull_title_missing".into());
            }
            let logins = |people: &[Person]| people.iter().map(|x| x.login.clone()).filter(|l| !crate::pulls::is_team(l)).collect::<Vec<_>>();
            send(kind, api, token, &format!("{base}/pulls/{number}"), Method::Patch(&json!({ "title": title, "body": body })), false)?;
            send(kind, api, token, &format!("{base}/issues/{number}"), Method::Patch(&json!({ "assignees": logins(assignees), "labels": labels })), false)?;
            // Relecteurs, personnes et équipes (`@org/équipe`, demandées par leur nom court) :
            // ceux à ajouter et ceux à retirer par rapport aux demandes en cours.
            let current = send(kind, api, token, &format!("{base}/pulls/{number}"), Method::Get, false)?;
            let names = |key: &str, field: &str| -> Vec<String> { current[key].as_array().into_iter().flatten().filter_map(|r| r[field].as_str().map(str::to_string)).collect() };
            let (now_users, now_teams) = (names("requested_reviewers", "login"), names("requested_teams", "slug"));
            let (teams, users): (Vec<&Person>, Vec<&Person>) = reviewers.iter().partition(|r| crate::pulls::is_team(&r.login));
            let want_users: Vec<String> = users.iter().map(|r| r.login.clone()).collect();
            let want_teams: Vec<String> = teams.iter().map(|r| r.login.rsplit('/').next().unwrap_or("").to_string()).collect();
            let diff = |want: &[String], now: &[String]| -> Vec<String> { want.iter().filter(|w| !now.iter().any(|n| n.eq_ignore_ascii_case(w))).cloned().collect() };
            let (add_users, remove_users) = (diff(&want_users, &now_users), diff(&now_users, &want_users));
            let (add_teams, remove_teams) = (diff(&want_teams, &now_teams), diff(&now_teams, &want_teams));
            let path = format!("{base}/pulls/{number}/requested_reviewers");
            if !add_users.is_empty() || !add_teams.is_empty() {
                send(kind, api, token, &path, Method::Post(&json!({ "reviewers": add_users, "team_reviewers": add_teams })), false).map_err(|_| "pull_edit_reviewers_failed".to_string())?;
            }
            if !remove_users.is_empty() || !remove_teams.is_empty() {
                send(kind, api, token, &path, Method::DeleteWith(&json!({ "reviewers": remove_users, "team_reviewers": remove_teams })), false)
                    .map_err(|_| "pull_edit_reviewers_failed".to_string())?;
            }
            Ok(())
        }
        PullAction::UpdateBranch => send(kind, api, token, &format!("{base}/pulls/{number}/update-branch"), Method::Put(&json!({})), false).map(|_| ()),
        PullAction::RetryFailed { runs } => {
            for run in runs {
                send(kind, api, token, &format!("{base}/actions/runs/{run}/rerun-failed-jobs"), Method::Post(&json!({})), false)?;
            }
            Ok(())
        }
    }
}

fn gitlab_action(api: &str, token: &str, repo: &str, number: u64, action: &PullAction) -> Result<(), String> {
    let kind = Kind::GitLab;
    check_repo(repo)?;
    let base = format!("{}/merge_requests/{number}", project(kind, repo));
    let thread_id = |t: &str| -> Result<String, String> {
        if t.is_empty() || !t.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err("thread_invalid".into());
        }
        Ok(t.to_string())
    };
    let post = |path: String, body: Value| send(kind, api, token, &path, Method::Post(&body), false).map(|_| ());
    match action {
        PullAction::Comment { body } => post(format!("{base}/notes"), json!({ "body": check_body(body)? })),
        PullAction::Reply { thread, body } => post(format!("{base}/discussions/{}/notes", thread_id(thread)?), json!({ "body": check_body(body)? })),
        PullAction::LineComment { target, sha } => {
            let body = check_body(&target.body)?;
            check_target(target)?;
            check_head_sha(sha)?;
            // Les trois SHA du diff de la MR : la tête doit être celle qu'on a affichée.
            let mr = get_ok(kind, api, &base, token)?;
            let refs = &mr["diff_refs"];
            if refs["head_sha"].as_str() != Some(sha.as_str()) {
                return Err("pull_head_changed".into());
            }
            let position = gitlab_position(refs, sha, target);
            let r = request(kind, api, &format!("{base}/discussions"), token, Method::Post(&json!({ "body": body, "position": position })))?;
            match r.status {
                200..=299 => Ok(()),
                400 | 422 => Err("comment_line_refused".into()),
                s => Err(action_refused(s, false)),
            }
        }
        PullAction::Resolve { thread, resolved } => {
            send(kind, api, token, &format!("{base}/discussions/{}?resolved={resolved}", thread_id(thread)?), Method::Put(&json!({ "resolved": resolved })), false).map(|_| ())
        }
        PullAction::ApplySuggestion { suggestion, thread, .. } => {
            let id = suggestion.ok_or("suggestion_outdated")?;
            let r = request(kind, api, &format!("/suggestions/{id}/apply"), token, Method::Put(&json!({})))?;
            match r.status {
                200..=299 => {}
                // Lignes changées depuis, ou déjà appliquée.
                400 | 409 | 422 => return Err("suggestion_outdated".into()),
                s => return Err(action_refused(s, false)),
            }
            let _ = gitlab_action(api, token, repo, number, &PullAction::Resolve { thread: thread.clone(), resolved: true });
            Ok(())
        }
        // Relecture en brouillon : chaque commentaire devient un brouillon de GitLab
        // (`draft_notes`), puis tous sont publiés d'un coup ; ensuite l'approbation ou le texte.
        PullAction::Review { comments, sha, .. } if !comments.is_empty() => {
            let sha = sha.as_deref().ok_or("comment_line_invalid")?;
            check_head_sha(sha)?;
            for c in comments {
                check_target(c)?;
                check_body(&c.body)?;
            }
            let mr = get_ok(kind, api, &base, token)?;
            let refs = &mr["diff_refs"];
            if refs["head_sha"].as_str() != Some(sha) {
                return Err("pull_head_changed".into());
            }
            for c in comments {
                let r = request(kind, api, &format!("{base}/draft_notes"), token, Method::Post(&json!({ "note": c.body.trim(), "position": gitlab_position(refs, sha, c) })))?;
                match r.status {
                    200..=299 => {}
                    400 | 422 => return Err("comment_line_refused".into()),
                    s => return Err(action_refused(s, false)),
                }
            }
            let PullAction::Review { event, body, .. } = action else { unreachable!() };
            if !["approve", "comment"].contains(&event.as_str()) {
                return Err("review_invalid".into());
            }
            post(format!("{base}/draft_notes/bulk_publish"), json!({}))?;
            // Commentaires publiés : un échec ensuite (approbation refusée…) ne doit pas les faire
            // republier ; l'interface vide alors la relecture et dit ce qui manque.
            let rest = (|| {
                if event == "approve" {
                    post(format!("{base}/approve"), json!({ "sha": sha }))?;
                }
                if !body.trim().is_empty() {
                    post(format!("{base}/notes"), json!({ "body": body.trim() }))?;
                }
                Ok::<(), String>(())
            })();
            rest.map_err(|e| format!("review_comments_published:{e}"))
        }
        PullAction::Review { event, body, sha, .. } => match event.as_str() {
            "approve" => {
                // GitLab refuse (409) si la tête n'est plus celle-ci.
                post(format!("{base}/approve"), shown_head(sha)?.map_or(json!({}), |sha| json!({ "sha": sha })))?;
                if !body.trim().is_empty() {
                    post(format!("{base}/notes"), json!({ "body": body.trim() }))?;
                }
                Ok(())
            }
            "comment" => post(format!("{base}/notes"), json!({ "body": check_body(body)? })),
            // Pas de demande de changements dans l'API REST de GitLab.
            _ => Err("review_invalid".into()),
        },
        PullAction::Unapprove => post(format!("{base}/unapprove"), json!({})),
        PullAction::SetOpen { open } => send(kind, api, token, &base, Method::Put(&json!({ "state_event": if *open { "reopen" } else { "close" } })), false).map(|_| ()),
        PullAction::SetBase { branch } => send(kind, api, token, &base, Method::Put(&json!({ "target_branch": branch })), false).map(|_| ()),
        PullAction::SetDraft { draft } => {
            let mr = get_ok(kind, api, &base, token)?;
            let title = mr["title"].as_str().unwrap_or_default();
            let bare = draft_prefix(title).map_or(title, |n| &title[n..]).trim_start();
            let title = if *draft { format!("Draft: {bare}") } else { bare.to_string() };
            send(kind, api, token, &base, Method::Put(&json!({ "title": title })), false).map(|_| ())
        }
        PullAction::Merge { method, delete_branch, auto, sha } => {
            if !["merge", "squash"].contains(&method.as_str()) {
                return Err("merge_method_invalid".into());
            }
            let mut body = json!({ "squash": method == "squash", "should_remove_source_branch": delete_branch, "merge_when_pipeline_succeeds": auto });
            if let Some(sha) = shown_head(sha)? {
                body["sha"] = json!(sha);
            }
            send(kind, api, token, &format!("{base}/merge"), Method::Put(&body), true).map(|_| ())
        }
        PullAction::UpdateBranch => send(kind, api, token, &format!("{base}/rebase"), Method::Put(&json!({})), false).map(|_| ()),
        PullAction::RetryFailed { runs } => {
            let project = project(kind, repo);
            for run in runs {
                send(kind, api, token, &format!("{project}/pipelines/{run}/retry"), Method::Post(&json!({})), false)?;
            }
            Ok(())
        }
        PullAction::Edit { title, body, reviewers, assignees, labels } => {
            let title = title.trim();
            if title.is_empty() {
                return Err("pull_title_missing".into());
            }
            // Liste vide : `[0]` retire tout le monde (une liste vide n'est pas comprise partout).
            let ids = |people: &[Person]| if people.is_empty() { vec![0] } else { people.iter().map(|x| x.id).collect::<Vec<_>>() };
            let edit = json!({ "title": title, "description": body, "assignee_ids": ids(assignees), "reviewer_ids": ids(reviewers), "labels": labels.join(",") });
            send(kind, api, token, &base, Method::Put(&edit), false).map(|_| ())
        }    }
}

/// Longueur du préfixe de brouillon d'un titre GitLab (`Draft:`, `[Draft]`, `(Draft)`, `WIP:`).
fn draft_prefix(title: &str) -> Option<usize> {
    let lower = title.to_lowercase();
    ["draft:", "[draft]", "(draft)", "wip:", "[wip]"].iter().find(|p| lower.starts_with(*p)).map(|p| p.len())
}

pub fn act(kind: Kind, api: &str, token: &str, repo: &str, number: u64, action: &PullAction) -> Result<(), String> {
    match kind {
        Kind::GitHub => github_action(api, token, repo, number, action),
        Kind::GitLab => gitlab_action(api, token, repo, number, action),
    }
}

// ---------------------------------------------------------------------------
// Fichiers et diff, en local
// ---------------------------------------------------------------------------

fn check_sha(sha: &str) -> Result<(), String> {
    if sha.len() < 7 || sha.len() > 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid_sha".into());
    }
    Ok(())
}

fn has_commit(path: &Path, sha: &str) -> bool {
    run(Some(path), &["cat-file", "-e", &format!("{sha}^{{commit}}")]).is_ok()
}

/// Référence de la tête d'une PR / MR sur le serveur.
fn head_ref(kind: Kind, number: u64) -> String {
    match kind {
        Kind::GitHub => format!("refs/pull/{number}/head"),
        Kind::GitLab => format!("refs/merge-requests/{number}/head"),
    }
}

/// S'assure que le commit de tête `sha` est là (PR d'un fork, branche pas encore récupérée) :
/// sinon il est récupéré depuis `remote` par la référence de la PR / MR, sans créer de branche.
/// La cible (`origin/main`) vient avec : après un rebase, la tête part d'une cible qui a avancé, et
/// l'ancêtre commun avec l'ancienne ferait passer les commits de la cible pour ceux de la PR / MR.
pub fn ensure_head(path: &Path, remote: &str, kind: Kind, number: u64, sha: &str, target: &str) -> Result<(), String> {
    crate::history::check_dir(path)?;
    check_sha(sha)?;
    check_ref(remote)?;
    if has_commit(path, sha) {
        return Ok(());
    }
    check_ref(target)?;
    let from = head_ref(kind, number);
    let fetch = |refs: &[&str]| run(Some(path), &[&["fetch", "-q", "--no-tags", remote], refs].concat()).map_err(|e| crate::branches::classify(&e));
    let done = match target.strip_prefix(remote).and_then(|t| t.strip_prefix('/')) {
        // Cible supprimée du serveur : la tête seule.
        Some(branch) => fetch(&[&from, &format!("refs/heads/{branch}")]).or_else(|e| if e == "remote_ref_not_found" { fetch(&[&from]) } else { Err(e) }),
        None => fetch(&[&from]),
    };
    if has_commit(path, sha) {
        return Ok(());
    }
    done?;
    Err("pull_head_missing".into())
}

/// Point de départ du diff : le dernier ancêtre commun de la cible et de la tête (ce que
/// montrent GitHub et GitLab).
fn merge_base(path: &Path, target: &str, head: &str) -> Result<String, String> {
    check_ref(target)?;
    check_sha(head)?;
    // Nom complet : un tag `origin/main` passerait avant la branche distante, et cacherait des
    // commits de la PR.
    run(Some(path), &["merge-base", &format!("refs/remotes/{target}"), head]).map(|s| s.trim().to_string()).map_err(|_| "pull_base_missing".into())
}

/// Point de départ du diff d'une PR / MR, pour lire l'avant d'un fichier (aperçu des images).
pub fn base(path: &Path, target: &str, head: &str) -> Result<String, String> {
    crate::history::check_dir(path)?;
    merge_base(path, target, head)
}

/// Fichiers modifiés par la PR / MR : de l'ancêtre commun avec `target` (`origin/main`) à `head`.
pub fn files(path: &Path, target: &str, head: &str) -> Result<Vec<crate::history::FileChange>, String> {
    crate::history::check_dir(path)?;
    let base = merge_base(path, target, head)?;
    let raw = run_raw(Some(path), &["diff", "-M", "-z", "--name-status", "--no-ext-diff", "--ignore-submodules=none", &base, head, "--"])?;
    Ok(crate::history::parse_name_status(&raw))
}

/// Point de départ de « depuis ma relecture » (cf. [`since`]).
#[derive(Debug, Serialize)]
pub struct Since {
    /// Arbre (ou commit) à comparer à la tête.
    pub base: String,
    /// Fichiers dont la version relue entre en conflit avec la nouvelle base : ils portent les
    /// marqueurs de conflit.
    pub conflicts: Vec<String>,
    /// La version relue n'a pas pu être replacée sur la nouvelle base : le diff montre aussi ce qui
    /// vient de la cible.
    pub mixed: bool,
}

/// Ce que la PR / MR était à la version relue, replacée sur sa base d'aujourd'hui (fusion à blanc) :
/// comparée à `head`, elle ne montre que ce que l'auteur a changé depuis, même après un rebase ou un
/// merge de la cible. Version relue effacée par le nettoyage de Git : redemandée au serveur.
pub fn since(path: &Path, remote: &str, target: &str, reviewed: &str, head: &str) -> Result<Since, String> {
    crate::history::check_dir(path)?;
    check_sha(reviewed)?;
    check_ref(remote)?;
    if !has_commit(path, reviewed) {
        let fetched = run(Some(path), &["fetch", "-q", "--no-tags", remote, reviewed]);
        if !has_commit(path, reviewed) {
            // Serveur pas joint : la version y est peut-être encore.
            let code = fetched.err().map(|e| crate::branches::classify(&e)).unwrap_or_default();
            let unreached = ["network_unreachable", "network_stalled", "auth_failed", "host_key_unknown", "cancelled"].contains(&code.as_str());
            return Err(if unreached { code } else { "pull_reviewed_missing".into() });
        }
    }
    let as_is = |mixed| Since { base: reviewed.into(), conflicts: Vec::new(), mixed };
    let (old, new) = (merge_base(path, target, reviewed)?, merge_base(path, target, head)?);
    if old == new {
        return Ok(as_is(false));
    }
    let merged = crate::branches::disabled_drivers(path).and_then(|d| crate::branches::merge_trees(path, &d, Some(&old), &new, reviewed));
    Ok(match merged {
        Some((base, conflicts)) => Since { base, conflicts: conflicts.unwrap_or_default(), mixed: false },
        None => as_is(true),
    })
}

/// Empreinte de chaque fichier de la PR / MR à `head` (mode et contenu) : dit si un fichier déjà vu
/// a changé depuis.
pub fn prints(path: &Path, target: &str, head: &str) -> Result<std::collections::HashMap<String, String>, String> {
    crate::history::check_dir(path)?;
    let base = merge_base(path, target, head)?;
    let raw = run_raw(Some(path), &["diff", "-M", "-z", "--raw", "--no-abbrev", "--no-ext-diff", "--ignore-submodules=none", &base, head, "--"])?;
    let mut parts = raw.split('\0');
    let mut out = std::collections::HashMap::new();
    while let (Some(meta), Some(file)) = (parts.next(), parts.next()) {
        // « :100644 100644 <ancien> <nouveau> M » ; renommé ou copié : l'ancien nom, puis le nouveau.
        let fields: Vec<&str> = meta.split(' ').collect();
        let [_, mode, _, new, status] = fields[..] else { break };
        let file = if status.starts_with(['R', 'C']) { parts.next().unwrap_or(file) } else { file };
        out.insert(file.to_string(), format!("{mode} {new}"));
    }
    Ok(out)
}

/// Diff d'un fichier de la PR / MR (même point de départ que [`files`]).
pub fn file_diff(path: &Path, target: &str, head: &str, file: &str, old_file: Option<&str>, ignore_ws: bool, full: bool) -> Result<crate::history::FileDiff, String> {
    crate::history::check_dir(path)?;
    let base = merge_base(path, target, head)?;
    let mut args = vec!["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--submodule=short", "-M", "--unified=3"];
    crate::history::push_ws(&mut args, ignore_ws);
    crate::history::push_full(&mut args, full);
    args.extend([base.as_str(), head, "--"]);
    if let Some(old) = old_file {
        args.push(old);
    }
    args.push(file);
    Ok(crate::history::parse_diff(&run_raw(Some(path), &args)?))
}

/// Passe sur la branche d'une PR / MR. Même dépôt : la branche distante (`checkout_remote`) ;
/// fork : une branche locale `pr/<n>` (GitHub) ou `mr/<n>` (GitLab) tirée de la référence de
/// la PR / MR, sans suivi. Renvoie le nom de la branche locale.
pub fn checkout(path: &Path, remote: &str, kind: Kind, number: u64, branch: &str, fork: bool, auto_stash: bool) -> Result<(crate::branches::OpResult, String), String> {
    crate::history::check_dir(path)?;
    check_ref(remote)?;
    if !fork {
        check_ref(branch)?;
        let remote_branch = format!("{remote}/{branch}");
        // Pas encore récupérée : un fetch de cette seule branche.
        if run(Some(path), &["rev-parse", "-q", "--verify", &format!("refs/remotes/{remote_branch}")]).is_err() {
            run(Some(path), &["fetch", "-q", "--no-tags", remote, &format!("refs/heads/{branch}:refs/remotes/{remote_branch}")]).map_err(|e| crate::branches::classify(&e))?;
        }
        return crate::branches::checkout_remote(path, &remote_branch, auto_stash);
    }
    let local = format!("{}/{number}", if kind == Kind::GitLab { "mr" } else { "pr" });
    let current = run(Some(path), &["symbolic-ref", "-q", "--short", "HEAD"]).ok();
    if current.as_deref() != Some(local.as_str()) {
        // Avance rapide seulement : des commits locaux sur `pr/<n>` ne sont jamais écrasés.
        run(Some(path), &["fetch", "-q", "--no-tags", remote, &format!("{}:refs/heads/{local}", head_ref(kind, number))]).map_err(|e| crate::branches::classify(&e))?;
    }
    crate::branches::checkout(path, &local, auto_stash).map(|r| (r, local))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::tests::serve;

    #[test]
    fn gitlab_lists_are_read_page_by_page() {
        let page = |body: &str, next: &str| format!("HTTP/1.1 200 X\r\nContent-Type: application/json\r\nX-Next-Page: {next}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        let (url, requests) = crate::providers::tests::serve_raw(vec![page("[1,2]", "2"), page("[3]", "")]);
        assert_eq!(get_pages(&url, "/d?per_page=100", "glpat-x"), (vec![json!(1), json!(2), json!(3)], true));
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /d?per_page=100&page=2 "));
        // Une page refusée : ce qui a été lu, et c'est dit.
        let (url, _r) = serve(vec![(403, "{}")]);
        assert_eq!(get_pages(&url, "/d?per_page=100", "glpat-x"), (vec![], false));
    }

    #[test]
    fn iso_dates() {
        assert_eq!(iso_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_time("2026-11-17T09:30:00Z"), Some(1_794_907_800));
        assert_eq!(iso_time("2026-11-17T10:30:00.123+01:00"), Some(1_794_907_800));
        assert_eq!(iso_time("2024-02-29T00:00:00-00:30"), Some(1_709_166_600));
        assert_eq!(iso_time("pas une date"), None);
    }

    #[test]
    fn graphql_endpoint_of_github_and_enterprise() {
        assert_eq!(graphql_api("https://api.github.com"), "https://api.github.com");
        assert_eq!(graphql_api("https://ghe.exemple.fr/api/v3"), "https://ghe.exemple.fr/api");
    }

    const GH_PR: &str = r#"{"number":12,"title":"Ajout","url":"https://github.com/o/r/pull/12","isDraft":false,"state":"OPEN",
      "createdAt":"2026-11-17T09:30:00Z","updatedAt":"2026-11-17T10:00:00Z","isCrossRepository":false,
      "headRefName":"feature/x","headRefOid":"abcdef1234567","baseRefName":"main",
      "author":{"login":"alix","avatarUrl":"https://avatars.githubusercontent.com/u/1?v=4","name":"Alix","databaseId":1},
      "reviewDecision":"REVIEW_REQUIRED",
      "reviewRequests":{"nodes":[{"requestedReviewer":{"login":"max","avatarUrl":"a","databaseId":2}},{"requestedReviewer":{}}]},
      "assignees":{"nodes":[{"login":"alix","databaseId":1}]},
      "labels":{"nodes":[{"name":"bug","color":"d73a4a"}]},
      "commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"PENDING"}}}]}}"#;

    #[test]
    fn github_list_is_read_in_one_graphql_request() {
        let body: &'static str = Box::leak(format!(r#"{{"data":{{"repository":{{"pullRequests":{{"pageInfo":{{"hasNextPage":true}},"nodes":[{GH_PR}]}}}}}}}}"#).into_boxed_str());
        let (url, requests) = serve(vec![(200, body)]);
        let list = list(Kind::GitHub, &url, "ghp_x", "o/r").unwrap();
        assert!(list.truncated);
        let p = &list.pulls[0];
        assert_eq!((p.number, p.state.as_str(), p.source_branch.as_str(), p.target_branch.as_str()), (12, "open", "feature/x", "main"));
        assert_eq!((p.review.as_deref(), p.checks.as_deref()), (Some("required"), Some("pending")));
        assert_eq!(p.reviewers.iter().map(|x| x.login.as_str()).collect::<Vec<_>>(), ["max"]);
        assert_eq!(p.author.as_ref().unwrap().avatar.as_deref(), Some("https://avatars.githubusercontent.com/u/1?v=4"));
        assert_eq!(p.labels[0].name, "bug");
        assert_eq!(p.created_at, 1_794_907_800);
        let req = requests.recv().unwrap();
        assert!(req.starts_with("POST /graphql "), "{req}");
        assert!(req.contains(r#""owner":"o""#) && req.contains(r#""name":"r""#), "{req}");
    }

    #[test]
    fn github_viewed_files_are_read_by_page_and_marked_on_the_shown_head() {
        let page = |more: bool, files: &str| -> &'static str {
            Box::leak(format!(r#"{{"data":{{"repository":{{"pullRequest":{{"files":{{"pageInfo":{{"hasNextPage":{more},"endCursor":"c1"}},"nodes":[{files}]}}}}}}}}}}"#).into_boxed_str())
        };
        let (url, requests) = serve(vec![
            (200, page(true, r#"{"path":"a.rs","viewerViewedState":"VIEWED"},{"path":"b.rs","viewerViewedState":"UNVIEWED"}"#)),
            (200, page(false, r#"{"path":"c.rs","viewerViewedState":"DISMISSED"}"#)),
        ]);
        let v = viewed(&url, "ghp_x", "o/r", 12).unwrap();
        assert_eq!((v.viewed, v.changed), (vec!["a.rs".to_string()], vec!["c.rs".to_string()]));
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().contains(r#""after":"c1""#));

        let pr = r#"{"data":{"repository":{"pullRequest":{"id":"PR1","headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}}"#;
        let (url, requests) = serve(vec![(200, pr), (200, r#"{"data":{}}"#), (200, pr), (200, pr), (200, r#"{"data":{}}"#)]);
        set_viewed(&url, "ghp_x", "o/r", 12, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "a.rs", true).unwrap();
        requests.recv().unwrap();
        let req = requests.recv().unwrap();
        assert!(req.contains("markFileAsViewed") && req.contains(r#""pullRequestId":"PR1""#) && req.contains(r#""path":"a.rs""#), "{req}");
        // Poussé entre-temps : la version lue n'est plus celle de la PR. Décocher reste possible.
        assert_eq!(set_viewed(&url, "ghp_x", "o/r", 12, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "a.rs", true).unwrap_err(), "pull_head_changed");
        set_viewed(&url, "ghp_x", "o/r", 12, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "a.rs", false).unwrap();
    }

    #[test]
    fn github_detail_merges_reviews_threads_and_checks() {
        let body: &'static str = Box::leak(
            format!(
                r#"{{"data":{{"repository":{{"mergeCommitAllowed":true,"squashMergeAllowed":true,"rebaseMergeAllowed":false,"deleteBranchOnMerge":true,"autoMergeAllowed":true,
          "pullRequest":{{"number":12,"title":"Ajout","url":"u","isDraft":false,"state":"OPEN","createdAt":"2026-11-17T09:30:00Z","updatedAt":"2026-11-17T09:30:00Z",
          "isCrossRepository":false,"headRefName":"feature/x","headRefOid":"abcdef1","baseRefName":"main","author":{{"login":"alix"}},
          "reviewDecision":"CHANGES_REQUESTED","reviewRequests":{{"nodes":[]}},"assignees":{{"nodes":[]}},"labels":{{"nodes":[]}},
          "commits":{{"nodes":[{{"commit":{{"statusCheckRollup":{{"state":"SUCCESS"}}}}}}]}},
          "body":"Corps","mergeable":"MERGEABLE","mergeStateStatus":"BLOCKED","viewerCanUpdate":true,"autoMergeRequest":null,
          "reviews":{{"nodes":[
            {{"id":"R1","state":"CHANGES_REQUESTED","submittedAt":"2026-11-17T10:00:00Z","body":"À revoir","author":{{"login":"max"}}}},
            {{"id":"R2","state":"COMMENTED","submittedAt":"2026-11-17T11:00:00Z","body":"","author":{{"login":"max"}}}},
            {{"id":"R3","state":"APPROVED","submittedAt":"2026-11-17T11:00:00Z","body":"","authorCanPushToRepository":false,"author":{{"login":"zoe"}}}}]}},
          "latestOpinionatedReviews":{{"pageInfo":{{"hasNextPage":false}},"nodes":[{{"state":"CHANGES_REQUESTED","submittedAt":"2026-11-10T10:00:00Z","authorCanPushToRepository":true,"author":{{"login":"ana"}}}}]}},
          "comments":{{"nodes":[{{"id":"C1","body":"Merci","createdAt":"2026-11-17T09:40:00Z","author":{{"login":"zoe"}}}}]}},
          "reviewThreads":{{"pageInfo":{{"hasNextPage":true}},"nodes":[{{"id":"T1","isResolved":false,"path":"src/a.rs","line":null,"originalLine":4,"comments":{{"nodes":[{{"id":"TC1","body":"Ici","createdAt":"2026-11-17T09:50:00Z","author":{{"login":"max"}}}}]}}}}]}},
          "lastCommit":{{"nodes":[{{"commit":{{"statusCheckRollup":{{"state":"SUCCESS","contexts":{{"nodes":[
            {{"__typename":"CheckRun","databaseId":51,"name":"build","status":"COMPLETED","conclusion":"SUCCESS","detailsUrl":"https://ci/1","checkSuite":{{"workflowRun":{{"databaseId":5}}}}}},
            {{"__typename":"CheckRun","name":"e2e","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":null,"checkSuite":{{"workflowRun":{{"databaseId":6}}}}}},
            {{"__typename":"StatusContext","context":"lint","state":"PENDING","targetUrl":null}}]}}}}}}}}]}}}}}}}}}}"#
            )
            .into_boxed_str(),
        );
        let (url, requests) = serve(vec![(200, body), (200, r#"{"users":[],"teams":[{"id":3,"slug":"devs","name":"Développeurs"}]}"#)]);
        let d = detail(Kind::GitHub, &url, "ghp_x", "o/r", 12).unwrap();
        assert_eq!(d.body, "Corps");
        // Équipes demandées : lues par l'API REST (pas en GraphQL, qui exigerait `read:org`).
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().starts_with("GET /repos/o/r/pulls/12/requested_reviewers "));
        assert_eq!(d.pull.reviewers.iter().map(|x| x.login.as_str()).collect::<Vec<_>>(), ["@o/devs"]);
        // max : la demande de changements reste (un commentaire ne la remplace pas) ; zoe : approuvé ; l'équipe attendue.
        assert_eq!(d.reviews.iter().map(|r| (r.author.login.as_str(), r.state.as_str())).collect::<Vec<_>>(), [("max", "changes"), ("zoe", "approved"), ("ana", "changes"), ("@o/devs", "pending")]);
        // zoe n'a pas accès au dépôt : son approbation ne compte pas. Plus de cent fils : signalé.
        assert_eq!(d.reviews.iter().map(|r| r.counts).collect::<Vec<_>>(), [true, false, true, true]);
        assert!(d.partial);
        // Fils triés par date : commentaire, fil sur le code, corps de la relecture.
        assert_eq!(d.threads.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["C1", "T1", "R1"]);
        assert_eq!((d.threads[1].path.as_deref(), d.threads[1].line, d.threads[1].resolvable), (Some("src/a.rs"), Some(4), true));
        assert_eq!(d.checks_list.iter().map(|c| (c.name.as_str(), c.state.as_str())).collect::<Vec<_>>(), [("build", "success"), ("e2e", "failure"), ("lint", "pending")]);
        // Un job Actions : son exécution et son identifiant (le check run), pour le lire dans GitGR.
        assert_eq!((d.checks_list[0].run, d.checks_list[0].job), (Some(5), Some(51)));
        assert_eq!(d.retry, [6]);
        assert_eq!(d.merge.blockers, ["changes"]);
        assert!(!d.merge.can_merge);
        assert_eq!(d.merge.methods, ["merge", "squash"]);
        assert_eq!(d.merge.auto_merge, Some(false));
        assert!(d.merge.delete_branch);
    }

    #[test]
    fn graphql_errors_are_translated() {
        let (url, _r) = serve(vec![(200, r#"{"data":{"repository":null},"errors":[{"type":"NOT_FOUND","message":"x"}]}"#), (200, r#"{"errors":[{"type":"FORBIDDEN"}]}"#)]);
        assert_eq!(list(Kind::GitHub, &url, "ghp", "o/r").unwrap_err(), "pull_not_found");
        assert_eq!(list(Kind::GitHub, &url, "ghp", "o/r").unwrap_err(), "pull_forbidden");
        assert_eq!(list(Kind::GitHub, &url, "ghp", "a/b/c").unwrap_err(), "pull_repo_invalid");
    }

    #[test]
    fn gitlab_list_takes_pipelines_by_head_commit() {
        let (url, requests) = serve(vec![
            (
                200,
                r##"[{"iid":5,"title":"Draft: Essai","web_url":"w","state":"opened","draft":true,"author":{"id":1,"username":"camille","state":"active","avatar_url":"https://gitlab.exemple.fr/a.png"},
                    "source_branch":"feature/x","target_branch":"main","source_project_id":3,"target_project_id":3,"sha":"abc1234",
                    "created_at":"2026-11-17T09:30:00.000Z","updated_at":"2026-11-17T09:30:00.000Z","detailed_merge_status":"not_approved",
                    "reviewers":[{"id":2,"username":"max","state":"active"}],"assignees":[],"labels":[{"name":"bug","color":"#FF0000"}]},
                   {"iid":6,"title":"Fork","web_url":"w6","state":"opened","source_project_id":9,"target_project_id":3,"sha":"fff0000","source_branch":"b","target_branch":"main"}]"##,
            ),
            (200, r#"[{"sha":"abc1234","status":"failed"},{"sha":"abc1234","status":"success"}]"#),
        ]);
        let l = list(Kind::GitLab, &url, "glpat", "g/p").unwrap();
        let p = &l.pulls[0];
        assert_eq!((p.state.as_str(), p.review.as_deref(), p.checks.as_deref(), p.fork), ("draft", Some("required"), Some("failure"), false));
        assert_eq!(p.labels[0].color.as_deref(), Some("ff0000"));
        assert_eq!(p.reviewers[0].login, "max");
        assert_eq!((l.pulls[1].fork, l.pulls[1].checks.as_deref()), (true, None));
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/merge_requests?state=opened"));
        assert!(requests.recv().unwrap().starts_with("GET /projects/g%2Fp/pipelines?"));
    }

    #[test]
    fn gitlab_detail_reads_discussions_jobs_and_merge_status() {
        let (url, _r) = serve(vec![
            (
                200,
                r#"{"iid":5,"title":"T","web_url":"w","state":"opened","source_branch":"x","target_branch":"main","sha":"abc1234","description":"D",
                    "detailed_merge_status":"ci_still_running","merge_when_pipeline_succeeds":false,"user":{"can_merge":true},
                    "head_pipeline":{"id":77,"status":"running"},"reviewers":[],"assignees":[]}"#,
            ),
            (200, r#"{"squash_option":"default_on","remove_source_branch_after_merge":true}"#),
            (200, r#"[{"user":{"id":2,"username":"max","state":"active"},"state":"requested_changes"}]"#),
            (200, r#"{"approved_by":[{"user":{"id":3,"username":"zoe","state":"active"}}]}"#),
            (
                200,
                r#"[{"id":"d1","individual_note":true,"notes":[{"id":10,"body":"Bonjour","system":false,"resolvable":false,"author":{"id":3,"username":"zoe"},"created_at":"2026-11-17T09:30:00Z"}]},
                   {"id":"d2","individual_note":true,"notes":[{"id":11,"body":"a changé","system":true}]},
                   {"id":"d3","individual_note":false,"notes":[{"id":12,"body":"Ligne","system":false,"resolvable":true,"resolved":false,"position":{"new_path":"a.rs","new_line":3},"author":{"id":2,"username":"max"},"created_at":"2026-11-17T09:31:00Z"}]}]"#,
            ),
            (200, r#"[{"id":31,"name":"test","status":"running","web_url":"https://gl/j/1"},{"id":32,"name":"lint","status":"success"}]"#),
        ]);
        let d = detail(Kind::GitLab, &url, "glpat", "g/p", 5).unwrap();
        assert_eq!(d.reviews.iter().map(|r| (r.author.login.as_str(), r.state.as_str())).collect::<Vec<_>>(), [("max", "changes"), ("zoe", "approved")]);
        assert_eq!(d.threads.len(), 2);
        assert!(!d.threads[0].replyable && d.threads[1].resolvable && d.threads[1].replyable);
        assert_eq!((d.threads[1].path.as_deref(), d.threads[1].line), (Some("a.rs"), Some(3)));
        assert_eq!(d.checks_list.len(), 2);
        assert_eq!(d.checks_list[0].job, Some(31));
        assert!(d.checks_list[0].run.is_some());
        assert_eq!(d.pull.checks.as_deref(), Some("pending"));
        assert_eq!(d.merge.blockers, ["checks_pending"]);
        assert_eq!(d.merge.methods, ["squash", "merge"]);
        assert_eq!(d.merge.auto_merge, Some(false));
        assert!(d.merge.delete_branch);
    }

    #[test]
    fn github_actions_use_the_right_endpoints() {
        let (url, requests) = serve(vec![
            (201, "{}"),
            (200, "{}"),
            (200, r#"{"data":{"repository":{"pullRequest":{"id":"PR_1","headRefName":"feature/x","isCrossRepository":false}}}}"#),
            (200, r#"{"merged":true}"#),
            (204, ""),
        ]);
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &PullAction::Comment { body: " Salut ".into() }).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /repos/o/r/issues/12/comments ") && r.contains(r#""body":"Salut""#), "{r}");
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &PullAction::Review { event: "approve".into(), body: String::new(), comments: vec![], sha: None }).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /repos/o/r/pulls/12/reviews ") && r.contains(r#""event":"APPROVE""#), "{r}");
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &PullAction::Merge { method: "squash".into(), delete_branch: true, auto: false, sha: None }).unwrap();
        requests.recv().unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PUT /repos/o/r/pulls/12/merge ") && r.contains(r#""merge_method":"squash""#), "{r}");
        assert!(requests.recv().unwrap().starts_with("DELETE /repos/o/r/git/refs/heads/feature/x "));
        // Rien n'est envoyé pour un commentaire vide ou un mode inconnu.
        assert_eq!(act(Kind::GitHub, "http://127.0.0.1:9", "ghp", "o/r", 1, &PullAction::Comment { body: "  ".into() }).unwrap_err(), "comment_empty");
        assert_eq!(act(Kind::GitHub, "http://127.0.0.1:9", "ghp", "o/r", 1, &PullAction::Review { event: "changes".into(), body: "".into(), comments: vec![], sha: None }).unwrap_err(), "comment_empty");
    }

    /// Une branche de fork porte souvent le nom d'une branche du dépôt cible (`main`) : fusionner
    /// la PR avec « supprimer la branche » ne doit rien supprimer là.
    #[test]
    fn merging_a_fork_never_deletes_a_branch_of_the_target() {
        let (url, requests) = serve(vec![
            (200, r#"{"data":{"repository":{"pullRequest":{"id":"PR_1","headRefName":"main","isCrossRepository":true}}}}"#),
            (200, r#"{"merged":true}"#),
            (204, ""),
        ]);
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &PullAction::Merge { method: "merge".into(), delete_branch: true, auto: false, sha: None }).unwrap();
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().starts_with("PUT /repos/o/r/pulls/12/merge "));
        assert!(requests.try_recv().is_err());
    }

    #[test]
    fn github_state_changes_send_the_right_request() {
        const NODE: &str = r#"{"data":{"repository":{"pullRequest":{"id":"PR_1","headRefName":"x","isCrossRepository":false}}}}"#;
        let merge = |method: &str, auto| PullAction::Merge { method: method.into(), delete_branch: false, auto, sha: None };
        let resolve = |resolved| PullAction::Resolve { thread: "T1".into(), resolved };
        // Action, lit d'abord l'identifiant GraphQL, début de la requête, contenu attendu.
        let cases: Vec<(PullAction, bool, &str, &str)> = vec![
            (PullAction::SetOpen { open: false }, false, "PATCH /repos/o/r/pulls/12 ", r#""state":"closed""#),
            (PullAction::SetOpen { open: true }, false, "PATCH /repos/o/r/pulls/12 ", r#""state":"open""#),
            (PullAction::SetBase { branch: "main".into() }, false, "PATCH /repos/o/r/pulls/12 ", r#""base":"main""#),
            (PullAction::SetDraft { draft: true }, true, "POST /graphql ", "convertPullRequestToDraft("),
            (PullAction::SetDraft { draft: false }, true, "POST /graphql ", "markPullRequestReadyForReview("),
            (merge("squash", true), true, "POST /graphql ", r#""mergeMethod":"SQUASH""#),
            (resolve(true), false, "POST /graphql ", " resolveReviewThread("),
            (resolve(false), false, "POST /graphql ", " unresolveReviewThread("),
            (PullAction::Reply { thread: "T1".into(), body: "ok".into() }, false, "POST /graphql ", r#""pullRequestReviewThreadId":"T1""#),
            (PullAction::UpdateBranch, false, "PUT /repos/o/r/pulls/12/update-branch ", ""),
        ];
        for (action, node, start, content) in cases {
            let done = (200, r#"{"data":{}}"#);
            let (url, requests) = serve(if node { vec![(200, NODE), done] } else { vec![done] });
            act(Kind::GitHub, &url, "ghp", "o/r", 12, &action).unwrap();
            if node {
                requests.recv().unwrap();
            }
            let r = requests.recv().unwrap();
            assert!(r.starts_with(start) && r.contains(content), "{r}");
        }
        assert_eq!(act(Kind::GitHub, "http://127.0.0.1:9", "ghp", "o/r", 1, &merge("octopus", false)).unwrap_err(), "merge_method_invalid");
    }

    #[test]
    fn gitlab_state_changes_send_the_right_request() {
        let review = |event: &str, body: &str| PullAction::Review { event: event.into(), body: body.into(), comments: vec![], sha: None };
        let cases: Vec<(PullAction, &str, &str)> = vec![
            (PullAction::Comment { body: " Salut ".into() }, "POST /projects/g%2Fp/merge_requests/5/notes ", r#""body":"Salut""#),
            (PullAction::Reply { thread: "d1".into(), body: "ok".into() }, "POST /projects/g%2Fp/merge_requests/5/discussions/d1/notes ", r#""body":"ok""#),
            (PullAction::Resolve { thread: "d1".into(), resolved: false }, "PUT /projects/g%2Fp/merge_requests/5/discussions/d1?resolved=false ", ""),
            (PullAction::SetOpen { open: false }, "PUT /projects/g%2Fp/merge_requests/5 ", r#""state_event":"close""#),
            (PullAction::SetOpen { open: true }, "PUT /projects/g%2Fp/merge_requests/5 ", r#""state_event":"reopen""#),
            (PullAction::SetBase { branch: "main".into() }, "PUT /projects/g%2Fp/merge_requests/5 ", r#""target_branch":"main""#),
            (review("approve", ""), "POST /projects/g%2Fp/merge_requests/5/approve ", ""),
            (review("comment", "vu"), "POST /projects/g%2Fp/merge_requests/5/notes ", r#""body":"vu""#),
            (PullAction::Unapprove, "POST /projects/g%2Fp/merge_requests/5/unapprove ", ""),
            (PullAction::UpdateBranch, "PUT /projects/g%2Fp/merge_requests/5/rebase ", ""),
            (PullAction::Merge { method: "squash".into(), delete_branch: true, auto: true, sha: None }, "PUT /projects/g%2Fp/merge_requests/5/merge ", r#""merge_when_pipeline_succeeds":true"#),
        ];
        for (action, start, content) in cases {
            let (url, requests) = serve(vec![(200, "{}")]);
            act(Kind::GitLab, &url, "glpat", "g/p", 5, &action).unwrap();
            let r = requests.recv().unwrap();
            assert!(r.starts_with(start) && r.contains(content), "{r}");
        }
        // GitLab n'a pas de « demande de changements » dans son API REST.
        assert_eq!(act(Kind::GitLab, "http://127.0.0.1:9", "t", "g/p", 5, &review("changes", "non")).unwrap_err(), "review_invalid");
    }

    #[test]
    fn github_refusals_are_explained() {
        let review = PullAction::Review { event: "approve".into(), body: String::new(), comments: vec![], sha: None };
        let refused = |status, body, action: &PullAction| {
            let (url, _requests) = serve(vec![(status, body)]);
            act(Kind::GitHub, &url, "ghp", "o/r", 12, action).unwrap_err()
        };
        assert_eq!(refused(422, r#"{"message":"Can not approve your own pull request"}"#, &review), "review_own_pull");
        assert_eq!(refused(404, "{}", &PullAction::UpdateBranch), "pull_not_found");
        assert_eq!(refused(409, "{}", &PullAction::UpdateBranch), "pull_head_changed");
        // PR disparue entre-temps : rien n'est fusionné.
        let gone = r#"{"data":{"repository":{"pullRequest":null}}}"#;
        assert_eq!(refused(200, gone, &PullAction::Merge { method: "merge".into(), delete_branch: true, auto: false, sha: None }), "pull_not_found");
    }

    fn pos(old: Option<u32>, new: Option<u32>, old_pos: u32, new_pos: u32) -> LinePos {
        LinePos { old, new, old_pos, new_pos }
    }

    fn target(path: &str, old_path: Option<&str>, at: LinePos, from: Option<LinePos>, body: &str) -> LineTarget {
        LineTarget { path: path.into(), old_path: old_path.map(Into::into), at, from, body: body.into() }
    }

    #[test]
    fn line_comments_target_the_new_version() {
        let sha = "a".repeat(40);
        let (url, requests) = serve(vec![(201, "{}"), (422, r#"{"message":"line must be part of the diff"}"#)]);
        let action = PullAction::LineComment { target: target("src/a.rs", None, pos(Some(5), Some(7), 5, 7), None, " Ici "), sha: sha.clone() };
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &action).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /repos/o/r/pulls/12/comments "), "{r}");
        assert!(r.contains(r#""line":7"#) && r.contains(r#""side":"RIGHT""#) && r.contains(&format!(r#""commit_id":"{sha}""#)) && r.contains(r#""body":"Ici""#), "{r}");
        assert!(!r.contains("start_line"), "{r}");
        assert_eq!(act(Kind::GitHub, &url, "ghp", "o/r", 12, &action).unwrap_err(), "comment_line_refused");

        let refs = format!(r#"{{"diff_refs":{{"base_sha":"b","start_sha":"s","head_sha":"{sha}"}}}}"#);
        let (url, requests) = serve(vec![(200, Box::leak(refs.into_boxed_str())), (201, "{}"), (200, r#"{"diff_refs":{"head_sha":"autre"}}"#)]);
        let action = PullAction::LineComment { target: target("b.rs", Some("a.rs"), pos(Some(2), Some(3), 2, 3), None, "Là"), sha: sha.clone() };
        act(Kind::GitLab, &url, "glpat", "g/p", 4, &action).unwrap();
        requests.recv().unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /projects/g%2Fp/merge_requests/4/discussions "), "{r}");
        for part in [r#""new_line":3"#, r#""old_line":2"#, r#""old_path":"a.rs""#, r#""new_path":"b.rs""#, r#""base_sha":"b""#, r#""start_sha":"s""#, r#""position_type":"text""#] {
            assert!(r.contains(part), "{part} absent de {r}");
        }
        // La MR a changé de tête depuis l'affichage : rien n'est envoyé.
        assert_eq!(act(Kind::GitLab, &url, "glpat", "g/p", 4, &action).unwrap_err(), "pull_head_changed");
        // Ligne, plage ou SHA invalides : refusés avant toute requête.
        let bad = PullAction::LineComment { target: target("a", None, pos(None, None, 0, 0), None, "x"), sha: sha.clone() };
        assert_eq!(act(Kind::GitHub, "http://127.0.0.1:9", "ghp", "o/r", 1, &bad).unwrap_err(), "comment_line_invalid");
        let mixed = PullAction::LineComment { target: target("a", None, pos(None, Some(4), 3, 4), Some(pos(Some(2), None, 2, 3)), "x"), sha: sha.clone() };
        assert_eq!(act(Kind::GitHub, "http://127.0.0.1:9", "ghp", "o/r", 1, &mixed).unwrap_err(), "comment_line_invalid");
        let bad_sha = PullAction::LineComment { target: target("a", None, pos(None, Some(4), 3, 4), None, "x"), sha: "court".into() };
        assert_eq!(act(Kind::GitHub, "http://127.0.0.1:9", "ghp", "o/r", 1, &bad_sha).unwrap_err(), "comment_line_invalid");
    }

    #[test]
    fn comments_on_a_deleted_line_and_on_a_range() {
        let sha = "a".repeat(40);
        let (url, requests) = serve(vec![(201, "{}"), (201, "{}")]);
        // Ligne supprimée : côté gauche, numéro de l'ancienne version.
        let deleted = PullAction::LineComment { target: target("a.rs", None, pos(Some(9), None, 9, 8), None, "Pourquoi ?"), sha: sha.clone() };
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &deleted).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.contains(r#""line":9"#) && r.contains(r#""side":"LEFT""#), "{r}");
        // Plage de lignes ajoutées 4 à 6.
        let range = PullAction::LineComment { target: target("a.rs", None, pos(None, Some(6), 4, 6), Some(pos(None, Some(4), 4, 4)), "Bloc"), sha: sha.clone() };
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &range).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.contains(r#""start_line":4"#) && r.contains(r#""start_side":"RIGHT""#) && r.contains(r#""line":6"#), "{r}");

        let refs = format!(r#"{{"diff_refs":{{"base_sha":"b","start_sha":"s","head_sha":"{sha}"}}}}"#);
        let refs: &'static str = Box::leak(refs.into_boxed_str());
        let (url, requests) = serve(vec![(200, refs), (201, "{}"), (200, refs), (201, "{}")]);
        act(Kind::GitLab, &url, "glpat", "g/p", 4, &deleted).unwrap();
        requests.recv().unwrap();
        let r = requests.recv().unwrap();
        assert!(r.contains(r#""old_line":9"#) && !r.contains("new_line"), "{r}");
        act(Kind::GitLab, &url, "glpat", "g/p", 4, &range).unwrap();
        requests.recv().unwrap();
        let r = requests.recv().unwrap();
        // SHA-1 de « a.rs », puis les positions ancienne / nouvelle.
        let code = gitlab_line_code("a.rs", &pos(None, Some(4), 4, 4));
        assert!(code.ends_with("_4_4") && code.len() == 40 + 4, "{code}");
        assert!(r.contains(r#""line_range""#) && r.contains(&format!(r#""line_code":"{code}""#)) && r.contains(r#""type":"new""#), "{r}");
    }

    #[test]
    fn suggestion_replaces_the_commented_lines() {
        let l = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let r = |t: &str, a, b, v: &[&str]| replace_lines(t.as_bytes(), a, b, &l(v)).map(|v| String::from_utf8(v).unwrap());
        assert_eq!(r("a\nb\nc\n", 2, 2, &["x", "y"]).unwrap(), "a\nx\ny\nc\n");
        assert_eq!(r("a\r\nb\r\nc\r\n", 1, 2, &["x"]).unwrap(), "x\r\nc\r\n");
        assert_eq!(r("a\nb", 2, 2, &["x"]).unwrap(), "a\nx");
        assert_eq!(r("a\r\nb", 2, 2, &["x", "y"]).unwrap(), "a\r\nx\r\ny");
        assert_eq!(r("a\nb\nc", 2, 3, &[]).unwrap(), "a\n");
        assert!(r("a\n", 2, 2, &["x"]).is_none() && r("a\n", 0, 1, &["x"]).is_none());
    }

    #[test]
    fn github_suggestion_is_read_then_committed_on_the_shown_head() {
        let t: Value = serde_json::from_str(r#"{"line":7,"originalLine":3,"startLine":6,"originalStartLine":2,"isOutdated":false,"diffSide":"RIGHT","startDiffSide":"RIGHT"}"#).unwrap();
        let c = json!({ "id": "C1", "body": "Plutôt :\n```suggestion\nx\n```" });
        let hunk = "@@ -4,3 +4,4 @@\n a\n-b\n+c\n+d";
        let s = gh_suggestion(&t, &c, hunk).unwrap();
        assert_eq!((s.start, s.line, s.before, s.appliable), (6, 7, vec!["c".to_string(), "d".to_string()], true));
        assert!(gh_suggestion(&t, &json!({ "body": "Rien" }), hunk).is_none());
        // Début de plage perdu, puis début sur une ligne supprimée : rien à appliquer.
        let mut lost = t.clone();
        lost["startLine"] = Value::Null;
        let s = gh_suggestion(&lost, &c, hunk).unwrap();
        assert_eq!((s.start, s.line, s.appliable), (2, 3, false));
        let mut left = t.clone();
        left["startDiffSide"] = json!("LEFT");
        assert!(gh_suggestion(&left, &c, hunk).is_none());

        // Lignes actuelles : lues pour les seuls commentaires qui ont une suggestion.
        let mut plain = t.clone();
        plain["comments"] = json!({ "nodes": [{ "id": "C0", "body": "Rien" }] });
        assert!(gh_hunks("http://127.0.0.1:9", "ghp", &json!({ "nodes": [plain.clone()] })).is_empty());
        plain["comments"]["nodes"].as_array_mut().unwrap().push(c.clone());
        let (url, requests) = serve(vec![(200, r#"{"data":{"nodes":[{"id":"C1","diffHunk":"@@ -1 +1 @@\n+c"}]}}"#)]);
        assert_eq!(gh_hunks(&url, "ghp", &json!({ "nodes": [plain] })).get("C1").map(String::as_str), Some("@@ -1 +1 @@\n+c"));
        let asked = requests.recv().unwrap();
        assert!(asked.contains(r#""ids":["C1"]"#), "{asked}");

        let sha = "a".repeat(40);
        let pr = |mode: u32| -> &'static str {
            Box::leak(
                format!(r#"{{"data":{{"repository":{{"pullRequest":{{"headRefOid":"{sha}","headRefName":"feat","headRepository":{{"nameWithOwner":"alix/r"}}}},"object":{{"file":{{"mode":{mode}}}}}}}}}}}"#).into_boxed_str(),
            )
        };
        let action = |sha: &str| PullAction::ApplySuggestion {
            suggestion: None,
            thread: "T1".into(),
            path: "src/a b.rs".into(),
            start: 2,
            line: 2,
            lines: vec!["B".into()],
            sha: sha.into(),
            author: None,
        };
        // « a\nb\n » ; puis « a\nB\n ».
        let (url, requests) = serve(vec![(200, pr(33188)), (200, r#"{"encoding":"base64","content":"YQpi\nCg=="}"#), (200, r#"{"data":{}}"#), (200, r#"{"data":{}}"#)]);
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &action(&sha)).unwrap();
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().starts_with(&format!("GET /repos/o/r/contents/src/a%20b.rs?ref={sha} ")));
        let commit = requests.recv().unwrap();
        for part in [r#""repositoryNameWithOwner":"alix/r""#, r#""branchName":"feat""#, r#""contents":"YQpCCg==""#, &format!(r#""expectedHeadOid":"{sha}""#)] {
            assert!(commit.contains(part), "{part} : {commit}");
        }
        assert!(requests.recv().unwrap().contains("resolveReviewThread"));

        let refused = |body: &'static str, sha: &str| {
            let (url, _r) = serve(vec![(200, body)]);
            act(Kind::GitHub, &url, "ghp", "o/r", 12, &action(sha)).unwrap_err()
        };
        assert_eq!(refused(pr(33188), &"b".repeat(40)), "pull_head_changed");
        assert_eq!(refused(pr(33261), &sha), "suggestion_mode");
        // Fichier en Latin-1 (« a\né\n ») : une ligne proposée avec un accent le mélangerait à de l'UTF-8.
        let (url, _r) = serve(vec![(200, pr(33188)), (200, r#"{"encoding":"base64","content":"YQrpCg=="}"#)]);
        let mut accent = action(&sha);
        if let PullAction::ApplySuggestion { lines, .. } = &mut accent {
            *lines = vec!["è".into()];
        }
        assert_eq!(act(Kind::GitHub, &url, "ghp", "o/r", 12, &accent).unwrap_err(), "suggestion_encoding");
        // Branche avancée entre la lecture et le commit.
        let (url, _r) = serve(vec![(200, pr(33188)), (200, r#"{"encoding":"base64","content":"YQpiCg=="}"#), (200, r#"{"errors":[{"type":"STALE_DATA","message":"x"}]}"#)]);
        assert_eq!(act(Kind::GitHub, &url, "ghp", "o/r", 12, &action(&sha)).unwrap_err(), "pull_head_changed");
    }

    #[test]
    fn gitlab_applies_its_own_suggestion() {
        let action = PullAction::ApplySuggestion { suggestion: Some(9), thread: "abc123".into(), path: "a".into(), start: 1, line: 1, lines: vec![], sha: "a".repeat(40), author: None };
        let (url, requests) = serve(vec![(200, "{}"), (200, "{}")]);
        act(Kind::GitLab, &url, "glpat", "g/p", 4, &action).unwrap();
        assert!(requests.recv().unwrap().starts_with("PUT /suggestions/9/apply "));
        assert!(requests.recv().unwrap().starts_with("PUT /projects/g%2Fp/merge_requests/4/discussions/abc123?resolved=true "));
        let (url, _r) = serve(vec![(400, "{}")]);
        assert_eq!(act(Kind::GitLab, &url, "glpat", "g/p", 4, &action).unwrap_err(), "suggestion_outdated");
    }

    #[test]
    fn draft_review_is_published_at_once() {
        let sha = "a".repeat(40);
        let (url, requests) = serve(vec![(200, "{}")]);
        let review = PullAction::Review {
            event: "comment".into(),
            body: String::new(),
            comments: vec![target("a.rs", None, pos(None, Some(3), 2, 3), None, "Un"), target("b.rs", None, pos(Some(5), None, 5, 4), None, "Deux")],
            sha: Some(sha.clone()),
        };
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &review).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /repos/o/r/pulls/12/reviews "), "{r}");
        assert!(r.contains(r#""event":"COMMENT""#) && r.contains(r#""comments":[{"#) && r.contains(r#""body":"Deux""#) && r.contains(r#""side":"LEFT""#), "{r}");

        let refs = format!(r#"{{"diff_refs":{{"base_sha":"b","start_sha":"s","head_sha":"{sha}"}}}}"#);
        let (url, requests) = serve(vec![(200, Box::leak(refs.into_boxed_str())), (201, "{}"), (201, "{}"), (204, ""), (201, "{}")]);
        let approve = PullAction::Review { event: "approve".into(), comments: match &review { PullAction::Review { comments, .. } => comments.clone(), _ => unreachable!() }, body: String::new(), sha: Some(sha.clone()) };
        act(Kind::GitLab, &url, "glpat", "g/p", 4, &approve).unwrap();
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/merge_requests/4/draft_notes "));
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/merge_requests/4/draft_notes "));
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/merge_requests/4/draft_notes/bulk_publish "));
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/merge_requests/4/approve "));
    }

    #[test]
    fn github_team_reviewers_are_edited() {
        let current = r#"{"requested_reviewers":[{"login":"max"}],"requested_teams":[{"slug":"devs"}]}"#;
        let (url, requests) = serve(vec![(200, "{}"), (200, "{}"), (200, current), (201, "{}"), (200, "{}")]);
        let person = |login: &str| Person { id: 0, login: login.into(), name: None, avatar: None };
        let edit = PullAction::Edit { title: "T".into(), body: String::new(), reviewers: vec![person("max"), person("@org/ops")], assignees: vec![], labels: vec![] };
        act(Kind::GitHub, &url, "ghp", "org/r", 12, &edit).unwrap();
        for _ in 0..3 {
            requests.recv().unwrap();
        }
        let add = requests.recv().unwrap();
        assert!(add.starts_with("POST /repos/org/r/pulls/12/requested_reviewers ") && add.contains(r#""team_reviewers":["ops"]"#) && add.contains(r#""reviewers":[]"#), "{add}");
        let remove = requests.recv().unwrap();
        assert!(remove.starts_with("DELETE ") && remove.contains(r#""team_reviewers":["devs"]"#), "{remove}");
    }

    #[test]
    fn merge_refusals_are_explained() {
        let (url, _r) = serve(vec![(405, r#"{"message":"Pull Request is not mergeable"}"#), (406, "{}")]);
        let merge = PullAction::Merge { method: "merge".into(), delete_branch: false, auto: false, sha: None };
        assert_eq!(gitlab_action(&url, "glpat", "g/p", 1, &merge).unwrap_err(), "pull_not_mergeable");
        assert_eq!(gitlab_action(&url, "glpat", "g/p", 1, &merge).unwrap_err(), "pull_not_mergeable");
        assert_eq!(gitlab_action(&url, "glpat", "g/p", 1, &PullAction::Merge { method: "rebase".into(), delete_branch: false, auto: false, sha: None }).unwrap_err(), "merge_method_invalid");
        assert_eq!(gitlab_action(&url, "glpat", "g/p", 1, &PullAction::Resolve { thread: "../x".into(), resolved: true }).unwrap_err(), "thread_invalid");
    }

    #[test]
    fn gitlab_draft_toggles_the_title_prefix() {
        let (url, requests) = serve(vec![(200, r#"{"title":"[Draft] Essai"}"#), (200, "{}"), (200, r#"{"title":"Essai"}"#), (200, "{}")]);
        gitlab_action(&url, "glpat", "g/p", 5, &PullAction::SetDraft { draft: false }).unwrap();
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().contains(r#""title":"Essai""#));
        gitlab_action(&url, "glpat", "g/p", 5, &PullAction::SetDraft { draft: true }).unwrap();
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().contains(r#""title":"Draft: Essai""#));
    }

    fn git(dir: &Path, args: &[&str]) -> String {
        run(Some(dir), args).unwrap()
    }

    #[test]
    fn merge_and_approval_carry_the_head_shown() {
        let sha = "a".repeat(40);
        let merge = |auto| PullAction::Merge { method: "merge".into(), delete_branch: false, auto, sha: Some("a".repeat(40)) };
        let approve = PullAction::Review { event: "approve".into(), body: String::new(), comments: vec![], sha: Some(sha.clone()) };
        let node = r#"{"data":{"repository":{"pullRequest":{"id":"P","headRefName":"b","isCrossRepository":false}}}}"#;
        let (url, requests) = serve(vec![(200, node), (409, "{}")]);
        assert_eq!(act(Kind::GitHub, &url, "ghp", "o/r", 1, &merge(false)).unwrap_err(), "pull_head_changed");
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().contains(&format!(r#""sha":"{sha}""#)));
        let (url, requests) = serve(vec![(200, node), (200, r#"{"data":{}}"#)]);
        act(Kind::GitHub, &url, "ghp", "o/r", 1, &merge(true)).unwrap();
        requests.recv().unwrap();
        assert!(requests.recv().unwrap().contains(&format!(r#""expectedHeadOid":"{sha}""#)));
        let (url, requests) = serve(vec![(200, "{}")]);
        act(Kind::GitHub, &url, "ghp", "o/r", 1, &approve).unwrap();
        assert!(requests.recv().unwrap().contains(&format!(r#""commit_id":"{sha}""#)));
        for action in [merge(false), merge(true), approve] {
            let (url, requests) = serve(vec![(200, "{}")]);
            act(Kind::GitLab, &url, "glpat", "g/p", 1, &action).unwrap();
            assert!(requests.recv().unwrap().contains(&format!(r#""sha":"{sha}""#)));
        }
    }

    #[test]
    fn since_a_review_ignores_what_comes_from_the_target() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        git(p, &["init", "-q", "-b", "main"]);
        for (k, v) in [("user.name", "T"), ("user.email", "t@e.fr"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            git(p, &["config", k, v]);
        }
        let commit = |file: &str, text: &str| {
            std::fs::write(p.join(file), text).unwrap();
            git(p, &["add", "."]);
            git(p, &["commit", "-q", "-m", file]);
            git(p, &["rev-parse", "HEAD"])
        };
        let names = |s: &Since, head: &str| crate::history::compare_files(p, &s.base, head).unwrap().into_iter().map(|f| f.path).collect::<Vec<_>>();
        commit("a.txt", "a\n");
        git(p, &["update-ref", "refs/remotes/origin/main", "main"]);
        git(p, &["switch", "-q", "-c", "feature"]);
        let read = commit("b.txt", "b\n");
        // Commits ajoutés : le diff part de la version relue.
        let pushed = commit("c.txt", "c\n");
        let s = since(p, "origin", "origin/main", &read, &pushed).unwrap();
        assert_eq!((s.base.as_str(), names(&s, &pushed)), (read.as_str(), vec!["c.txt".to_string()]));

        // Rebase sur une cible qui a avancé, puis un changement : ni a.txt ni d.txt n'apparaissent.
        git(p, &["switch", "-q", "main"]);
        commit("d.txt", "d\n");
        commit("a.txt", "a2\n");
        git(p, &["update-ref", "refs/remotes/origin/main", "main"]);
        git(p, &["switch", "-q", "feature"]);
        git(p, &["rebase", "-q", "main"]);
        let rebased = git(p, &["rev-parse", "HEAD"]);
        let s = since(p, "origin", "origin/main", &pushed, &rebased).unwrap();
        assert!(names(&s, &rebased).is_empty() && s.conflicts.is_empty() && !s.mixed);
        let changed = commit("b.txt", "b2\n");
        assert_eq!(names(&since(p, "origin", "origin/main", &pushed, &changed).unwrap(), &changed), ["b.txt"]);

        // Conflit avec la cible : le fichier est dit, le reste est comparé.
        git(p, &["switch", "-q", "main"]);
        commit("b.txt", "autre\n");
        git(p, &["update-ref", "refs/remotes/origin/main", "main"]);
        git(p, &["switch", "-q", "-c", "resolu"]);
        let resolved = commit("b.txt", "autre et b2\n");
        assert_eq!(since(p, "origin", "origin/main", &changed, &resolved).unwrap().conflicts, ["b.txt"]);

        assert_eq!(since(p, "origin", "origin/main", &"1".repeat(40), &changed).unwrap_err(), "pull_reviewed_missing");
        assert_eq!(since(p, "--x", "origin/main", &read, &changed).unwrap_err(), "pull_branch_invalid");
        // Serveur injoignable : c'est ce qui est dit, la version relue y est peut-être encore.
        git(p, &["remote", "add", "origin", "http://127.0.0.1:9/x.git"]);
        assert_eq!(since(p, "origin", "origin/main", &"1".repeat(40), &changed).unwrap_err(), "network_unreachable");
    }

    #[test]
    fn files_and_diff_start_at_the_merge_base() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        git(p, &["init", "-q", "-b", "main"]);
        git(p, &["config", "user.name", "T"]);
        git(p, &["config", "user.email", "t@e.fr"]);
        git(p, &["config", "commit.gpgsign", "false"]);
        std::fs::write(p.join("a.txt"), "a\n").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-q", "-m", "init"]);
        git(p, &["switch", "-q", "-c", "feature"]);
        std::fs::write(p.join("b.txt"), "b\n").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-q", "-m", "b"]);
        let head = git(p, &["rev-parse", "HEAD"]);
        git(p, &["switch", "-q", "main"]);
        // Un commit sur la cible après la divergence n'apparaît pas dans la PR.
        std::fs::write(p.join("a.txt"), "a2\n").unwrap();
        git(p, &["commit", "-q", "-am", "a2"]);
        git(p, &["update-ref", "refs/remotes/origin/main", "main"]);
        // Un tag du même nom, posé sur la tête : il viderait la liste s'il était pris pour la cible.
        git(p, &["tag", "origin/main", &head]);
        let f = files(p, "origin/main", &head).unwrap();
        assert_eq!(f.iter().map(|x| (x.status.as_str(), x.path.as_str())).collect::<Vec<_>>(), [("A", "b.txt")]);
        let d = file_diff(p, "origin/main", &head, "b.txt", None, false, false).unwrap();
        assert_eq!(d.hunks[0].lines[0].text, "b");
        // L'avant des fichiers (aperçu des images) : l'ancêtre commun, pas la cible.
        assert_eq!(base(p, "origin/main", &head).unwrap(), git(p, &["rev-parse", &format!("{head}^")]));
        // Empreintes : les mêmes fichiers, une autre valeur dès que le contenu change.
        let before = prints(p, "origin/main", &head).unwrap();
        assert_eq!(before.keys().collect::<Vec<_>>(), ["b.txt"]);
        git(p, &["switch", "-q", "feature"]);
        std::fs::write(p.join("c.txt"), "c\n").unwrap();
        git(p, &["mv", "a.txt", "d.txt"]);
        git(p, &["add", "."]);
        git(p, &["commit", "-q", "-m", "c"]);
        let after = prints(p, "origin/main", &git(p, &["rev-parse", "feature"])).unwrap();
        assert_eq!(after["b.txt"], before["b.txt"]);
        assert!(after.contains_key("c.txt") && after.contains_key("d.txt") && !after.contains_key("a.txt"));
        std::fs::write(p.join("b.txt"), "b2\n").unwrap();
        git(p, &["commit", "-q", "-am", "b2"]);
        assert_ne!(prints(p, "origin/main", &git(p, &["rev-parse", "feature"])).unwrap()["b.txt"], before["b.txt"]);
        assert_eq!(files(p, "--output=x", &head).unwrap_err(), "pull_branch_invalid");
        ensure_head(p, "origin", Kind::GitHub, 1, &head, "origin/main").unwrap();
    }

    #[test]
    fn fetching_a_missing_head_also_updates_the_target() {
        let dir = tempfile::tempdir().unwrap();
        let (server, p) = (dir.path().join("serveur"), dir.path().join("clone"));
        std::fs::create_dir(&server).unwrap();
        git(&server, &["init", "-q", "-b", "main"]);
        for (k, v) in [("user.name", "T"), ("user.email", "t@e.fr"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            git(&server, &["config", k, v]);
        }
        let commit = |file: &str| {
            std::fs::write(server.join(file), file).unwrap();
            git(&server, &["add", "."]);
            git(&server, &["commit", "-q", "-m", file]);
            git(&server, &["rev-parse", "HEAD"])
        };
        commit("a.txt");
        git(dir.path(), &["clone", "-q", "serveur", "clone"]);
        // PR relue, puis la cible avance et la branche est réécrite dessus : rien n'a été fetché.
        git(&server, &["switch", "-q", "-c", "pr"]);
        let read = commit("b.txt");
        git(&server, &["update-ref", "refs/pull/1/head", &read]);
        ensure_head(&p, "origin", Kind::GitHub, 1, &read, "origin/main").unwrap();
        git(&server, &["switch", "-q", "main"]);
        commit("cible.txt");
        git(&server, &["switch", "-q", "pr"]);
        git(&server, &["rebase", "-q", "main"]);
        let head = commit("c.txt");
        git(&server, &["update-ref", "refs/pull/1/head", &head]);
        ensure_head(&p, "origin", Kind::GitHub, 1, &head, "origin/main").unwrap();
        assert_eq!(files(&p, "origin/main", &head).unwrap().iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["b.txt", "c.txt"]);
        let s = since(&p, "origin", "origin/main", &read, &head).unwrap();
        assert_eq!(crate::history::compare_files(&p, &s.base, &head).unwrap().iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["c.txt"]);
        // Cible supprimée du serveur : la tête est récupérée quand même.
        let last = commit("d.txt");
        git(&server, &["update-ref", "refs/pull/1/head", &last]);
        git(&server, &["branch", "-q", "-D", "main"]);
        ensure_head(&p, "origin", Kind::GitHub, 1, &last, "origin/main").unwrap();
    }
}

#[cfg(test)]
mod old_gitlab_tests {
    use super::*;
    use crate::providers::tests::serve;

    #[test]
    fn gitlab_before_15_6_uses_merge_status() {
        let (url, _r) = serve(vec![
            (200, r#"{"iid":5,"title":"T","web_url":"w","state":"opened","source_branch":"x","target_branch":"main","sha":"abc1234","merge_status":"can_be_merged","user":{"can_merge":true}}"#),
            (200, "{}"),
            (404, "{}"),
            (200, r#"{"approved_by":[]}"#),
            (200, "[]"),
        ]);
        let d = detail(Kind::GitLab, &url, "glpat", "g/p", 5).unwrap();
        assert!(d.merge.can_merge, "{:?}", d.merge.blockers);
    }
}

#[cfg(test)]
mod edit_tests {
    use super::*;
    use crate::providers::tests::serve;

    fn p(id: u64, login: &str) -> Person {
        Person { id, login: login.into(), name: None, avatar: None }
    }

    #[test]
    fn github_edit_replaces_text_people_and_labels() {
        let (url, requests) = serve(vec![(200, "{}"), (200, "{}"), (200, r#"{"requested_reviewers":[{"login":"max"},{"login":"zoe"}]}"#), (201, "{}"), (200, "{}")]);
        let edit = PullAction::Edit { title: " Nouveau ".into(), body: "Corps".into(), reviewers: vec![p(2, "zoe"), p(3, "alix")], assignees: vec![p(1, "camille")], labels: vec!["bug".into()] };
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &edit).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PATCH /repos/o/r/pulls/12 ") && r.contains(r#""title":"Nouveau""#), "{r}");
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PATCH /repos/o/r/issues/12 ") && r.contains(r#""assignees":["camille"]"#) && r.contains(r#""labels":["bug"]"#), "{r}");
        requests.recv().unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("POST /repos/o/r/pulls/12/requested_reviewers ") && r.contains(r#""reviewers":["alix"]"#), "{r}");
        let r = requests.recv().unwrap();
        assert!(r.starts_with("DELETE /repos/o/r/pulls/12/requested_reviewers ") && r.contains(r#""reviewers":["max"]"#), "{r}");
    }

    #[test]
    fn gitlab_edit_is_one_request_and_empty_lists_clear() {
        let (url, requests) = serve(vec![(200, "{}")]);
        let edit = PullAction::Edit { title: "T".into(), body: "D".into(), reviewers: vec![p(8, "max")], assignees: vec![], labels: vec!["a".into(), "b".into()] };
        act(Kind::GitLab, &url, "glpat", "g/p", 5, &edit).unwrap();
        let r = requests.recv().unwrap();
        assert!(r.starts_with("PUT /projects/g%2Fp/merge_requests/5 "), "{r}");
        assert!(r.contains(r#""reviewer_ids":[8]"#) && r.contains(r#""assignee_ids":[0]"#) && r.contains(r#""labels":"a,b""#) && r.contains(r#""description":"D""#), "{r}");
        assert_eq!(act(Kind::GitLab, "http://127.0.0.1:9", "glpat", "g/p", 5, &PullAction::Edit { title: " ".into(), body: String::new(), reviewers: vec![], assignees: vec![], labels: vec![] }).unwrap_err(), "pull_title_missing");
    }
}
#[cfg(test)]
mod retry_tests {
    use super::*;
    use crate::providers::tests::serve;

    #[test]
    fn retry_failed_jobs_on_each_provider() {
        let (url, requests) = serve(vec![(201, "{}"), (201, "{}"), (201, "{}")]);
        act(Kind::GitHub, &url, "ghp", "o/r", 12, &PullAction::RetryFailed { runs: vec![11, 12] }).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /repos/o/r/actions/runs/11/rerun-failed-jobs "));
        assert!(requests.recv().unwrap().starts_with("POST /repos/o/r/actions/runs/12/rerun-failed-jobs "));
        act(Kind::GitLab, &url, "glpat", "g/p", 5, &PullAction::RetryFailed { runs: vec![77] }).unwrap();
        assert!(requests.recv().unwrap().starts_with("POST /projects/g%2Fp/pipelines/77/retry "));
    }
}
