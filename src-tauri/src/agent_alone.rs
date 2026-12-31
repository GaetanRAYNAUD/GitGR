//! Appels d'agents GitGR fermé : le relais (`GitGR mcp`, cf. mcp.rs) les fait lui-même.
//!
//! Mêmes règles et mêmes outils que l'app ouverte (agent_rules.rs, agent_write.rs,
//! agent_forge.rs) ; ici, seulement ce que l'interface fait autour : lire les réglages et les
//! préférences du dépôt (state.json, relu à chaque appel), enchaîner les étapes, noter l'appel.
//! Personne n'est là pour répondre : ce qui demande l'utilisateur (dépôt pas autorisé pour de
//! bon, action à confirmer, profil qui ne va pas avec le remote, phrase de passe inconnue) ou
//! l'interface (`undo`, `show_in_gitgr`) est refusé, avec un message qui dit d'ouvrir GitGR.
//!
//! Une écriture tient le verrou du dépôt (locks.rs). Une fois pris, l'app est cherchée à
//! nouveau : ouverte entre-temps, c'est elle qui fait l'appel. Elle, de son côté, attend le
//! verrou avant sa première écriture dans un dépôt : un relais ne peut plus en commencer une.

use crate::agent_forge::Refusal;
use crate::agent_rules::{self, Ended, Gate, Outcome, Rules};
use crate::agent_write::{self, Prefs};
use crate::channel::{Grant, Request};
use crate::mcp::Call;
use crate::repo_profile::Place;
use crate::store::{AppState, Profile};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

type Res<T> = Result<T, Refusal>;

/// Durée maximale d'un appel, la même que GitGR ouvert.
const CALL_LIMIT: Duration = Duration::from_secs(14 * 60);
/// Attente d'un autre relais qui écrit dans le même dépôt.
const LOCK_LIMIT: Duration = Duration::from_secs(2 * 60);

/// Questions de ssh laissées sans réponse, faute de connaître la phrase de passe.
static UNKNOWN_PASSPHRASES: AtomicU64 = AtomicU64::new(0);

/// Étape qu'une annulation de l'agent peut arrêter.
#[derive(Clone)]
enum Step {
    /// Commande réseau dans ce dépôt.
    Network(PathBuf),
    /// Attente de CI (son numéro).
    Wait(u64),
}

pub struct Alone {
    dir: PathBuf,
    /// Règle le processus sur l'état lu (cf. [`apply`]).
    apply: fn(&AppState),
    /// Étapes en cours, par clé d'appel.
    steps: Mutex<HashMap<String, Step>>,
    next: AtomicU64,
    /// Dépôts des appels où aucun profil, ou aucun réglage, n'est choisi, par racine (cf. [`Alone::settle`]).
    places: Mutex<HashMap<String, Place>>,
}

/// Un appel et de quoi le suivre.
struct Ctx<'a> {
    call: &'a Call,
    state: AppState,
    /// GitGR répond (ouvert entre-temps).
    app_up: &'a dyn Fn() -> bool,
    progress: &'a mut dyn FnMut(&str),
    cancelled: &'a AtomicBool,
}

impl Ctx<'_> {
    fn check_cancelled(&self) -> Res<()> {
        if self.cancelled.load(Ordering::SeqCst) { Err("cancelled".into()) } else { Ok(()) }
    }
}

/// Issue d'un appel ; `Handed` : GitGR s'est ouvert, à lui de le faire.
enum End {
    Done(Value),
    Handed,
}

/// Réponse aux copies de GitGR lancées par ssh et git : comme l'app, sans rien demander.
fn answer(grant: &Grant, request: Request) -> Option<String> {
    let known = crate::secrets::passphrase;
    match request {
        Request::Askpass { prompt } => crate::askpass::answer_with(&prompt, &grant.keys, known, |key| {
            let pass = known(key);
            if pass.is_none() {
                UNKNOWN_PASSPHRASES.fetch_add(1, Ordering::SeqCst);
            }
            pass
        }),
        credential => crate::channel::answer_from_app(grant, credential),
    }
}

/// Profil actif d'un dépôt.
fn active_profile<'a>(state: &'a AppState, root: &str) -> Option<&'a Profile> {
    let id = state.binding(root)?.active.as_ref()?;
    state.profiles.iter().find(|p| &p.id == id)
}

