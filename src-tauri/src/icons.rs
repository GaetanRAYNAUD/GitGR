//! Icônes d'onglet choisies pour un dépôt ou un groupe : une image locale ou l'avatar du dépôt,
//! réduite par l'interface puis **copiée dans le dossier de GitGR** (`icons/` à côté de
//! state.json). L'état ne garde que le nom du fichier copié : l'image d'origine (Téléchargements,
//! Documents…) peut être déplacée ou supprimée sans que l'icône disparaisse.
//!
//! Fichiers nommés d'après leur contenu (`<empreinte>.png`) : la même image choisie pour deux
//! onglets n'est écrite qu'une fois. Ceux qu'aucun dépôt ni groupe n'utilise sont effacés
//! ([`prune`]) après chaque changement et au démarrage.

use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::store::AppState;

static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Taille maximale d'une image choisie (avant réduction par l'interface).
const MAX_SOURCE: u64 = 20 * 1024 * 1024;
/// Taille maximale d'une icône enregistrée (déjà réduite : quelques Ko d'habitude).
const MAX_ICON: usize = 512 * 1024;
const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Dossier des icônes (dans le dossier de config de l'app).
pub fn set_dir(dir: PathBuf) {
    let _ = DIR.set(dir);
}

fn dir() -> Result<&'static PathBuf, String> {
    DIR.get().ok_or_else(|| "icons_unavailable".to_string())
}

/// Nom de fichier d'icône valide : `<16 chiffres hexadécimaux>.png`, rien d'autre (pas de
/// chemin, pas de `..`).
pub fn valid_name(name: &str) -> bool {
    name.strip_suffix(".png").is_some_and(|h| h.len() == 16 && h.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
}

/// Type MIME d'une image d'après son début ; `None` : pas une image que la WebView sait lire.
fn sniff(bytes: &[u8], path: &Path) -> Option<&'static str> {
    let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    if bytes.starts_with(PNG_MAGIC) {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else if bytes.starts_with(b"\0\0\x01\0") {
        Some("image/x-icon")
    } else if ext == "svg" && String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).contains("<svg") {
        Some("image/svg+xml")
    } else {
        None
    }
}

/// Image choisie par l'utilisateur, en data URL, pour que l'interface la réduise. Refusée si ce
/// n'est pas une image (`icon_not_image`) ou si elle est trop lourde (`icon_too_big`).
pub fn read_source(path: &Path) -> Result<String, String> {
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_SOURCE {
        return Err("icon_too_big".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mime = sniff(&bytes, path).ok_or_else(|| "icon_not_image".to_string())?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)))
}

/// Enregistre une icône réduite (PNG en data URL ou en base64) dans le dossier des icônes ;
/// renvoie le nom du fichier, à garder dans l'état.
pub fn save(data: &str) -> Result<String, String> {
    save_in(dir()?, data)
}

fn save_in(dir: &Path, data: &str) -> Result<String, String> {
    let b64 = data.strip_prefix("data:image/png;base64,").unwrap_or(data);
    let bytes = STANDARD.decode(b64.trim()).map_err(|_| "icon_not_image".to_string())?;
    if !bytes.starts_with(PNG_MAGIC) {
        return Err("icon_not_image".into());
    }
    if bytes.len() > MAX_ICON {
        return Err("icon_too_big".into());
    }
    let name = {
        use sha1::{Digest, Sha1};
        let hash = Sha1::digest(&bytes);
        format!("{}.png", hash.iter().take(8).map(|b| format!("{b:02x}")).collect::<String>())
    };
    let file = dir.join(&name);
    if !file.exists() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        // Écrite à côté puis renommée : jamais une icône à moitié écrite.
        let tmp = dir.join(format!("{name}.tmp"));
        std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    }
    let mut unrecorded = UNRECORDED.lock().unwrap_or_else(|e| e.into_inner());
    if !unrecorded.contains(&name) {
        unrecorded.push(name.clone());
    }
    Ok(name)
}

