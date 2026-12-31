//! Couche d'accès à Git via le binaire `git`.
//!
//! Les erreurs renvoyées au frontend sont des *codes* (`not_a_repo`,
//! `path_not_found`, `git_not_found`…) traduits côté interface (i18n),
//! ou, à défaut, le message brut de git.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{LazyLock, RwLock};

/// Commande qui n'ouvre pas de fenêtre console sous Windows (git, ssh-keygen…).
pub fn quiet_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Identité du profil actif d'un dépôt, injectée dans chaque commande git lancée dedans :
/// `-c user.name=… -c user.email=…` (rien n'est écrit dans la config git). Sa clé SSH sert aux
/// remotes qui n'ont pas leur propre profil (cf. `remotes`).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Identity {
    pub name: String,
    pub email: String,
    /// Chemin de la clé privée (`~` accepté).
    pub ssh_key: Option<String>,
    pub signing: Signing,
}

/// Signature des commits du profil.
#[derive(Clone, Debug, PartialEq, Default)]
pub enum Signing {
    /// La configuration Git décide (`commit.gpgsign`, `user.signingkey`…).
    #[default]
    Config,
    /// Jamais, même si la configuration Git le demande.
    Off,
    /// GPG ; clé (identifiant ou empreinte) facultative : sinon gpg choisit d'après l'e-mail.
    Gpg(Option<String>),
    /// SSH, avec cette clé (privée ou `.pub`, `~` accepté).
    Ssh(String),
}

impl Identity {
    /// Réglages git du profil : identité et signature (injectés en `-c`, ou écrits dans
    /// `.git/config` par « Écrire l'identité dans .git/config »).
    pub fn config(&self) -> Vec<(&'static str, String)> {
        let clean = |v: &str| v.replace(['\n', '\r'], " ").trim().to_string();
        let mut out = Vec::new();
        for (key, value) in [("user.name", clean(&self.name)), ("user.email", clean(&self.email))] {
            if !value.is_empty() {
                out.push((key, value));
            }
        }
        match &self.signing {
            Signing::Config => {}
            Signing::Off => {
                out.push(("commit.gpgsign", "false".into()));
                out.push(("tag.gpgSign", "false".into()));
            }
            Signing::Gpg(key) => {
                out.push(("commit.gpgsign", "true".into()));
                out.push(("tag.gpgSign", "true".into()));
                out.push(("gpg.format", "openpgp".into()));
                // Sans clé choisie : l'e-mail du profil (gpg prend la clé de cette identité), et
                // surtout pas le `user.signingkey` de la config globale, qui peut viser une autre
                // clé, voire une clé SSH.
                let k = key.as_deref().map(clean).filter(|k| !k.is_empty()).unwrap_or_else(|| clean(&self.email));
                if !k.is_empty() {
                    out.push(("user.signingkey", k));
                }
            }
            Signing::Ssh(key) => {
                out.push(("commit.gpgsign", "true".into()));
                out.push(("tag.gpgSign", "true".into()));
                out.push(("gpg.format", "ssh".into()));
                // Clé privée pour ssh-keygen (`-Y sign -f`) : `/`, `~` développé, sans `.pub`.
                let k = expand_home(key.trim().trim_end_matches(".pub")).to_string_lossy().replace('\\', "/");
                out.push(("user.signingkey", k));
            }
        }
        out
    }

    /// Clés dont ssh / ssh-keygen peuvent demander la phrase de passe (askpass).
    fn askpass_keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = Vec::new();
        let mut add = |k: &str| {
            let k = expand_home(k.trim().trim_end_matches(".pub")).to_string_lossy().to_string();
            if !k.is_empty() && !keys.contains(&k) {
                keys.push(k);
            }
        };
        if let Some(k) = self.ssh_key.as_deref().filter(|k| !k.trim().is_empty()) {
            add(k);
        }
        if let Signing::Ssh(k) = &self.signing {
            add(k);
        }
        keys
    }
}

/// Identités par dépôt, indexées par [`repo_key`] ; tenues à jour par `commands`.
static IDENTITIES: LazyLock<RwLock<HashMap<String, Identity>>> = LazyLock::new(Default::default);

/// Clé d'un dépôt dans [`IDENTITIES`] : `/` partout, sans `/` final, en minuscules sous Windows
/// (le même dossier peut arriver écrit `C:\x` ou `c:/x`).
pub fn repo_key(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    let s = s.trim_end_matches('/');
    if cfg!(windows) { s.to_lowercase() } else { s.to_string() }
}

/// Remplace toutes les identités (clés : [`repo_key`]).
pub fn set_identities(map: HashMap<String, Identity>) {
    if map.values().any(|id| matches!(id.signing, Signing::Gpg(_))) {
        crate::signing::launch_agent_once();
    }
    *IDENTITIES.write().unwrap() = map;
}

/// Réutilisation des résolutions de conflit (`rerere`) réglée par dépôt, indexée par
/// [`repo_key`] ; absent : ce que dit la configuration Git.
static RERERE: LazyLock<RwLock<HashMap<String, bool>>> = LazyLock::new(Default::default);

/// Remplace tous les réglages de `rerere` (clés : [`repo_key`]).
pub fn set_rerere(map: HashMap<String, bool>) {
    *RERERE.write().unwrap() = map;
}

/// Arguments du réglage de `rerere` de ce dépôt. `rerere.autoUpdate` est coupé : un fichier
/// résolu comme la dernière fois reste en conflit, à relire, au lieu d'être indexé d'office.
/// « Jamais » est écrit aussi : git l'active de lui-même dès que `.git/rr-cache` existe.
fn rerere_args(dir: &Path) -> Vec<String> {
    match RERERE.read().unwrap().get(&repo_key(dir)) {
        Some(true) => ["-c", "rerere.enabled=true", "-c", "rerere.autoUpdate=false"].map(String::from).to_vec(),
        Some(false) => ["-c", "rerere.enabled=false"].map(String::from).to_vec(),
        None => Vec::new(),
    }
}

/// Identité injectée dans ce dépôt (profil actif), s'il y en a une.
pub fn identity_for(cwd: &Path) -> Option<Identity> {
    let map = IDENTITIES.read().unwrap();
    if map.is_empty() {
        return None;
    }
    map.get(&repo_key(cwd)).cloned()
}