fn signing(p: &Profile) -> &str {
    if p.signing.is_empty() { "git config" } else { &p.signing }
}

/// Préférences du dépôt, celles que donnerait l'interface (`prepare`, src/store/agents.ts).
fn prefs(state: &AppState, root: &str) -> Prefs {
    let ui = state.repo_ui.get(root);
    Prefs {
        auto_stash: ui.and_then(|u| u.auto_stash).unwrap_or(state.settings.auto_stash),
        no_verify: ui.is_some_and(|u| u.skip_hooks),
        pull_strategy: Some(state.settings.pull_strategy.clone()),
        push_after_commit: ui.is_some_and(|u| u.push_after_commit),
        profile: active_profile(state, root).map(|p| json!({ "name": p.name, "signing": signing(p) })),
    }
}

/// Garde-fou du profil (cf. `confirmIdentity`, src/store/profiles.ts) : sans personne pour
/// choisir, un profil qui ne va pas avec le remote est un refus.
fn check_identity(state: &AppState, root: &Path) -> Res<()> {
    let key = root.to_string_lossy();
    let Some(active) = active_profile(state, &key) else { return Ok(()) };
    let Some(binding) = state.binding(&key) else { return Ok(()) };
    match crate::remotes::other_profile(&state.remote_table().profiles, binding, root) {
        Some((id, _)) => {
            let other = state.profiles.iter().find(|p| p.id == id).map_or("", |p| p.name.as_str());
            Err(crate::agent_forge::refuse("identity_needs_app", json!({ "profile": active.name, "expected": other })))
        }
        None => Ok(()),
    }
}

fn profile_tool(state: &AppState, root: &Path) -> Res<Value> {
    let profile = active_profile(state, &root.to_string_lossy()).map(|p| {
        json!({
            "name": p.name,
            "userName": p.user_name,
            "userEmail": p.user_email,
            "signing": signing(p),
            "sshKey": p.ssh_key.as_deref().is_some_and(|k| !k.is_empty()),
            "accounts": p.accounts.iter().map(|a| &a.kind).collect::<Vec<_>>(),
        })
    });
    Ok(json!({ "profile": profile, "identity": crate::worktree::commit_identity(root).ok().flatten() }))
}

/// Porte de l'appel, sans personne pour autoriser : racine du dépôt, lecture, à confirmer. `at` :
/// dépôt de l'appel, s'il est connu.
fn admit(rules: &Rules, call: &Call, at: &mut Option<String>) -> Res<(String, bool, bool)> {
    match agent_rules::check(rules, &call.tool, &call.args) {
        Gate::Refused { root, error } => {
            *at = root;
            // Même réponse que le dossier existe ou non : l'agent n'a pas à le savoir.
            let unknown = at.is_none() && error == "not_a_repo";
            Err(if unknown { "repo_needs_app" } else { error.as_str() }.into())
        }
        Gate::Ask { root, .. } => {
            *at = Some(root);
            Err("repo_needs_app".into())
        }
        Gate::Ready { root, read, confirm, .. } => {
            *at = Some(root.clone());
            Ok((root, read, confirm))
        }
    }
}

/// Profils, comptes et secrets de cet état, pour tout le processus ; répond aussi à ssh et git.
fn apply(state: &AppState) {
    static CHANNEL: std::sync::Once = std::sync::Once::new();
    CHANNEL.call_once(|| {
        if let Err(e) = crate::channel::start(answer) {
            eprintln!("canal des secrets indisponible : {e}");
        }
    });
    crate::secrets::set_storage(state.settings.secret_storage.as_deref().and_then(crate::secrets::Storage::parse));
    crate::commands::sync_identities(state);
}

impl Alone {
    /// Prépare le relais à agir sans l'app, sur le dossier de configuration `dir`.
    pub fn new(dir: PathBuf) -> Self {
        crate::remotes::set_config_dir(dir.join("ssh"));
        crate::secrets::set_index_file(dir.join("keyring-index.txt"));
        crate::pulls::set_cache_dir(dir.join("pull-options"));
        crate::mcp::set_log_file(dir.join("agents.log"));
        Alone { dir, apply, steps: Mutex::default(), next: AtomicU64::new(1), places: Mutex::default() }
    }

