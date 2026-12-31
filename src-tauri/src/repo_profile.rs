//! Profil et réglages d'un dépôt où l'utilisateur n'en a pas choisi : une seule règle, pour l'interface
//! comme pour les agents, GitGR ouvert ou fermé.
//!
//! - **Worktree** : le profil de son dépôt principal, choix par remote compris. Il le suit : un
//!   changement sur le dépôt principal vaut pour lui, tant qu'on ne lui en choisit pas un.
//! - **Submodule** : le profil actif du dépôt qui le contient, ou celui que cette règle lui
//!   trouverait (il pousse avec la même identité).
//! - Sinon, le profil que les règles désignent (dossier, puis remote `origin`).
//!
//! Les réglages de commande (auto-stash, « Ignorer les hooks », « pousser après le commit ») d'un
//! worktree suivent de même ceux de son dépôt principal, jusqu'à ce qu'on en change un chez lui.
//!
//! Le profil trouvé est rangé comme un choix ([`RepoProfiles`]) : tout ce qui lit les profils
//! (identité, clé SSH, comptes) le voit sans rien savoir de cette règle.

use crate::git::{repo_key, run};
use crate::store::{AppState, RepoProfiles, RepoUi};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Ce que git dit d'un dépôt pour lui trouver un profil. Lu à part : [`AppState::adopt`] ne
/// lance aucune commande.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Place {
    pub path: String,
    /// Dépôt principal, quand `path` en est un worktree.
    pub main: Option<String>,
    /// Dépôt qui contient `path` comme submodule (lui-même submodule ou worktree, peut-être).
    pub parent: Option<Box<Place>>,
    /// URL du remote `origin`.
    pub origin: Option<String>,
}

/// Dossier git d'une copie de travail dont `.git` est un fichier (worktree ou submodule).
fn linked_dir(root: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(root.join(".git")).ok()?;
    Some(root.join(text.strip_prefix("gitdir:")?.trim()))
}

/// Est-ce un worktree lié ? Lu dans les fichiers, sans lancer git.
fn is_worktree(root: &Path) -> bool {
    linked_dir(root).is_some_and(|dir| dir.join("commondir").is_file())
}

impl RepoUi {
    /// Réglages de commande : ceux qu'un worktree reprend, à la différence de l'affichage.
    fn options(&self) -> (Option<bool>, bool, bool, Option<bool>) {
        (self.auto_stash, self.skip_hooks, self.push_after_commit, self.rerere)
    }

    fn set_options(&mut self, from: &RepoUi) {
        (self.auto_stash, self.skip_hooks, self.push_after_commit, self.rerere) = from.options();
    }
}

impl Place {
    /// `root` : racine du dépôt ; `None` si ce n'en est pas une.
    pub fn read(root: &Path) -> Option<Place> {
        if !root.join(".git").exists() {
            return None;
        }
        let mut place = Place { path: root.to_string_lossy().to_string(), ..Default::default() };
        if linked_dir(root).is_some() {
            if is_worktree(root) {
                place.main = crate::worktrees::list(root).ok().and_then(|l| l.into_iter().next()).filter(|w| !w.current).map(|w| w.path);
            } else {
                place.parent = crate::submodule::parent_repo(root).ok().flatten().and_then(|p| Place::read(Path::new(&p))).map(Box::new);
            }
        }
        place.origin = run(Some(root), &["remote", "get-url", "origin"]).ok();
        Some(place)
    }
}

/// D'où vient un profil trouvé par [`AppState::adopt`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Source {
    Inherited,
    Rule,
}

fn is_among(path: &str, shared: &[String]) -> bool {
    let key = repo_key(Path::new(path));
    shared.iter().any(|s| repo_key(Path::new(s)) == key)
}

/// Copies de travail qui partagent le `.git/config` de `path`, le dépôt principal d'abord.
pub fn sharing_config(path: &str) -> Vec<String> {
    let list = crate::worktrees::list(Path::new(path)).unwrap_or_default();
    // Submodule : git ne le donne pas dans sa propre liste.
    if list.iter().any(|w| w.current) { list.into_iter().map(|w| w.path).collect() } else { vec![path.to_string()] }
}