/// Écrit ces réglages dans `.git/config` (« Écrire l'identité dans .git/config ») et retire ceux
/// de `previous` — les clés écrites la fois d'avant — que le profil ne définit plus : la
/// signature d'un ancien profil ne survit pas au changement. Les réglages que l'utilisateur a
/// posés lui-même ne sont jamais dans `previous`, donc jamais retirés. Renvoie les clés écrites.
pub fn write_local_config(repo: &Path, settings: &[(&'static str, String)], previous: &[String]) -> Result<Vec<String>, String> {
    for key in previous.iter().filter(|k| !settings.iter().any(|(s, _)| s == k)) {
        // Déjà absente (retirée à la main) : rien à faire.
        let _ = run(Some(repo), &["config", "--local", "--unset-all", key]);
    }
    for (key, value) in settings {
        run(Some(repo), &["config", "--local", key, value])?;
    }
    Ok(settings.iter().map(|(key, _)| key.to_string()).collect())
}

/// Dossier personnel de l'utilisateur (`USERPROFILE` sous Windows, `HOME` ailleurs).
pub fn home_dir() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).or_else(|| std::env::var_os("HOME")).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// `~/x` → `<dossier personnel>/x`.
pub fn expand_home(path: &str) -> PathBuf {
    let rest = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\"));
    match (rest, home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        (None, Some(home)) if path == "~" => home,
        _ => PathBuf::from(path),
    }
}

/// Sous-commandes qui parlent à un remote : elles reçoivent la clé SSH de chaque remote.
fn is_network(args: &[&str]) -> bool {
    matches!(args.first(), Some(&("fetch" | "pull" | "push" | "ls-remote" | "clone" | "lfs")))
        || (args.first() == Some(&"submodule") && (args.contains(&"update") || args.contains(&"add")))
}

/// Ce qui est ajouté à une commande git lancée dans `cwd` : arguments placés avant la
/// sous-commande, et variables d'environnement. Identité et signature du profil du dépôt pour
/// toutes les commandes ; pour une commande réseau (`network`), `GIT_SSH_COMMAND` avec la clé
/// du profil de chaque remote (cf. `remotes::ssh_setup`).
fn injected(cwd: Option<&Path>, network: bool) -> (Vec<String>, Vec<(&'static str, String)>) {
    let Some(dir) = cwd else { return (Vec::new(), Vec::new()) };
    let id = identity_for(dir);
    let mut args: Vec<String> = id.iter().flat_map(Identity::config).flat_map(|(k, v)| ["-c".to_string(), format!("{k}={v}")]).collect();
    args.extend(rerere_args(dir));
    let mut keys = id.as_ref().map(Identity::askpass_keys).unwrap_or_default();
    let mut env = Vec::new();
    let mut accounts = Vec::new();
    if network {
        // Remotes HTTPS : token du compte du profil de chaque remote (cf. `credential`).
        let https = crate::remotes::https_accounts(dir);
        args.extend(crate::credential::config_args(&https));
        accounts.extend(https.into_iter().map(|a| a.account));
        let ssh = crate::remotes::ssh_setup(dir, id.as_ref().and_then(|i| i.ssh_key.as_deref()));
        let command = ssh.as_ref().map(|s| s.command.clone());
        // Deux remotes du même hôte avec deux clés : le second passe par son alias d'hôte.
        for (to, from) in ssh.iter().flat_map(|s| &s.rewrites) {
            args.extend(["-c".to_string(), format!("url.{to}.insteadOf={from}")]);
        }
        for key in ssh.into_iter().flat_map(|s| s.keys) {
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
        env.extend(stall_env(dir, command));
    }
    if !keys.is_empty() {
        env.extend(askpass_env(&keys));
    }
    // Canal local, pour ces clés et ces comptes seulement (cf. `channel::grant`).
    env.extend(crate::channel::grant(&keys, &accounts));
    (args, env)
}

/// Délai d'inactivité de ssh : connexion abandonnée après 30 s, puis liaison tenue pour morte
/// si le serveur ne répond plus à 4 relances espacées de 15 s (une minute sans rien). Pas de
/// durée maximale : un gros push qui avance n'est jamais coupé.
const SSH_STALL_OPTIONS: &str = "-o ConnectTimeout=30 -o ServerAliveInterval=15 -o ServerAliveCountMax=4";

/// HTTP : git abandonne si moins de 1 000 octets/s passent pendant 60 s.
const HTTP_LOW_SPEED: (&str, &str) = ("1000", "60");

/// Ce que l'utilisateur a déjà réglé lui-même pour le réseau : on ne l'écrase pas.
#[derive(Debug, Default, PartialEq)]
struct UserNetConfig {
    /// `core.sshCommand`, `GIT_SSH` ou `GIT_SSH_COMMAND` (plink, autre client…).
    ssh_command: bool,
    /// `http.lowSpeedLimit` / `http.lowSpeedTime`, ou leurs variables d'environnement.
    http_low_speed: bool,
}

impl UserNetConfig {
    /// Lu en une commande (`git config --get-regexp`) et dans l'environnement de l'app.
    fn read(dir: &Path) -> Self {
        let mut cmd = git_command();
        cmd.current_dir(dir).args(["config", "--get-regexp", r"^(core\.sshcommand|http\.lowspeed(limit|time))$"]);
        let out = cmd.output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        let env = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
        Self::from_config(&out, env("GIT_SSH") || env("GIT_SSH_COMMAND"), env("GIT_HTTP_LOW_SPEED_LIMIT") || env("GIT_HTTP_LOW_SPEED_TIME"))
    }

    fn from_config(config: &str, ssh_env: bool, http_env: bool) -> Self {
        let keys: Vec<String> = config.lines().filter_map(|l| l.split_whitespace().next()).map(str::to_ascii_lowercase).collect();
        UserNetConfig {
            ssh_command: ssh_env || keys.iter().any(|k| k == "core.sshcommand"),
            http_low_speed: http_env || keys.iter().any(|k| k.starts_with("http.lowspeed")),
        }
    }
}

/// Délais d'inactivité d'une commande réseau lancée dans `dir` (un dépôt, ou le dossier d'un
/// clone) : `GIT_SSH_COMMAND` (la commande `ssh` de GitGR s'il y en a une, avec sa clé ; sinon
/// `ssh` seul, sauf client réglé par l'utilisateur) et le délai HTTP.
pub(crate) fn stall_env(dir: &Path, ssh_command: Option<String>) -> Vec<(&'static str, String)> {
    let user = UserNetConfig::read(dir);
    let mut env = Vec::new();
    match ssh_command {
        Some(command) => env.push(("GIT_SSH_COMMAND", format!("{command} {SSH_STALL_OPTIONS}"))),
        None if !user.ssh_command => env.push(("GIT_SSH_COMMAND", format!("ssh {SSH_STALL_OPTIONS}"))),
        None => {}
    }
    env.extend(http_stall_env(&user));
    env
}

/// Variables du délai d'inactivité HTTP, sauf si l'utilisateur en a réglé un.
fn http_stall_env(user: &UserNetConfig) -> Vec<(&'static str, String)> {
    if user.http_low_speed {
        return Vec::new();
    }
    vec![("GIT_HTTP_LOW_SPEED_LIMIT", HTTP_LOW_SPEED.0.to_string()), ("GIT_HTTP_LOW_SPEED_TIME", HTTP_LOW_SPEED.1.to_string())]
}

/// Une commande réseau qui tourne : son processus, et si l'utilisateur l'a arrêtée.
type RunningCommand = (u32, std::sync::Arc<std::sync::atomic::AtomicBool>);

/// Commandes réseau en cours, par dépôt.
static NETWORK_RUNS: LazyLock<std::sync::Mutex<HashMap<PathBuf, Vec<RunningCommand>>>> = LazyLock::new(Default::default);

/// Arrête les commandes réseau en cours dans `dir` (fetch, pull, push) ; elles échouent avec
/// `cancelled`. Renvoie `false` s'il n'y en avait pas.
pub fn cancel_network(dir: &Path) -> bool {
    let runs = NETWORK_RUNS.lock().map(|m| m.get(dir).cloned().unwrap_or_default()).unwrap_or_default();
    for (pid, flag) in &runs {
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
        kill_tree(*pid);
    }
    !runs.is_empty()
}

/// Tient la commande `pid` pour arrêtable tant qu'elle tourne ; retirée en sortant.
struct NetworkRun {
    dir: PathBuf,
    pid: u32,
    cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl NetworkRun {
    fn start(dir: &Path, pid: u32) -> Self {
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        if let Ok(mut m) = NETWORK_RUNS.lock() {
            m.entry(dir.to_path_buf()).or_default().push((pid, cancelled.clone()));
        }
        NetworkRun { dir: dir.to_path_buf(), pid, cancelled }
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(std::sync::atomic::Ordering::Relaxed)
    }
}

impl Drop for NetworkRun {
    fn drop(&mut self) {
        let Ok(mut m) = NETWORK_RUNS.lock() else { return };
        if let Some(list) = m.get_mut(&self.dir) {
            list.retain(|(pid, _)| *pid != self.pid);
            if list.is_empty() {
                m.remove(&self.dir);
            }
        }
    }
}

/// Phrase de passe d'une clé protégée : ssh n'a pas de terminal, il la demande au programme de
/// `SSH_ASKPASS` — l'exécutable de GitGR lui-même, qui la demande à l'app (cf. `askpass`).
/// `SSH_ASKPASS_REQUIRE=force` (OpenSSH ≥ 8.4) l'impose ; `DISPLAY` pour les versions plus
/// anciennes, qui n'appellent l'askpass qu'avec un affichage. Rien n'est lu dans le trousseau
/// ici : seulement si ssh pose effectivement la question.
/// Une clé par ligne dans `GITGR_ASKPASS_KEY` (clé SSH du profil du dépôt, clé de signature
/// SSH, clés des profils des remotes).
pub(crate) fn askpass_env(keys: &[String]) -> Vec<(&'static str, String)> {
    let Ok(exe) = std::env::current_exe() else { return Vec::new() };
    let mut env = vec![
        ("SSH_ASKPASS", exe.to_string_lossy().replace('\\', "/")),
        ("SSH_ASKPASS_REQUIRE", "force".to_string()),
        (crate::askpass::KEY_VAR, keys.join("\n")),
    ];
    if std::env::var_os("DISPLAY").is_none() {
        env.push(("DISPLAY", ":0".to_string()));
    }
    env
}

/// Configuration imposée à chaque commande git (cf. `git_command`).
const CONFIG_OVERRIDES: [&str; 6] = [
    "log.showSignature=false",
    "diff.noprefix=false",
    "diff.mnemonicPrefix=false",
    "diff.srcPrefix=a/",
    "diff.dstPrefix=b/",
    // Un dossier commité dans un dépôt et rangé comme un dépôt nu (`HEAD`, `objects`, `config`…)
    // n'est jamais pris pour un dépôt : sa configuration lancerait des commandes.
    "safe.bareRepository=explicit",
];

/// Prépare une commande `git` qui n'ouvre pas de fenêtre console sous Windows.
pub(crate) fn git_command() -> Command {
    let mut cmd = quiet_command("git");
    // Sortie stable, non traduite, sans pager ni invite interactive.
    // GIT_OPTIONAL_LOCKS=0 : nos lectures en arrière-plan (status…) ne prennent pas
    // `.git/index.lock`, sinon elles feraient échouer les commandes git lancées en parallèle
    // par l'utilisateur dans un terminal.
    cmd.env("LC_ALL", "C")
        .env("GIT_PAGER", "cat")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0");
    // Réglages de l'utilisateur qui changeraient les sorties que nous analysons :
    // `log.showSignature` écrit la vérification de signature avant chaque commit ; sans les
    // préfixes `a/` `b/` (`diff.noprefix`, `diff.mnemonicPrefix`…), un patch partiel passé à
    // `git apply` viserait un autre chemin.
    cmd.args(CONFIG_OVERRIDES.iter().flat_map(|setting| ["-c", setting]));
    for (key, value) in appimage_env_fixes() {
        match value {
            Some(v) => cmd.env(key, v),
            None => cmd.env_remove(key),
        };
    }
    if let Some(path) = login_path() {
        cmd.env("PATH", path);
    }
    cmd
}

/// PATH donné à git (et donc à ses hooks) hors Windows : celui du shell de connexion de
/// l'utilisateur, puis celui de l'app. Lancée depuis le Finder ou un lanceur de bureau, l'app
/// n'a qu'un PATH minimal (`/usr/bin:/bin:/usr/sbin:/sbin` sous macOS), sans Homebrew, nvm,
/// Volta… : un hook husky n'y trouve pas `npm`. Lu une fois (`$SHELL -ilc`, 5 s au plus), à
/// chaud dès le démarrage (`warm_login_path`). `None` sous Windows, ou si le shell ne répond pas.
fn login_path() -> Option<&'static str> {
    static PATH: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    PATH.get_or_init(|| {
        if cfg!(windows) {
            return None;
        }
        // Le PATH de l'app, déjà débarrassé des entrées de l'AppImage.
        let own = appimage_env_fixes()
            .iter()
            .find(|(k, _)| k == "PATH")
            .map(|(_, v)| v.clone().unwrap_or_default())
            .unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
        // Sans `SHELL` (rare) : zsh, le shell par défaut de macOS.
        let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).or_else(|| cfg!(target_os = "macos").then(|| "/bin/zsh".to_string()))?;
        let login = shell_path(&shell)?;
        let appdir = std::env::var("APPDIR").unwrap_or_default();
        Some(merge_paths(&login, &own, appdir.trim_end_matches('/')))
    })
    .as_deref()
}

/// Lit le PATH à la sortie de `<shell> -ilc` (profils et rc chargés, comme dans un terminal).
fn shell_path(shell: &str) -> Option<String> {
    const MARK: &str = "__GITGR_PATH__";
    let mut child = Command::new(shell)
        .args(["-ilc", &format!("echo {MARK}; printenv PATH")])
        .env("DISABLE_AUTO_UPDATE", "true")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    // Sortie lue à côté : un rc bavard (plus qu'un tampon de pipe) ne bloque pas le shell.
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        std::io::Read::read_to_string(&mut stdout, &mut out).ok().map(|_| out)
    });
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < std::time::Duration::from_secs(5) => std::thread::sleep(std::time::Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = reader.join().ok()??;
    let after = out.split(MARK).nth(1)?;
    after.lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string)
}