    /// Relit l'état et règle le processus dessus, avec un profil et des réglages pour `root` si aucun n'y
    /// est choisi (cf. repo_profile.rs ; pas enregistré : l'app le retrouvera). Les dépôts des autres
    /// appels gardent le leur : le réglage vaut pour tout le processus, et ils peuvent être en cours.
    fn settle(&self, root: &Path) -> Option<AppState> {
        let wants = crate::store::read(&self.dir)?.wants_place(root);
        let place = if wants { Place::read(root) } else { None };
        let mut places = self.places.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(place) = place {
            places.insert(place.path.clone(), place);
        }
        let mut state = crate::store::read(&self.dir)?;
        for place in places.values() {
            state.adopt(place);
            state.adopt_options(place);
        }
        (self.apply)(&state);
        Some(state)
    }

    fn steps(&self) -> MutexGuard<'_, HashMap<String, Step>> {
        self.steps.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Fait `f`, que l'annulation de l'appel arrête par `step`. Inscrite avant de relire
    /// l'annulation : celle qui arrive entre les deux trouve l'étape.
    fn stoppable<T>(&self, c: &mut Ctx, step: Step, f: impl FnOnce(&mut Ctx) -> Res<T>) -> Res<T> {
        let key = c.call.key.clone().unwrap_or_default();
        self.steps().insert(key.clone(), step);
        let out = c.check_cancelled().and_then(|()| f(c));
        self.steps().remove(&key);
        out
    }

    /// Fait l'appel et rend sa réponse (`CallToolResult`) ; `None` : GitGR s'est ouvert
    /// entre-temps, rien n'est fait, à lui de répondre.
    pub fn call(&self, call: &Call, app_up: &dyn Fn() -> bool, progress: &mut dyn FnMut(&str), cancelled: &AtomicBool) -> Option<Value> {
        let Some(state) = crate::store::read(&self.dir) else {
            return Some(agent_rules::tool_fail("app_not_running", None));
        };
        let rules = Rules::from_settings(&state.settings.extra);
        if !rules.enabled() {
            return Some(agent_rules::tool_fail("disabled", None));
        }

        let mut c = Ctx { call, state, app_up, progress, cancelled };
        let mut root = None;
        let outcome = match self.handle(&mut c, &rules, &mut root) {
            Ok(End::Handed) => return None,
            Ok(End::Done(data)) => Outcome::Done { data },
            Err(refusal) => Outcome::Failed(refusal),
        };
        let ended = Ended { client: call.client.clone(), tool: call.tool.clone(), args: call.args.clone() };
        if let Some(root) = root.as_deref() {
            crate::agent_review::note(&self.dir, Path::new(root), &ended, &outcome);
        }
        Some(agent_rules::finish(&ended, root.as_deref(), &outcome).0)
    }

    /// Annulation par l'agent : arrête l'étape en cours de l'appel.
    pub fn cancel(&self, key: &str) {
        let step = self.steps().get(key).cloned();
        match step {
            Some(Step::Network(root)) => {
                crate::git::cancel_network(&root);
            }
            Some(Step::Wait(id)) => crate::agent_forge::stop_wait(id),
            None => {}
        }
    }

    /// `at` : dépôt de l'appel, dès qu'il est connu (journal).
    fn handle(&self, c: &mut Ctx, rules: &Rules, at: &mut Option<String>) -> Res<End> {
        let (tool, args) = (c.call.tool.as_str(), &c.call.args);
        if tool == "activity" {
            return agent_rules::activity(rules).map(End::Done);
        }
        let (root, read, confirm) = admit(rules, c.call, at)?;
        let root = Path::new(&root);
        c.state = self.settle(root).ok_or("app_not_running")?;
        match tool {
            // L'annulation est celle de l'app, et il n'y a rien où montrer.
            "undo" | "show_in_gitgr" => Err("app_not_running".into()),
            _ if read => self.read(c, root).map(End::Done),
            _ if tool.starts_with("ci_") => {
                let plan = crate::agent_forge::ci_plan(root, tool, args)?;
                if confirm {
                    return Err("confirm_needs_app".into());
                }
                c.check_cancelled()?;
                crate::agent_forge::run_ci(plan).map(End::Done)
            }
            _ => self.write(c, root, at),
        }
    }

