//! Point d'entrée de l'application GitGR (côté Rust).
//!
//! - `git`      : appels au binaire `git` et lecture de son résultat.
//! - `history`  : historique (log, refs, détails, diff) pour le graphe.
//! - `worktree` : copie de travail (status, indexation, commit).
//! - `clone`    : cloner un dépôt (URL ou dépôt d'un compte), progression, annulation.
//! - `branches` : checkout (auto-stash), branches, fetch / pull / push, stash pop.
//! - `watch`    : surveillance du dépôt actif (modifications faites ailleurs).
//! - `remotes`  : remotes du dépôt et profil de chacun (clé SSH par hôte, config ssh générée).
//! - `profiles` : clés SSH des profils (lecture, génération) ; l'identité est injectée par `git`.
//! - `providers`: comptes GitHub / GitLab (token personnel vérifié auprès de l'API).
//! - `avatars`  : avatars des propriétaires de dépôts (API du provider, cache sur disque).
//! - `secrets`  : trousseau de l'OS (phrases de passe des clés, tokens des comptes).
//! - `signing`  : clés GPG (signature des commits, injectée par `git`).
//! - `askpass`  : l'exécutable répond à ssh (phrase de passe) quand ssh le lance.
//! - `credential`: l'exécutable répond à git (token du compte) pour un remote HTTPS.
//! - `mcp`      : serveur MCP des agents (relais `GitGR mcp`, canal nommé, outils de lecture).
//! - `agent_alone`: appels d'agents GitGR fermé, faits par le relais.
//! - `locks`    : verrous entre l'app et les relais d'agents (dépôt, journal).
//! - `agent_rules`: règles des agents (accès, niveaux, messages, journal).
//! - `agent_review`: commits des agents à relire.
//! - `agent_undo`: actions d'agents faites GitGR fermé, à annuler depuis l'app.
//! - `agent_write`: écritures Git des agents (commit, push, pull, merge…).
//! - `agent_forge`: outils PR / MR et CI des agents (remote, compte, requête, réponse).
//! - `store`    : état persistant de l'app (dépôts connus, onglets, réglages).
//! - `trust`    : réglages d'un dépôt inconnu qui lanceraient une commande.
//! - `commands` : fonctions exposées au frontend via `invoke()`.

pub mod askpass;
pub mod channel;
pub mod credential;
pub mod mcp;
mod agent_alone;
mod agent_forge;
mod agent_review;
mod agent_rules;
mod agent_undo;
mod agent_write;
mod avatars;
mod bisect;
mod ci;
mod branches;
mod clone;
mod commands;
mod editor;
mod git;
mod issues;
mod history;
mod lfs;
mod locks;
mod links;
mod submodule;
mod icons;
mod lost;
mod patch;
mod precheck;
mod profiles;
mod notifications;
mod pull_view;
mod pulls;
mod rebase;
mod releases;
mod providers;
mod remotes;
mod repo_profile;
mod secrets;
mod signing;
mod store;
mod trust;
mod watch;
mod worktree;
mod worktrees;

use std::sync::Mutex;
use tauri::Manager;
use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};
use tauri_plugin_window_state::StateFlags;

/// Une seule instance : relancer GitGR (ou ouvrir un lien `gitgr://`) ramène la fenêtre ouverte,
/// à qui le lien est passé. Pas en mode debug ni sous les tests de l'app compilée
/// (`GITGR_CONFIG_DIR`), qui tournent à côté du GitGR installé.
fn single_instance<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    if cfg!(debug_assertions) || std::env::var_os("GITGR_CONFIG_DIR").is_some() {
        return tauri::plugin::Builder::new("no-single-instance").build();
    }
    tauri_plugin_single_instance::init(|app, _argv, _cwd| links::focus(app))
}