/// PATH du shell d'abord, puis les entrées de l'app qu'il n'a pas ; sans doublon, sans entrée
/// vide ni entrée dans `appdir` (AppImage).
fn merge_paths(login: &str, own: &str, appdir: &str) -> String {
    let inside = |e: &str| !appdir.is_empty() && (e == appdir || e.starts_with(&format!("{appdir}/")));
    let mut seen = std::collections::HashSet::new();
    login
        .split(':')
        .chain(own.split(':'))
        .filter(|e| !e.is_empty() && !inside(e) && seen.insert(e.to_string()))
        .collect::<Vec<_>>()
        .join(":")
}

/// Lit le PATH du shell de connexion en arrière-plan dès le démarrage, pour que la première
/// commande git n'attende pas le shell.
pub fn warm_login_path() {
    if !cfg!(windows) {
        std::thread::spawn(|| {
            login_path();
        });
    }
}

/// Lancée depuis une AppImage, l'app reçoit un environnement qui pointe vers les
/// bibliothèques embarquées (`LD_LIBRARY_PATH=$APPDIR/usr/lib…`, modules GTK…). Transmis
/// tel quel, git (et `git-remote-https`, ssh, les gestionnaires d'identifiants) chargerait
/// ces bibliothèques au lieu de celles du système : par exemple la libcurl du système avec
/// la libnghttp2 de l'AppImage, plus ancienne → « symbol lookup error ». On retire donc
/// des variables tout ce qui pointe dans l'AppImage. Vide hors AppImage.
fn appimage_env_fixes() -> &'static [(String, Option<String>)] {
    static FIXES: std::sync::OnceLock<Vec<(String, Option<String>)>> = std::sync::OnceLock::new();
    FIXES.get_or_init(|| match std::env::var("APPDIR") {
        Ok(appdir) if !appdir.is_empty() => env_without(std::env::vars(), &appdir),
        _ => Vec::new(),
    })
}

/// Variables à corriger : celles dont une entrée (liste séparée par `:`) est dans `appdir`.
/// Les entrées concernées sont retirées ; une variable qui n'en garde aucune est supprimée.
fn env_without(vars: impl Iterator<Item = (String, String)>, appdir: &str) -> Vec<(String, Option<String>)> {
    let appdir = appdir.trim_end_matches('/');
    let inside = |entry: &str| entry == appdir || entry.starts_with(&format!("{appdir}/"));
    vars.filter(|(_, v)| v.split(':').any(inside))
        .map(|(k, v)| {
            let kept: Vec<&str> = v.split(':').filter(|e| !e.is_empty() && !inside(e)).collect();
            (k, (!kept.is_empty()).then(|| kept.join(":")))
        })
        .collect()
}

/// Lance `git <args>` (dans `cwd` si fourni) et renvoie stdout, sans les blancs de fin.
pub fn run(cwd: Option<&Path>, args: &[&str]) -> Result<String, String> {
    run_raw(cwd, args).map(|s| s.trim_end().to_string())
}

/// Comme [`run`], mais renvoie stdout tel quel (diffs : les blancs de fin comptent).
pub fn run_raw(cwd: Option<&Path>, args: &[&str]) -> Result<String, String> {
    run_with_input(cwd, args, None, &[])
}

/// Sortie brute (octets) d'une commande git locale : contenu d'un fichier binaire.
pub fn run_bytes(cwd: Option<&Path>, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = git_command();
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.args(args).stdin(std::process::Stdio::null());
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Comme [`run`], avec des variables d'environnement en plus (`GIT_EDITOR`…).
pub fn run_env(cwd: Option<&Path>, args: &[&str], env: &[(&str, &str)]) -> Result<String, String> {
    run_with_input(cwd, args, None, env).map(|s| s.trim_end().to_string())
}

/// Comme [`run_input`], avec des variables d'environnement en plus (auteur d'origine…).
pub fn run_input_env(cwd: Option<&Path>, args: &[&str], input: &str, env: &[(&str, &str)]) -> Result<String, String> {
    run_with_input(cwd, args, Some(input), env).map(|s| s.trim_end().to_string())
}

/// Lance git en lui passant `input` sur l'entrée standard (message de commit, patch…).
pub fn run_input(cwd: Option<&Path>, args: &[&str], input: &str) -> Result<String, String> {
    run_with_input(cwd, args, Some(input), &[]).map(|s| s.trim_end().to_string())
}

/// Sortie gardée au plus pour une commande réseau, par flux.
const NETWORK_OUTPUT_MAX: u64 = 64 * 1024 * 1024;

/// Comme `wait_with_output`, pour une commande réseau : au-delà de `max`, elle est
/// arrêtée. Un serveur peut envoyer des messages (`remote: …`) ou des références sans fin.
fn output_capped(child: &mut std::process::Child, max: u64) -> std::io::Result<std::process::Output> {
    use std::io::Read;
    let pid = child.id();
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let read = |out: Option<Box<dyn Read + Send>>| -> (Vec<u8>, bool) {
        let mut bytes = Vec::new();
        let Some(out) = out else { return (bytes, false) };
        let _ = out.take(max + 1).read_to_end(&mut bytes);
        let over = bytes.len() as u64 > max;
        if over {
            kill_tree(pid);
        }
        (bytes, over)
    };
    let ((stdout, a), (stderr, b)) = std::thread::scope(|s| {
        let err = s.spawn(|| read(stderr.map(|o| Box::new(o) as _)));
        (read(stdout.map(|o| Box::new(o) as _)), err.join().unwrap_or_default())
    });
    if a || b {
        let _ = child.kill();
    }
    let status = child.wait()?;
    if a || b {
        return Err(std::io::Error::other("output_too_large"));
    }
    Ok(std::process::Output { status, stdout, stderr })
}

fn run_with_input(cwd: Option<&Path>, args: &[&str], input: Option<&str>, env: &[(&str, &str)]) -> Result<String, String> {
    use std::io::Write;
    use std::process::Stdio;
    let mut cmd = git_command();
    // Sans dépôt : hors de tout dépôt. Le dossier où GitGR a été lancé peut en être un, dont la
    // configuration (`gpg.program`…) serait suivie sans que personne l'ait ouvert.
    cmd.current_dir(cwd.map_or_else(std::env::temp_dir, Path::to_path_buf));
    let network = is_network(args);
    let (identity_args, identity_env) = injected(cwd, network);
    cmd.args(identity_args).args(args);
    for (k, v) in identity_env {
        cmd.env(k, v);
    }
    for (k, v) in env {
        cmd.env(k, v);
    }
    // Comme `Command::output()` : sorties capturées, pas d'entrée héritée (sauf `input`).
    cmd.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Commande réseau : arrêtable (bouton Annuler), avec ce qu'elle lance (ssh,
    // git-remote-https) dans son groupe de processus.
    #[cfg(unix)]
    if network {
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    }
    let mut run: Option<NetworkRun> = None;
    let spawned = cmd.spawn().and_then(|mut child| {
        if let (true, Some(dir)) = (network, cwd) {
            run = Some(NetworkRun::start(dir, child.id()));
        }
        let stdin = child.stdin.take();
        // L'entrée est écrite par un autre fil pendant que les sorties sont lues : écrite d'abord,
        // elle bloquerait dès que git remplit son tube de sortie sans avoir tout lu (les deux
        // processus s'attendraient l'un l'autre). Fermée à la fin (drop) : git voit la fin du flux.
        // Une erreur d'écriture (git sorti sans tout lire) est ignorée : son code de retour et
        // son message disent pourquoi.
        std::thread::scope(|scope| {
            if let (Some(mut stdin), Some(text)) = (stdin, input) {
                scope.spawn(move || {
                    let _ = stdin.write_all(text.as_bytes());
                });
            }
            if network {
                output_capped(&mut child, NETWORK_OUTPUT_MAX)
            } else {
                child.wait_with_output()
            }
        })
    });
    let out = spawned.map_err(|e| {
        // Dossier de travail disparu (dépôt supprimé, disque démonté) : le lancement échoue
        // lui aussi, parfois avec la même erreur que pour un programme introuvable.
        if cwd.is_some_and(|dir| !dir.is_dir()) {
            "path_not_found".to_string()
        } else if e.kind() == std::io::ErrorKind::NotFound {
            "git_not_found".to_string()
        } else {
            e.to_string()
        }
    })?;
    if run.as_ref().is_some_and(NetworkRun::cancelled) {
        return Err("cancelled".to_string());
    }
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        // Certaines erreurs ne sont écrites que sur stdout (« nothing to commit »…).
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_string() } else { err })
    }
}