    fn read(&self, c: &mut Ctx, root: &Path) -> Res<Value> {
        let args = &c.call.args;
        match c.call.tool.as_str() {
            "profile" => profile_tool(&c.state, root),
            tool @ ("pulls" | "ci_runs" | "ci_jobs" | "ci_log") => crate::agent_forge::read(root, tool, args),
            "ci_wait" => {
                let id = self.next.fetch_add(1, Ordering::SeqCst);
                self.stoppable(c, Step::Wait(id), |c| {
                    let call = c.call;
                    let still = || {
                        let state = crate::store::read(&self.dir)?;
                        let rules = Rules::from_settings(&state.settings.extra);
                        Some(matches!(agent_rules::check(&rules, &call.tool, &call.args), Gate::Ready { .. }))
                    };
                    // Accès coupé pendant l'attente (GitGR ouvert puis refermé) : plus rien n'est rendu.
                    let mut cut = false;
                    let out = crate::agent_forge::wait(id, root, args, CALL_LIMIT, |message| {
                        if still() == Some(false) {
                            cut = true;
                            crate::agent_forge::stop_wait(id);
                        } else {
                            (c.progress)(message);
                        }
                    })?;
                    out.filter(|_| !cut).ok_or_else(|| if cut { "repo_needs_app" } else { "cancelled" }.into())
                })
            }
            tool => crate::mcp::read_tool(root, tool, args).map_err(Refusal::from),
        }
    }

    /// Écriture, seul à écrire dans le dépôt : vérifiée, puis faite.
    fn write(&self, c: &mut Ctx, root: &Path, at: &mut Option<String>) -> Res<End> {
        let path = crate::locks::repo(&self.dir, root);
        let mut told = false;
        let held = crate::locks::take(&path, LOCK_LIMIT, || {
            if !std::mem::replace(&mut told, true) {
                (c.progress)("Waiting for another operation in this repository to finish.");
            }
            c.cancelled.load(Ordering::SeqCst)
        });
        let _held = match held {
            Ok(Some(held)) => held,
            Ok(None) => return c.check_cancelled().and(Err("repo_busy".into())),
            Err(e) => return Err(e.to_string().into()),
        };
        // Avant de passer la main : l'app a pu ne pas être là pour recevoir l'annulation.
        c.check_cancelled()?;
        if (c.app_up)() {
            return Ok(End::Handed);
        }
        // Tout est relu : pendant l'attente, l'accès a pu être coupé, ou le commit à refaire
        // (`amend`) être poussé, ce qui demande une confirmation.
        c.state = self.settle(root).ok_or("app_not_running")?;
        let (_, _, confirm) = admit(&Rules::from_settings(&c.state.settings.extra), c.call, at)?;
        let asked = UNKNOWN_PASSPHRASES.load(Ordering::SeqCst);
        // Refusé par ssh ou git faute de phrase de passe : l'app saura la demander.
        let explain = |e: Refusal| match e.error.as_str() {
            "auth_failed" | "sign_failed" if UNKNOWN_PASSPHRASES.load(Ordering::SeqCst) > asked => "passphrase_needs_app".into(),
            _ => e,
        };
        self.stoppable(c, Step::Network(root.to_path_buf()), |c| {
            if c.call.tool == "create_pull" { self.create_pull(c, root, &explain) } else { self.write_git(c, root, confirm, &explain) }
        })
        .map(End::Done)
    }

    fn write_git(&self, c: &mut Ctx, root: &Path, confirm: bool, explain: &dyn Fn(Refusal) -> Refusal) -> Res<Value> {
        let tool = c.call.tool.as_str();
        let plan = agent_write::plan(root, tool, &c.call.args, &prefs(&c.state, &root.to_string_lossy()))?;
        if confirm {
            return Err("confirm_needs_app".into());
        }
        if plan.identity {
            check_identity(&c.state, root)?;
        }
        (c.progress)(&format!("Running {tool}."));
        c.check_cancelled()?;
        let before = crate::agent_undo::snapshot(root).ok();
        let done = agent_write::run(root, &plan.action);
        // Même en échec : l'action a pu déplacer une branche avant de s'arrêter. Pas noté (disque
        // plein…) : elle ne s'annulera pas, mais elle est faite.
        if let Some(before) = before {
            let _ = crate::agent_undo::record(&self.dir, root, &c.call.client, &plan.action, before);
        }
        let mut data = done.map_err(explain)?.data;
        if let Some(then) = &plan.then {
            // La première écriture est faite : un push refusé ne la défait pas, l'agent sait pourquoi.
            let pushed = c.check_cancelled().and_then(|()| agent_write::run(root, then).map_err(explain));
            data["pushed"] = json!(pushed.is_ok());
            if let Err(e) = pushed {
                data["pushError"] = json!(e.error);
            }
        }
        Ok(data)
    }