/// Crée la fenêtre principale décrite dans tauri.conf.json (`"create": false` : pas
/// automatiquement, pour pouvoir régler WebView2 ici).
///
/// Build de debug sous Windows avec `GITGR_DEVTOOLS_PORT` : WebView2 ouvre son port de
/// débogage (CDP), pour piloter l'app dans les tests (e2e-app/). La variable
/// `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` n'est pas fiable pour ça (ignorée sur les runners
/// de GitHub). Jamais dans une version release : le port donnerait la main sur l'app.
fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let config = app.config().app.windows.iter().find(|w| w.label == "main").cloned().expect("fenêtre « main » dans tauri.conf.json");
    #[allow(unused_mut)]
    let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
    #[cfg(all(windows, debug_assertions))]
    if let Some(port) = std::env::var("GITGR_DEVTOOLS_PORT").ok().filter(|p| p.parse::<u16>().is_ok()) {
        // Fenêtre jamais montrée : les tests n'en font pas surgir une par lancement. Sans le calcul
        // d'occultation de Chromium, la page continue de se dessiner comme si elle était visible.
        let hidden = std::env::var_os("GITGR_HIDDEN_WINDOW").is_some();
        if hidden {
            builder = builder.visible(false).focused(false).skip_taskbar(true);
        }
        // Remplace les arguments par défaut de wry : on les remet.
        builder = builder.additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection{} --remote-debugging-port={port}",
            if hidden { ",CalculateNativeWinOcclusion" } else { "" }
        ));
    }
    // macOS : fenêtre native (boutons rouge / jaune / vert, plein écran, ombre) sous la barre
    // de l'app, qui passe en haut de la fenêtre ; ailleurs, la barre maison et ses boutons
    // (`decorations: false` de tauri.conf.json).
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            // Centrés dans la barre de 40 px de l'app. Chez tao, `y` n'est pas le haut des boutons :
            // la zone des boutons fait `y` + leur hauteur, et ils gardent leur place en bas de
            // cette zone. Avec 13, ils étaient centrés vers 9 pt (retour du 01/12, capture) ;
            // 24 les descend d'autant, vers le milieu de la barre (20 pt). À vérifier sur un Mac.
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 24.0));
    }
    builder.build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Hors Windows : PATH du shell de l'utilisateur pour git et ses hooks (cf. `login_path`).
    git::warm_login_path();
    let mut context = tauri::generate_context!();
    // `GITGR_CONFIG_DIR` (tests sur l'app compilée, cf. e2e-app/) remplace le dossier de
    // configuration, pour GitGR comme pour les plugins (état de la fenêtre).
    if let Some(dir) = std::env::var_os("GITGR_CONFIG_DIR") {
        context.config_mut().app.app_directories_override = Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            config: Some(dir.into()),
            ..Default::default()
        }));
    }
    tauri::Builder::default()
        .plugin(single_instance())
        // Liens `gitgr://` (schéma déclaré dans tauri.conf.json, enregistré par l'installateur).
        .plugin(tauri_plugin_deep_link::init())
        .manage(links::Pending::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // Mises à jour : manifeste `latest.json` de la dernière release GitHub, paquets signés
        // (clé publique dans tauri.conf.json). Vérification et installation lancées par
        // l'interface ; `process` pour redémarrer après l'installation.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Taille, position et état agrandi (ou plein écran) de la fenêtre, gardés d'une session
        // à l'autre (`.window-state.json` à côté de state.json, sauvé à la fermeture). La
        // visibilité et les décorations restent celles de tauri.conf.json.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN)
                .build(),
        )
        // Page rechargée : plus personne n'écoute les appels des agents tant que l'interface
        // ne l'a pas redit (`mcp_ready`) ; sinon un appel attendrait une réponse qui ne vient pas.
        .on_page_load(|_, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                mcp::READY.store(false, std::sync::atomic::Ordering::SeqCst);
                agent_forge::stop_all_waits();
            }
        })
        .setup(|app| {
            // Fichier d'état : %APPDATA%\fr.gitgr.app\state.json sous Windows,
            // ~/.config/fr.gitgr.app/state.json sous Linux (ou `GITGR_CONFIG_DIR`, cf. plus haut).
            let dir = app.path().app_config_dir()?;
            remotes::set_config_dir(dir.join("ssh"));
            secrets::set_index_file(dir.join("keyring-index.txt"));
            avatars::set_cache_dir(dir.join("avatars"));
            pulls::set_cache_dir(dir.join("pull-options"));
            notifications::set_seen_file(dir.join("notifications-seen.json"));
            icons::set_dir(dir.join("icons"));
            let store = store::Store::load(dir.clone());
            // Secrets : rangement choisi, canal des copies askpass / gestionnaire
            // d'identifiants, demandes à l'interface d'un secret qui manque en mémoire.
            secrets::set_storage(store.state.settings.secret_storage.as_deref().and_then(secrets::Storage::parse));
            if let Err(e) = channel::start(channel::answer_from_app) {
                eprintln!("canal des secrets indisponible : {e}");
            }
            let handle = app.handle().clone();
            secrets::set_prompter(move |event| {
                use tauri::Emitter;
                match event {
                    secrets::PromptEvent::Open(p) => handle.emit("secret-prompt", p).is_ok(),
                    secrets::PromptEvent::Close(id) => handle.emit("secret-prompt-closed", id).is_ok(),
                }
            });
            // Serveur MCP des agents : chaque appel passe à l'interface (`mcp-call`), qui répond
            // par `mcp_reply`. Agents désactivés dans les réglages : refusé ici.
            mcp::set_log_file(dir.join("agents.log"));
            let mcp_handle = app.handle().clone();
            let cancel_handle = app.handle().clone();
            if let Err(e) = mcp::start(
                &mcp::endpoint(&dir),
                move |call, progress| {
                    use tauri::Emitter;
                    let enabled = mcp_handle.try_state::<Mutex<store::Store>>().is_some_and(|st| {
                        st.lock().is_ok_and(|s| s.state.settings.extra.get("agentsEnabled").and_then(|v| v.as_bool()).unwrap_or(false))
                    });
                    if !enabled {
                        return agent_rules::tool_fail("disabled", None);
                    }
                    mcp::ask_ui(
                        call,
                        |id, call| {
                            mcp_handle
                                .emit("mcp-call", serde_json::json!({ "id": id, "client": call.client, "tool": call.tool, "args": call.args }))
                                .is_ok()
                        },
                        progress,
                    )
                },
                // Annulé par l'agent : l'interface arrête l'appel s'il en est encore temps.
                move |key| {
                    use tauri::Emitter;
                    if let Some(id) = mcp::cancel_key(key) {
                        let _ = cancel_handle.emit("mcp-cancel", id);
                    }
                },
            ) {
                eprintln!("serveur MCP indisponible : {e}");
            }
            // Icônes laissées par un état modifié à la main ou une version précédente.
            icons::prune(&store.state);
            commands::sync_identities(&store.state);
            app.manage(Mutex::new(store));
            app.manage(Mutex::new(watch::RepoWatcher::default()));
            create_main_window(app)?;
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                // AppImage : pas d'installateur pour déclarer le schéma.
                #[cfg(target_os = "linux")]
                let _ = app.deep_link().register_all();
                // GitGR lancé par un lien ; ensuite, liens ouverts pendant qu'il tourne (passés
                // par une seconde instance sous Windows et Linux, par le système sous macOS).
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    links::receive(app.handle(), urls.into_iter().map(|u| u.to_string()));
                }
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |e| links::receive(&handle, e.urls().into_iter().map(|u| u.to_string())));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::git_info,
            commands::install_kind,
            commands::system_info,
            commands::get_state,
            commands::open_repo,
            commands::find_repos,
            commands::default_branch,
            commands::init_repo,
            commands::forget_repo,
            commands::rename_repo,
            commands::set_repo_color,
            commands::set_repo_icon,
            commands::read_icon_source,
            commands::save_icon,
            commands::icon_data,
            commands::set_groups,
            commands::set_session,
            commands::set_settings,
            commands::secret_storage_info,
            commands::set_secret_storage,
            commands::answer_secret_prompt,
            commands::set_repo_ui,
            links::take_links,
            commands::repo_summary,
            commands::repo_log,
            commands::repo_refs,
            commands::commit_details,
            commands::commit_diff,
            commands::range_changes,
            commands::range_diff,
            commands::compare_files,
            commands::reflog,
            commands::lost_work,
            commands::stash_store,
            commands::list_issues,
            commands::issue_detail,
            commands::issue_action,
            commands::issue_branch_name,
            commands::create_issue,
            commands::issue_templates,
            commands::ci_runs,
            commands::ci_retry,
            commands::ci_jobs,
            commands::ci_state,
            commands::ci_job_log,
            commands::ci_retry_job,
            commands::ci_play_job,
            commands::ci_cancel,
            commands::ci_dispatch_workflows,
            commands::ci_dispatch,
            commands::file_commits,
            commands::ref_commits,
            commands::cherry_pick_to_branch,
            commands::commit_signature,
            commands::rebase_plan,
            commands::interactive_rebase,
            commands::release_draft,
            commands::remote_tag,
            commands::repo_parent,
            commands::create_release,
            commands::list_releases,
            commands::release_detail,
            commands::update_release,
            commands::delete_release,
            commands::conflict_sides,
            commands::conflict_side_diff,
            commands::resolve_conflict_with,
            commands::forget_resolution,
            commands::list_worktrees,
            commands::suggest_worktree_dir,
            commands::add_worktree,
            commands::remove_worktree,
            commands::prune_worktrees,
            commands::lock_worktree,
            commands::unlock_worktree,
            commands::bisect_state,
            commands::bisect_mark,
            commands::bisect_reset,
            commands::bisect_run,
            commands::bisect_cancel,
            commands::repo_authors,
            commands::author_commits,
            commands::blob_preview,
            commands::lfs_info,
            commands::lfs_pull,
            commands::lfs_untrack,
            commands::lfs_locks,
            commands::lfs_lock,
            commands::lfs_unlock,
            commands::lfs_track,
            commands::list_submodules,
            commands::update_submodules,
            commands::submodule_log,
            commands::add_submodule,
            commands::remove_submodule,
            commands::set_submodule_url,
            commands::set_submodule_branch,
            commands::submodule_branch,
            commands::submodule_parent,
            commands::search_changes,
            commands::search_files,
            commands::file_history,
            commands::conflict_versions,
            commands::commit_identity,
            commands::resolve_conflict,
            commands::blame,
            commands::reset_to,
            commands::cherry_pick,
            commands::inspect_patch,
            commands::apply_patch,
            commands::export_patch,
            commands::revert,
            commands::squash,
            commands::reword,
            commands::fixup,
            commands::fixup_rebase,
            commands::fixup_targets,
            commands::work_status,
            commands::work_diff,
            commands::stage_files,
            commands::unstage_files,
            commands::stage_all,
            commands::unstage_all,
            commands::discard_files,
            commands::discard_all,
            commands::open_repo_file,
            commands::open_in_editor,
            commands::add_to_gitignore,
            commands::untrack_file,
            commands::stash_all,
            commands::stage_lines,
            commands::discard_lines,
            commands::commit,
            commands::staged_findings,
            commands::head_message,
            commands::checkout,
            commands::checkout_remote,
            commands::checkout_detached,
            commands::create_branch,
            commands::rename_branch,
            commands::delete_branch,
            commands::delete_remote_branch,
            commands::create_tag,
            commands::delete_tag,
            commands::push_tag,
            commands::delete_remote_tag,
            commands::fetch,
            commands::pull,
            commands::pull_from,
            commands::push,
            commands::push_branch,
            commands::fast_forward_branch,
            commands::set_upstream,
            commands::merge_branch,
            commands::move_branch,
            commands::set_branch_tip,
            commands::rebase_onto,
            commands::stack,
            commands::stack_exit,
            commands::unstack,
            commands::stack_below,
            commands::stack_behind,
            commands::restack,
            commands::add_remote,
            commands::rename_remote,
            commands::set_remote_url,
            commands::remove_remote,
            commands::stash_pop,
            commands::list_stashes,
            commands::stash_apply,
            commands::stash_drop,
            commands::stash_conflicts,
            commands::forecast,
            commands::fetch_remote,
            commands::unshallow,
            commands::stash_restore_file,
            commands::stash_branch,
            commands::stash_changes,
            commands::stash_files,
            commands::stash_rename,
            commands::abort_operation,
            commands::continue_operation,
            commands::watch_repo,
            commands::set_profiles,
            commands::set_repo_profiles,
            commands::adopt_repo,
            commands::expected_profile,
            commands::home_dir,
            commands::ssh_key_info,
            commands::generate_ssh_key,
            commands::apply_identity,
            commands::set_key_passphrase,
            commands::gpg_keys,
            commands::connect_account,
            commands::disconnect_account,
            commands::check_account,
            commands::list_account_repos,
            commands::list_account_namespaces,
            commands::create_account_repo,
            commands::clone_repo,
            commands::cancel_clone,
            commands::cancel_network,
            commands::account_keys,
            commands::add_account_key,
            commands::owner_avatar,
            commands::author_avatars,
            commands::pull_draft,
            commands::remote_default_branch,
            commands::create_pull,
            commands::cached_pull_options,
            commands::refresh_pull_options,
            commands::list_pulls,
            commands::pull_detail,
            commands::pull_act,
            commands::ensure_pull_head,
            commands::pull_files,
            commands::pull_base,
            commands::pull_since,
            commands::pull_prints,
            commands::pull_viewed,
            commands::set_pull_viewed,
            commands::pull_file_diff,
            commands::checkout_pull,
            commands::person_avatars,
            commands::poll_notifications,
            commands::mark_notification_read,
            commands::notifications_seen,
            commands::add_notifications_seen,
            commands::github_device_start,
            commands::github_device_poll,
            commands::github_device_cancel,
            commands::mcp_ready,
            commands::mcp_reply,
            commands::mcp_progress,
            commands::mcp_read,
            commands::mcp_command,
            commands::agent_forge_read,
            commands::agent_ci_wait,
            commands::agent_ci_stop,
            commands::agent_ci_plan,
            commands::agent_ci_run,
            commands::agent_pull_plan,
            commands::agent_pull_create,
            commands::agents_log,
            commands::agents_activity,
            commands::agent_check,
            commands::agent_repo_free,
            commands::agent_undo_left,
            commands::agent_review,
            commands::agent_reviewed,
            commands::agent_write_plan,
            commands::agent_write_run,
        ])
        .run(context)
        .expect("error while running tauri application");
}