impl AppState {
    /// Choix de profils enregistré pour ce dépôt, quelle que soit l'écriture de son chemin.
    pub fn binding(&self, path: &str) -> Option<&RepoProfiles> {
        self.repo_profiles.get(path).or_else(|| {
            let key = repo_key(Path::new(path));
            self.repo_profiles.iter().find(|(p, _)| repo_key(Path::new(p)) == key).map(|(_, b)| b)
        })
    }

    /// Faut-il chercher un profil à ce dépôt ?
    pub fn lacks_profile(&self, path: &str) -> bool {
        !self.profiles.is_empty() && self.binding(path).is_none()
    }

    /// Faut-il lui chercher les réglages d'un dépôt principal ? Un dépôt d'avant ce suivi, aux
    /// réglages par défaut, n'a rien choisi.
    fn lacks_options(&self, path: &str) -> bool {
        self.repo_ui.get(path).is_none_or(|ui| !ui.own && ui.follows.is_none() && ui.options() == RepoUi::default().options())
    }

    /// Ce dépôt a-t-il à apprendre de git ([`Place::read`]) ?
    pub fn wants_place(&self, root: &Path) -> bool {
        let path = root.to_string_lossy();
        self.lacks_profile(&path) || (self.lacks_options(&path) && is_worktree(root))
    }

    /// Fait suivre à un worktree les réglages de son dépôt principal ; faux : rien à faire.
    pub fn adopt_options(&mut self, place: &Place) -> bool {
        let Some(main) = place.main.as_ref().filter(|_| self.lacks_options(&place.path)) else { return false };
        let key = repo_key(Path::new(main));
        let from = self.repo_ui.iter().find(|(p, _)| repo_key(Path::new(p)) == key).map(|(_, ui)| ui.clone()).unwrap_or_default();
        // Affichage de départ d'un dépôt : celui de l'interface (`DEFAULT_REPO_UI`, store/app.ts).
        let ui = self.repo_ui.entry(place.path.clone()).or_insert_with(|| RepoUi { collapsed: vec!["tags".into()], ..Default::default() });
        ui.set_options(&from);
        ui.follows = Some(main.clone());
        true
    }

    /// Enregistre les préférences d'un dépôt. Un réglage changé dans un worktree : il ne suit plus
    /// son dépôt principal. Renvoie les préférences des worktrees qui suivent ce dépôt et viennent
    /// de changer avec lui.
    pub fn set_ui(&mut self, path: String, mut ui: RepoUi) -> HashMap<String, RepoUi> {
        let before = self.repo_ui.get(&path).cloned().unwrap_or_default();
        let changed = ui.options() != before.options();
        ui.own = before.own || changed;
        ui.follows = before.follows.filter(|_| !changed);
        let key = repo_key(Path::new(&path));
        let mut followers = HashMap::new();
        for (p, follower) in &mut self.repo_ui {
            if *p != path && follower.options() != ui.options() && follower.follows.as_deref().is_some_and(|f| repo_key(Path::new(f)) == key) {
                follower.set_options(&ui);
                followers.insert(p.clone(), follower.clone());
            }
        }
        self.repo_ui.insert(path, ui);
        followers
    }

    /// Clés écrites dans un `.git/config` que ces copies de travail partagent.
    pub fn written_keys(&self, shared: &[String]) -> Vec<String> {
        let mut keys: Vec<String> = Vec::new();
        for key in self.written_config.iter().filter(|(p, _)| is_among(p, shared)).flat_map(|(_, keys)| keys) {
            if !keys.contains(key) {
                keys.push(key.clone());
            }
        }
        keys
    }

    /// Range ces clés à la première copie, le dépôt principal, pour toutes.
    pub fn set_written_keys(&mut self, shared: &[String], keys: Vec<String>) {
        self.written_config.retain(|p, _| !is_among(p, shared));
        if let Some(main) = shared.first() {
            self.written_config.insert(main.clone(), keys);
        }
    }

    /// Dépôt retiré de la liste : ses clés aussi, sauf si une autre copie de travail de la liste
    /// partage son `.git/config`.
    pub fn forget_written_keys(&mut self, path: &str) {
        if !self.written_config.contains_key(path) {
            return;
        }
        let shared = sharing_config(path);
        let gone = repo_key(Path::new(path));
        if !self.repos.iter().any(|r| repo_key(Path::new(&r.path)) != gone && is_among(&r.path, &shared)) {
            self.written_config.remove(path);
        }
    }

