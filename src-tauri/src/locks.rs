//! Verrous entre processus GitGR : l'app et les relais d'agents (`GitGR mcp`).
//!
//! Un fichier vide par verrou, tenu par le système (`File::lock`) et non par son existence : un
//! processus tué le relâche. Un relais tient celui du dépôt pendant ses écritures, GitGR fermé
//! (cf. agent_alone.rs) ; celui du journal est tenu le temps d'y ajouter une entrée.

use std::fs::{File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Verrou tenu ; relâché en sortant de portée.
#[derive(Debug)]
pub struct Held(#[allow(dead_code)] File);

const TICK: Duration = Duration::from_millis(50);

fn open(path: &Path) -> std::io::Result<File> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    OpenOptions::new().create(true).truncate(false).read(true).write(true).open(path)
}

/// Prend le verrou, au plus tard au bout de `limit`. `Ok(None)` : encore tenu ailleurs, ou `stop`
/// a demandé d'arrêter d'attendre.
pub fn take(path: &Path, limit: Duration, mut stop: impl FnMut() -> bool) -> std::io::Result<Option<Held>> {
    let file = open(path)?;
    let until = Instant::now() + limit;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(Some(Held(file))),
            Err(TryLockError::WouldBlock) if Instant::now() < until && !stop() => std::thread::sleep(TICK),
            Err(TryLockError::WouldBlock) => return Ok(None),
            Err(TryLockError::Error(e)) => return Err(e),
        }
    }
}

/// Verrou d'un dépôt, dans le dossier de configuration `dir`.
pub fn repo(dir: &Path, root: &Path) -> PathBuf {
    use sha1::{Digest, Sha1};
    let digest = Sha1::digest(crate::git::repo_key(root).as_bytes());
    let name: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    dir.join("locks").join(format!("{name}.lock"))
}

/// Attend qu'aucun relais n'écrive dans ce dépôt (`limit` au plus), sans prendre le verrou ni
/// créer son fichier.
pub fn wait_free(dir: &Path, root: &Path, limit: Duration) {
    let path = repo(dir, root);
    if path.exists() {
        let _ = take(&path, limit, || false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lock_is_held_once_and_released_with_its_owner() {
        let dir = tempfile::tempdir().unwrap();
        let path = repo(dir.path(), Path::new("C:/depot"));
        let held = take(&path, Duration::ZERO, || false).unwrap().unwrap();
        assert!(take(&path, Duration::from_millis(120), || false).unwrap().is_none());
        // Arrêt demandé : pas d'attente jusqu'au bout.
        let start = Instant::now();
        assert!(take(&path, Duration::from_secs(30), || true).unwrap().is_none());
        assert!(start.elapsed() < Duration::from_secs(5));
        let waiting = std::thread::spawn({
            let path = path.clone();
            move || take(&path, Duration::from_secs(10), || false).unwrap().is_some()
        });
        drop(held);
        assert!(waiting.join().unwrap());
    }

    #[test]
    fn repos_have_their_own_lock_and_waiting_creates_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert_ne!(repo(dir.path(), Path::new("/a")), repo(dir.path(), Path::new("/b")));
        assert_eq!(repo(dir.path(), Path::new("/a")), repo(dir.path(), Path::new("/a/")));
        wait_free(dir.path(), Path::new("/a"), Duration::ZERO);
        assert!(!dir.path().join("locks").exists());
    }
}
