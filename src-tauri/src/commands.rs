//! Commandes Tauri appelées par le frontend (`invoke("nom", { ... })`).
//!
//! Les commandes qui lancent git sont `async` : Tauri les exécute hors du
//! thread principal, l'interface ne gèle donc pas pendant l'appel.

use crate::agent_forge::{CiPlan, PullPlan, Refusal};
use crate::agent_rules::{Ended, Gate, Outcome, Rules};
use crate::agent_write::{Prefs, Write, WritePlan, Written};
use crate::branches::{self, OpResult};
use crate::git::{self, GitInfo, RepoSummary};
use crate::history::{self, Commit, CommitDetails, FileChange, FileDiff, RefsInfo};
use crate::profiles::{self, SshKeyInfo};
use crate::providers::{self, Account};
use crate::worktree::{self, LineRef, WorkStatus};
use crate::watch::RepoWatcher;
use crate::store::{AppState, ColorValue, Profile, RepoEntry, RepoProfiles, RepoUi, Session, Settings, Store};
use std::collections::HashMap;
use serde::Serialize;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

type StoreState<'a> = State<'a, Mutex<Store>>;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn git_info() -> Result<GitInfo, String> {
    Ok(git::info())
}

/// Paquet par lequel GitGR est installé, pour les mises à jour : `nsis`, `appimage` et `app`
/// (macOS) se mettent à jour seuls ; `deb` / `rpm` passent par le gestionnaire de paquets ;
/// `none` : build hors paquet (`cargo build`, `tauri dev`), pas de mise à jour.
#[tauri::command]
pub fn install_kind() -> &'static str {
    use tauri::utils::config::BundleType;
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::Nsis) => "nsis",
        Some(BundleType::Msi) => "msi",
        Some(BundleType::AppImage) => "appimage",
        Some(BundleType::Deb) => "deb",
        Some(BundleType::Rpm) => "rpm",
        // macOS : `bundle_type()` répond `App` même hors paquet ; un build de debug n'a rien à
        // mettre à jour.
        Some(BundleType::App | BundleType::Dmg) if !cfg!(debug_assertions) => "app",
        _ => "none",
    }
}

/// Système et architecture, pour le rapport de bug (« Signaler un bug ») : rien de personnel,
/// seulement ce qui aide à reproduire (`Windows 11 Pro (10.0.22631) [64-bit]`, `x86_64`).
#[derive(Serialize)]
pub struct SystemInfo {
    pub os: String,
    pub arch: &'static str,
}

fn read_system_info() -> SystemInfo {
    SystemInfo { os: os_info::get().to_string(), arch: std::env::consts::ARCH }
}

/// Hors du fil principal : `os_info` lance des processus (`lsb_release`, `uname`, `sw_vers`…).
#[tauri::command]
pub async fn system_info() -> Result<SystemInfo, String> {
    tauri::async_runtime::spawn_blocking(read_system_info).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_state(store: StoreState<'_>) -> AppState {
    store.lock().unwrap().state.clone()
}

/// Valide `path` comme dépôt Git, l'ajoute (ou le remonte) dans la liste
/// des dépôts récents et renvoie son entrée. Un dépôt jamais ouvert dont la configuration
/// lancerait des commandes est refusé (`repo_untrusted:` et ces réglages, un par ligne) tant que
/// `trust` ne dit pas que l'utilisateur les a acceptés (cf. `trust`).
#[tauri::command]
pub async fn open_repo(path: String, trust: Option<bool>, store: StoreState<'_>) -> Result<RepoEntry, String> {
    // Un fichier (glissé sur la fenêtre) : le dépôt de son dossier.
    let given = Path::new(&path);
    let dir = if given.is_file() { given.parent().unwrap_or(given) } else { given };
    let top = git::toplevel(dir)?;
    let top_str = top.to_string_lossy().to_string();
    if trust != Some(true) {
        let known: Vec<String> = store.lock().unwrap().state.repos.iter().map(|r| r.path.clone()).collect();
        if !crate::trust::is_known(&top, &known) {
            let risky = crate::trust::risky_settings(&top);
            if !risky.is_empty() {
                return Err(format!("repo_untrusted:{}", risky.join("\n")));
            }
        }
    }
    let name = top
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| top_str.clone());
    let mut s = store.lock().unwrap();
    // Le nom choisi dans l'app survit à une réouverture.
    let prev = s.state.repos.iter().find(|r| r.path == top_str);
    let alias = prev.and_then(|r| r.alias.clone());
    let color = prev.and_then(|r| r.color.clone());
    let icon = prev.and_then(|r| r.icon.clone());
    let entry = RepoEntry { path: top_str.clone(), name, last_opened: now_ms(), alias, color, icon };
    s.state.repos.retain(|r| r.path != top_str);
    s.state.repos.insert(0, entry.clone());
    s.save()?;
    Ok(entry)
}