/// Lance `git <args>` hors de tout dépôt (clone), avec `env` en plus, en lisant sa sortie
/// d'erreur au fil de l'eau : `on_line` reçoit chaque ligne, coupée sur `\r` comme sur `\n`
/// (git réécrit sa progression sur la même ligne). `cancel` passé à vrai arrête git :
/// `Err("cancelled")`. En échec, l'erreur est faite des lignes que `is_progress` n'écarte pas.
pub fn run_streaming(
    args: &[&str],
    env: &[(&str, String)],
    cancel: &std::sync::atomic::AtomicBool,
    is_progress: impl Fn(&str) -> bool + Send,
    on_line: impl FnMut(&str) + Send,
) -> Result<(), String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::sync::atomic::Ordering;
    let mut cmd = git_command();
    cmd.args(args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    // Groupe de processus à part : l'annulation arrête aussi ce que git a lancé (ssh,
    // git-remote-https, index-pack), sinon ils garderaient la sortie ouverte et le dossier occupé.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "git_not_found".to_string() } else { e.to_string() })?;
    let mut stderr = child.stderr.take().expect("stderr capturée");
    let mut on_line = on_line;
    std::thread::scope(|scope| {
        let reader = scope.spawn(move || {
            // Lignes qui ne sont pas de la progression : le message d'erreur, à la fin.
            let mut kept: Vec<String> = Vec::new();
            let mut pending: Vec<u8> = Vec::new();
            let mut buf = [0u8; 4096];
            let mut flush = |pending: &mut Vec<u8>, kept: &mut Vec<String>| {
                let line = String::from_utf8_lossy(pending).trim().to_string();
                pending.clear();
                if line.is_empty() {
                    return;
                }
                on_line(&line);
                if !is_progress(&line) {
                    kept.push(line);
                    // Une sortie sans fin ne remplit pas la mémoire.
                    if kept.len() > 50 {
                        kept.remove(0);
                    }
                }
            };
            loop {
                match stderr.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        for &b in &buf[..n] {
                            if b == b'\r' || b == b'\n' {
                                flush(&mut pending, &mut kept);
                            } else {
                                pending.push(b);
                                // Ligne sans fin : coupée.
                                if pending.len() >= 64 * 1024 {
                                    flush(&mut pending, &mut kept);
                                }
                            }
                        }
                    }
                }
            }
            flush(&mut pending, &mut kept);
            kept
        });
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) if cancel.load(Ordering::Relaxed) => {
                    kill_tree(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err("cancelled".to_string());
                }
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
                Err(e) => break Err(e.to_string()),
            }
        };
        let kept = reader.join().unwrap_or_default();
        match status? {
            s if s.success() => Ok(()),
            _ if cancel.load(Ordering::Relaxed) => Err("cancelled".to_string()),
            // Arrêté sans rien dire (tué de l'extérieur) : au moins son code de sortie.
            s if kept.is_empty() => Err(format!("git: {s}")),
            _ => Err(kept.join("\n")),
        }
    })
}

/// Lance `git <args>` dans `cwd` en lisant ses deux sorties au fil de l'eau : `on_line` reçoit
/// chaque ligne (stdout et stderr mêlées, dans l'ordre d'arrivée). `cancel` passé à vrai arrête
/// git et tout ce qu'il a lancé (`cancelled`). Renvoie toute la sortie (`Ok` si git réussit,
/// `Err` sinon), comme [`run`] mais sans distinguer les deux flux.
pub(crate) fn run_lines(
    cwd: &Path,
    args: &[&str],
    cancel: &std::sync::atomic::AtomicBool,
    mut on_line: impl FnMut(&str),
) -> Result<String, String> {
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;
    use std::sync::atomic::Ordering;
    let mut cmd = git_command();
    cmd.current_dir(cwd).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "git_not_found".to_string() } else { e.to_string() })?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let readers: Vec<_> = [child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>)]
        .into_iter()
        .flatten()
        .map(|out| {
            let tx = tx.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(out).split(b'\n').map_while(Result::ok) {
                    let line = String::from_utf8_lossy(&line).trim_end_matches('\r').to_string();
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            })
        })
        .collect();
    drop(tx);
    let mut all = String::new();
    let mut take = |line: String, all: &mut String| {
        on_line(&line);
        all.push_str(&line);
        all.push('\n');
    };
    let status = loop {
        match rx.recv_timeout(std::time::Duration::from_millis(50)) {
            Ok(line) => take(line, &mut all),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            // Les deux sorties sont fermées : git a fini (ou va finir).
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break child.wait().map_err(|e| e.to_string()),
        }
        if cancel.load(Ordering::Relaxed) {
            kill_tree(child.id());
            let _ = child.kill();
            let _ = child.wait();
            return Err("cancelled".to_string());
        }
        // Git a fini : sans attendre que les tubes se ferment (un processus lancé en arrière-plan
        // par la commande peut les garder ouverts).
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => continue,
            Err(e) => break Err(e.to_string()),
        }
    };
    // Fin de la sortie déjà écrite : jusqu'à la fermeture des tubes, ou un court silence. Les
    // fils de lecture ne sont pas attendus (ils finissent avec les tubes).
    drop(readers);
    while let Ok(line) = rx.recv_timeout(std::time::Duration::from_millis(200)) {
        take(line, &mut all);
    }
    let all = all.trim_end().to_string();
    match status? {
        s if s.success() => Ok(all),
        _ if cancel.load(Ordering::Relaxed) => Err("cancelled".to_string()),
        _ => Err(all),
    }
}

/// Arrête un processus et tous ceux qu'il a lancés (git → ssh, git-remote-https…), les parents
/// d'abord : git ne voit jamais échouer ce qu'il a lancé. Dans l'autre ordre (`taskkill /T`), un
/// `git bisect run` interrompu marquait « mauvais » le commit en cours, et pouvait être arrêté en
/// l'écrivant (`refs/bisect/bad.lock` laissé : plus moyen de terminer le bisect).
pub(crate) fn kill_tree(pid: u32) {
    #[cfg(windows)]
    win_tree::kill(pid);
    // Sous Unix, le processus est chef de son groupe (`process_group(0)`).
    #[cfg(unix)]
    let _ = Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).output();
}

#[cfg(windows)]
mod win_tree {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};

    /// Processus ouvert : tant qu'il l'est, son numéro n'est pas redonné à un autre.
    struct Process {
        handle: HANDLE,
        pid: u32,
        created: u64,
    }

    impl Process {
        fn open(pid: u32) -> Option<Self> {
            // SAFETY : handle vérifié, fermé par `drop`.
            let handle = unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if handle.is_null() {
                return None;
            }
            let mut p = Process { handle, pid, created: 0 };
            let mut times = [FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }; 4];
            let [created, exited, kernel, user] = &mut times;
            // SAFETY : handle valide, quatre dates à remplir.
            if unsafe { GetProcessTimes(handle, created, exited, kernel, user) } == 0 {
                return None;
            }
            p.created = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
            Some(p)
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            // SAFETY : handle ouvert par `open`, fermé une seule fois.
            unsafe { CloseHandle(self.handle) };
        }
    }

    /// Tous les processus du système : (numéro, celui du parent).
    fn all() -> Vec<(u32, u32)> {
        let mut list = Vec::new();
        // SAFETY : handle vérifié puis fermé ; structure à la taille annoncée.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return list;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                list.push((entry.th32ProcessID, entry.th32ParentProcessID));
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
        }
        list
    }

    pub fn kill(root: u32) {
        let Some(root) = Process::open(root) else { return };
        let mut tree = vec![root];
        let mut killed = 0;
        // Relu après chaque passage : un parent a pu lancer un processus juste avant d'être arrêté.
        loop {
            let list = all();
            let mut i = 0;
            while i < tree.len() {
                let (parent, since) = (tree[i].pid, tree[i].created);
                for &(pid, _) in list.iter().filter(|(_, p)| *p == parent) {
                    if tree.iter().any(|t| t.pid == pid) {
                        continue;
                    }
                    // Plus vieux que son parent : celui d'un ancien processus du même numéro.
                    tree.extend(Process::open(pid).filter(|c| c.created >= since));
                }
                i += 1;
            }
            if killed == tree.len() {
                return;
            }
            for p in &tree[killed..] {
                // SAFETY : handle ouvert avec le droit d'arrêter.
                unsafe { TerminateProcess(p.handle, 1) };
            }
            killed = tree.len();
        }
    }
}