/// Une icône enregistrée, en data URL ; `None` si le fichier n'existe plus.
pub fn data(name: &str) -> Result<Option<String>, String> {
    if !valid_name(name) {
        return Err("icon_bad_name".into());
    }
    Ok(std::fs::read(dir()?.join(name)).ok().map(|b| format!("data:image/png;base64,{}", STANDARD.encode(b))))
}

/// Icônes utilisées par les dépôts et les groupes.
fn used(state: &AppState) -> HashSet<&str> {
    state.repos.iter().filter_map(|r| r.icon.as_deref()).chain(state.groups.iter().filter_map(|g| g.icon.as_deref())).collect()
}

/// Icônes enregistrées que l'état ne note pas encore : `save_icon` les écrit avant que
/// `set_repo_icon` / `set_groups` les notent, un nettoyage entre les deux les perdrait. Une icône
/// en sort dès qu'un dépôt ou un groupe l'utilise.
static UNRECORDED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Efface les icônes qu'aucun dépôt ni groupe n'utilise plus (sauf celles qu'on vient
/// d'enregistrer). Seuls les fichiers au format des icônes sont touchés.
pub fn prune(state: &AppState) {
    if let Some(dir) = DIR.get() {
        prune_in(dir, state);
    }
}

fn prune_in(dir: &Path, state: &AppState) {
    let keep = used(state);
    let mut unrecorded = UNRECORDED.lock().unwrap_or_else(|e| e.into_inner());
    unrecorded.retain(|n| !keep.contains(n.as_str()));
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if valid_name(&name) && !keep.contains(name.as_str()) && !unrecorded.contains(&name) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{RepoEntry, RepoGroup};

    /// PNG 1×1 transparent.
    const TINY: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("gitgr-icons-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names_are_hex_png_only() {
        assert!(valid_name("0123456789abcdef.png"));
        assert!(!valid_name("0123456789ABCDEF.png"));
        assert!(!valid_name("../0123456789abcd.png"));
        assert!(!valid_name("0123456789abcdef.svg"));
        assert!(!valid_name("state.json"));
    }

    #[test]
    fn saved_once_by_content_and_pruned_when_unused() {
        let d = tmp("save");
        let a = save_in(&d, &format!("data:image/png;base64,{TINY}")).unwrap();
        assert_eq!(save_in(&d, TINY).unwrap(), a);
        assert!(valid_name(&a) && d.join(&a).exists());
        assert_eq!(save_in(&d, "data:image/png;base64,aGVsbG8=").unwrap_err(), "icon_not_image");

        // Pas encore notée dans l'état : un nettoyage la garde.
        let mut state = AppState::default();
        prune_in(&d, &state);
        assert!(d.join(&a).exists());
        // Utilisée par un groupe : gardée ; plus par personne : effacée. Les autres fichiers restent.
        std::fs::write(d.join("autre.txt"), "x").unwrap();
        state.groups.push(RepoGroup { id: "g".into(), name: "g".into(), icon: Some(a.clone()), ..Default::default() });
        prune_in(&d, &state);
        assert!(d.join(&a).exists());
        state.groups.clear();
        state.repos.push(RepoEntry { path: "/r".into(), name: "r".into(), last_opened: 0, alias: None, color: None, icon: None });
        prune_in(&d, &state);
        assert!(!d.join(&a).exists());
        assert!(d.join("autre.txt").exists());
    }

    #[test]
    fn source_must_be_an_image() {
        let d = tmp("source");
        let png = d.join("logo.png");
        std::fs::write(&png, STANDARD.decode(TINY).unwrap()).unwrap();
        assert!(read_source(&png).unwrap().starts_with("data:image/png;base64,"));
        let svg = d.join("logo.svg");
        std::fs::write(&svg, r#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>"#).unwrap();
        assert!(read_source(&svg).unwrap().starts_with("data:image/svg+xml;base64,"));
        let txt = d.join("notes.png");
        std::fs::write(&txt, "pas une image").unwrap();
        assert_eq!(read_source(&txt).unwrap_err(), "icon_not_image");
    }
}