/// Dépôts Git dans les sous-dossiers d'un dossier qui n'en est pas un (3 niveaux), pour les
/// ouvrir ensemble dans un groupe.
#[tauri::command]
pub async fn find_repos(path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git::find_repos(Path::new(&path), 3).map(|v| v.iter().map(|p| p.to_string_lossy().to_string()).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Branche initiale proposée pour un nouveau dépôt (`init.defaultBranch`, sinon `main`).
#[tauri::command]
pub async fn default_branch() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(git::default_branch).await.map_err(|e| e.to_string())
}

/// Crée un dépôt vide dans `path` (dossier créé au besoin) sur la branche `branch` ; renvoie
/// sa racine, à ouvrir ensuite comme un dépôt existant.
#[tauri::command]
pub async fn init_repo(path: String, branch: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git::init_repo(Path::new(&path), &branch).map(|p| p.to_string_lossy().to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Retire un dépôt de la liste (ne touche pas aux fichiers sur disque).
#[tauri::command]
pub fn forget_repo(path: String, store: StoreState<'_>) -> Result<(), String> {
    let mut s = store.lock().unwrap();
    s.state.repos.retain(|r| r.path != path);
    s.state.session.open_tabs.retain(|p| *p != path);
    s.state.repo_ui.remove(&path);
    s.state.repo_profiles.remove(&path);
    s.state.forget_written_keys(&path);
    // Retiré de son groupe ; un groupe vidé disparaît.
    for g in &mut s.state.groups {
        g.repos.retain(|p| *p != path);
        if g.last.as_deref() == Some(path.as_str()) {
            g.last = None;
        }
    }
    s.state.groups.retain(|g| !g.repos.is_empty());
    if s.state.session.active.as_deref() == Some(path.as_str()) {
        s.state.session.active = None;
    }
    sync_identities(&s.state);
    s.save()?;
    crate::icons::prune(&s.state);
    Ok(())
}

/// Change le nom affiché d'un dépôt (vide ou `None` = retour au nom du dossier).
#[tauri::command]
pub fn rename_repo(path: String, alias: Option<String>, store: StoreState<'_>) -> Result<(), String> {
    let alias = alias.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
    let mut s = store.lock().unwrap();
    if let Some(r) = s.state.repos.iter_mut().find(|r| r.path == path) {
        r.alias = alias;
    }
    s.save()
}

/// Couleur de la pastille d'onglet d'un dépôt (`None` = automatique).
#[tauri::command]
pub fn set_repo_color(path: String, color: Option<ColorValue>, store: StoreState<'_>) -> Result<(), String> {
    let mut s = store.lock().unwrap();
    if let Some(r) = s.state.repos.iter_mut().find(|r| r.path == path) {
        r.color = color;
    }
    s.save()
}

/// Groupes de dépôts (la liste entière, enregistrée telle quelle).
#[tauri::command]
pub fn set_groups(groups: Vec<crate::store::RepoGroup>, store: StoreState<'_>) -> Result<(), String> {
    let mut s = store.lock().unwrap();
    s.state.groups = groups;
    s.save()?;
    // Icône d'un groupe changée ou groupe supprimé : l'ancienne image peut partir.
    crate::icons::prune(&s.state);
    Ok(())
}

/// Icône d'onglet d'un dépôt : nom d'un fichier enregistré par `save_icon` ; `None` = la pastille.
#[tauri::command]
pub fn set_repo_icon(path: String, icon: Option<String>, store: StoreState<'_>) -> Result<(), String> {
    if icon.as_deref().is_some_and(|n| !crate::icons::valid_name(n)) {
        return Err("icon_bad_name".into());
    }
    let mut s = store.lock().unwrap();
    if let Some(r) = s.state.repos.iter_mut().find(|r| r.path == path) {
        r.icon = icon;
    }
    s.save()?;
    crate::icons::prune(&s.state);
    Ok(())
}

/// Image choisie pour une icône (fichier local), en data URL : l'interface la réduit avant de
/// l'enregistrer avec `save_icon`.
#[tauri::command]
pub async fn read_icon_source(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::icons::read_source(Path::new(&path))).await.map_err(|e| e.to_string())?
}

/// Enregistre une icône réduite (PNG) dans le dossier de GitGR ; renvoie son nom de fichier.
/// Le fichier d'origine n'est plus lu ensuite.
#[tauri::command]
pub fn save_icon(data: String) -> Result<String, String> {
    crate::icons::save(&data)
}

/// Une icône enregistrée, en data URL (`None` : fichier disparu).
#[tauri::command]
pub fn icon_data(name: String) -> Result<Option<String>, String> {
    crate::icons::data(&name)
}

#[tauri::command]
pub fn set_session(session: Session, store: StoreState<'_>) -> Result<(), String> {
    let mut s = store.lock().unwrap();
    s.state.session = session;
    s.save()
}

#[tauri::command]
pub fn set_settings(mut settings: Settings, store: StoreState<'_>) -> Result<(), String> {
    let mut s = store.lock().unwrap();
    // Le rangement des secrets ne change que par `set_secret_storage` (il déplace les secrets).
    settings.secret_storage = s.state.settings.secret_storage.clone();
    s.state.settings = settings;
    s.save()
}

/// Rangement des secrets choisi (absent : pas encore), et si le trousseau du système répond.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretStorageInfo {
    storage: Option<String>,
    keyring_available: bool,
}

#[tauri::command]
pub async fn secret_storage_info() -> Result<SecretStorageInfo, String> {
    blocking(|| Ok(SecretStorageInfo { storage: crate::secrets::storage().map(|s| s.as_str().to_string()), keyring_available: crate::secrets::keyring_available() })).await
}

/// Choisit le rangement des phrases de passe ("keyring" | "memory") et y déplace celles des
/// profils (cf. `secrets::switch` ; les tokens restent dans le trousseau).
#[tauri::command]
pub async fn set_secret_storage(storage: String, store: StoreState<'_>) -> Result<(), String> {
    let to = crate::secrets::Storage::parse(&storage).ok_or("invalid_secret_storage")?;
    // Le réglage d'abord : s'il ne s'enregistre pas, rien n'a bougé (sinon, passé en mémoire,
    // les phrases de passe quitteraient le trousseau sans que le choix survive au redémarrage).
    let (known, before) = {
        let mut s = store.lock().unwrap();
        let before = s.state.settings.secret_storage.replace(to.as_str().to_string());
        if let Err(e) = s.save() {
            s.state.settings.secret_storage = before;
            return Err(e);
        }
        (crate::secrets::known_names(&s.state.profiles), before)
    };
    let moved = blocking(move || crate::secrets::switch(to, &known)).await;
    if moved.is_err() {
        let mut s = store.lock().unwrap();
        s.state.settings.secret_storage = before;
        let _ = s.save();
    }
    moved
}

/// Réponse de l'utilisateur à une demande de secret (`null` : refusée) ; `false` si elle
/// n'était plus attendue (délai dépassé).
#[tauri::command]
pub fn answer_secret_prompt(id: u64, value: Option<String>) -> bool {
    crate::secrets::answer_prompt(id, value)
}

#[tauri::command]
pub fn set_repo_ui(path: String, ui: RepoUi, store: StoreState<'_>) -> Result<HashMap<String, RepoUi>, String> {
    let mut s = store.lock().unwrap();
    let followers = s.state.set_ui(path, ui);
    git::set_rerere(s.state.rerere());
    s.save()?;
    Ok(followers)
}

#[tauri::command]
pub async fn repo_summary(path: String) -> Result<RepoSummary, String> {
    git::summary(Path::new(&path))
}

/// Erreurs de lecture : codes connus (dépôt déplacé, propriétaire…) ou message brut de git.
fn classify(e: String) -> String {
    git::classify_error(&e).map(str::to_string).unwrap_or(e)
}

#[tauri::command]
pub async fn repo_log(path: String, skip: u32, limit: u32) -> Result<Vec<Commit>, String> {
    history::log(Path::new(&path), skip, limit).map_err(classify)
}

#[tauri::command]
pub async fn repo_refs(path: String) -> Result<RefsInfo, String> {
    history::refs(Path::new(&path)).map_err(classify)
}

#[tauri::command]
pub async fn commit_details(path: String, sha: String) -> Result<CommitDetails, String> {
    history::details(Path::new(&path), &sha).map_err(classify)
}

/// Ce qui part au push (`"push"`) ou arrive au pull (`"pull"`) : commits et fichiers cumulés.
#[tauri::command]
pub async fn range_changes(path: String, direction: String) -> Result<history::RangeChanges, String> {
    history::range_changes(Path::new(&path), &direction).map_err(classify)
}

#[tauri::command]
pub async fn stash_changes(path: String, sha: String) -> Result<history::StashChanges, String> {
    history::stash_changes(Path::new(&path), &sha).map_err(classify)
}

#[tauri::command]
pub async fn range_diff(
    path: String,
    base: String,
    tip: String,
    file: String,
    old_file: Option<String>,
    ignore_ws: Option<bool>,
    full: Option<bool>,
) -> Result<FileDiff, String> {
    history::range_diff(Path::new(&path), &base, &tip, &file, old_file.as_deref(), ignore_ws.unwrap_or(false), full.unwrap_or(false)).map_err(classify)
}

/// Auteurs de l'historique, du plus actif au moins actif.
#[tauri::command]
pub async fn repo_authors(path: String) -> Result<Vec<history::Author>, String> {
    history::authors(Path::new(&path)).map_err(classify)
}

/// SHA des commits de ces auteurs (identifiants : e-mail, ou nom sans e-mail), toutes branches.
#[tauri::command]
pub async fn author_commits(path: String, ids: Vec<String>) -> Result<Vec<String>, String> {
    history::author_commits(Path::new(&path), &ids).map_err(classify)
}

#[tauri::command]
pub async fn search_changes(path: String, text: String, regex: bool, file: Option<String>) -> Result<Vec<Commit>, String> {
    history::search_changes(Path::new(&path), &text, regex, file.as_deref()).map_err(classify)
}

#[tauri::command]
pub async fn search_files(path: String, sha: String, text: String, regex: bool, file: Option<String>) -> Result<Vec<FileChange>, String> {
    history::search_files(Path::new(&path), &sha, &text, regex, file.as_deref()).map_err(classify)
}

#[tauri::command]
pub async fn file_history(path: String, file: String) -> Result<Vec<history::FileHistoryEntry>, String> {
    history::file_history(Path::new(&path), &file).map_err(classify)
}

#[tauri::command]
pub async fn blame(path: String, file: String, rev: Option<String>) -> Result<history::Blame, String> {
    history::blame(Path::new(&path), &file, rev.as_deref()).map_err(classify)
}

/// Commits qu'aucune ref ne tient plus et stashes retirés de la pile.
#[tauri::command]
pub async fn lost_work(path: String) -> Result<Vec<crate::lost::LostEntry>, String> {
    blocking(move || crate::lost::lost(Path::new(&path)).map_err(|e| classify(e))).await
}

#[tauri::command]
pub async fn stash_store(path: String, sha: String) -> Result<(), String> {
    crate::lost::stash_store(Path::new(&path), &sha).map_err(|e| branches::classify(&e))
}

#[tauri::command]
pub async fn reflog(path: String, refname: String) -> Result<Vec<history::ReflogEntry>, String> {
    history::reflog(Path::new(&path), &refname).map_err(classify)
}

/// Une version d'un fichier binaire pour l'aperçu du diff (`rev` absent : copie de travail ;
/// vide : index).
#[tauri::command]
pub async fn blob_preview(path: String, rev: Option<String>, file: String) -> Result<Option<history::BlobPreview>, String> {
    history::blob_preview(Path::new(&path), rev.as_deref(), &file).map_err(classify)
}

/// Git LFS dans le dépôt : installé, utilisé, motifs suivis.
#[tauri::command]
pub async fn lfs_info(path: String) -> Result<crate::lfs::LfsInfo, String> {
    blocking(move || crate::lfs::info(Path::new(&path))).await
}

/// Télécharge les objets LFS manquants : ceux des commits `revs`, puis ceux de la branche
/// courante (`files` vide : tous les fichiers).
#[tauri::command]
pub async fn lfs_pull(path: String, files: Vec<String>, revs: Vec<String>) -> Result<(), String> {
    blocking(move || crate::lfs::pull(Path::new(&path), &files, &revs)).await
}

/// Suit un motif avec Git LFS (`git lfs track`), `.gitattributes` indexé.
#[tauri::command]
pub async fn lfs_track(path: String, pattern: String) -> Result<(), String> {
    blocking(move || crate::lfs::track(Path::new(&path), &pattern)).await
}

/// Ne suit plus un motif avec Git LFS (`git lfs untrack`), `.gitattributes` indexé.
#[tauri::command]
pub async fn lfs_untrack(path: String, pattern: String) -> Result<(), String> {
    blocking(move || crate::lfs::untrack(Path::new(&path), &pattern)).await
}

/// Verrous LFS du dépôt, lus sur le serveur.
#[tauri::command]
pub async fn lfs_locks(path: String) -> Result<Vec<crate::lfs::LfsLock>, String> {
    blocking(move || crate::lfs::locks(Path::new(&path))).await
}

/// Verrouille un fichier LFS sur le serveur.
#[tauri::command]
pub async fn lfs_lock(path: String, file: String) -> Result<(), String> {
    blocking(move || crate::lfs::lock(Path::new(&path), &file)).await
}

/// Retire le verrou d'un fichier LFS (`force` : celui de quelqu'un d'autre).
#[tauri::command]
pub async fn lfs_unlock(path: String, file: String, force: bool) -> Result<(), String> {
    blocking(move || crate::lfs::unlock(Path::new(&path), &file, force)).await
}

/// Ajoute un submodule (`branch` : branche suivie).
#[tauri::command]
pub async fn add_submodule(path: String, url: String, sub: String, branch: Option<String>) -> Result<(), String> {
    blocking(move || crate::submodule::add(Path::new(&path), &url, &sub, branch.as_deref())).await
}

/// Retire un submodule (retrait indexé).
#[tauri::command]
pub async fn remove_submodule(path: String, sub: String) -> Result<(), String> {
    blocking(move || crate::submodule::remove(Path::new(&path), &sub)).await
}

/// Change l'URL d'un submodule.
#[tauri::command]
pub async fn set_submodule_url(path: String, sub: String, url: String) -> Result<(), String> {
    blocking(move || crate::submodule::set_url(Path::new(&path), &sub, &url)).await
}

/// Change la branche suivie d'un submodule (`None` : celle par défaut).
#[tauri::command]
pub async fn set_submodule_branch(path: String, sub: String, branch: Option<String>) -> Result<(), String> {
    blocking(move || crate::submodule::set_branch(Path::new(&path), &sub, branch.as_deref())).await
}

/// Branche suivie d'un submodule d'après `.gitmodules`.
#[tauri::command]
pub async fn submodule_branch(path: String, sub: String) -> Result<Option<String>, String> {
    blocking(move || Ok(crate::submodule::branch_of(Path::new(&path), &sub))).await
}

/// Submodules du dépôt, imbriqués compris, avec leur état.
#[tauri::command]
pub async fn list_submodules(path: String) -> Result<Vec<crate::submodule::Submodule>, String> {
    blocking(move || crate::submodule::list(Path::new(&path))).await
}

/// `git submodule update --recursive` (avec `--init` si `init`) ; `paths` vide : tous.
#[tauri::command]
pub async fn update_submodules(path: String, paths: Vec<String>, init: bool) -> Result<(), String> {
    blocking(move || crate::submodule::update(Path::new(&path), &paths, init)).await
}

/// Racine du dépôt dont celui-ci est un submodule (`None` : pas un submodule).
#[tauri::command]
pub async fn submodule_parent(path: String) -> Result<Option<String>, String> {
    blocking(move || crate::submodule::parent_repo(Path::new(&path))).await
}

/// Commits entre deux versions enregistrées d'un submodule.
#[tauri::command]
pub async fn submodule_log(path: String, sub: String, from: Option<String>, to: Option<String>) -> Result<crate::submodule::SubmoduleLog, String> {
    blocking(move || crate::submodule::log(Path::new(&path), &sub, from.as_deref(), to.as_deref())).await
}

/// Déplace la branche courante sur un commit (`mode` : soft, mixed ou hard).
#[tauri::command]
pub async fn reset_to(path: String, sha: String, mode: String) -> Result<(), String> {
    branches::reset_to(Path::new(&path), &sha, &mode)
}

#[tauri::command]
pub async fn compare_files(path: String, base: String, tip: String) -> Result<Vec<FileChange>, String> {
    history::compare_files(Path::new(&path), &base, &tip).map_err(classify)
}

/// Cherry-pick des commits donnés (du plus ancien au plus récent) sur la branche courante.
/// Réunit une suite contiguë de commits de la branche courante en un seul.
#[tauri::command]
pub async fn squash(path: String, shas: Vec<String>, message: String, allow_pushed: bool, auto_stash: bool) -> Result<OpResult, String> {
    branches::squash(Path::new(&path), &shas, &message, allow_pushed, auto_stash)
}

/// Ajoute ce qui est indexé à un commit de la branche courante (conflit : rien n'est changé).
#[tauri::command]
pub async fn fixup(path: String, sha: String, allow_pushed: bool) -> Result<branches::Fixup, String> {
    blocking(move || branches::fixup(Path::new(&path), &sha, allow_pushed)).await
}

/// Commits à qui proposer cet ajout, d'après les lignes modifiées.
#[tauri::command]
pub async fn fixup_targets(path: String) -> Result<Vec<branches::FixupTarget>, String> {
    blocking(move || branches::fixup_targets(Path::new(&path))).await
}

/// Le même ajout, quand il entre en conflit : un rebase arrêté dessus, à résoudre.
#[tauri::command]
pub async fn fixup_rebase(path: String, sha: String, allow_pushed: bool, auto_stash: bool) -> Result<OpResult, String> {
    blocking(move || branches::fixup_rebase(Path::new(&path), &sha, allow_pushed, auto_stash)).await
}

/// Change le message d'un commit de la branche courante ; renvoie son nouveau SHA.
#[tauri::command]
pub async fn reword(path: String, sha: String, message: String, allow_pushed: bool) -> Result<String, String> {
    blocking(move || branches::reword(Path::new(&path), &sha, &message, allow_pushed)).await
}

/// Annule les commits donnés (du plus récent au plus ancien) par de nouveaux commits.
#[tauri::command]
pub async fn revert(path: String, shas: Vec<String>, auto_stash: bool) -> Result<OpResult, String> {
    branches::revert(Path::new(&path), &shas, auto_stash)
}

/// Contenu d'un fichier de patch, avant de l'appliquer.
#[tauri::command]
pub async fn inspect_patch(path: String, file: String) -> Result<crate::patch::PatchInfo, String> {
    blocking(move || crate::patch::inspect(Path::new(&path), Path::new(&file))).await
}

#[tauri::command]
pub async fn apply_patch(path: String, file: String, commits: bool, auto_stash: bool) -> Result<OpResult, String> {
    blocking(move || crate::patch::apply(Path::new(&path), Path::new(&file), commits, auto_stash)).await
}

/// Écrit ces commits (du plus ancien au plus récent) dans le fichier `dest` ; renvoie le nombre de
/// messages qui seront coupés à l'import.
#[tauri::command]
pub async fn export_patch(path: String, shas: Vec<String>, dest: String) -> Result<usize, String> {
    blocking(move || crate::patch::export(Path::new(&path), &shas, Path::new(&dest))).await
}

#[tauri::command]
pub async fn cherry_pick(path: String, shas: Vec<String>, auto_stash: bool) -> Result<OpResult, String> {
    branches::cherry_pick(Path::new(&path), &shas, auto_stash)
}

#[tauri::command]
pub async fn commit_diff(
    path: String,
    sha: String,
    file: String,
    old_file: Option<String>,
    ignore_ws: Option<bool>,
    full: Option<bool>,
) -> Result<FileDiff, String> {
    history::diff(Path::new(&path), &sha, &file, old_file.as_deref(), ignore_ws.unwrap_or(false), full.unwrap_or(false)).map_err(classify)
}

// --- Copie de travail ------------------------------------------------------

#[tauri::command]
pub async fn work_status(path: String) -> Result<WorkStatus, String> {
    worktree::status(Path::new(&path)).map_err(classify)
}

/// `area` : "unstaged" | "staged" | "untracked" | "conflicted".
#[tauri::command]
pub async fn work_diff(path: String, file: String, old_file: Option<String>, area: String, ignore_ws: Option<bool>, full: Option<bool>) -> Result<FileDiff, String> {
    worktree::file_diff(Path::new(&path), &file, old_file.as_deref(), &area, ignore_ws.unwrap_or(false), full.unwrap_or(false)).map_err(classify)
}

#[tauri::command]
pub async fn stage_files(path: String, files: Vec<String>) -> Result<(), String> {
    worktree::stage_files(Path::new(&path), &files).map_err(classify)
}

/// Identité qu'aurait un commit fait maintenant (profil actif, sinon config git).
#[tauri::command]
pub async fn commit_identity(path: String) -> Result<Option<worktree::CommitIdentity>, String> {
    worktree::commit_identity(Path::new(&path)).map_err(classify)
}

#[tauri::command]
pub async fn conflict_versions(path: String, file: String) -> Result<worktree::ConflictVersions, String> {
    worktree::conflict_versions(Path::new(&path), &file).map_err(classify)
}

#[tauri::command]
pub async fn resolve_conflict(path: String, file: String, content: String) -> Result<(), String> {
    worktree::resolve_conflict(Path::new(&path), &file, &content).map_err(classify)
}

#[tauri::command]
pub async fn unstage_files(path: String, files: Vec<String>) -> Result<(), String> {
    worktree::unstage_files(Path::new(&path), &files).map_err(classify)
}

#[tauri::command]
pub async fn stage_all(path: String) -> Result<(), String> {
    worktree::stage_all(Path::new(&path)).map_err(classify)
}

#[tauri::command]
pub async fn unstage_all(path: String) -> Result<(), String> {
    worktree::unstage_all(Path::new(&path)).map_err(classify)
}

#[tauri::command]
pub async fn discard_files(path: String, tracked: Vec<String>, untracked: Vec<String>) -> Result<(), String> {
    worktree::discard_files(Path::new(&path), &tracked, &untracked).map_err(classify)
}

/// Ne plus suivre un fichier (gardé sur le disque) et l'ignorer.
#[tauri::command]
pub async fn untrack_file(path: String, file: String, pattern: String) -> Result<(), String> {
    worktree::untrack_file(Path::new(&path), &file, &pattern).map_err(classify)
}

/// Ajoute un motif au `.gitignore` du dépôt (rien s'il y est déjà).
#[tauri::command]
pub async fn add_to_gitignore(path: String, pattern: String) -> Result<bool, String> {
    worktree::add_to_gitignore(Path::new(&path), &pattern)
}

/// Fichier de la copie de travail : ouvert avec le programme par défaut du système
/// (`how = "open"`), ou montré dans l'explorateur de fichiers (`"reveal"` ; fichier
/// disparu : son dossier, ou le plus proche qui existe). Un programme ou un script serait lancé,
/// pas montré : `file_runs`, tant que `run` ne dit pas que l'utilisateur le veut.
#[tauri::command]
pub async fn open_repo_file(app: AppHandle, path: String, file: String, how: String, run: Option<bool>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let full = worktree::repo_file(Path::new(&path), &file)?;
    // macOS lance un dossier `x.app` au lieu de le montrer : toujours avec le Finder.
    let explorer = cfg!(target_os = "macos").then_some("Finder");
    match how.as_str() {
        // Un fichier avec son programme ; un dossier (`file` vide : la racine du dépôt) dans
        // l'explorateur.
        "open" if full.is_dir() => app.opener().open_path(full.to_string_lossy(), explorer).map_err(|e| e.to_string()),
        "open" if full.is_file() && run != Some(true) && worktree::runs_when_opened(&full) => Err("file_runs".into()),
        "open" if full.is_file() => app.opener().open_path(full.to_string_lossy(), None::<&str>).map_err(|e| e.to_string()),
        "open" => Err("file_missing".into()),
        "reveal" if full.exists() => app.opener().reveal_item_in_dir(&full).map_err(|e| e.to_string()),
        "reveal" => {
            app.opener().open_path(worktree::existing_dir(&full, Path::new(&path)).to_string_lossy(), explorer).map_err(|e| e.to_string())
        }
        _ => Err(format!("unknown action: {how}")),
    }
}

/// Ouvre un fichier du dépôt dans l'éditeur des réglages (ligne de commande).
#[tauri::command]
pub async fn open_in_editor(path: String, file: String, editor: String, line: Option<u32>) -> Result<(), String> {
    let full = worktree::repo_file(Path::new(&path), &file)?;
    if !full.exists() {
        return Err("file_missing".into());
    }
    crate::editor::open(&editor, &full, Path::new(&path), line)
}

#[tauri::command]
pub async fn discard_all(path: String) -> Result<(), String> {
    worktree::discard_all(Path::new(&path)).map_err(classify)
}

#[tauri::command]
pub async fn stash_all(path: String, message: String) -> Result<(), String> {
    worktree::stash_all(Path::new(&path), &message).map_err(classify)
}

/// Stash partiel : seulement les fichiers donnés.
#[tauri::command]
pub async fn stash_files(path: String, message: String, files: Vec<String>) -> Result<(), String> {
    worktree::stash_files(Path::new(&path), &message, &files).map_err(classify)
}

/// Indexe (`unstage = false`) ou retire de l'index les lignes choisies d'un fichier.
#[tauri::command]
pub async fn stage_lines(
    path: String,
    file: String,
    old_file: Option<String>,
    lines: Vec<LineRef>,
    fingerprint: String,
    unstage: bool,
) -> Result<(), String> {
    worktree::stage_lines(Path::new(&path), &file, old_file.as_deref(), &lines, &fingerprint, unstage)
        .map_err(classify)
}

#[tauri::command]
pub async fn discard_lines(path: String, file: String, lines: Vec<LineRef>, fingerprint: String) -> Result<(), String> {
    worktree::discard_lines(Path::new(&path), &file, &lines, &fingerprint).map_err(classify)
}

/// Secrets et gros fichiers que le prochain commit ajouterait.
#[tauri::command]
pub async fn staged_findings(path: String) -> Result<Vec<crate::precheck::Finding>, String> {
    blocking(move || crate::precheck::scan(Path::new(&path))).await
}

#[tauri::command]
pub async fn commit(path: String, message: String, amend: bool, no_verify: Option<bool>) -> Result<String, String> {
    worktree::commit(Path::new(&path), &message, amend, no_verify.unwrap_or(false)).map_err(classify)
}

#[tauri::command]
pub async fn head_message(path: String) -> Result<String, String> {
    worktree::head_message(Path::new(&path)).map_err(classify)
}

// --- Branches et réseau -----------------------------------------------------
// Les erreurs sont déjà classées par `branches::classify`.

#[tauri::command]
pub async fn checkout(path: String, branch: String, auto_stash: bool) -> Result<OpResult, String> {
    branches::checkout(Path::new(&path), &branch, auto_stash)
}

/// Renvoie le résultat et le nom de la branche locale.
#[tauri::command]
pub async fn checkout_remote(path: String, branch: String, auto_stash: bool) -> Result<(OpResult, String), String> {
    branches::checkout_remote(Path::new(&path), &branch, auto_stash)
}

/// Bisect en cours (`None` : aucun).
#[tauri::command]
pub async fn bisect_state(path: String) -> Result<Option<crate::bisect::BisectState>, String> {
    crate::bisect::state(Path::new(&path))
}

/// Marque un commit (HEAD si absent) : `good`, `bad` ou `skip` ; renvoie le nouvel état.
#[tauri::command]
pub async fn bisect_mark(path: String, verdict: String, sha: Option<String>, auto_stash: bool, terms: Option<(String, String)>) -> Result<(OpResult, crate::bisect::BisectState), String> {
    crate::bisect::mark(Path::new(&path), &verdict, sha.as_deref(), auto_stash, terms.as_ref().map(|(o, n)| (o.as_str(), n.as_str())))
}

/// Lignes de la sortie d'un bisect automatique (événement `bisect-output`).
#[derive(Clone, serde::Serialize)]
pub struct BisectLines {
    path: String,
    lines: Vec<String>,
}

/// Bisect automatique : une commande de test sur chaque commit (`git bisect run`). La sortie
/// arrive au fil de l'eau par l'événement `bisect-output` ; `bisect_cancel` l'interrompt.
#[tauri::command]
pub async fn bisect_run(path: String, command: String, auto_stash: bool, app: AppHandle) -> Result<(OpResult, crate::bisect::BisectState, String), String> {
    // Peut durer des minutes (une compilation par commit) : sur un fil à part.
    tauri::async_runtime::spawn_blocking(move || {
        // Par paquets, envoyés toutes les 100 ms par un fil à part : une commande bavarde
        // n'inonde pas l'interface, et une dernière ligne suivie d'un long silence part quand même.
        let batch = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flush = {
            let (batch, done, app, path) = (batch.clone(), done.clone(), app.clone(), path.clone());
            move || {
                let lines = std::mem::take(&mut *batch.lock().unwrap_or_else(|e| e.into_inner()));
                if !lines.is_empty() {
                    let _ = app.emit("bisect-output", BisectLines { path: path.clone(), lines });
                }
                !done.load(std::sync::atomic::Ordering::Relaxed)
            }
        };
        let flusher = std::thread::spawn({
            let flush = flush.clone();
            move || {
                while flush() {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
            }
        });
        let res = crate::bisect::run_command(Path::new(&path), &command, auto_stash, |line| {
            batch.lock().unwrap_or_else(|e| e.into_inner()).push(line.to_string());
        });
        done.store(true, std::sync::atomic::Ordering::Relaxed);
        let _ = flusher.join();
        flush();
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Interrompt le bisect automatique en cours (la commande de test et git).
#[tauri::command]
pub fn bisect_cancel(path: String) -> bool {
    crate::bisect::cancel_run(Path::new(&path))
}

/// Arrête le bisect (retour à la branche de départ).
#[tauri::command]
pub async fn bisect_reset(path: String, auto_stash: bool) -> Result<OpResult, String> {
    crate::bisect::reset(Path::new(&path), auto_stash)
}

/// Worktrees du dépôt (principal compris).
#[tauri::command]
pub async fn list_worktrees(path: String) -> Result<Vec<crate::worktrees::Worktree>, String> {
    crate::worktrees::list(Path::new(&path))
}

/// Dossier proposé pour un worktree de cette branche (à côté du dépôt principal).
#[tauri::command]
pub async fn suggest_worktree_dir(path: String, branch: String) -> Result<String, String> {
    crate::worktrees::suggest_dir(Path::new(&path), &branch)
}

/// Crée un worktree : branche existante, nouvelle branche (depuis `start`) ou détaché.
#[tauri::command]
pub async fn add_worktree(path: String, dir: String, branch: Option<String>, new_branch: Option<String>, start: Option<String>) -> Result<(), String> {
    crate::worktrees::add(Path::new(&path), &dir, branch.as_deref(), new_branch.as_deref(), start.as_deref())
}

/// Supprime un worktree (`force` : même avec des modifications).
#[tauri::command]
pub async fn remove_worktree(path: String, dir: String, force: bool) -> Result<(), String> {
    crate::worktrees::remove(Path::new(&path), &dir, force)
}

/// Oublie les worktrees dont le dossier a disparu.
#[tauri::command]
pub async fn lock_worktree(path: String, dir: String, reason: Option<String>) -> Result<(), String> {
    crate::worktrees::lock(Path::new(&path), &dir, reason.as_deref())
}

#[tauri::command]
pub async fn unlock_worktree(path: String, dir: String) -> Result<(), String> {
    crate::worktrees::unlock(Path::new(&path), &dir)
}

#[tauri::command]
pub async fn prune_worktrees(path: String) -> Result<(), String> {
    crate::worktrees::prune(Path::new(&path))
}

/// Versions d'un fichier en conflit présentes dans l'index (tailles), pour un conflit binaire
/// ou un fichier supprimé d'un côté.
#[tauri::command]
pub async fn conflict_sides(path: String, file: String) -> Result<worktree::ConflictSides, String> {
    worktree::conflict_sides(Path::new(&path), &file)
}

/// Ce qu'un côté d'un conflit a changé depuis la base commune (`ours` ou `theirs`).
#[tauri::command]
pub async fn conflict_side_diff(path: String, file: String, side: String) -> Result<FileDiff, String> {
    worktree::conflict_side_diff(Path::new(&path), &file, &side)
}

/// Résout un conflit en entier : `ours`, `theirs` ou `delete`.
/// Oublie la résolution réutilisée d'un fichier : ses conflits reviennent, à régler de nouveau.
#[tauri::command]
pub async fn forget_resolution(path: String, file: String) -> Result<(), String> {
    worktree::forget_resolution(Path::new(&path), &file)
}

#[tauri::command]
pub async fn resolve_conflict_with(path: String, file: String, choice: String) -> Result<(), String> {
    worktree::resolve_conflict_with(Path::new(&path), &file, &choice)
}

/// Commits de la branche courante après `base` (rebase interactif).
#[tauri::command]
pub async fn rebase_plan(path: String, base: Option<String>, onto: bool) -> Result<crate::rebase::RebasePlan, String> {
    crate::rebase::plan(Path::new(&path), base.as_deref(), onto)
}

/// Rebase interactif : rejoue les commits après `base` selon les étapes.
#[tauri::command]
pub async fn interactive_rebase(path: String, base: Option<String>, onto: bool, steps: Vec<crate::rebase::Step>, auto_stash: bool) -> Result<OpResult, String> {
    crate::rebase::run_rebase(Path::new(&path), base.as_deref(), onto, &steps, auto_stash)
}

/// Signature d'un commit (vérifiée par git).
#[tauri::command]
pub async fn commit_signature(path: String, sha: String) -> Result<crate::signing::CommitSignature, String> {
    crate::signing::commit_signature(Path::new(&path), &sha)
}

/// Cherry-pick sur une autre branche sans la checkout ; `needs_checkout` si ce n'est pas possible.
#[tauri::command]
pub async fn cherry_pick_to_branch(path: String, branch: String, shas: Vec<String>) -> Result<usize, String> {
    branches::cherry_pick_to_branch(Path::new(&path), &branch, &shas)
}

/// Commits (toutes branches) qui touchent un fichier ou un dossier.
#[tauri::command]
pub async fn file_commits(path: String, file: String) -> Result<Vec<String>, String> {
    history::file_commits(Path::new(&path), &file).map_err(classify)
}

/// Commits d'une branche ou d'un tag (nom complet), pour la mettre en avant dans le graphe.
#[tauri::command]
pub async fn ref_commits(path: String, full: String) -> Result<Vec<String>, String> {
    history::ref_commits(Path::new(&path), &full).map_err(classify)
}

#[tauri::command]
pub async fn checkout_detached(path: String, sha: String, auto_stash: bool) -> Result<OpResult, String> {
    branches::checkout_detached(Path::new(&path), &sha, auto_stash)
}

#[tauri::command]
pub async fn create_branch(
    path: String,
    name: String,
    start: Option<String>,
    checkout: bool,
    auto_stash: bool,
) -> Result<OpResult, String> {
    branches::create_branch(Path::new(&path), &name, start.as_deref(), checkout, auto_stash)
}

#[tauri::command]
pub async fn rename_branch(path: String, old: String, new: String) -> Result<(), String> {
    branches::rename_branch(Path::new(&path), &old, &new)
}

#[tauri::command]
pub async fn delete_branch(path: String, branch: String, force: bool) -> Result<(), String> {
    branches::delete_branch(Path::new(&path), &branch, force)
}

#[tauri::command]
pub async fn delete_remote_branch(path: String, branch: String) -> Result<(), String> {
    branches::delete_remote_branch(Path::new(&path), &branch)
}

#[tauri::command]
pub async fn create_tag(path: String, name: String, target: Option<String>, message: Option<String>) -> Result<(), String> {
    branches::create_tag(Path::new(&path), &name, target.as_deref(), message.as_deref())
}

#[tauri::command]
pub async fn delete_tag(path: String, name: String) -> Result<(), String> {
    branches::delete_tag(Path::new(&path), &name)
}

#[tauri::command]
pub async fn push_tag(path: String, name: String, remote: Option<String>) -> Result<String, String> {
    branches::push_tag(Path::new(&path), &name, remote.as_deref())
}

#[tauri::command]
pub async fn delete_remote_tag(path: String, name: String, remote: Option<String>) -> Result<String, String> {
    branches::delete_remote_tag(Path::new(&path), &name, remote.as_deref())
}

#[tauri::command]
pub async fn fetch(path: String) -> Result<(), String> {
    branches::fetch(Path::new(&path))
}

/// Récupère l'historique qui manque à un clone léger.
#[tauri::command]
pub async fn unshallow(path: String) -> Result<(), String> {
    blocking(move || branches::unshallow(Path::new(&path))).await
}

/// Récupère un seul remote.
#[tauri::command]
pub async fn fetch_remote(path: String, remote: String) -> Result<(), String> {
    branches::fetch_remote(Path::new(&path), &remote)
}

#[tauri::command]
pub async fn pull(path: String, strategy: String, auto_stash: bool, no_verify: Option<bool>) -> Result<OpResult, String> {
    branches::pull_with(Path::new(&path), &strategy, auto_stash, no_verify.unwrap_or(false))
}

/// Tire la branche `branch` du remote `remote` dans la branche courante (« Tirer depuis… »).
#[tauri::command]
pub async fn pull_from(path: String, remote: String, branch: String, strategy: String, auto_stash: bool, no_verify: Option<bool>) -> Result<OpResult, String> {
    branches::pull_from_with(Path::new(&path), &remote, &branch, &strategy, auto_stash, no_verify.unwrap_or(false))
}

/// `remote` : destination choisie (« Pousser vers… ») ; absent : celle de la branche suivie.
#[tauri::command]
pub async fn push(path: String, force: bool, remote: Option<String>) -> Result<(), String> {
    branches::push(Path::new(&path), force, remote.as_deref())
}

/// Pousse une branche locale qui n'est pas forcément la courante. `expected` : commit que la
/// branche distante doit encore avoir pour un push forcé (absent : celui du dernier fetch).
#[tauri::command]
pub async fn push_branch(path: String, branch: String, force: bool, remote: Option<String>, expected: Option<String>) -> Result<(), String> {
    branches::push_branch_with(Path::new(&path), &branch, force, remote.as_deref(), expected.as_deref())
}

/// Met à jour une autre branche que la courante depuis sa branche suivie (avance rapide).
#[tauri::command]
pub async fn fast_forward_branch(path: String, branch: String) -> Result<bool, String> {
    branches::fast_forward_branch(Path::new(&path), &branch)
}

/// Branche suivie par `branch` (`upstream` : `origin/x` ; absent : plus aucune).
#[tauri::command]
pub async fn set_upstream(path: String, branch: String, upstream: Option<String>) -> Result<(), String> {
    branches::set_upstream(Path::new(&path), &branch, upstream.as_deref())
}

/// Annuler / rétablir : remet une branche (ou HEAD détachée) d'un commit à un autre.
#[tauri::command]
pub async fn set_branch_tip(path: String, branch: Option<String>, expected: Option<String>, target: Option<String>, mode: String) -> Result<(), String> {
    branches::set_branch_tip(Path::new(&path), branch.as_deref(), expected.as_deref(), target.as_deref(), &mode)
}

/// Déplace une branche qui n'est pas la courante sur un commit.
#[tauri::command]
pub async fn move_branch(path: String, branch: String, sha: String) -> Result<(), String> {
    branches::move_branch(Path::new(&path), &branch, &sha)
}

/// Fusionne une branche (nom complet) dans la branche courante.
#[tauri::command]
pub async fn merge_branch(path: String, branch: String, auto_stash: bool, no_verify: Option<bool>) -> Result<OpResult, String> {
    branches::merge_branch_with(Path::new(&path), &branch, auto_stash, no_verify.unwrap_or(false))
}

/// Rebase la branche courante sur une branche (nom complet).
#[tauri::command]
pub async fn rebase_onto(path: String, branch: String, auto_stash: bool, update_refs: Option<bool>) -> Result<OpResult, String> {
    branches::rebase_onto_with(Path::new(&path), &branch, auto_stash, update_refs)
}

/// Pile dont fait partie `branch`, de bas en haut, et ce que demande le push de chacune.
#[tauri::command]
pub async fn stack(path: String, branch: String) -> Result<Vec<branches::StackPush>, String> {
    blocking(move || branches::stack(Path::new(&path), &branch)).await
}

/// Ce que donnerait la sortie de `branch` de sa pile (après son merge).
#[tauri::command]
pub async fn stack_exit(path: String, branch: String, onto: Option<String>) -> Result<branches::StackExit, String> {
    blocking(move || branches::stack_exit(Path::new(&path), &branch, onto.as_deref())).await
}

/// Rejoue sur `onto` les branches au-dessus de `branch`, sans les commits de celle-ci.
#[tauri::command]
pub async fn unstack(path: String, branch: String, onto: String, auto_stash: bool) -> Result<branches::Unstacked, String> {
    blocking(move || branches::unstack(Path::new(&path), &branch, &onto, auto_stash)).await
}

/// Branches de la pile en dessous de la courante, qu'un rebase sur `branch` peut déplacer aussi.
#[tauri::command]
pub async fn stack_below(path: String, branch: String) -> Result<Vec<branches::StackBranch>, String> {
    blocking(move || branches::stack_below(Path::new(&path), &branch)).await
}

/// Branches restées sur l'ancien historique de la courante, passée de `old` à `new`.
#[tauri::command]
pub async fn stack_behind(path: String, old: String, new: String) -> Result<Vec<branches::StackBranch>, String> {
    blocking(move || branches::stack_behind(Path::new(&path), &old, &new)).await
}

/// Rejoue ces branches sur le nouvel historique, sans checkout.
#[tauri::command]
pub async fn restack(path: String, old: String, new: String, branches: Vec<String>) -> Result<Vec<branches::Restacked>, String> {
    blocking(move || branches::restack(Path::new(&path), &old, &new, &branches)).await
}

// --- Remotes -------------------------------------------------------------------

#[tauri::command]
pub async fn add_remote(path: String, name: String, url: String) -> Result<(), String> {
    crate::remotes::add(Path::new(&path), &name, &url)
}

#[tauri::command]
pub async fn rename_remote(path: String, old: String, new: String) -> Result<(), String> {
    crate::remotes::rename(Path::new(&path), &old, &new)
}

#[tauri::command]
pub async fn set_remote_url(path: String, name: String, url: String) -> Result<(), String> {
    crate::remotes::set_url(Path::new(&path), &name, &url)
}

#[tauri::command]
pub async fn remove_remote(path: String, name: String) -> Result<(), String> {
    crate::remotes::remove(Path::new(&path), &name)
}

#[tauri::command]
pub async fn stash_pop(path: String) -> Result<OpResult, String> {
    branches::stash_pop(Path::new(&path))
}

#[tauri::command]
pub async fn list_stashes(path: String) -> Result<Vec<branches::StashEntry>, String> {
    branches::list_stashes(Path::new(&path))
}

/// Réapplique un stash (`drop` : et le retire de la pile).
#[tauri::command]
pub async fn stash_apply(path: String, sha: String, drop: bool) -> Result<OpResult, String> {
    branches::stash_apply(Path::new(&path), &sha, drop)
}

/// Remet un fichier dans la version gardée par un stash (copie de travail seulement).
#[tauri::command]
pub async fn stash_restore_file(path: String, sha: String, file: String, untracked: bool) -> Result<(), String> {
    branches::stash_restore_file(Path::new(&path), &sha, &file, untracked)
}

/// Conflits prévus d'un merge ou d'un rebase (jusqu'à un processus git par commit : hors du
/// runtime async).
#[tauri::command]
pub async fn forecast(path: String, rebase: bool, ours: String, theirs: String) -> Result<branches::Forecast, String> {
    tauri::async_runtime::spawn_blocking(move || branches::forecast(Path::new(&path), rebase, &ours, &theirs))
        .await
        .map_err(|e| e.to_string())?
}

/// Fichiers qui entreraient en conflit à la réapplication du stash (le dernier sans `sha`).
#[tauri::command]
pub async fn stash_conflicts(path: String, sha: Option<String>) -> Result<Vec<String>, String> {
    branches::stash_conflicts(Path::new(&path), sha.as_deref())
}

#[tauri::command]
pub async fn stash_branch(path: String, sha: String, name: String) -> Result<(), String> {
    branches::stash_branch(Path::new(&path), &sha, &name).map_err(|e| branches::classify(&e))
}

#[tauri::command]
pub async fn stash_rename(path: String, sha: String, message: String) -> Result<(), String> {
    branches::stash_rename(Path::new(&path), &sha, &message).map_err(|e| branches::classify(&e))
}

#[tauri::command]
pub async fn stash_drop(path: String, sha: String) -> Result<(), String> {
    branches::stash_drop(Path::new(&path), &sha).map_err(|e| branches::classify(&e))
}

#[tauri::command]
pub async fn abort_operation(path: String) -> Result<(), String> {
    branches::abort_operation(Path::new(&path)).map_err(|e| branches::classify(&e))
}

#[tauri::command]
pub async fn continue_operation(path: String) -> Result<OpResult, String> {
    branches::continue_operation(Path::new(&path))
}

/// Surveille le dépôt de l'onglet actif (`None` : aucun) ; l'interface reçoit l'événement
/// `repo-changed` quand il change sur disque.
#[tauri::command]
pub async fn watch_repo(path: Option<String>, app: AppHandle, watcher: State<'_, Mutex<RepoWatcher>>) -> Result<(), String> {
    watcher.lock().unwrap().watch(path, move |repo| {
        let _ = app.emit("repo-changed", repo);
    })
}

// --- Profils ------------------------------------------------------------------

/// Met à jour les identités injectées dans git (après tout changement de profils).
pub fn sync_identities(state: &AppState) {
    git::set_identities(state.identities());
    git::set_rerere(state.rerere());
    crate::remotes::set_table(state.remote_table());
}

/// Remplace la liste des profils ; renvoie les profils des dépôts, nettoyés de ceux supprimés.
#[tauri::command]
pub fn set_profiles(profiles: Vec<Profile>, store: StoreState<'_>) -> Result<HashMap<String, RepoProfiles>, String> {
    let mut s = store.lock().unwrap();
    let accounts = s.state.account_ids();
    s.state.profiles = profiles;
    forget_tokens(&accounts, &s.state);
    s.state.prune_profiles();
    // Avant la sauvegarde : même si elle échoue, git suit l'état en mémoire, celui que
    // l'interface affiche.
    sync_identities(&s.state);
    s.save()?;
    Ok(s.state.repo_profiles.clone())
}

/// Profils de ces dépôts, tels qu'ils sont enregistrés.
fn bindings_of(state: &AppState, paths: Vec<String>) -> HashMap<String, RepoProfiles> {
    paths.into_iter().filter_map(|p| state.repo_profiles.get(&p).cloned().map(|b| (p, b))).collect()
}

/// Enregistre les profils d'un dépôt ; renvoie ceux de tous les dépôts touchés (ses worktrees
/// qui le suivent aussi).
#[tauri::command]
pub fn set_repo_profiles(path: String, profiles: RepoProfiles, store: StoreState<'_>) -> Result<HashMap<String, RepoProfiles>, String> {
    let mut s = store.lock().unwrap();
    let touched = s.state.bind(path, profiles);
    s.state.prune_profiles();
    sync_identities(&s.state);
    s.save()?;
    Ok(bindings_of(&s.state, touched))
}

#[derive(serde::Serialize)]
pub struct Adopted {
    /// Désigné par une règle (et non repris d'un autre dépôt).
    rule: bool,
    profiles: HashMap<String, RepoProfiles>,
    /// Préférences du dépôt, si c'est un worktree qui vient de prendre celles du principal.
    ui: Option<RepoUi>,
}

/// Trouve un profil et des réglages au dépôt où aucun n'est choisi (cf. repo_profile.rs) et les
/// enregistre.
#[tauri::command]
pub async fn adopt_repo(path: String, store: StoreState<'_>) -> Result<Adopted, String> {
    let wants = store.lock().unwrap().state.wants_place(Path::new(&path));
    let root = path.clone();
    let place = if wants { blocking(move || Ok(crate::repo_profile::Place::read(Path::new(&root)))).await? } else { None };
    let mut s = store.lock().unwrap();
    let ui = place.as_ref().is_some_and(|p| s.state.adopt_options(p)).then(|| s.state.repo_ui[&path].clone());
    let found = place.and_then(|p| s.state.adopt(&p));
    if found.is_some() || ui.is_some() {
        sync_identities(&s.state);
    }
    if found.is_some() || ui.is_some() {
        // Pas écrit : retrouvé au prochain lancement.
        let _ = s.save();
    }
    let rule = found.as_ref().is_some_and(|(source, _)| *source == crate::repo_profile::Source::Rule);
    let touched = found.map_or_else(|| vec![path], |(_, touched)| touched);
    Ok(Adopted { rule, profiles: bindings_of(&s.state, touched), ui })
}

#[derive(serde::Serialize)]
pub struct Expected {
    profile: String,
    /// URL du remote auquel il correspond.
    url: String,
}

/// Garde-fou avant un commit ou un push : profil qui va mieux au remote que celui du dépôt.
#[tauri::command]
pub async fn expected_profile(path: String, store: StoreState<'_>) -> Result<Option<Expected>, String> {
    let (profiles, binding) = {
        let s = store.lock().unwrap();
        (s.state.remote_table().profiles, s.state.binding(&path).cloned())
    };
    let Some(binding) = binding else { return Ok(None) };
    blocking(move || Ok(crate::remotes::other_profile(&profiles, &binding, Path::new(&path)).map(|(profile, url)| Expected { profile, url }))).await
}

/// Dossier personnel, avec des `/` (règles `~/…`, chemin proposé pour une nouvelle clé).
#[tauri::command]
pub fn home_dir() -> Option<String> {
    git::home_dir().map(|h| h.to_string_lossy().replace('\\', "/"))
}

#[tauri::command]
pub async fn ssh_key_info(path: String) -> Result<SshKeyInfo, String> {
    profiles::key_info(&path)
}

/// Enregistre (après vérification) ou oublie (`None`) la phrase de passe d'une clé.
#[tauri::command]
pub async fn set_key_passphrase(path: String, passphrase: Option<String>) -> Result<SshKeyInfo, String> {
    profiles::set_passphrase(&path, passphrase.as_deref())
}

#[tauri::command]
pub async fn generate_ssh_key(path: String, comment: String, passphrase: Option<String>) -> Result<SshKeyInfo, String> {
    profiles::generate_key(&path, &comment, passphrase.as_deref())
}

/// « Écrire l'identité dans .git/config » : identité et signature du profil actif, pour
/// qu'elles vaillent aussi en ligne de commande. Ce qu'une écriture précédente avait posé et
/// que ce profil ne définit plus (signature d'un autre profil) est retiré.
#[tauri::command]
pub async fn apply_identity(path: String, store: StoreState<'_>) -> Result<(), String> {
    let p = Path::new(&path);
    let id = git::identity_for(p).ok_or("no_profile")?;
    // Un seul fichier pour le dépôt et ses worktrees : ce qui a été écrit depuis l'un vaut pour tous.
    let shared = crate::repo_profile::sharing_config(&path);
    let previous = store.lock().unwrap().state.written_keys(&shared);
    let written = git::write_local_config(p, &id.config(), &previous).map_err(classify)?;
    let mut s = store.lock().unwrap();
    s.state.set_written_keys(&shared, written);
    s.save()
}

/// Clés GPG secrètes, pour choisir celle d'un profil.
#[tauri::command]
pub async fn gpg_keys() -> Result<Vec<crate::signing::GpgKey>, String> {
    blocking(crate::signing::gpg_keys).await
}

// --- Comptes providers ---------------------------------------------------------

/// Oublie les tokens des comptes de `before` qu'aucun profil ne porte plus (profil supprimé,
/// compte déconnecté). Un trousseau indisponible n'est pas une erreur ici.
fn forget_tokens(before: &std::collections::HashSet<String>, state: &AppState) {
    let kept = state.account_ids();
    for id in before.difference(&kept) {
        let _ = crate::secrets::delete_token(id);
    }
}

/// Connecte un compte GitHub / GitLab au profil : le token est vérifié auprès de l'instance
/// (`url` vide : github.com / gitlab.com), rangé dans le trousseau, et le compte ajouté au
/// profil. Il remplace le compte que le profil avait déjà sur cette instance.
#[tauri::command]
pub async fn connect_account(profile: String, kind: String, url: String, token: String, store: StoreState<'_>) -> Result<Account, String> {
    link_account(&store, &profile, || providers::connect(&kind, &url, &token))
}

/// Connecte un compte au profil : `connect` vérifie le token et le range dans le trousseau
/// (appel réseau, sans tenir le verrou de l'état), puis le compte est lié au profil, à la place
/// de celui qu'il avait sur cette instance.
fn link_account(store: &StoreState<'_>, profile: &str, connect: impl FnOnce() -> Result<Account, String>) -> Result<Account, String> {
    let known = |s: &Store| s.state.profiles.iter().any(|p| p.id == profile);
    if !known(&store.lock().unwrap()) {
        return Err("no_profile".into());
    }
    let account = connect()?;
    let mut s = store.lock().unwrap();
    let mut tokens = s.state.account_ids();
    tokens.insert(account.id.clone());
    let previous = s.state.profiles.clone();
    if let Some(p) = s.state.profiles.iter_mut().find(|p| p.id == profile) {
        p.accounts.retain(|a| !(a.kind == account.kind && a.url == account.url));
        p.accounts.push(account.clone());
    }
    // Profil supprimé pendant l'appel, ou écriture en échec : rien ne change.
    let saved = if known(&s) { s.save() } else { Err("no_profile".into()) };
    if saved.is_err() {
        s.state.profiles = previous;
    }
    // Compte utilisable tout de suite par git (remotes HTTPS) et par les agents.
    sync_identities(&s.state);
    // Une fois l'état fixé : le token d'un compte remplacé — ou du compte refusé — ne reste pas.
    forget_tokens(&tokens, &s.state);
    saved.map(|()| account)
}

// --- Connexion OAuth à GitHub (device flow) -------------------------------------

/// Connexions en cours : identifiant → code de l'appareil (jamais envoyé à l'interface).
static DEVICE_FLOWS: std::sync::LazyLock<Mutex<HashMap<u64, String>>> = std::sync::LazyLock::new(Default::default);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStart {
    flow_id: u64,
    #[serde(flatten)]
    code: providers::DeviceCode,
}

/// Résultat d'une demande du token : « en attente » (avec l'intervalle à respecter) ou compte
/// connecté.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePollResult {
    account: Option<Account>,
    interval: Option<u64>,
}

/// Commence une connexion à github.com : code à saisir sur la page de GitHub.
#[tauri::command]
pub async fn github_device_start() -> Result<DeviceStart, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let flow = providers::device_start_with(providers::GITHUB_LOGIN)?;
    let flow_id = SEQ.fetch_add(1, Ordering::Relaxed);
    DEVICE_FLOWS.lock().unwrap().insert(flow_id, flow.device_code);
    Ok(DeviceStart { flow_id, code: flow.code })
}

/// Demande le token de la connexion `flow_id` ; une fois donné, le compte est lié au profil
/// comme avec un token personnel.
#[tauri::command]
pub async fn github_device_poll(profile: String, flow_id: u64, store: StoreState<'_>) -> Result<DevicePollResult, String> {
    let device_code = DEVICE_FLOWS.lock().unwrap().get(&flow_id).cloned().ok_or("device_expired")?;
    let poll = providers::device_poll_with(providers::GITHUB_LOGIN, &device_code);
    let token = match poll {
        Ok(providers::DevicePoll::Pending) => return Ok(DevicePollResult { account: None, interval: None }),
        Ok(providers::DevicePoll::SlowDown(interval)) => return Ok(DevicePollResult { account: None, interval: Some(interval) }),
        Ok(providers::DevicePoll::Token(token)) => token,
        Err(e) => {
            DEVICE_FLOWS.lock().unwrap().remove(&flow_id);
            return Err(e);
        }
    };
    DEVICE_FLOWS.lock().unwrap().remove(&flow_id);
    let account = link_account(&store, &profile, || providers::connect("github", "", &token))?;
    Ok(DevicePollResult { account: Some(account), interval: None })
}

/// Abandonne une connexion en cours.
#[tauri::command]
pub fn github_device_cancel(flow_id: u64) {
    DEVICE_FLOWS.lock().unwrap().remove(&flow_id);
}

/// Retire un compte du profil ; son token est oublié si aucun autre profil ne porte ce compte.
#[tauri::command]
pub fn disconnect_account(profile: String, account: String, store: StoreState<'_>) -> Result<(), String> {
    let mut s = store.lock().unwrap();
    let before = s.state.account_ids();
    let previous = s.state.profiles.clone();
    if let Some(p) = s.state.profiles.iter_mut().find(|p| p.id == profile) {
        p.accounts.retain(|a| a.id != account);
    }
    // Écriture en échec : le compte reste (l'interface l'affiche encore), avec son token.
    if let Err(e) = s.save() {
        s.state.profiles = previous;
        return Err(e);
    }
    sync_identities(&s.state);
    forget_tokens(&before, &s.state);
    Ok(())
}

/// Compte connecté à l'un des profils.
fn find_account(store: &StoreState<'_>, account: &str) -> Result<Account, String> {
    let s = store.lock().unwrap();
    s.state.profiles.iter().flat_map(|p| &p.accounts).find(|a| a.id == account).cloned().ok_or_else(|| "account_not_found".into())
}

/// Le token du compte est-il toujours valable ? (`token_missing`, `token_invalid`…)
#[tauri::command]
pub async fn check_account(account: String, store: StoreState<'_>) -> Result<Account, String> {
    // Hors du runtime async : lecture du trousseau et requête à l'API.
    let a = find_account(&store, &account)?;
    blocking(move || providers::check(&a)).await
}

/// Dépôts accessibles au compte (fenêtre de clone).
#[tauri::command]
pub async fn list_account_repos(account: String, store: StoreState<'_>) -> Result<providers::RepoList, String> {
    let a = find_account(&store, &account)?;
    blocking(move || providers::list_repos(&a)).await
}

/// Où le compte peut créer un dépôt (fenêtre « Publier »).
#[tauri::command]
pub async fn list_account_namespaces(account: String, store: StoreState<'_>) -> Result<Vec<providers::Namespace>, String> {
    let a = find_account(&store, &account)?;
    blocking(move || providers::list_namespaces(&a)).await
}

/// Crée un dépôt distant vide sur le compte (fenêtre « Publier ») ; renvoie ses adresses.
#[tauri::command]
pub async fn create_account_repo(account: String, repo: providers::NewRepo, store: StoreState<'_>) -> Result<providers::ProviderRepo, String> {
    let a = find_account(&store, &account)?;
    blocking(move || providers::create_repo(&a, &repo)).await
}

// --- Clone ----------------------------------------------------------------------

/// Clone `url` dans `parent/name` avec la clé SSH du profil `profile` ; l'interface reçoit
/// l'événement `clone-progress` pendant le clone. Renvoie la racine du nouveau dépôt (à ouvrir
/// avec `open_repo`). Le dossier parent est retenu par l'interface (`settings.cloneDir`).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn clone_repo(
    url: String,
    parent: String,
    name: String,
    profile: Option<String>,
    submodules: Option<bool>,
    shallow: Option<bool>,
    single_branch: Option<bool>,
    app: AppHandle,
) -> Result<String, String> {
    let options = crate::clone::CloneOptions { submodules: submodules.unwrap_or(false), shallow: shallow.unwrap_or(false), single_branch: single_branch.unwrap_or(false) };
    // Un clone peut durer des minutes : sur un fil à part, pas sur ceux du runtime async.
    tauri::async_runtime::spawn_blocking(move || {
        crate::clone::clone_with(&url, &parent, &name, profile.as_deref(), options, |progress| {
            let _ = app.emit("clone-progress", progress);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Arrête les commandes réseau en cours dans le dépôt (fetch, pull, push) ; elles échouent
/// avec `cancelled`.
#[tauri::command]
pub fn cancel_network(path: String) -> bool {
    crate::git::cancel_network(Path::new(&path))
}

/// Arrête le clone en cours ; il échoue avec `clone_cancelled`.
#[tauri::command]
pub fn cancel_clone() {
    crate::clone::cancel();
}

// --- Clés du profil sur ses comptes ----------------------------------------------

/// Clés du profil (enregistré) à mettre sur ses comptes : clé SSH, et clé de signature (SSH ou
/// GPG). Une clé illisible donne son erreur à la place.
fn local_keys(profile: &Profile) -> Vec<Result<providers::LocalKey, (providers::KeyKind, String)>> {
    use crate::git::Signing;
    use providers::{KeyKind, LocalKey};
    let ssh = |kind: KeyKind, path: &str| profiles::public_key(path).map(|(public, fpr)| LocalKey::ssh(kind, &public, &fpr)).map_err(|e| (kind, e));
    let mut keys = Vec::new();
    if let Some(path) = profile.ssh_key.as_deref().filter(|k| !k.trim().is_empty()) {
        keys.push(ssh(KeyKind::Auth, path));
    }
    match profile.signing() {
        Signing::Ssh(path) => keys.push(ssh(KeyKind::Signing, &path)),
        Signing::Gpg(wanted) => keys.push(
            crate::signing::gpg_keys()
                .and_then(|all| crate::signing::resolve_key(&all, wanted.as_deref(), &profile.user_email).ok_or_else(|| "gpg_key_not_found".to_string()))
                .and_then(|key| crate::signing::export_public(&key.fingerprint).map(|armored| LocalKey::gpg(&armored, &key.fingerprint)))
                .map_err(|e| (KeyKind::Gpg, e)),
        ),
        Signing::Config | Signing::Off => {}
    }
    keys
}

/// Profil enregistré et l'un de ses comptes.
fn profile_account(store: &StoreState<'_>, profile: &str, account: &str) -> Result<(Profile, Account), String> {
    let s = store.lock().unwrap();
    let p = s.state.profiles.iter().find(|p| p.id == profile).cloned().ok_or("no_profile")?;
    let a = p.accounts.iter().find(|a| a.id == account).cloned().ok_or("account_not_found")?;
    Ok((p, a))
}

/// Clés du profil et leur présence sur le compte.
#[tauri::command]
pub async fn account_keys(profile: String, account: String, store: StoreState<'_>) -> Result<Vec<providers::KeyEntry>, String> {
    let (p, a) = profile_account(&store, &profile, &account)?;
    blocking(move || {
        let keys = local_keys(&p);
        let ok: Vec<providers::LocalKey> = keys.iter().filter_map(|k| k.as_ref().ok().cloned()).collect();
        let mut found = if ok.is_empty() { Vec::new() } else { providers::key_entries(&a, &ok)? }.into_iter();
        Ok(keys
            .into_iter()
            .map(|k| match k {
                Ok(_) => found.next().expect("une entrée par clé lue"),
                Err((kind, e)) => providers::KeyEntry { kind, label: String::new(), present: false, error: Some(e) },
            })
            .collect())
    })
    .await
}

/// Ajoute au compte la clé `kind` ("auth" | "signing" | "gpg") du profil, nommée d'après le
/// profil et la machine.
#[tauri::command]
pub async fn add_account_key(profile: String, account: String, kind: String, store: StoreState<'_>) -> Result<(), String> {
    let kind = providers::KeyKind::parse(&kind)?;
    let (p, a) = profile_account(&store, &profile, &account)?;
    blocking(move || {
        let keys: Vec<providers::LocalKey> = local_keys(&p).into_iter().filter_map(Result::ok).collect();
        let key = keys.iter().find(|k| k.kind == kind).ok_or("key_not_found")?;
        let machine = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default();
        let title = if machine.trim().is_empty() { format!("GitGR · {}", p.name) } else { format!("GitGR · {} · {}", p.name, machine.trim()) };
        providers::add_key(&a, key, &keys, &title)
    })
    .await
}

// --- Avatars ---------------------------------------------------------------------

/// Token du compte `account`, seulement s'il est de l'instance `url` du provider `kind` : il
/// ne part jamais vers une autre adresse. Lu hors du runtime async : le trousseau peut être lent
/// à répondre (déverrouillage du Secret Service…).
async fn instance_token(store: &StoreState<'_>, account: Option<String>, kind: &str, url: &str) -> Option<String> {
    let id = instance_account(store, account, kind, url)?;
    blocking(move || Ok(crate::secrets::token(&id))).await.ok().flatten()
}

/// Identifiant du compte `account`, seulement s'il est de l'instance `url` du provider `kind`.
fn instance_account(store: &StoreState<'_>, account: Option<String>, kind: &str, url: &str) -> Option<String> {
    let id = account?;
    let found = store.lock().unwrap().state.profiles.iter().flat_map(|p| &p.accounts).find(|a| a.id == id).cloned()?;
    let same = providers::Kind::parse(kind).and_then(|k| providers::instance(k, url)).is_ok_and(|i| i.url == found.url && found.kind == kind);
    same.then_some(found.id)
}

/// Avatar du propriétaire `owner` (utilisateur, organisation, groupe) sur l'instance `url`, en
/// data URL. `account` : compte dont le token est joint (seulement s'il est de cette instance).
#[tauri::command]
pub async fn owner_avatar(kind: String, url: String, owner: String, account: Option<String>, store: StoreState<'_>) -> Result<Option<String>, String> {
    let token = instance_token(&store, account, &kind, &url).await;
    blocking(move || crate::avatars::owner_avatar(&kind, &url, &owner, token.as_deref())).await
}

/// Avatars des auteurs de commits (adresse en minuscules → data URL, ou `None`). `kind`, `url`
/// et `repo` (`propriétaire/nom`) : provider et dépôt du remote `origin`, s'il est connu ;
/// `account` : compte dont le token est joint.
#[tauri::command]
pub async fn author_avatars(
    kind: Option<String>,
    url: Option<String>,
    repo: Option<String>,
    account: Option<String>,
    emails: Vec<String>,
    store: StoreState<'_>,
) -> Result<HashMap<String, Option<String>>, String> {
    let token = match (&kind, &url) {
        (Some(k), Some(u)) => instance_token(&store, account, k, u).await,
        _ => None,
    };
    // Plusieurs téléchargements, parfois lents : sur un fil à part.
    tauri::async_runtime::spawn_blocking(move || {
        let kind = kind.as_deref().and_then(|k| providers::Kind::parse(k).ok());
        let ctx = match (kind, url.as_deref()) {
            (Some(kind), Some(url)) => Some(crate::avatars::RepoContext { kind, url, repo: repo.as_deref(), token: token.as_deref() }),
            _ => None,
        };
        crate::avatars::author_avatars(ctx.as_ref(), &emails).into_iter().collect()
    })
    .await
    .map_err(|e| e.to_string())
}

// --- Pull requests / merge requests -------------------------------------------

/// Token du compte `account` pour l'instance `url` du provider `kind` ; l'API de cette instance.
async fn pull_access(store: &StoreState<'_>, account: Option<String>, kind: &str, url: &str) -> Result<(providers::Kind, String, String), String> {
    let k = providers::Kind::parse(kind)?;
    let api = providers::instance(k, url)?.api;
    let id = instance_account(store, account, kind, url).ok_or("account_missing")?;
    // Hors du runtime async : le trousseau peut être lent à répondre.
    let token = blocking(move || crate::secrets::token(&id).ok_or_else(|| "token_missing".to_string())).await?;
    Ok((k, api, token))
}

/// Brouillon d'une PR / MR : commits de `source` absents de `target`, modèle du dépôt.
#[tauri::command]
pub async fn pull_draft(path: String, source: String, target: String, kind: Option<String>) -> Result<crate::pulls::PullDraft, String> {
    let kind = kind.as_deref().and_then(|k| providers::Kind::parse(k).ok());
    crate::pulls::draft(Path::new(&path), &source, &target, kind)
}

/// Commits d'une release (depuis le tag précédent), pour en écrire les notes.
#[tauri::command]
pub async fn release_draft(path: String, tag: String) -> Result<crate::releases::ReleaseDraft, String> {
    crate::releases::draft(Path::new(&path), &tag)
}

/// Le tag sur le remote : `absent`, `same` ou `other` (fenêtre « Créer la release »).
#[tauri::command]
pub async fn remote_tag(path: String, remote: String, tag: String) -> Result<String, String> {
    blocking(move || crate::releases::remote_tag(Path::new(&path), &remote, &tag).map(String::from)).await
}

/// Crée la release d'un tag (déjà poussé) sur le provider de l'instance `url`.
#[tauri::command]
pub async fn create_release(kind: String, url: String, account: Option<String>, request: crate::releases::NewRelease, store: StoreState<'_>) -> Result<crate::releases::CreatedRelease, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::releases::create(k, &api, &token, &request)).await
}

/// Releases du dépôt (section « Releases »), les plus récentes d'abord.
#[tauri::command]
pub async fn list_releases(kind: String, url: String, account: Option<String>, repo: String, store: StoreState<'_>) -> Result<Vec<crate::releases::ReleaseSummary>, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::releases::list(k, &api, &token, &repo)).await
}

/// Une release (vue de détail) ; `id` : numéro (GitHub) ou tag (GitLab).
#[tauri::command]
pub async fn release_detail(kind: String, url: String, account: Option<String>, repo: String, id: String, store: StoreState<'_>) -> Result<crate::releases::ReleaseDetail, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::releases::detail(k, &api, &token, &repo, &id)).await
}

/// Modifie une release (nom, notes, brouillon / pré-version) ; rend la release relue.
#[tauri::command]
pub async fn update_release(kind: String, url: String, account: Option<String>, repo: String, id: String, edit: crate::releases::ReleaseEdit, store: StoreState<'_>) -> Result<crate::releases::ReleaseDetail, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::releases::update(k, &api, &token, &repo, &id, &edit)).await
}

/// Supprime une release (le tag reste).
#[tauri::command]
pub async fn delete_release(kind: String, url: String, account: Option<String>, repo: String, id: String, store: StoreState<'_>) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::releases::delete(k, &api, &token, &repo, &id)).await
}

/// Dernières exécutions de CI du dépôt (`branch` : seulement celle-là).
#[tauri::command]
pub async fn ci_runs(kind: String, url: String, account: Option<String>, repo: String, branch: Option<String>, sha: Option<String>, store: StoreState<'_>) -> Result<Vec<crate::ci::CiRun>, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::runs(k, &api, &token, &repo, branch.as_deref(), sha.as_deref())).await
}

/// Relance les jobs en échec d'une exécution.
#[tauri::command]
pub async fn ci_retry(kind: String, url: String, account: Option<String>, repo: String, id: u64, store: StoreState<'_>) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::retry(k, &api, &token, &repo, id)).await
}

/// Jobs d'une exécution de CI, avec leurs étapes (GitHub).
#[tauri::command]
pub async fn ci_jobs(kind: String, url: String, account: Option<String>, repo: String, run: u64, store: StoreState<'_>) -> Result<Vec<crate::ci::CiJob>, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::jobs(k, &api, &token, &repo, run)).await
}

/// État d'une exécution (`run`) ou d'un job (`job`).
#[tauri::command]
pub async fn ci_state(kind: String, url: String, account: Option<String>, repo: String, run: Option<u64>, job: Option<u64>, store: StoreState<'_>) -> Result<crate::ci::CiStatus, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::state(k, &api, &token, &repo, job.or(run).unwrap_or(0), job.is_some())).await
}

/// Journal d'un job (la fin d'un très long journal).
#[tauri::command]
pub async fn ci_job_log(kind: String, url: String, account: Option<String>, repo: String, job: u64, store: StoreState<'_>) -> Result<crate::ci::CiLog, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::job_log(k, &api, &token, &repo, job)).await
}

/// Relance un job.
#[tauri::command]
pub async fn ci_retry_job(kind: String, url: String, account: Option<String>, repo: String, job: u64, store: StoreState<'_>) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::retry_job(k, &api, &token, &repo, job)).await
}

/// Lance un job manuel de GitLab.
#[tauri::command]
pub async fn ci_play_job(kind: String, url: String, account: Option<String>, repo: String, job: u64, store: StoreState<'_>) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::play_job(k, &api, &token, &repo, job)).await
}

/// Annule une exécution en cours.
#[tauri::command]
pub async fn ci_cancel(kind: String, url: String, account: Option<String>, repo: String, id: u64, store: StoreState<'_>) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::ci::cancel(k, &api, &token, &repo, id)).await
}

/// Workflows GitHub qui se lancent à la main, lus sur `branch` telle que sur `remote`.
#[tauri::command]
pub async fn ci_dispatch_workflows(path: String, remote: String, branch: String, kind: Option<String>) -> Result<Vec<crate::ci::DispatchWorkflow>, String> {
    // GitLab : les `spec:inputs` du `.gitlab-ci.yml`, en un seul « workflow ».
    let gitlab = kind.as_deref() == Some("gitlab");
    blocking(move || {
        Ok(if gitlab { crate::ci::gitlab_spec_inputs(Path::new(&path), &remote, &branch) } else { crate::ci::dispatch_workflows(Path::new(&path), &remote, &branch) })
    })
    .await
}

/// Lance un workflow (GitHub) ou un pipeline (GitLab) sur une branche.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ci_dispatch(kind: String, url: String, account: Option<String>, repo: String,
    workflow: String,
    git_ref: String,
    inputs: std::collections::BTreeMap<String, serde_json::Value>,
    variables: Option<std::collections::BTreeMap<String, String>>,
    store: StoreState<'_>,
) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    let variables = variables.unwrap_or_default();
    blocking(move || crate::ci::dispatch(k, &api, &token, &repo, &workflow, &git_ref, &inputs, &variables)).await
}

/// Issues du dépôt, ouvertes ou fermées (`assignee` : seulement celles de ce login).
#[tauri::command]
pub async fn list_issues(
    kind: String,
    url: String,
    account: Option<String>,
    repo: String,
    assignee: Option<String>,
    mentioned: Option<String>,
    closed: Option<bool>,
    store: StoreState<'_>,
) -> Result<Vec<crate::issues::IssueSummary>, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::issues::list(k, &api, &token, &repo, assignee.as_deref(), mentioned.as_deref(), closed.unwrap_or(false))).await
}

/// Une issue, avec ses commentaires.
#[tauri::command]
pub async fn issue_detail(kind: String, url: String, account: Option<String>, repo: String, number: u64, store: StoreState<'_>) -> Result<crate::issues::IssueDetail, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::issues::detail(k, &api, &token, &repo, number)).await
}

/// Commenter, fermer, rouvrir, s'assigner.
#[tauri::command]
pub async fn issue_action(kind: String, url: String, account: Option<String>, repo: String, number: u64, action: crate::issues::IssueAction, store: StoreState<'_>) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::issues::act(k, &api, &token, &repo, number, &action)).await
}

/// Crée une issue (avec ses assignés et étiquettes).
#[tauri::command]
pub async fn create_issue(kind: String, url: String, account: Option<String>, repo: String, issue: crate::issues::NewIssue, store: StoreState<'_>) -> Result<crate::issues::CreatedIssue, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::issues::create(k, &api, &token, &repo, &issue)).await
}

/// Modèles d'issue du dépôt (lus sur la branche par défaut de `remote`).
#[tauri::command]
pub async fn issue_templates(path: String, kind: String, remote: Option<String>) -> Result<Vec<crate::issues::IssueTemplate>, String> {
    let k = providers::Kind::parse(&kind)?;
    blocking(move || Ok(crate::issues::templates(Path::new(&path), k, remote.as_deref()))).await
}

/// Nom de branche proposé pour une issue.
#[tauri::command]
pub fn issue_branch_name(number: u64, title: String, prefix: String) -> String {
    crate::issues::branch_name(number, &title, &prefix)
}

/// Dépôt d'origine du fork `repo`, s'il en est un (cible proposée d'une PR / MR).
#[tauri::command]
pub async fn repo_parent(kind: String, url: String, repo: String, account: Option<String>, store: StoreState<'_>) -> Result<Option<crate::pulls::RepoParent>, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::pulls::repo_parent(k, &api, &repo, &token)).await
}

/// Branche par défaut du dépôt `repo` (`propriétaire/nom`) sur l'instance `url`.
#[tauri::command]
pub async fn remote_default_branch(kind: String, url: String, repo: String, account: Option<String>, store: StoreState<'_>) -> Result<String, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    tauri::async_runtime::spawn_blocking(move || crate::pulls::default_branch(k, &api, &repo, &token)).await.map_err(|e| e.to_string())?
}

/// Crée la PR / MR (ou renvoie celle qui existe déjà pour ces branches).
#[tauri::command]
pub async fn create_pull(kind: String, url: String, account: Option<String>, request: crate::pulls::NewPull, store: StoreState<'_>) -> Result<crate::pulls::Pull, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    tauri::async_runtime::spawn_blocking(move || crate::pulls::create(k, &api, &token, &request)).await.map_err(|e| e.to_string())?
}

/// Personnes et étiquettes du dépôt déjà en cache (ou celles des autres dépôts du même
/// propriétaire) ; rien n'est demandé au provider.
#[tauri::command]
pub async fn cached_pull_options(kind: String, url: String, repo: String) -> Result<Option<crate::pulls::PullOptions>, String> {
    let k = providers::Kind::parse(&kind)?;
    let url = providers::instance(k, &url)?.url;
    Ok(crate::pulls::cached_options(k, &url, &repo))
}

/// Relit les personnes et étiquettes du dépôt sur le provider, et les garde en cache.
#[tauri::command]
pub async fn refresh_pull_options(kind: String, url: String, repo: String, account: Option<String>, store: StoreState<'_>) -> Result<crate::pulls::PullOptions, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    let url = providers::instance(k, &url)?.url;
    tauri::async_runtime::spawn_blocking(move || crate::pulls::refresh_options(k, &api, &url, &repo, &token)).await.map_err(|e| e.to_string())?
}

// --- Suivi des PR / MR ---------------------------------------------------------

/// Lance un appel au provider hors du runtime async (requêtes bloquantes).
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// PR / MR ouvertes du dépôt `repo` sur l'instance `url`.
#[tauri::command]
pub async fn list_pulls(kind: String, url: String, repo: String, account: Option<String>, store: StoreState<'_>) -> Result<crate::pull_view::PullList, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::pull_view::list(k, &api, &token, &repo)).await
}

/// Détail d'une PR / MR : relectures, fils de discussion, checks, merge.
#[tauri::command]
pub async fn pull_detail(kind: String, url: String, repo: String, number: u64, account: Option<String>, store: StoreState<'_>) -> Result<crate::pull_view::PullDetail, String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::pull_view::detail(k, &api, &token, &repo, number)).await
}

/// Action sur une PR / MR (commentaire, relecture, merge…), lancée par un clic explicite.
#[tauri::command]
pub async fn pull_act(kind: String, url: String, repo: String, number: u64, account: Option<String>, action: crate::pull_view::PullAction, store: StoreState<'_>) -> Result<(), String> {
    let (k, api, token) = pull_access(&store, account, &kind, &url).await?;
    blocking(move || crate::pull_view::act(k, &api, &token, &repo, number, &action)).await
}

/// Récupère le commit de tête d'une PR / MR s'il manque (fork, branche pas encore récupérée), avec sa cible.
#[tauri::command]
pub async fn ensure_pull_head(path: String, remote: String, kind: String, number: u64, sha: String, target: String) -> Result<(), String> {
    let k = providers::Kind::parse(&kind)?;
    blocking(move || crate::pull_view::ensure_head(Path::new(&path), &remote, k, number, &sha, &target)).await
}

/// Fichiers modifiés par une PR / MR (depuis l'ancêtre commun avec `target`).
#[tauri::command]
pub async fn pull_files(path: String, target: String, head: String) -> Result<Vec<history::FileChange>, String> {
    crate::pull_view::files(Path::new(&path), &target, &head)
}

/// D'où comparer une PR / MR pour ne voir que ce qui a changé depuis la version `reviewed`.
#[tauri::command]
pub async fn pull_since(path: String, remote: String, target: String, reviewed: String, head: String) -> Result<crate::pull_view::Since, String> {
    blocking(move || crate::pull_view::since(Path::new(&path), &remote, &target, &reviewed, &head)).await
}

/// Empreinte des fichiers d'une PR / MR, pour savoir lesquels ont changé depuis qu'ils ont été vus.
#[tauri::command]
pub async fn pull_prints(path: String, target: String, head: String) -> Result<std::collections::HashMap<String, String>, String> {
    crate::pull_view::prints(Path::new(&path), &target, &head)
}

/// Fichiers d'une PR GitHub cochés « Viewed » par le compte.
#[tauri::command]
pub async fn pull_viewed(url: String, repo: String, number: u64, account: Option<String>, store: StoreState<'_>) -> Result<crate::pull_view::Viewed, String> {
    let (_, api, token) = pull_access(&store, account, "github", &url).await?;
    blocking(move || crate::pull_view::viewed(&api, &token, &repo, number)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn set_pull_viewed(url: String, repo: String, number: u64, account: Option<String>, sha: String, file: String, viewed: bool, store: StoreState<'_>) -> Result<(), String> {
    let (_, api, token) = pull_access(&store, account, "github", &url).await?;
    blocking(move || crate::pull_view::set_viewed(&api, &token, &repo, number, &sha, &file, viewed)).await
}

/// Ancêtre commun de la cible et de la tête d'une PR / MR (avant des fichiers dans le diff).
#[tauri::command]
pub async fn pull_base(path: String, target: String, head: String) -> Result<String, String> {
    crate::pull_view::base(Path::new(&path), &target, &head)
}

#[tauri::command]
pub async fn pull_file_diff(
    path: String,
    target: String,
    head: String,
    file: String,
    old_file: Option<String>,
    ignore_ws: Option<bool>,
    full: Option<bool>,
) -> Result<FileDiff, String> {
    crate::pull_view::file_diff(Path::new(&path), &target, &head, &file, old_file.as_deref(), ignore_ws.unwrap_or(false), full.unwrap_or(false))
}

/// Passe sur la branche d'une PR / MR (créée au besoin) ; renvoie le nom de la branche locale.
#[tauri::command]
pub async fn checkout_pull(path: String, remote: String, kind: String, number: u64, branch: String, fork: bool, auto_stash: bool) -> Result<(OpResult, String), String> {
    let k = providers::Kind::parse(&kind)?;
    blocking(move || crate::pull_view::checkout(Path::new(&path), &remote, k, number, &branch, fork, auto_stash)).await
}

/// Images des personnes (adresses données par l'API) en data URL ; `None` : pas d'image.
#[tauri::command]
pub async fn person_avatars(kind: String, url: String, account: Option<String>, urls: Vec<String>, store: StoreState<'_>) -> Result<HashMap<String, Option<String>>, String> {
    let k = providers::Kind::parse(&kind)?;
    let inst = providers::instance(k, &url)?.url;
    let token = instance_token(&store, account, &kind, &url).await;
    blocking(move || Ok(crate::avatars::image_avatars(k, &inst, token.as_deref(), &urls).into_iter().collect())).await
}

// --- Notifications ----------------------------------------------------------------

/// Compte enregistré (dans n'importe quel profil) et son token.
/// À appeler hors du runtime async (`blocking`) : le trousseau peut être lent à répondre.
fn account_token(account: &providers::Account) -> Result<String, String> {
    crate::secrets::token(&account.id).ok_or_else(|| "token_missing".to_string())
}

/// Notifications du compte ; `changed: false` si rien n'a bougé depuis la lecture précédente.
#[tauri::command]
pub async fn poll_notifications(account: String, store: StoreState<'_>) -> Result<crate::notifications::Poll, String> {
    let a = find_account(&store, &account)?;
    blocking(move || crate::notifications::poll(&a, &account_token(&a)?)).await
}

/// Marque comme lue chez le provider une notification (`id`), ou toutes (`None`).
#[tauri::command]
pub async fn mark_notification_read(account: String, id: Option<String>, store: StoreState<'_>) -> Result<(), String> {
    let a = find_account(&store, &account)?;
    blocking(move || crate::notifications::mark_read(&a, &account_token(&a)?, id.as_deref())).await
}

#[tauri::command]
pub async fn notifications_seen() -> Result<Vec<String>, String> {
    Ok(crate::notifications::seen())
}

#[tauri::command]
pub async fn add_notifications_seen(keys: Vec<String>) -> Result<(), String> {
    crate::notifications::add_seen(&keys)
}

// ---------------------------------------------------------------------------
// Serveur MCP (cf. mcp.rs)
// ---------------------------------------------------------------------------

/// L'interface écoute les appels des agents (`mcp-call`).
#[tauri::command]
pub fn mcp_ready() {
    crate::mcp::READY.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Ce que l'appel d'un agent peut faire (cf. agent_rules.rs).
#[tauri::command]
pub async fn agent_check(rules: Rules, tool: String, args: serde_json::Value) -> Result<Gate, String> {
    tauri::async_runtime::spawn_blocking(move || crate::agent_rules::check(&rules, &tool, &args)).await.map_err(|e| e.to_string())
}

/// Issue d'un appel, rendue par l'interface : notée au journal, puis envoyée à l'agent (s'il
/// l'attend encore). Rend l'entrée du journal.
#[tauri::command]
pub async fn mcp_reply(id: u64, call: Ended, root: Option<String>, outcome: Outcome) -> Result<Option<serde_json::Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (result, entry) = crate::agent_rules::finish(&call, root.as_deref(), &outcome);
        if let (Some(dir), Some(root)) = (crate::mcp::config_dir(), root.as_deref()) {
            crate::agent_review::note(&dir, Path::new(root), &call, &outcome);
        }
        crate::mcp::deliver(id, result);
        entry
    })
    .await
    .map_err(|e| e.to_string())
}

/// Progression d'un appel en cours, relayée à l'agent (`notifications/progress`).
#[tauri::command]
pub fn mcp_progress(id: u64, message: String) -> bool {
    crate::mcp::progress(id, message)
}

/// Outil de lecture d'un agent, dans le dépôt `root` (autorisation vérifiée avant, par `agent_check`).
#[tauri::command]
pub async fn mcp_read(root: String, tool: String, args: serde_json::Value) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || crate::mcp::read_tool(Path::new(&root), &tool, &args))
        .await
        .map_err(|e| e.to_string())?
}

// Outils PR / CI des agents (cf. agent_forge.rs) : après `agent_check`, et la confirmation s'il en faut une.

/// Lance un outil d'agent hors du runtime async (git et requêtes bloquantes).
async fn agent_blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, Refusal> + Send + 'static) -> Result<T, Refusal> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| Refusal::from(e.to_string()))?
}