    fn create_pull(&self, c: &mut Ctx, root: &Path, explain: &dyn Fn(Refusal) -> Refusal) -> Res<Value> {
        let plan = crate::agent_forge::pull_plan(root, &c.call.args)?;
        if let Some(push) = &plan.push {
            check_identity(&c.state, root)?;
            (c.progress)("Pushing the branch.");
            c.check_cancelled()?;
            let push = agent_write::Write::Push { branch: push.branch.clone(), current: false, remote: push.remote.clone(), force: false, forced: None };
            agent_write::run(root, &push).map_err(explain)?;
        }
        c.check_cancelled()?;
        (c.progress)("Creating the pull request.");
        crate::agent_forge::create_pull(&plan)
    }
}

/// Variables que l'environnement de l'agent peut avoir et que l'app n'a pas : elles viseraient un
/// autre dépôt, remplaceraient l'identité du profil, ou répondraient à la place de GitGR.
fn leaks(name: &str) -> bool {
    const EXACT: &[&str] = &[
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_PREFIX",
        "GIT_EDITOR",
        "GIT_SEQUENCE_EDITOR",
        "GIT_ASKPASS",
        "GIT_CONFIG_PARAMETERS",
        "GIT_CONFIG_COUNT",
        crate::askpass::KEY_VAR,
        crate::channel::VAR,
    ];
    let name = name.to_ascii_uppercase();
    EXACT.contains(&name.as_str()) || ["GIT_AUTHOR_", "GIT_COMMITTER_", "GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"].iter().any(|p| name.starts_with(p))
}

/// Détache le relais du terminal de l'agent : ssh et le shell de connexion (PATH) y liraient une
/// réponse que personne ne donne, ou lui prendraient le premier plan. L'app n'en a pas non plus.
pub fn leave_terminal() {
    #[cfg(unix)]
    // SAFETY : sans argument ; échoue sans effet si le processus dirige déjà un groupe.
    unsafe {
        libc::setsid();
    }
}