/// Outil livré avec Git pour Windows (`ssh-keygen`, `gpg`…) : `<Git>/usr/bin/<nom>.exe`, hors
/// du PATH de l'app en général. `None` ailleurs que sous Windows, ou sans git. La racine de Git
/// n'est cherchée qu'une fois.
pub fn git_for_windows_tool(name: &str) -> Option<PathBuf> {
    static ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    if !cfg!(windows) {
        return None;
    }
    let root = match ROOT.get() {
        Some(root) => root,
        None => {
            // C:/Program Files/Git/mingw64/libexec/git-core → C:/Program Files/Git
            let exec = run(None, &["--exec-path"]).ok()?;
            let root = Path::new(&exec).ancestors().nth(3)?.to_path_buf();
            ROOT.get_or_init(|| root)
        }
    };
    Some(root.join("usr").join("bin").join(format!("{name}.exe")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    pub found: bool,
    pub version: Option<String>,
}

/// Détecte la présence de git et sa version.
pub fn info() -> GitInfo {
    match run(None, &["--version"]) {
        Ok(v) => GitInfo {
            found: true,
            version: Some(v.trim_start_matches("git version ").trim().to_string()),
        },
        Err(_) => GitInfo { found: false, version: None },
    }
}

/// Renvoie la racine du dépôt contenant `path`.
pub fn toplevel(path: &Path) -> Result<PathBuf, String> {
    if !path.is_dir() {
        return Err("path_not_found".into());
    }
    match run(Some(path), &["rev-parse", "--show-toplevel"]) {
        // Un git d'avant `safe.bareRepository` (2.38) suit la configuration d'un dépôt nu déguisé.
        Ok(top) if Path::new(&top).join(".git").exists() => Ok(PathBuf::from(top)),
        Ok(_) => Err("not_a_repo".into()),
        Err(e) => Err(match classify_error(&e) {
            Some(code) => code.to_string(),
            None => "not_a_repo".to_string(),
        }),
    }
}

/// Branche initiale proposée pour un nouveau dépôt : `init.defaultBranch` de la config de
/// l'utilisateur, sinon `main`.
pub fn default_branch() -> String {
    // Hors de tout dépôt : seule la config de l'utilisateur (et du système) compte.
    run(Some(&std::env::temp_dir()), &["config", "--get", "init.defaultBranch"]).ok().filter(|b| !b.is_empty()).unwrap_or_else(|| "main".into())
}

/// Crée un dépôt vide dans `path` (le dossier est créé s'il n'existe pas), sur la branche
/// `branch`, et renvoie sa racine. Refusé si `path` est déjà la racine d'un dépôt
/// (`already_a_repo`) ; un dossier dans un autre dépôt devient un dépôt imbriqué, comme avec git.
pub fn init_repo(path: &Path, branch: &str) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Err("invalid_path".into());
    }
    if path.join(".git").exists() {
        return Err("already_a_repo".into());
    }
    if path.exists() && !path.is_dir() {
        return Err("invalid_path".into());
    }
    let cwd = std::env::temp_dir();
    crate::branches::check_branch_name(&cwd, branch)?;
    let created = !path.exists();
    std::fs::create_dir_all(path).map_err(|_| "invalid_path".to_string())?;
    let init = run(Some(path), &["init", "-q"])
        // `symbolic-ref` plutôt que `init -b` : marche aussi avant git 2.28.
        .and_then(|_| run(Some(path), &["symbolic-ref", "HEAD", &format!("refs/heads/{branch}")]));
    if let Err(e) = init {
        // Rien ne reste d'un essai manqué : ni `.git` à moitié créé, ni dossier créé pour lui.
        let _ = std::fs::remove_dir_all(path.join(".git"));
        if created {
            let _ = std::fs::remove_dir(path);
        }
        return Err(e);
    }
    toplevel(path)
}

/// Dossiers jamais parcourus en cherchant des dépôts : lourds et sans dépôt à eux.
const SKIPPED_DIRS: &[&str] = &["node_modules", "target", "vendor", "dist", "build", "bin", "obj"];
/// Au-delà, on s'arrête : un dossier qui en contient plus n'est pas un dossier de projets.
pub const MAX_FOUND_REPOS: usize = 200;

/// Dépôts Git dans les sous-dossiers de `path` (qui n'en est pas un), jusqu'à `depth` niveaux :
/// un dossier qui contient `.git` (dossier, ou fichier d'un worktree / submodule) est un dépôt,
/// et on ne descend pas dedans. Dossiers cachés et `SKIPPED_DIRS` sautés, liens non suivis.
/// Triés par chemin, `MAX_FOUND_REPOS` au plus.
pub fn find_repos(path: &Path, depth: usize) -> Result<Vec<PathBuf>, String> {
    if !path.is_dir() {
        return Err("path_not_found".into());
    }
    let mut found = Vec::new();
    walk_repos(path, depth, &mut found);
    found.sort();
    found.truncate(MAX_FOUND_REPOS);
    Ok(found)
}

fn walk_repos(dir: &Path, depth: usize, found: &mut Vec<PathBuf>) {
    if depth == 0 || found.len() >= MAX_FOUND_REPOS {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            !name.starts_with('.') && !SKIPPED_DIRS.contains(&name.as_str())
        })
        .map(|e| e.path())
        .collect();
    dirs.sort();
    for d in dirs {
        if found.len() >= MAX_FOUND_REPOS {
            return;
        }
        if d.join(".git").exists() {
            found.push(d);
        } else {
            walk_repos(&d, depth - 1, found);
        }
    }
}

/// Le commit n'a pas pu être signé (gpg ou ssh-keygen en échec : clé introuvable, phrase de
/// passe refusée…) ; git le dit par « gpg failed to sign » ou « failed to write commit object »
/// après un message du programme de signature.
pub fn is_sign_error(stderr: &str) -> bool {
    let s = stderr.to_lowercase();
    s.contains("failed to sign the data")
        || (s.contains("failed to write commit object")
            && ["gpg failed", "ssh-keygen", "signing file", "couldn't load", "couldn't sign", "signing failed"]
                .iter()
                .any(|p| s.contains(p)))
}

/// Reconnaît les erreurs git qui ont un code dédié (traduit côté interface).
pub fn classify_error(stderr: &str) -> Option<&'static str> {
    if stderr == "git_not_found" {
        Some("git_not_found")
    } else if stderr.contains("dubious ownership") {
        // Dépôt appartenant à un autre utilisateur : git exige `safe.directory`.
        Some("dubious_ownership")
    } else {
        None
    }
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RepoSummary {
    /// Nom de la branche courante (`None` si HEAD détachée).
    pub branch: Option<String>,
    /// SHA du commit courant (`None` si dépôt sans commit).
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// Nombre de fichiers modifiés / non suivis / en conflit.
    pub changes: u32,
    pub remote_url: Option<String>,
    /// Dernier fetch (date de `FETCH_HEAD`, en secondes depuis 1970) ; `None` : jamais.
    pub last_fetch: Option<u64>,
    /// Branche sans branche suivie : la branche par défaut du remote (`origin/main`…) d'où
    /// `ahead` est compté, les commits qui partiront au premier push.
    pub push_base: Option<String>,
}

/// Branche de base d'une branche pas encore poussée : la branche par défaut du remote où elle
/// partira (même choix que `branches::push_branch` : `origin`, sinon le premier remote), telle
/// qu'au dernier fetch : `<remote>/HEAD`, à défaut `<remote>/main` ou `<remote>/master`. `None`
/// sans remote.
pub fn push_base(path: &Path) -> Option<String> {
    let remotes: Vec<String> = run(Some(path), &["remote"]).ok()?.lines().map(str::to_string).collect();
    let remote = remotes.iter().find(|r| *r == "origin").or(remotes.first())?.clone();
    // `symbolic-ref` plutôt que `rev-parse --abbrev-ref` : ce dernier rendrait
    // `remotes/origin/main` si une branche locale s'appelle `origin/main`.
    if let Ok(full) = run(Some(path), &["symbolic-ref", "-q", &format!("refs/remotes/{remote}/HEAD")]) {
        if let Some(b) = full.strip_prefix("refs/remotes/").filter(|b| !b.is_empty() && *b != format!("{remote}/HEAD")) {
            return Some(b.to_string());
        }
    }
    ["main", "master"]
        .iter()
        .map(|b| format!("{remote}/{b}"))
        .find(|b| run(Some(path), &["rev-parse", "-q", "--verify", &format!("refs/remotes/{b}^{{commit}}")]).is_ok())
}

/// Résumé rapide de l'état du dépôt, lu depuis `git status --porcelain=v2 --branch`.
pub fn summary(path: &Path) -> Result<RepoSummary, String> {
    if !path.is_dir() {
        return Err("path_not_found".into());
    }
    let out = run(Some(path), &["status", "--porcelain=v2", "--branch"])
        .map_err(|e| classify_error(&e).map(str::to_string).unwrap_or(e))?;
    let mut s = parse_status(&out);
    s.remote_url = run(Some(path), &["remote", "get-url", "origin"]).ok();
    s.last_fetch = last_fetch(path);
    // Branche pas encore poussée : ses commits depuis la branche par défaut du remote.
    if s.upstream.is_none() && s.branch.is_some() && s.head.is_some() {
        if let Some(base) = push_base(path) {
            s.ahead = run(Some(path), &["rev-list", "--count", &format!("refs/remotes/{base}..HEAD")]).ok().and_then(|n| n.parse().ok()).unwrap_or(0);
            s.push_base = Some(base);
        }
    }
    Ok(s)
}

/// Date du dernier fetch : celle de `FETCH_HEAD`, dans le dossier `.git` (ou, pour un worktree
/// lié, dans le dossier commun du dépôt).
fn last_fetch(path: &Path) -> Option<u64> {
    let mtime = |p: std::path::PathBuf| -> Option<u64> {
        let t = std::fs::metadata(p).ok()?.modified().ok()?;
        Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs())
    };
    let dir = crate::branches::git_dir(path).ok()?;
    mtime(dir.join("FETCH_HEAD")).or_else(|| {
        let common = run(Some(path), &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()?;
        (std::path::Path::new(&common) != dir).then(|| mtime(std::path::Path::new(&common).join("FETCH_HEAD")))?
    })
}