/// Attend qu'un relais d'agent qui écrivait déjà dans ce dépôt avant l'ouverture de l'app ait
/// fini (cf. agent_alone.rs) ; 2 min au plus, ensuite les verrous de git suffisent.
#[tauri::command]
pub async fn agent_repo_free(path: String) -> Result<(), String> {
    let wait = move || {
        if let Some(dir) = crate::mcp::config_dir() {
            crate::locks::wait_free(&dir, Path::new(&path), std::time::Duration::from_secs(120));
        }
    };
    tauri::async_runtime::spawn_blocking(wait).await.map_err(|e| e.to_string())
}

/// Actions d'agents faites GitGR fermé et encore annulables (cf. agent_undo.rs).
#[tauri::command]
pub async fn agent_undo_left(path: String) -> Result<Vec<crate::agent_undo::Entry>, String> {
    blocking(move || crate::mcp::config_dir().map_or(Ok(vec![]), |dir| crate::agent_undo::read(&dir, Path::new(&path)))).await
}

/// Commits des agents pas encore relus (cf. agent_review.rs).
#[tauri::command]
pub async fn agent_review(path: String) -> Result<Vec<crate::agent_review::Batch>, String> {
    blocking(move || crate::mcp::config_dir().map_or(Ok(vec![]), |dir| crate::agent_review::batches(&dir, Path::new(&path)))).await
}

