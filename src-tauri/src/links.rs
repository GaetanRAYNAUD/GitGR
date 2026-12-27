//! Liens GitGR (`gitgr://open/…`, cf. src/lib/links.ts) : reçus du système (au lancement, ou
//! par une seconde instance qui les passe à la première), gardés jusqu'à ce que l'interface les
//! lise (`take_links`), et annoncés par l'événement `open-link`.

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Liens reçus que l'interface n'a pas encore lus (elle peut ne pas écouter encore, au lancement).
#[derive(Default)]
pub struct Pending(Mutex<Vec<String>>);

/// Un lien GitGR ? Les autres arguments d'une seconde instance (chemins…) sont ignorés.
pub fn is_link(url: &str) -> bool {
    url.len() <= 2048 && url.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("gitgr://"))
}

/// Garde les liens GitGR de `urls`, prévient l'interface et met la fenêtre devant.
pub fn receive<R: Runtime>(app: &AppHandle<R>, urls: impl IntoIterator<Item = String>) {
    let urls: Vec<String> = urls.into_iter().filter(|u| is_link(u)).collect();
    if urls.is_empty() {
        return;
    }
    if let Some(p) = app.try_state::<Pending>() {
        if let Ok(mut list) = p.0.lock() {
            list.extend(urls);
        }
    }
    let _ = app.emit("open-link", ());
    focus(app);
}

/// Fenêtre principale ramenée devant (seconde instance lancée, lien ouvert).
pub fn focus<R: Runtime>(app: &AppHandle<R>) {
    // Tests sur la vraie app : la fenêtre reste cachée (cf. `create_main_window`).
    #[cfg(debug_assertions)]
    if std::env::var_os("GITGR_HIDDEN_WINDOW").is_some() {
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Liens reçus depuis le dernier appel.
#[tauri::command]
pub fn take_links(pending: tauri::State<'_, Pending>) -> Vec<String> {
    pending.0.lock().map(|mut l| std::mem::take(&mut *l)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seuls_les_liens_gitgr() {
        assert!(is_link("gitgr://open/github/github.com/o/r/-/pull/1"));
        assert!(is_link("GITGR://open/x"));
        assert!(!is_link("C:\\depot"));
        assert!(!is_link("https://github.com"));
        assert!(!is_link("gitgr:"));
        assert!(!is_link(&format!("gitgr://{}", "a".repeat(3000))));
    }
}