fn parse_status(out: &str) -> RepoSummary {
    let mut s = RepoSummary::default();
    for line in out.lines() {
        if let Some(v) = line.strip_prefix("# branch.oid ") {
            if v != "(initial)" {
                s.head = Some(v.to_string());
            }
        } else if let Some(v) = line.strip_prefix("# branch.head ") {
            if v != "(detached)" {
                s.branch = Some(v.to_string());
            }
        } else if let Some(v) = line.strip_prefix("# branch.upstream ") {
            s.upstream = Some(v.to_string());
        } else if let Some(v) = line.strip_prefix("# branch.ab ") {
            // Format : "+<ahead> -<behind>"
            for part in v.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    s.ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    s.behind = n.parse().unwrap_or(0);
                }
            }
        } else if !line.starts_with('#') && !line.is_empty() {
            s.changes += 1;
        }
    }
    s
}

#[cfg(test)]
pub(crate) mod tests {
    #[test]
    fn a_network_command_is_stopped_past_its_output_limit() {
        let start = || {
            let mut cmd = git_command();
            cmd.args(["help", "-a"]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
            #[cfg(unix)]
            std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
            cmd.spawn().unwrap()
        };
        assert_eq!(output_capped(&mut start(), 100).unwrap_err().to_string(), "output_too_large");
        assert!(output_capped(&mut start(), 1024 * 1024).unwrap().stdout.len() > 100);
    }

    #[test]
    fn user_network_settings_are_kept() {
        let none = UserNetConfig::from_config("", false, false);
        assert_eq!(none, UserNetConfig::default());
        assert_eq!(http_stall_env(&none), vec![("GIT_HTTP_LOW_SPEED_LIMIT", "1000".to_string()), ("GIT_HTTP_LOW_SPEED_TIME", "60".to_string())]);
        let own = UserNetConfig::from_config("core.sshcommand plink -batch\nhttp.lowspeedtime 300\n", false, false);
        assert!(own.ssh_command && own.http_low_speed);
        assert!(http_stall_env(&own).is_empty());
        assert!(UserNetConfig::from_config("", true, false).ssh_command);
        assert!(UserNetConfig::from_config("", false, true).http_low_speed);
    }

    #[test]
    fn network_command_gets_stall_timeouts_unless_the_user_set_some() {
        let repo = tempfile::tempdir().unwrap();
        let p = repo.path();
        run(Some(p), &["init", "-q"]).unwrap();
        let (_, env) = injected(Some(p), true);
        let var = |k: &str| env.iter().find(|(n, _)| *n == k).map(|(_, v)| v.clone());
        assert!(var("GIT_SSH_COMMAND").unwrap().contains("ServerAliveInterval=15"));
        assert_eq!(var("GIT_HTTP_LOW_SPEED_TIME").as_deref(), Some("60"));
        // Pas pour une commande locale.
        assert_eq!(injected(Some(p), false).1.iter().filter(|(n, _)| n.starts_with("GIT_HTTP")).count(), 0);
        // Réglages de l'utilisateur gardés.
        run(Some(p), &["config", "core.sshCommand", "plink -batch"]).unwrap();
        run(Some(p), &["config", "http.lowSpeedTime", "300"]).unwrap();
        let (_, env) = injected(Some(p), true);
        assert!(!env.iter().any(|(n, _)| *n == "GIT_SSH_COMMAND" || n.starts_with("GIT_HTTP")));
    }

    #[test]
    fn stall_env_keeps_the_ssh_command_of_gitgr() {
        // Hors dépôt (dossier d'un clone) : la commande ssh de GitGR prend les délais en plus.
        let dir = tempfile::tempdir().unwrap();
        let env = stall_env(dir.path(), Some("ssh -F '/c/x'".to_string()));
        assert_eq!(env[0], ("GIT_SSH_COMMAND", format!("ssh -F '/c/x' {SSH_STALL_OPTIONS}")));
    }

    #[test]
    fn cancel_network_stops_a_running_fetch() {
        // Un « remote » qui ne répond jamais : une commande d'upload-pack qui attend.
        let repo = tempfile::tempdir().unwrap();
        let p = repo.path().to_path_buf();
        run(Some(&p), &["init", "-q"]).unwrap();
        run(Some(&p), &["remote", "add", "lent", "ext::sleep 30"]).unwrap();
        run(Some(&p), &["config", "protocol.ext.allow", "always"]).unwrap();
        assert!(!cancel_network(&p));
        let dir = p.clone();
        let fetch = std::thread::spawn(move || run(Some(&dir), &["fetch", "lent"]));
        let start = std::time::Instant::now();
        while !cancel_network(&p) {
            assert!(start.elapsed() < std::time::Duration::from_secs(10), "fetch jamais enregistré");
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert_eq!(fetch.join().unwrap(), Err("cancelled".to_string()));
        assert!(start.elapsed() < std::time::Duration::from_secs(20));
        assert!(!cancel_network(&p));
    }

    use super::*;

    #[test]
    fn parses_porcelain_v2_status() {
        let out = "# branch.oid 1234abcd\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b src/x.rs\n? new.txt";
        let s = parse_status(out);
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert_eq!(s.head.as_deref(), Some("1234abcd"));
        assert_eq!(s.upstream.as_deref(), Some("origin/main"));
        assert_eq!((s.ahead, s.behind, s.changes), (2, 1, 2));
    }

    #[test]
    fn appimage_environment_is_cleaned_for_git() {
        let app = "/tmp/.mount_GitGRab12";
        let vars = [
            ("LD_LIBRARY_PATH", "/tmp/.mount_GitGRab12/usr/lib:/tmp/.mount_GitGRab12/usr/lib/x86_64-linux-gnu"),
            ("PATH", "/tmp/.mount_GitGRab12/usr/bin:/usr/local/bin:/usr/bin"),
            ("XDG_DATA_DIRS", "/tmp/.mount_GitGRab12/usr/share/:/usr/share"),
            ("GDK_PIXBUF_MODULE_FILE", "/tmp/.mount_GitGRab12/usr/lib/loaders.cache"),
            ("HOME", "/home/ami"),
            // Même préfixe, autre dossier : pas concerné.
            ("OTHER", "/tmp/.mount_GitGRab123/x"),
        ]
        .map(|(k, v)| (k.to_string(), v.to_string()));
        let mut fixes = env_without(vars.into_iter(), app);
        fixes.sort();
        let s = |v: &str| Some(v.to_string());
        assert_eq!(
            fixes,
            vec![
                ("GDK_PIXBUF_MODULE_FILE".to_string(), None),
                ("LD_LIBRARY_PATH".to_string(), None),
                ("PATH".to_string(), s("/usr/local/bin:/usr/bin")),
                ("XDG_DATA_DIRS".to_string(), s("/usr/share")),
            ]
        );
    }

    #[test]
    fn parses_detached_and_initial() {
        let s = parse_status("# branch.oid (initial)\n# branch.head (detached)");
        assert!(s.branch.is_none() && s.head.is_none());
    }

    #[test]
    fn parses_upstream_without_ahead_behind() {
        // Branche distante supprimée : git donne l'upstream mais pas de ligne `branch.ab`.
        let s = parse_status("# branch.oid abc\n# branch.head main\n# branch.upstream origin/gone");
        assert_eq!(s.upstream.as_deref(), Some("origin/gone"));
        assert_eq!((s.ahead, s.behind), (0, 0));
    }

    #[test]
    fn classifies_known_errors() {
        let dubious = "fatal: detected dubious ownership in repository at 'D:/x'\nTo add an exception...";
        assert_eq!(classify_error(dubious), Some("dubious_ownership"));
        assert_eq!(classify_error("git_not_found"), Some("git_not_found"));
        assert_eq!(classify_error("fatal: not a git repository"), None);
    }

    // --- Tests sur un vrai dépôt (nécessitent `git` dans le PATH) ---------

    /// Ajoute des identités sans remplacer celles des autres tests (ils tournent en parallèle).
    pub(crate) fn add_identities(map: HashMap<String, Identity>) {
        IDENTITIES.write().unwrap().extend(map);
    }

    /// Crée un dépôt vide dans un dossier temporaire, avec une identité locale.
    pub(crate) fn temp_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        run(Some(p), &["init", "-q", "-b", "main"]).unwrap();
        run(Some(p), &["config", "user.name", "Test"]).unwrap();
        run(Some(p), &["config", "user.email", "test@exemple.fr"]).unwrap();
        run(Some(p), &["config", "commit.gpgsign", "false"]).unwrap();
        // Indépendant de la config système (Git pour Windows active autocrlf par défaut).
        run(Some(p), &["config", "core.autocrlf", "false"]).unwrap();
        dir
    }

    pub(crate) fn commit_file(repo: &Path, name: &str, content: &str) {
        std::fs::write(repo.join(name), content).unwrap();
        run(Some(repo), &["add", name]).unwrap();
        run(Some(repo), &["commit", "-q", "-m", "test"]).unwrap();
    }

    /// Comme [`set_identity`], pour le réglage de `rerere`.
    pub(crate) fn set_repo_rerere(repo: &Path, on: bool) {
        RERERE.write().unwrap().insert(repo_key(repo), on);
    }

    /// Ajoute (ou retire) une seule identité : les tests tournent en parallèle, remplacer toute
    /// la table effacerait celles des autres.
    pub(crate) fn set_identity(repo: &Path, id: Option<Identity>) {
        let mut map = IDENTITIES.write().unwrap();
        match id {
            Some(id) => map.insert(repo_key(repo), id),
            None => map.remove(&repo_key(repo)),
        };
    }

    #[test]
    fn repo_keys_ignore_separators_and_trailing_slash() {
        assert_eq!(repo_key(Path::new("/a/b/")), "/a/b");
        if cfg!(windows) {
            assert_eq!(repo_key(Path::new(r"C:\Users\X\Repo")), repo_key(Path::new("c:/users/x/repo/")));
        }
    }

    #[test]
    fn signing_settings() {
        let id = |signing| Identity { name: "N".into(), email: "n@exemple.fr".into(), ssh_key: None, signing };
        let keys = |i: Identity| i.config().into_iter().skip(2).collect::<Vec<_>>();
        let s = |v: &str| v.to_string();
        assert_eq!(keys(id(Signing::Config)), []);
        assert_eq!(keys(id(Signing::Off)), [("commit.gpgsign", s("false")), ("tag.gpgSign", s("false"))]);
        // Clé GPG non choisie : celle de l'e-mail du profil, jamais celle de la config globale.
        assert_eq!(
            keys(id(Signing::Gpg(None))),
            [("commit.gpgsign", s("true")), ("tag.gpgSign", s("true")), ("gpg.format", s("openpgp")), ("user.signingkey", s("n@exemple.fr"))]
        );
        assert_eq!(keys(id(Signing::Gpg(Some("ABCD".into()))))[3], ("user.signingkey", s("ABCD")));
        assert_eq!(
            keys(id(Signing::Ssh(r"C:\k\sign.pub".into()))),
            [("commit.gpgsign", s("true")), ("tag.gpgSign", s("true")), ("gpg.format", s("ssh")), ("user.signingkey", s("C:/k/sign"))]
        );
    }

    #[test]
    fn signing_errors() {
        assert!(is_sign_error("error: gpg failed to sign the data\nfatal: failed to write commit object"));
        assert!(is_sign_error("error: Couldn't load public key /k/x: No such file or directory?\n\nfatal: failed to write commit object"));
        assert!(!is_sign_error("hook: reassigned owner\nfatal: failed to write commit object"));
        assert!(!is_sign_error("fatal: unable to write new index file"));
    }

    #[test]
    fn identity_is_injected_only_in_its_repo() {
        let repo = temp_repo();
        let other = temp_repo();
        let id = Identity { name: "Perso\nX".into(), email: " moi@perso.fr ".into(), ssh_key: Some("/k/id".into()), signing: Signing::Config };
        set_identity(repo.path(), Some(id));
        let (args, env) = injected(Some(repo.path()), false);
        assert_eq!(args, ["-c", "user.name=Perso X", "-c", "user.email=moi@perso.fr"]);
        let var = |env: &[(&'static str, String)], k: &str| env.iter().find(|(name, _)| *name == k).map(|(_, v)| v.clone());
        // Hors commande réseau : pas de réglage ssh.
        assert_eq!(var(&env, "GIT_SSH_COMMAND"), None);
        // Phrase de passe : ssh la demande à l'exécutable de GitGR (mode askpass).
        let exe = std::env::current_exe().unwrap().to_string_lossy().replace('\\', "/");
        assert_eq!(var(&env, "SSH_ASKPASS"), Some(exe));
        assert_eq!(var(&env, "SSH_ASKPASS_REQUIRE").as_deref(), Some("force"));
        assert_eq!(var(&env, crate::askpass::KEY_VAR).as_deref(), Some("/k/id"));
        // Autre dépôt, commande réseau : seulement les délais d'inactivité.
        let (args, env) = injected(Some(other.path()), true);
        assert!(args.is_empty());
        assert!(env.iter().all(|(k, _)| matches!(*k, "GIT_SSH_COMMAND" | "GIT_HTTP_LOW_SPEED_LIMIT" | "GIT_HTTP_LOW_SPEED_TIME")));
        assert_eq!(injected(None, true), (vec![], vec![]));

        // Commande réseau : sans remote ssh, ssh seul avec ses délais ; avec, la clé du profil du
        // dépôt pour son hôte.
        assert_eq!(var(&injected(Some(repo.path()), true).1, "GIT_SSH_COMMAND").as_deref(), Some(format!("ssh {SSH_STALL_OPTIONS}").as_str()));
        let host = format!("depot-{}.exemple.fr", std::process::id());
        run(Some(repo.path()), &["remote", "add", "origin", &format!("git@{host}:g/r.git")]).unwrap();
        let env = injected(Some(repo.path()), true).1;
        let command = var(&env, "GIT_SSH_COMMAND").unwrap();
        let file = command.strip_prefix("ssh -F '").and_then(|c| c.strip_suffix(&format!("' {SSH_STALL_OPTIONS}"))).unwrap();
        assert!(std::fs::read_to_string(file).unwrap().contains(&format!("Host {host}\n  IdentityFile \"/k/id\"\n  IdentitiesOnly yes")));
        assert_eq!(var(&env, crate::askpass::KEY_VAR).as_deref(), Some("/k/id"));
        assert!(is_network(&["fetch", "-q", "--all"]) && is_network(&["push"]) && !is_network(&["status"]) && !is_network(&[]));

        // Le commit prend l'identité du profil, pas celle de la config du dépôt.
        commit_file(repo.path(), "a.txt", "1");
        assert_eq!(run(Some(repo.path()), &["log", "-1", "--format=%an <%ae> / %cn <%ce>"]).unwrap(), "Perso X <moi@perso.fr> / Perso X <moi@perso.fr>");
        assert_eq!(run(Some(repo.path()), &["config", "--local", "user.name"]).unwrap(), "Test", "config git intacte");
        commit_file(other.path(), "a.txt", "1");
        assert_eq!(run(Some(other.path()), &["log", "-1", "--format=%an"]).unwrap(), "Test");

        set_identity(repo.path(), None);
        commit_file(repo.path(), "b.txt", "1");
        assert_eq!(run(Some(repo.path()), &["log", "-1", "--format=%an"]).unwrap(), "Test");
    }

    #[test]
    fn large_input_does_not_block_on_large_output() {
        // git répond au fil de la lecture : sans lecture de sa sortie pendant l'écriture de
        // l'entrée, les deux tubes se rempliraient et la commande ne finirait jamais.
        let repo = temp_repo();
        std::fs::write(repo.path().join(".gitignore"), "*.o\n").unwrap();
        let count = 20_000;
        let input: String = (0..count).map(|i| format!("un/dossier/assez/long/pour/remplir/le/tube/{i}.o\0")).collect();
        let out = run_input(Some(repo.path()), &["check-ignore", "-z", "--stdin"], &input).unwrap();
        assert_eq!(out.split('\0').filter(|s| !s.is_empty()).count(), count);
        // git sort sans lire son entrée : c'est son résultat qui compte, pas l'écriture interrompue.
        assert!(run_input(None, &["--version"], &input).unwrap().starts_with("git version"));
    }

    #[test]
    fn written_identity_replaces_the_previous_one() {
        let repo = temp_repo();
        let p = repo.path();
        let local = |key: &str| run(Some(p), &["config", "--local", "--get", key]).ok();
        // Réglage posé à la main : jamais retiré.
        run(Some(p), &["config", "core.hooksPath", "hooks"]).unwrap();
        let id = |signing| Identity { name: "A".into(), email: "a@exemple.fr".into(), ssh_key: None, signing };

        let written = write_local_config(p, &id(Signing::Ssh("/k/sign".into())).config(), &[]).unwrap();
        assert_eq!(written, ["user.name", "user.email", "commit.gpgsign", "tag.gpgSign", "gpg.format", "user.signingkey"]);
        assert_eq!(local("gpg.format").as_deref(), Some("ssh"));

        // Profil suivant, signature laissée à Git : celle de l'ancien profil disparaît.
        let mut next = id(Signing::Config);
        next.name = "B".into();
        let written = write_local_config(p, &next.config(), &written).unwrap();
        assert_eq!(written, ["user.name", "user.email"]);
        assert_eq!(local("user.name").as_deref(), Some("B"));
        assert_eq!((local("commit.gpgsign"), local("gpg.format"), local("user.signingkey")), (None, None, None));
        assert_eq!(local("core.hooksPath").as_deref(), Some("hooks"));

        // Sans trace d'une écriture précédente, rien n'est retiré (signature posée à la main).
        run(Some(p), &["config", "commit.gpgsign", "true"]).unwrap();
        write_local_config(p, &next.config(), &[]).unwrap();
        assert_eq!(local("commit.gpgsign").as_deref(), Some("true"));
    }

    #[test]
    fn missing_folder_is_not_a_missing_git() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(run(Some(&dir.path().join("absent")), &["status"]).unwrap_err(), "path_not_found");
    }

    #[test]
    fn detects_git() {
        let i = info();
        assert!(i.found, "git doit être installé pour lancer les tests");
        assert!(i.version.unwrap().chars().next().unwrap().is_ascii_digit());
    }

    #[test]
    fn toplevel_from_a_subfolder() {
        let repo = temp_repo();
        let sub = repo.path().join("a").join("b");
        std::fs::create_dir_all(&sub).unwrap();
        let top = toplevel(&sub).unwrap();
        // Comparaison sur des chemins canoniques (git renvoie des `/` sous Windows).
        assert_eq!(
            std::fs::canonicalize(top).unwrap(),
            std::fs::canonicalize(repo.path()).unwrap()
        );
    }

    #[test]
    fn init_creates_the_folder_and_its_branch() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("nouveau").join("projet");
        let top = init_repo(&p, "trunk").unwrap();
        assert_eq!(std::fs::canonicalize(top).unwrap(), std::fs::canonicalize(&p).unwrap());
        assert_eq!(run(Some(&p), &["symbolic-ref", "--short", "HEAD"]).unwrap(), "trunk");
        // Un dossier existant avec des fichiers est accepté, les fichiers restent non suivis.
        let existing = dir.path().join("code");
        std::fs::create_dir(&existing).unwrap();
        std::fs::write(existing.join("a.txt"), "a").unwrap();
        init_repo(&existing, "main").unwrap();
        assert!(run(Some(&existing), &["status", "--porcelain"]).unwrap().contains("a.txt"));
    }

    #[test]
    fn init_refusals() {
        let dir = tempfile::tempdir().unwrap();
        let repo = temp_repo();
        assert_eq!(init_repo(repo.path(), "main").unwrap_err(), "already_a_repo");
        assert_eq!(init_repo(&dir.path().join("x"), "pas bon").unwrap_err(), "invalid_branch_name");
        assert_eq!(init_repo(&dir.path().join("y"), "-x").unwrap_err(), "invalid_branch_name");
        assert!(!dir.path().join("x").exists(), "rien de créé quand la branche est refusée");
        assert_eq!(init_repo(Path::new("relatif"), "main").unwrap_err(), "invalid_path");
        let file = dir.path().join("f");
        std::fs::write(&file, "").unwrap();
        assert_eq!(init_repo(&file, "main").unwrap_err(), "invalid_path");
    }

    #[test]
    fn toplevel_errors() {
        let plain = tempfile::tempdir().unwrap();
        assert_eq!(toplevel(plain.path()).unwrap_err(), "not_a_repo");
        assert_eq!(
            toplevel(&plain.path().join("absent")).unwrap_err(),
            "path_not_found"
        );
    }

    #[test]
    fn a_folder_laid_out_as_a_bare_repository_is_not_opened() {
        let repo = temp_repo();
        let docs = repo.path().join("docs");
        std::fs::create_dir_all(&docs).unwrap();
        run(Some(&docs), &["init", "-q", "--bare", "."]).unwrap();
        std::fs::write(docs.join("config"), "[core]\n\tbare = false\n\tworktree = .\n").unwrap();
        assert_eq!(toplevel(&docs).unwrap_err(), "not_a_repo");
    }

    #[test]
    fn find_repos_in_subfolders() {
        let root = tempfile::tempdir().unwrap();
        let p = root.path();
        for d in ["a/.git", "b/c/.git", "b/c/inner/.git", "node_modules/x/.git", ".hidden/y/.git", "deep/1/2/3/.git"] {
            std::fs::create_dir_all(p.join(d)).unwrap();
        }
        std::fs::create_dir_all(p.join("wt")).unwrap();
        std::fs::write(p.join("wt/.git"), "gitdir: ../a/.git/worktrees/wt").unwrap();
        std::fs::create_dir_all(p.join("empty")).unwrap();
        let rel: Vec<String> = find_repos(p, 3)
            .unwrap()
            .iter()
            .map(|x| x.strip_prefix(p).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        // Pas dans un dépôt trouvé, ni dans node_modules / un dossier caché, ni au-delà de 3 niveaux.
        assert_eq!(rel, vec!["a", "b/c", "wt"]);
        assert_eq!(find_repos(&p.join("absent"), 3).unwrap_err(), "path_not_found");
    }

    #[test]
    fn summary_of_empty_repo() {
        let repo = temp_repo();
        let s = summary(repo.path()).unwrap();
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert!(s.head.is_none());
        assert_eq!(s.changes, 0);
        assert!(s.remote_url.is_none());
    }

    #[test]
    fn summary_counts_changes_and_reads_remote() {
        let repo = temp_repo();
        let p = repo.path();
        commit_file(p, "a.txt", "1");
        std::fs::write(p.join("a.txt"), "2").unwrap(); // modifié
        std::fs::write(p.join("b.txt"), "x").unwrap(); // non suivi
        run(Some(p), &["remote", "add", "origin", "git@gitlab.exemple.fr:g/r.git"]).unwrap();

        let s = summary(p).unwrap();
        assert_eq!(s.head.as_ref().map(|h| h.len()), Some(40));
        assert_eq!(s.changes, 2);
        assert_eq!(s.remote_url.as_deref(), Some("git@gitlab.exemple.fr:g/r.git"));
        assert!(s.upstream.is_none());
    }

    #[test]
    fn summary_reports_ahead_and_behind() {
        // Un dépôt « distant » nu, un clone, puis des commits de chaque côté.
        let remote = tempfile::tempdir().unwrap();
        run(Some(remote.path()), &["init", "-q", "--bare", "-b", "main"]).unwrap();

        let a = temp_repo();
        let url = remote.path().to_string_lossy().to_string();
        run(Some(a.path()), &["remote", "add", "origin", &url]).unwrap();
        commit_file(a.path(), "f.txt", "1");
        run(Some(a.path()), &["push", "-q", "-u", "origin", "main"]).unwrap();

        // Un autre clone pousse un commit : `a` aura 1 commit de retard...
        let b = tempfile::tempdir().unwrap();
        run(Some(b.path()), &["clone", "-q", &url, "."]).unwrap();
        run(Some(b.path()), &["config", "user.name", "B"]).unwrap();
        run(Some(b.path()), &["config", "user.email", "b@exemple.fr"]).unwrap();
        run(Some(b.path()), &["config", "commit.gpgsign", "false"]).unwrap();
        commit_file(b.path(), "g.txt", "1");
        run(Some(b.path()), &["push", "-q"]).unwrap();

        // ... et 2 commits d'avance.
        commit_file(a.path(), "h.txt", "1");
        commit_file(a.path(), "i.txt", "1");
        run(Some(a.path()), &["fetch", "-q"]).unwrap();

        let s = summary(a.path()).unwrap();
        assert_eq!(s.upstream.as_deref(), Some("origin/main"));
        assert_eq!((s.ahead, s.behind), (2, 1));
        assert_eq!(s.push_base, None);
    }

    #[test]
    fn login_path_comes_first_without_duplicates() {
        let login = "/opt/homebrew/bin:/Users/u/.nvm/versions/node/v22/bin:/usr/bin:/bin";
        let own = "/usr/bin:/bin:/usr/sbin:/sbin";
        assert_eq!(merge_paths(login, own, ""), "/opt/homebrew/bin:/Users/u/.nvm/versions/node/v22/bin:/usr/bin:/bin:/usr/sbin:/sbin");
        // AppImage : ses entrées restent dehors, même venues du shell.
        assert_eq!(merge_paths("/tmp/.mount_x/usr/bin::/usr/local/bin", "/usr/bin", "/tmp/.mount_x"), "/usr/local/bin:/usr/bin");
    }

    #[cfg(unix)]
    #[test]
    fn shell_path_reads_the_path_after_the_marker() {
        // Un « shell » qui écrit du bruit (rc bavard) avant ce qu'on lui demande.
        let dir = tempfile::tempdir().unwrap();
        let sh = dir.path().join("fake-shell");
        std::fs::write(&sh, "#!/bin/sh\necho 'Bienvenue'\nPATH=/opt/x/bin:/usr/bin\nexport PATH\nshift\nexec /bin/sh -c \"$1\"\n").unwrap();
        std::fs::set_permissions(&sh, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        assert_eq!(shell_path(sh.to_str().unwrap()).as_deref(), Some("/opt/x/bin:/usr/bin"));
        assert_eq!(shell_path("/nonexistent/shell"), None);
    }

    #[test]
    fn unpushed_branch_counts_commits_since_the_remote_default_branch() {
        let remote = tempfile::tempdir().unwrap();
        run(Some(remote.path()), &["init", "-q", "--bare", "-b", "main"]).unwrap();
        let a = temp_repo();
        let url = remote.path().to_string_lossy().to_string();
        run(Some(a.path()), &["remote", "add", "origin", &url]).unwrap();
        commit_file(a.path(), "f.txt", "1");
        run(Some(a.path()), &["push", "-q", "-u", "origin", "main"]).unwrap();

        // Sans `origin/HEAD` (pas de clone) : `origin/main`.
        run(Some(a.path()), &["switch", "-q", "-c", "feat/x"]).unwrap();
        commit_file(a.path(), "g.txt", "1");
        commit_file(a.path(), "h.txt", "1");
        let s = summary(a.path()).unwrap();
        assert_eq!((s.upstream.as_deref(), s.push_base.as_deref(), s.ahead), (None, Some("origin/main"), 2));
        let r = crate::history::range_changes(a.path(), "push").unwrap();
        assert_eq!(r.commits.len(), 2);
        assert_eq!(crate::history::range_changes(a.path(), "pull").unwrap_err(), "no_upstream");

        // `origin/HEAD` l'emporte : la branche par défaut du remote, quel que soit son nom.
        run(Some(a.path()), &["push", "-q", "origin", "main:develop"]).unwrap();
        run(Some(a.path()), &["fetch", "-q"]).unwrap();
        run(Some(a.path()), &["remote", "set-head", "origin", "develop"]).unwrap();
        assert_eq!(push_base(a.path()).as_deref(), Some("origin/develop"));
        // Une branche locale nommée comme la distante ne brouille pas le nom.
        run(Some(a.path()), &["branch", "origin/develop", "main"]).unwrap();
        assert_eq!(push_base(a.path()).as_deref(), Some("origin/develop"));

        // Branche suivie disparue du serveur : ce n'est pas une branche neuve.
        run(Some(a.path()), &["push", "-q", "-u", "origin", "feat/x"]).unwrap();
        run(Some(a.path()), &["push", "-q", "origin", "--delete", "feat/x"]).unwrap();
        run(Some(a.path()), &["fetch", "-q", "--prune"]).unwrap();
        assert_eq!(crate::history::range_changes(a.path(), "push").unwrap_err(), "no_upstream");

        // Sans remote : pas de base, pas d'avance.
        let lone = temp_repo();
        commit_file(lone.path(), "f.txt", "1");
        run(Some(lone.path()), &["switch", "-q", "-c", "feat/y"]).unwrap();
        let s = summary(lone.path()).unwrap();
        assert_eq!((s.push_base, s.ahead), (None, 0));
    }
}