#[tauri::command]
pub async fn agent_reviewed(path: String, shas: Vec<String>, reviewed: bool) -> Result<(), String> {
    blocking(move || crate::mcp::config_dir().map_or(Ok(()), |dir| crate::agent_review::mark(&dir, Path::new(&path), &shas, reviewed))).await
}

/// Écriture Git que ferait un outil d'agent, à confirmer s'il le faut (cf. agent_write.rs).
#[tauri::command]
pub async fn agent_write_plan(root: String, tool: String, args: serde_json::Value, prefs: Prefs) -> Result<WritePlan, Refusal> {
    agent_blocking(move || crate::agent_write::plan(Path::new(&root), &tool, &args, &prefs)).await
}

#[tauri::command]
pub async fn agent_write_run(root: String, action: Write) -> Result<Written, Refusal> {
    agent_blocking(move || crate::agent_write::run(Path::new(&root), &action)).await
}

/// `pulls`, `ci_runs`, `ci_jobs`, `ci_log`.
#[tauri::command]
pub async fn agent_forge_read(root: String, tool: String, args: serde_json::Value) -> Result<serde_json::Value, Refusal> {
    agent_blocking(move || crate::agent_forge::read(Path::new(&root), &tool, &args)).await
}

/// `ci_wait` pour l'appel `id`, à qui il reste `left_ms` ; `None` si arrêté (`agent_ci_stop`).
#[tauri::command]
pub async fn agent_ci_wait(id: u64, root: String, args: serde_json::Value, left_ms: u64) -> Result<Option<serde_json::Value>, Refusal> {
    let left = std::time::Duration::from_millis(left_ms);
    agent_blocking(move || {
        crate::agent_forge::wait(id, Path::new(&root), &args, left, |message| {
            crate::mcp::progress(id, message.to_string());
        })
    })
    .await
}