    /// Range le profil d'un dépôt qui n'en a pas de choisi ; renvoie d'où il vient et les chemins
    /// touchés (cf. [`AppState::bind`]). `None` : rien à faire, ou aucun profil ne lui va.
    pub fn adopt(&mut self, place: &Place) -> Option<(Source, Vec<String>)> {
        if !self.lacks_profile(&place.path) {
            return None;
        }
        let (binding, source) = self.find_binding(place)?;
        Some((source, self.bind(place.path.clone(), binding)))
    }

    fn find_binding(&self, place: &Place) -> Option<(RepoProfiles, Source)> {
        let with = |id: String, follows: Option<String>| RepoProfiles { active: Some(id.clone()), allowed: vec![id], follows, ..Default::default() };
        if let Some(main) = &place.main {
            if let Some(b) = self.binding(main) {
                return Some((RepoProfiles { follows: Some(main.clone()), ..b.clone() }, Source::Inherited));
            }
        }
        if let Some(parent) = &place.parent {
            let found = self.binding(&parent.path).cloned().or_else(|| Some(self.find_binding(parent)?.0));
            if let Some(id) = found.and_then(|b| b.active) {
                return Some((with(id, None), Source::Inherited));
            }
        }
        let profiles = self.remote_table().profiles;
        let home = crate::git::home_dir().map(|h| h.to_string_lossy().to_string());
        let by_rule = |path: &str| crate::remotes::suggest_for(&profiles, path, place.origin.as_deref(), home.as_deref());
        // Dépôt principal jamais ouvert : le profil qu'il aurait (`origin` leur est commun).
        if let Some(main) = &place.main {
            if let Some(id) = by_rule(main) {
                return Some((with(id, Some(main.clone())), Source::Rule));
            }
        }
        by_rule(&place.path).map(|id| (with(id, None), Source::Rule))
    }