/// Retire ces variables ; à appeler avant de lancer le moindre fil.
pub fn clean_env() {
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(leaks) {
            // SAFETY : seul fil du processus à ce moment.
            unsafe { std::env::remove_var(name) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::run as git;
    use crate::git::tests::{commit_file, temp_repo};

    struct Bench {
        config: tempfile::TempDir,
        repo: tempfile::TempDir,
        root: String,
    }

    /// Dépôt avec un commit et une branche non fusionnée, et GitGR réglé par `state` (`ROOT` :
    /// racine du dépôt).
    fn bench(state: Value) -> Bench {
        let repo = temp_repo();
        commit_file(repo.path(), "a.txt", "1\n");
        let root = crate::git::toplevel(repo.path()).unwrap().to_string_lossy().to_string();
        let config = tempfile::tempdir().unwrap();
        let text = state.to_string().replace("ROOT", &root);
        std::fs::write(config.path().join("state.json"), text).unwrap();
        Bench { config, repo, root }
    }

    fn allowed() -> Value {
        json!({ "settings": { "agentsEnabled": true, "agentRepos": ["ROOT"] } })
    }

    impl Bench {
        fn alone(&self) -> Alone {
            // Sans `new` ni `apply` : ils règlent tout le processus, où d'autres tests tournent.
            let apply = |state: &AppState| crate::git::tests::add_identities(state.identities());
            Alone { dir: self.config.path().into(), apply, steps: Mutex::default(), next: AtomicU64::new(1), places: Mutex::default() }
        }

        fn ask(&self, tool: &str, mut args: Value, app_up: bool) -> Option<Value> {
            args["repo"] = json!(self.root);
            let call = Call { client: "Claude Code".into(), tool: tool.into(), args, key: Some("k".into()) };
            self.alone().call(&call, &|| app_up, &mut |_| {}, &AtomicBool::new(false)).map(|r| r["structuredContent"].clone())
        }

        fn call(&self, tool: &str, args: Value) -> Value {
            self.ask(tool, args, false).unwrap()
        }
    }

    #[test]
    fn an_allowed_repo_is_read_and_written_with_its_profile() {
        let mut state = allowed();
        state["profiles"] = json!([{ "id": "b", "name": "Boulot", "userName": "Camille", "userEmail": "camille@boulot.fr", "signing": "off" }]);
        state["repoProfiles"] = json!({ "ROOT": { "active": "b", "allowed": ["b"] } });
        let b = bench(state);
        let p = b.repo.path();
        assert_eq!(b.call("status", json!({}))["branch"], "main");
        assert_eq!(b.call("profile", json!({}))["profile"]["name"], "Boulot");
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        assert_eq!(b.call("stage", json!({ "paths": ["n.txt"] }))["staged"], json!(["n.txt"]));
        let done = b.call("commit", json!({ "message": "ajout" }));
        assert_eq!(done["profile"], json!({ "name": "Boulot", "signing": "off" }));
        assert_eq!(git(Some(p), &["log", "-1", "--format=%s|%ae"]).unwrap(), "ajout|camille@boulot.fr");
        assert_eq!(crate::agent_review::batches(b.config.path(), p).unwrap()[0].tip, done["sha"], "à relire");
        // De quoi l'annuler une fois GitGR ouvert ; indexer un fichier ne s'annule pas.
        let undo = json!(crate::agent_undo::read(b.config.path(), Path::new(&b.root)).unwrap());
        assert_eq!(undo.as_array().unwrap().len(), 1);
        assert_eq!((&undo[0]["label"], &undo[0]["agent"], &undo[0]["after"]["headBranch"]), (&json!("commit"), &json!("Claude Code"), &json!("main")));
    }

    #[test]
    fn what_needs_the_user_or_the_app_is_refused() {
        let b = bench(allowed());
        let p = b.repo.path();
        git(Some(p), &["branch", "sujet"]).unwrap();
        assert_eq!(b.call("delete_branch", json!({ "branch": "sujet" }))["error"], "confirm_needs_app");
        assert_eq!(b.call("reset", json!({ "target": "main", "mode": "hard" }))["error"], "confirm_needs_app");
        assert!(git(Some(p), &["rev-parse", "--verify", "sujet"]).is_ok());
        // Argument faux : dit tout de suite, sans faire ouvrir GitGR pour rien.
        assert_eq!(b.call("reset", json!({ "target": "absente", "mode": "hard" }))["error"], "unknown_ref");
        for tool in ["undo", "show_in_gitgr"] {
            assert_eq!(b.call(tool, json!({ "commit": "main" }))["error"], "app_not_running", "{tool}");
        }
        let b = bench(json!({ "settings": { "agentsEnabled": true } }));
        assert_eq!(b.call("status", json!({}))["error"], "repo_needs_app");
        let b = bench(json!({ "settings": { "agentRepos": ["ROOT"] } }));
        assert_eq!(b.call("status", json!({}))["error"], "disabled");
        let b = bench(json!({ "settings": { "agentsEnabled": true, "agentRepos": ["ROOT"], "agentsLevel": "read" } }));
        assert_eq!(b.call("stage", json!({ "paths": ["a.txt"] }))["error"], "not_allowed");
        std::fs::write(b.config.path().join("state.json"), "{").unwrap();
        assert_eq!(b.call("status", json!({}))["error"], "app_not_running");
    }

    #[test]
    fn a_profile_that_does_not_match_the_remote_is_refused() {
        let mut state = allowed();
        state["profiles"] = json!([
            { "id": "p", "name": "Perso", "userName": "C", "userEmail": "c@perso.fr", "rules": ["github.com"] },
            { "id": "b", "name": "Boulot", "userName": "C", "userEmail": "c@boulot.fr", "rules": ["github.com/org"] }
        ]);
        state["repoProfiles"] = json!({ "ROOT": { "active": "p", "allowed": ["p"] } });
        let b = bench(state);
        let p = b.repo.path();
        git(Some(p), &["remote", "add", "origin", "https://github.com/org/x.git"]).unwrap();
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        b.call("stage", json!({ "paths": ["n.txt"] }));
        let refused = b.call("commit", json!({ "message": "ajout" }));
        assert_eq!((&refused["error"], &refused["expected"]), (&json!("identity_needs_app"), &json!("Boulot")));
        assert_eq!(git(Some(p), &["rev-list", "--count", "HEAD"]).unwrap(), "1");
    }

    #[test]
    fn a_write_waits_for_the_lock_then_leaves_it_to_the_app_if_it_opened() {
        let b = bench(allowed());
        let p = b.repo.path();
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        // GitGR ouvert entre-temps : rien n'est fait ici.
        assert_eq!(b.ask("stage", json!({ "paths": ["n.txt"] }), true), None);
        assert_eq!(git(Some(p), &["diff", "--cached", "--name-only"]).unwrap(), "");
        // Une lecture ne gêne personne : faite quand même.
        assert_eq!(b.ask("status", json!({}), true).unwrap()["branch"], "main");

        let held = crate::locks::take(&crate::locks::repo(b.config.path(), Path::new(&b.root)), Duration::ZERO, || false).unwrap().unwrap();
        std::thread::scope(|s| {
            let staged = s.spawn(|| b.call("stage", json!({ "paths": ["n.txt"] })));
            std::thread::sleep(Duration::from_millis(400));
            assert!(!staged.is_finished());
            drop(held);
            assert_eq!(staged.join().unwrap()["staged"], json!(["n.txt"]));
        });
    }

    #[test]
    fn what_changed_while_waiting_for_the_lock_is_seen() {
        let b = bench(allowed());
        let p = b.repo.path();
        let remote = tempfile::tempdir().unwrap();
        git(Some(remote.path()), &["init", "-q", "--bare"]).unwrap();
        git(Some(p), &["remote", "add", "origin", &remote.path().to_string_lossy()]).unwrap();
        let hold = || crate::locks::take(&crate::locks::repo(b.config.path(), Path::new(&b.root)), Duration::ZERO, || false).unwrap().unwrap();
        // Le commit à refaire est poussé pendant l'attente : à confirmer, donc refusé.
        let held = hold();
        let head = git(Some(p), &["rev-parse", "HEAD"]).unwrap();
        std::thread::scope(|s| {
            let amend = s.spawn(|| b.call("commit", json!({ "message": "refait", "amend": true })));
            std::thread::sleep(Duration::from_millis(600));
            git(Some(p), &["push", "-q", "-u", "origin", "main"]).unwrap();
            drop(held);
            assert_eq!(amend.join().unwrap()["error"], "confirm_needs_app");
        });
        assert_eq!(git(Some(p), &["rev-parse", "HEAD"]).unwrap(), head);
        // Accès coupé pendant l'attente.
        std::fs::write(p.join("n.txt"), "n\n").unwrap();
        let held = hold();
        std::thread::scope(|s| {
            let stage = s.spawn(|| b.call("stage", json!({ "paths": ["n.txt"] })));
            std::thread::sleep(Duration::from_millis(600));
            std::fs::write(b.config.path().join("state.json"), json!({ "settings": { "agentsEnabled": true } }).to_string()).unwrap();
            drop(held);
            assert_eq!(stage.join().unwrap()["error"], "repo_needs_app");
        });
    }

    #[test]
    fn a_cancelled_call_does_nothing() {
        let b = bench(allowed());
        std::fs::write(b.repo.path().join("n.txt"), "n\n").unwrap();
        let call = Call { client: "x".into(), tool: "stage".into(), args: json!({ "repo": b.root, "paths": ["n.txt"] }), key: Some("k".into()) };
        let alone = b.alone();
        // Même si GitGR s'est ouvert : il n'a peut-être pas reçu l'annulation.
        let out = alone.call(&call, &|| true, &mut |_| {}, &AtomicBool::new(true)).unwrap();
        assert_eq!(out["structuredContent"]["error"], "cancelled");
        assert!(alone.steps().is_empty());
        assert_eq!(git(Some(b.repo.path()), &["diff", "--cached", "--name-only"]).unwrap(), "");
    }

    #[test]
    fn the_environment_of_the_agent_does_not_reach_git() {
        for name in ["GIT_DIR", "git_dir", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_DATE", "GIT_CONFIG_KEY_0", "GITGR_SECRETS"] {
            assert!(leaks(name), "{name}");
        }
        for name in ["PATH", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_CONFIG_GLOBAL", "GITGR_CONFIG_DIR", "HTTPS_PROXY"] {
            assert!(!leaks(name), "{name}");
        }
    }
}