/// Arrête l'attente de l'appel `id` (annulé par l'agent, accès coupé).
#[tauri::command]
pub fn agent_ci_stop(id: u64) {
    crate::agent_forge::stop_wait(id);
}

/// Ce que ferait `ci_retry`, `ci_play`, `ci_cancel` ou `ci_dispatch`, à confirmer.
#[tauri::command]
pub async fn agent_ci_plan(root: String, tool: String, args: serde_json::Value) -> Result<CiPlan, Refusal> {
    agent_blocking(move || crate::agent_forge::ci_plan(Path::new(&root), &tool, &args)).await
}

#[tauri::command]
pub async fn agent_ci_run(plan: CiPlan) -> Result<serde_json::Value, Refusal> {
    agent_blocking(move || crate::agent_forge::run_ci(plan)).await
}

/// PR / MR que `create_pull` ouvrirait, et le push à faire avant.
#[tauri::command]
pub async fn agent_pull_plan(root: String, args: serde_json::Value) -> Result<PullPlan, Refusal> {
    agent_blocking(move || crate::agent_forge::pull_plan(Path::new(&root), &args)).await
}

#[tauri::command]
pub async fn agent_pull_create(plan: PullPlan) -> Result<serde_json::Value, Refusal> {
    agent_blocking(move || crate::agent_forge::create_pull(&plan)).await
}

/// Commande à donner à l'agent : cet exécutable, avec l'argument `mcp`.
#[tauri::command]
pub fn mcp_command() -> Option<String> {
    std::env::current_exe().ok().map(|p| p.to_string_lossy().to_string())
}

/// Journal des agents, la plus ancienne entrée d'abord.
#[tauri::command]
pub async fn agents_log() -> Vec<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(crate::mcp::read_log).await.unwrap_or_default()
}

/// Journal tel que les agents peuvent le lire (ressource `gitgr://activity`).
#[tauri::command]
pub async fn agents_activity(rules: Rules) -> Result<serde_json::Value, Refusal> {
    agent_blocking(move || crate::agent_rules::activity(&rules)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_info_names_the_system() {
        let info = read_system_info();
        assert!(!info.os.trim().is_empty());
        assert_eq!(info.arch, std::env::consts::ARCH);
    }
}