    /// Enregistre les profils d'un dépôt, et ceux des worktrees qui le suivent ; renvoie les
    /// chemins touchés.
    pub fn bind(&mut self, path: String, binding: RepoProfiles) -> Vec<String> {
        let key = repo_key(Path::new(&path));
        let mut touched = Vec::new();
        for (p, b) in &mut self.repo_profiles {
            if *p != path && b.follows.as_deref().is_some_and(|f| repo_key(Path::new(f)) == key) {
                *b = RepoProfiles { follows: b.follows.take(), ..binding.clone() };
                touched.push(p.clone());
            }
        }
        self.repo_profiles.insert(path.clone(), binding);
        touched.push(path);
        touched
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::tests::{commit_file, temp_repo};
    use crate::store::Profile;

    fn state(rules: &[(&str, &str)]) -> AppState {
        let profiles = rules.iter().map(|(id, rule)| Profile { id: id.to_string(), rules: vec![rule.to_string()], ..Default::default() }).collect();
        AppState { profiles, ..Default::default() }
    }

    fn bound(id: &str) -> RepoProfiles {
        RepoProfiles { active: Some(id.into()), allowed: vec![id.into()], ..Default::default() }
    }

    fn active<'a>(s: &'a AppState, path: &str) -> Option<&'a str> {
        s.binding(path)?.active.as_deref()
    }

    #[test]
    fn a_worktree_follows_its_main_repository_until_it_has_its_own() {
        let mut s = state(&[("perso", "github.com"), ("boulot", "")]);
        let place = Place { path: "/wt".into(), main: Some("/r".into()), origin: Some("https://github.com/a/b".into()), ..Default::default() };
        s.bind("/r".into(), RepoProfiles { remotes: [("client".to_string(), None)].into(), ..bound("boulot") });
        // Le choix fait sur le dépôt principal passe avant les règles.
        assert_eq!(s.adopt(&place).map(|a| a.0), Some(Source::Inherited));
        assert_eq!(active(&s, "/wt"), Some("boulot"));
        assert!(s.repo_profiles["/wt"].remotes.contains_key("client"));
        assert_eq!(s.adopt(&place), None);
        let mut touched = s.bind("/r".into(), bound("perso"));
        touched.sort();
        assert_eq!(touched, ["/r", "/wt"]);
        assert_eq!((active(&s, "/wt"), s.repo_profiles["/wt"].follows.as_deref()), (Some("perso"), Some("/r")));
        // Choisi à la main : il ne suit plus.
        s.bind("/wt".into(), bound("boulot"));
        assert_eq!(s.bind("/r".into(), RepoProfiles::default()), ["/r"]);
        assert_eq!(active(&s, "/wt"), Some("boulot"));
    }

    #[test]
    fn a_worktree_follows_the_options_of_its_main_repository_until_one_changes() {
        let mut s = AppState::default();
        let ui = |auto_stash, push_after_commit| RepoUi { auto_stash, push_after_commit, ..Default::default() };
        let place = |path: &str| Place { path: path.into(), main: Some("/r".into()), ..Default::default() };
        s.set_ui("/r".into(), ui(Some(false), true));
        assert!(s.adopt_options(&place("/wt")));
        assert!(!s.adopt_options(&place("/wt")));
        assert_eq!((s.repo_ui["/wt"].options(), s.repo_ui["/wt"].collapsed.as_slice()), ((Some(false), false, true, None), ["tags".to_string()].as_slice()));
        // Affichage changé : il suit toujours.
        s.set_ui("/wt".into(), RepoUi { hidden: vec!["ci".into()], ..s.repo_ui["/wt"].clone() });
        let followers = s.set_ui("/r".into(), ui(None, true));
        assert_eq!(followers.keys().collect::<Vec<_>>(), ["/wt"]);
        assert_eq!((s.repo_ui["/wt"].options(), s.repo_ui["/wt"].hidden.as_slice()), ((None, false, true, None), ["ci".to_string()].as_slice()));
        // Réglage changé chez lui, même pour revenir aux valeurs par défaut : c'est un choix.
        s.set_ui("/wt".into(), ui(None, false));
        assert!(!s.adopt_options(&place("/wt")));
        assert!(s.set_ui("/r".into(), ui(Some(true), true)).is_empty());
        assert_eq!(s.repo_ui["/wt"].options(), (None, false, false, None));
        // La réutilisation des résolutions en fait partie.
        s.set_ui("/r".into(), RepoUi { rerere: Some(true), ..Default::default() });
        assert!(s.adopt_options(&place("/wt2")));
        assert_eq!(s.rerere(), [("/r".to_string(), true), ("/wt2".to_string(), true)].into());
        // Réglé avant ce suivi : laissé tel quel.
        s.repo_ui.insert("/ancien".into(), ui(Some(true), false));
        assert!(!s.adopt_options(&place("/ancien")));
    }

    #[test]
    fn written_identity_is_shared_by_the_worktrees() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1\n");
        let holder = tempfile::tempdir().unwrap();
        let wt = holder.path().join("wt");
        run(Some(p), &["worktree", "add", "-q", "-b", "essai", &wt.to_string_lossy()]).unwrap();
        let root = |p: &Path| crate::git::toplevel(p).unwrap().to_string_lossy().to_string();
        let (main, wt) = (root(p), root(&wt));
        let shared = sharing_config(&wt);
        assert_eq!(shared, sharing_config(&main));
        assert!(is_among(&main, &shared[..1]) && is_among(&wt, &shared));

        let mut s = AppState::default();
        s.written_config.insert(wt.clone(), vec!["user.name".into(), "user.signingkey".into()]);
        s.written_config.insert("/autre".into(), vec!["gpg.format".into()]);
        assert_eq!(s.written_keys(&shared), ["user.name", "user.signingkey"]);
        s.set_written_keys(&shared, vec!["user.name".into()]);
        assert_eq!(s.written_config.len(), 2);
        assert_eq!(s.written_keys(&sharing_config(&main)), ["user.name"]);

        // Dépôt principal retiré de la liste : gardées tant que le worktree y est.
        s.repos.push(crate::store::RepoEntry { path: wt.clone(), name: "wt".into(), last_opened: 0, alias: None, color: None, icon: None });
        s.forget_written_keys(&shared[0]);
        assert_eq!(s.written_keys(&shared), ["user.name"]);
        s.repos.clear();
        s.forget_written_keys(&shared[0]);
        assert!(s.written_keys(&shared).is_empty());
    }

    #[test]
    fn no_profile_chosen_on_the_main_repository_is_a_choice_too() {
        let mut s = state(&[("perso", "github.com")]);
        s.bind("/r".into(), RepoProfiles::default());
        s.adopt(&Place { path: "/wt".into(), main: Some("/r".into()), origin: Some("https://github.com/a/b".into()), ..Default::default() });
        assert_eq!((s.lacks_profile("/wt"), active(&s, "/wt")), (false, None));
    }

    #[test]
    fn without_a_choice_the_rules_decide_from_the_main_folder() {
        let mut s = state(&[("perso", "github.com"), ("boulot", "/work")]);
        let place = Place { path: "/ailleurs/wt".into(), main: Some("/work/r".into()), origin: Some("https://github.com/a/b".into()), ..Default::default() };
        assert_eq!(s.adopt(&place).map(|a| a.0), Some(Source::Rule));
        assert_eq!((active(&s, "/ailleurs/wt"), s.repo_profiles["/ailleurs/wt"].follows.as_deref()), (Some("boulot"), Some("/work/r")));
        assert_eq!(s.adopt(&Place { path: "/x".into(), ..Default::default() }), None);
        assert!(s.lacks_profile("/x"));
    }

    #[test]
    fn a_submodule_takes_the_profile_of_its_parent() {
        let at = |path: &str| Some(Box::new(Place { path: path.into(), ..Default::default() }));
        let mut s = state(&[("perso", "github.com"), ("client", "")]);
        s.bind("/p".into(), bound("client"));
        let sub = Place { path: "/p/sub".into(), parent: at("/p"), origin: Some("https://github.com/a/b".into()), ..Default::default() };
        assert_eq!(s.adopt(&sub).map(|a| a.0), Some(Source::Inherited));
        assert_eq!((active(&s, "/p/sub"), &s.repo_profiles["/p/sub"].follows), (Some("client"), &None));
        // Parent sans profil : les règles.
        s.bind("/q".into(), RepoProfiles::default());
        assert_eq!(s.adopt(&Place { path: "/q/sub".into(), parent: at("/q"), ..sub.clone() }).map(|a| a.0), Some(Source::Rule));
        assert_eq!(active(&s, "/q/sub"), Some("perso"));
        // Imbriqué, dans un submodule jamais ouvert ; ou dans un worktree jamais ouvert du parent.
        let nested = Place { path: "/p/a/b".into(), parent: Some(Box::new(Place { path: "/p/a".into(), parent: at("/p"), ..sub.clone() })), ..sub.clone() };
        assert_eq!(s.adopt(&nested).map(|a| a.0), Some(Source::Inherited));
        assert_eq!(active(&s, "/p/a/b"), Some("client"));
        let in_worktree = Place { path: "/wt/sub".into(), parent: Some(Box::new(Place { path: "/wt".into(), main: Some("/p".into()), ..Default::default() })), ..sub };
        s.adopt(&in_worktree);
        assert_eq!((active(&s, "/wt/sub"), s.lacks_profile("/wt")), (Some("client"), true));
    }

    #[test]
    fn git_tells_worktrees_and_submodules_apart() {
        let (repo, other) = (temp_repo(), temp_repo());
        let (p, lib) = (repo.path(), other.path());
        commit_file(p, "a.txt", "1\n");
        commit_file(lib, "b.txt", "1\n");
        run(Some(p), &["remote", "add", "origin", "https://github.com/a/b"]).unwrap();
        let same = |a: &str, b: &Path| std::fs::canonicalize(a).unwrap() == std::fs::canonicalize(b).unwrap();

        let main = Place::read(p).unwrap();
        assert_eq!((&main.main, &main.parent, main.origin.as_deref()), (&None, &None, Some("https://github.com/a/b")));

        let holder = tempfile::tempdir().unwrap();
        let wt = holder.path().join("wt");
        run(Some(p), &["worktree", "add", "-q", "-b", "essai", &wt.to_string_lossy()]).unwrap();
        let read = Place::read(&wt).unwrap();
        assert!(same(&read.main.unwrap(), p));
        assert_eq!((read.parent, read.origin), (None, main.origin));

        run(Some(p), &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &lib.to_string_lossy(), "lib"]).unwrap();
        let read = Place::read(&p.join("lib")).unwrap();
        assert_eq!(read.main, None);
        assert!(same(&read.parent.unwrap().path, p));

        assert_eq!(Place::read(holder.path()), None);
    }
}
