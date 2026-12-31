// Types partagés avec le backend Rust (voir src-tauri/src/*.rs, sérialisés en camelCase).

import type { LineAt } from "./diffPos";

export interface GitInfo {
  found: boolean;
  version: string | null;
}

/** Système et architecture (cf. `system_info` côté Rust), pour un rapport de bug. */
export interface SystemInfo {
  os: string;
  arch: string;
}

/** Paquet par lequel GitGR est installé (cf. `install_kind` côté Rust) : `nsis`, `msi`,
 *  `appimage` et `app` (macOS) se mettent à jour seuls, `deb` / `rpm` par le gestionnaire de
 *  paquets ; `none` : build hors paquet (développement), pas de mise à jour. */
export type InstallKind = "nsis" | "msi" | "appimage" | "deb" | "rpm" | "app" | "none";

/** Version plus récente annoncée par le manifeste de la dernière release. */
export interface UpdateInfo {
  version: string;
  /** Notes de la release (Markdown), si le manifeste en donne. */
  notes: string | null;
  /** Date de publication (RFC 3339). */
  date: string | null;
}

export interface RepoEntry {
  /** Racine du dépôt ; sert aussi d'identifiant. */
  path: string;
  name: string;
  /** Millisecondes depuis l'epoch Unix. */
  lastOpened: number;
  /** Nom affiché choisi dans l'app ; absent = nom du dossier. */
  alias?: string;
  /** Couleur de la pastille d'onglet ; absente = automatique. */
  color?: ColorValue;
  /** Icône d'onglet : nom du fichier copié dans le dossier de GitGR (`icons/`) ; absente = la
   *  pastille de couleur. */
  icon?: string;
}

export interface Session {
  openTabs: string[];
  active: string | null;
}

export type ThemeSetting = "system" | "light" | "dark";
export type LanguageSetting = "system" | "fr" | "en";
/** Fichiers d'un commit : liste à plat ou arborescence des dossiers. */
export type FileViewSetting = "list" | "tree";
/** Diffs : une colonne (inline) ou avant / après côte à côte (split). */
export type DiffViewSetting = "inline" | "split";

export interface Settings {
  theme: ThemeSetting;
  /** Raccourcis changés (Réglages › Raccourcis clavier) : combinaisons par raccourci. */
  shortcuts?: Record<string, string[]>;
  language: LanguageSetting;
  /** Interface en français : mots et verbes Git en français (indexer, pousser…) au lieu de
   *  l'anglais (stage, push…) ; absent : en anglais. */
  gitTermsFrench?: boolean;
  /** Absent dans un état enregistré par une version antérieure. */
  fileView?: FileViewSetting;
  diffView?: DiffViewSetting;
  /** Diffs sans les changements d'espaces (`git diff -w`). */
  diffIgnoreWs?: boolean;
  /** Diffs avec tout le fichier en contexte (« Fichier entier »). */
  diffFull?: boolean;
  /** Marge de blame dans les diffs et les conflits (« Annoter »). */
  diffBlame?: boolean;
  /** Tailles choisies à la souris, par clé (cf. lib/layout.ts) ; absente = par défaut. */
  layout?: Record<string, number>;
  /** Colonnes masquées dans le graphe. */
  hiddenColumns?: GraphColumn[];
  /** Met les modifications de côté pendant un changement de branche ou un pull (défaut : oui). */
  autoStash?: boolean;
  /** Remet les submodules sur leur commit après un pull, un checkout… (défaut : non). */
  autoUpdateSubmodules?: boolean;
  pullStrategy?: PullStrategy;
  /** Fetch automatique du dépôt actif, en minutes (0 : désactivé ; défaut : 10). */
  autoFetchMinutes?: number;
  /** Couleurs fixes par nom de branche ; absent = règles par défaut. */
  branchColors?: BranchColorRule[];
  /** Couleurs fixes désactivées (les règles sont gardées pour une réactivation). */
  branchColorsOff?: boolean;
  /** Avatars des auteurs masqués dans le graphe (nœuds, colonne Auteur, étiquettes). */
  graphAvatarsOff?: boolean;
  /** Éditeur pour ouvrir les fichiers (ligne de commande, `{file}` pour placer le chemin) ;
   *  vide : le programme associé du système. */
  editor?: string;
  /** Dossier du dernier clone, proposé pour le suivant. */
  cloneDir?: string | null;
  /** Préfixe des branches créées pour une issue (`feature/` : `feature/12-titre`). */
  issueBranchPrefix?: string;
  /** Notifications des providers désactivées (aucune lecture). */
  notificationsOff?: boolean;
  /** Notifications du système désactivées (le badge de l'app reste). */
  systemNotificationsOff?: boolean;
  /** Mises à jour seulement annoncées, plus téléchargées en arrière-plan ni installées à la
   *  fermeture (absent : installation automatique). */
  autoUpdateOff?: boolean;
  /** `standard` : 2 min, 10 en arrière-plan ; `fast` : 1 et 5. */
  notificationSpeed?: "standard" | "fast";
  /** Rangement des phrases de passe des clés (absent : pas encore choisi, demandé à la première
   *  saisie). Les tokens restent dans le trousseau. Changé seulement par `api.setSecretStorage`. */
  secretStorage?: SecretStorage;
  /** Serveur MCP : les agents peuvent utiliser GitGR (défaut : non). Lu aussi par le backend. */
  agentsEnabled?: boolean;
  /** Niveau d'accès des agents (défaut : `common`). */
  agentsLevel?: AgentLevel;
  /** Pas de message après chaque action d'un agent (défaut : messages affichés). */
  agentsNotifyOff?: boolean;
  /** Dépôts (racines) où les agents sont autorisés pour de bon. */
  agentRepos?: string[];
  /** Dépôts principaux dont tous les worktrees, présents et à venir, sont autorisés pour de bon. */
  agentWorktrees?: string[];
  /** Niveau d'accès propre à un dépôt (racine), à la place de `agentsLevel`. */
  agentRepoLevels?: Record<string, AgentLevel>;
}

/** Niveau d'accès des agents : lecture seule, actions courantes (destructives confirmées),
 *  tout sans confirmation. */
export type AgentLevel = "read" | "common" | "all";

/** Appel d'outil d'un agent (serveur MCP, cf. mcp.rs). */
export interface McpCall {
  id: number;
  /** Nom de l'agent (`clientInfo` de MCP). */
  client: string;
  tool: string;
  args: Record<string, unknown>;
}

/** Règles des agents données au backend : réglages et autorisations de la session réunis. */
export interface AgentRules {
  enabled: boolean;
  level?: AgentLevel;
  /** Dépôts autorisés. */
  repos: string[];
  /** Dépôts principaux dont les worktrees sont autorisés. */
  worktrees: string[];
  repoLevels: Record<string, AgentLevel>;
}

/** Ce qu'un appel d'agent peut faire (`check` de src-tauri/src/agent_rules.rs). */
export type AgentGate =
  | { state: "refused"; root: string | null; error: string }
  /** À faire autoriser. `main` : son dépôt principal ; `mainRoot` : la racine de celui-ci si
   *  `root` en est un worktree ; `summary` : l'appel en une ligne. */
  | { state: "ask"; root: string; main: string | null; mainRoot: string | null; summary: string }
  /** `via` : dépôt principal qui autorise ce worktree ; `read` : ne change rien au dépôt ;
   *  `confirm` : action destructive. */
  | { state: "ready"; root: string; via: string | null; read: boolean; confirm: boolean };

/** Issue d'un appel, rendue au backend : ses données, ou un refus. */
export type AgentOutcome = { data: Record<string, unknown> } | AgentRefusal;

/** Écriture Git d'un agent, vérifiée (`Write` de src-tauri/src/agent_write.rs). */
export type AgentWrite =
  | { do: "stage" | "unstage" | "markResolved"; paths: string[] }
  /** `deleted` : fichiers non suivis, supprimés pour de bon. */
  | { do: "discard"; files: string[]; deleted: string[] }
  | { do: "stageLines"; path: string; lines: string[]; unstage: boolean }
  | { do: "commit"; message: string; amend: boolean; noVerify: boolean; profile: AgentPrefs["profile"]; replaced?: { sha: string; subject: string; branch: string | null } | null }
  | { do: "fetch" | "stashPop" | "continueOperation" | "abortOperation" }
  | { do: "pull"; strategy: string; autoStash: boolean; noVerify: boolean; branch: string | null }
  /** `forced` : commit envoyé en force et branche distante écrasée. */
  | { do: "push"; branch: string; current: boolean; remote: string | null; force: boolean; forced?: { sha: string; to: string } | null }
  | { do: "pushTag"; tag: string; remote: string | null }
  | { do: "checkout"; target: string; autoStash: boolean }
  | { do: "createBranch"; name: string; from: string | null; checkout: boolean; autoStash: boolean }
  | { do: "createTag"; name: string; target: string | null; message: string | null }
  | { do: "stash"; paths: string[] | null; message: string }
  | { do: "merge"; name: string; full: string; branch: string; autoStash: boolean; noVerify: boolean }
  | { do: "rebase"; name: string; full: string; sha: string; branch: string; autoStash: boolean }
  | { do: "cherryPick"; commits: string[]; shas: string[]; autoStash: boolean }
  | { do: "reset"; target: string; sha: string; mode: string; branch: string | null }
  | { do: "deleteBranch"; branch: string; remote: boolean; sha: string; unmerged: number }
  | { do: "dropStash"; name: string; sha: string; message: string };

/** Ce qu'un outil d'écriture ferait. `identity` : le garde-fou du profil passe avant ; `then` :
 *  écriture à enchaîner si la première réussit (push après commit). */
export interface AgentWritePlan {
  action: AgentWrite;
  identity: boolean;
  then: AgentWrite | null;
}

/** Écriture faite : réponse à l'agent, et lignes touchées par `stageLines`. */
export interface AgentWritten {
  data: Record<string, unknown>;
  lines: number | null;
}

/** Préférences du dépôt dont dépend une écriture d'agent. */
export interface AgentPrefs {
  autoStash: boolean;
  noVerify: boolean;
  pullStrategy?: PullStrategy;
  pushAfterCommit: boolean;
  /** Profil actif, dit à l'agent après un commit. */
  profile: { name: string; signing: string } | null;
}

/** Entrée du journal des agents (Réglages › Agents › Activité). */
export interface AgentLogEntry {
  /** Date, en millisecondes. */
  at: number;
  client: string;
  /** Racine du dépôt (`null` : dépôt introuvable). */
  repo: string | null;
  tool: string;
  /** Ce qui a été fait ou demandé, en une ligne (jamais de contenu de fichier). */
  summary: string;
  result: "done" | "refused" | "error";
  /** Code d'erreur ou de refus. */
  error?: string;
  /** Commit à révéler dans le graphe. */
  sha?: string;
}

/** `keyring` : trousseau du système ; `memory` : mémoire de GitGR, oubliés à la fermeture. */
export type SecretStorage = "keyring" | "memory";

export interface SecretStorageInfo {
  storage: SecretStorage | null;
  keyringAvailable: boolean;
}

/** Phrase de passe qui manque en mémoire, demandée à l'utilisateur (`subject` : le fichier de la clé). */
export interface SecretPrompt {
  id: number;
  subject: string;
  /** La phrase donnée juste avant n'ouvrait pas la clé : redemandée. */
  wrong?: boolean;
}

/** Branches dont le nom correspond à `pattern` (`*` = n'importe quoi) : couleur `color` du graphe. */
export interface BranchColorRule {
  pattern: string;
  color: ColorValue;
}

/** Indice de la palette du graphe (`--g0`…), ou couleur libre `#rrggbb`. */
export type ColorValue = number | string;

/** Pull : avance rapide uniquement, merge, ou rebase. */
export type PullStrategy = "ff-only" | "merge" | "rebase";

/** Colonnes du graphe ; le message est toujours affiché. */
export type GraphColumn = "refs" | "graph" | "author" | "date" | "sha";

/** Préférences d'affichage propres à un dépôt (barre latérale). */
export interface RepoUi {
  /** Sections repliées (`local`, `remote:origin`, `tags`…). */
  collapsed: string[];
  hidden: string[];
  /** Case « pousser après le commit ». */
  pushAfterCommit?: boolean;
  /** Case « Ignorer les hooks » du commit (`--no-verify`). */
  skipHooks?: boolean;
  /** Auto-stash propre au dépôt ; absent : celui des réglages. */
  autoStash?: boolean | null;
  /** Réutiliser les résolutions de conflit déjà faites (`rerere`) ; absent : la config Git. */
  rerere?: boolean | null;
  /** Hauteurs des sections du panneau de gauche (`h:local`, `h:pulls`…), en px ; absent : jamais
   *  réglées dans ce dépôt, celles de `settings.layout` (d'avant le réglage par dépôt). */
  heights?: Record<string, number>;
}

/** Groupe de dépôts d'un même projet : un seul onglet, ses dépôts dans une deuxième barre. */
export interface RepoGroup {
  id: string;
  name: string;
  color?: ColorValue;
  /** Icône d'onglet (cf. `RepoEntry.icon`). */
  icon?: string;
  /** Chemins des dépôts, dans l'ordre de la deuxième barre. */
  repos: string[];
  /** Dernier dépôt consulté (rouvert avec le groupe). */
  last?: string | null;
  /** Profil proposé aux dépôts ajoutés au groupe. */
  profile?: string | null;
}

export interface AppState {
  repos: RepoEntry[];
  groups?: RepoGroup[];
  session: Session;
  settings: Settings;
  /** Indexé par chemin de dépôt ; absent = valeurs par défaut. */
  repoUi?: Record<string, RepoUi>;
  profiles?: Profile[];
  /** Profils par dépôt (chemin) ; absent = jamais choisi (sélection automatique). */
  repoProfiles?: Record<string, RepoProfiles>;
}

// --- Profils (src-tauri/src/store.rs, profiles.rs) ---------------------------

/** Une identité Git complète, choisie par dépôt. */
export interface Profile {
  id: string;
  /** Nom affiché (« Perso », « Boulot »). */
  name: string;
  userName: string;
  userEmail: string;
  /** Clé SSH privée pour fetch / pull / push (`null` : celle de SSH par défaut). */
  sshKey: string | null;
  /** Sélection automatique : hôtes de remote (`github.com`, `*.exemple.fr`) ou dossiers (`~/work/*`). */
  rules: string[];
  /** Index de couleur de la pastille. */
  color: ColorValue;
  /** Image (data URL, carré de 128 px) affichée à la place des initiales ; absente = aucune. */
  image?: string | null;
  /** Signature des commits ; absent ou "" : la configuration Git décide. */
  signing?: SigningMode;
  /** GPG : identifiant ou empreinte (vide : choisie par gpg d'après l'e-mail).
   *  SSH : fichier de clé (vide : la clé SSH du profil). */
  signingKey?: string | null;
  /** Comptes providers (GitHub, GitLab) liés au profil ; absent = aucun. */
  accounts?: Account[];
}

export type ProviderKind = "github" | "gitlab";

/** Un compte GitHub / GitLab connecté (src-tauri/src/providers.rs). Son token est dans le
 *  trousseau du système, jamais ici. */
export interface Account {
  /** `<kind>|<url>|<login>`. */
  id: string;
  kind: ProviderKind;
  /** Adresse de l'instance (`https://github.com`, `https://gitlab.exemple.fr`). */
  url: string;
  login: string;
  /** Nom affiché sur le provider, s'il est renseigné. */
  name: string | null;
  /** Droits nécessaires que le token n'a pas (`repo`, `read:org`, `api`) ; absent si la forge
   *  ne les dit pas. */
  missingScopes?: string[];
}

/** "" : configuration Git ; "off" : jamais ; "gpg" ; "ssh". */
export type SigningMode = "" | "off" | "gpg" | "ssh";

export interface GpgKey {
  /** Identifiant long. */
  id: string;
  fingerprint: string;
  /** `Nom <e-mail>`. */
  uids: string[];
  /** Expirée ou révoquée. */
  unusable: boolean;
}

/** Profils associés à un dépôt et profil actif (`null` : configuration Git). */
export interface RepoProfiles {
  active: string | null;
  allowed: string[];
  /** Profil choisi à la main pour un remote (clé SSH, compte de l'API), par nom de remote ;
   *  `null` : aucun profil. Absent : celui que désignent les règles sur l'URL du remote, sinon
   *  le profil du dépôt. */
  remotes?: Record<string, string | null>;
  /** Dépôt principal dont ce worktree suit les profils ; absent dès qu'on lui en choisit un. */
  follows?: string;
}

export interface SshKeyInfo {
  kind: string;
  bits: number;
  fingerprint: string;
  comment: string;
  publicKey: string | null;
  /** Protégée par une phrase de passe. */
  encrypted: boolean;
  /** Sa phrase de passe est dans le trousseau du système (ssh l'obtient par GitGR). */
  passphraseStored: boolean;
}

export interface RepoSummary {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: number;
  remoteUrl: string | null;
  /** Dernier fetch (secondes depuis 1970) ; `null` : jamais. */
  lastFetch: number | null;
  /** Branche sans branche suivie : branche par défaut du remote (`origin/main`) d'où `ahead`
   *  est compté. */
  pushBase?: string | null;
}

// --- Historique (src-tauri/src/history.rs) ---------------------------------

export interface Commit {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  /** Date d'auteur, en secondes depuis l'epoch Unix. */
  time: number;
  subject: string;
}

export type RefKind = "local" | "remote" | "tag";

export interface GitRef {
  /** Nom complet (`refs/heads/main`). */
  name: string;
  /** Nom affiché (`main`, `origin/main`, `v1.0`). */
  short: string;
  kind: RefKind;
  /** Commit pointé. */
  target: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
}

export interface RefsInfo {
  head: string | null;
  headBranch: string | null;
  refs: GitRef[];
  /** Nombre d'entrées dans la pile de stash. */
  stashes: number;
  /** Dernier stash s'il vient de l'auto-stash (modifications pas encore réappliquées). */
  autostash: AutoStash | null;
  /** Remotes du dépôt (même sans branche récupérée), par ordre alphabétique. */
  remotes: RemoteInfo[];
  /** Clone léger (`--depth`) : condensé de la liste des commits dont les parents manquent (il
   *  change quand on en récupère) ; absent ou `null` si l'historique est complet. */
  shallow?: string | null;
}

/** Un remote du dépôt (src-tauri/src/remotes.rs). */
export interface RemoteInfo {
  name: string;
  /** URL de fetch ; `null` si le remote n'en a pas. */
  url: string | null;
  /** URL de push, quand elle diffère. */
  pushUrl: string | null;
}

/** Un commit de l'historique d'un fichier, avec ce qu'il lui a fait (chemin à ce commit). */
export interface FileHistoryEntry {
  commit: Commit;
  change: FileChange;
}

/** Commit d'origine d'au moins une ligne d'un blame. */
export interface BlameCommit {
  /** Que des zéros pour les lignes pas encore commitées. */
  sha: string;
  author: string;
  email: string;
  time: number;
  summary: string;
  /** Chemin du fichier dans ce commit. */
  filename: string;
  /** Commit d'avant qui avait ces lignes (et le chemin du fichier là-bas) ; `null` : création. */
  previous: { sha: string; filename: string } | null;
}

/** Blame d'un fichier (`git blame`) : le commit de chaque ligne. */
export interface Blame {
  commits: BlameCommit[];
  lines: { sha: string; orig: number; text: string }[];
  truncated: boolean;
}

/** Une position passée de HEAD ou d'une branche (reflog), la plus récente d'abord. */
export interface ReflogEntry {
  sha: string;
  /** Opération : `commit`, `checkout`, `reset`, `rebase (finish)`, `pull`… */
  action: string;
  message: string;
  /** Date de l'opération (secondes Unix). */
  time: number;
  /** Sujet du commit. */
  subject: string;
}

/** Travail perdu : commit qu'aucune ref ne tient plus, ou stash retiré de la pile (src-tauri/src/lost.rs). */
export interface LostEntry {
  sha: string;
  /** Premier parent ; vide : premier commit. */
  base: string;
  /** Sujet ; pour un stash, `On main: message`. */
  message: string;
  author: string;
  /** Secondes Unix. */
  time: number;
  stash: boolean;
  /** Commits perdus avec celui-ci, lui compris. */
  commits: number;
  /** Un amend ou un rebase en a laissé une autre version dans l'historique. */
  rewritten: boolean;
}

export type ResetMode = "soft" | "mixed" | "hard";

/** Une entrée de la pile de stash (la plus récente d'abord). */
export interface StashEntry {
  sha: string;
  /** Commit sur lequel le stash a été fait. */
  base: string;
  /** `On main: message` ou `WIP on main: abc1234 sujet`. */
  message: string;
  time: number;
}

/** Fichiers d'un stash (cf. `stash_changes`). */
export interface StashChanges {
  base: string;
  tip: string;
  /** Commit des fichiers non suivis mis de côté, s'il y en a. */
  untracked: string | null;
  files: FileChange[];
  untrackedFiles: FileChange[];
}

export interface AutoStash {
  sha: string;
  /** `GitGR-autostash: main` */
  message: string;
}

export type FileStatus = "A" | "M" | "D" | "R" | "C" | "T";

export interface FileChange {
  status: FileStatus;
  path: string;
  oldPath: string | null;
}

/** D'où comparer une PR / MR depuis une version relue (`pull_since`). */
export interface PullSince {
  /** Arbre (ou commit) à comparer à la tête. */
  base: string;
  /** Fichiers qui portent des marqueurs de conflit dans `base`. */
  conflicts: string[];
  /** Le diff montre aussi ce qui vient de la cible. */
  mixed: boolean;
}

/** Ce qui part au push / arrive au pull (`range_changes`). */
export interface RangeChanges {
  /** Départ du diff cumulé (base commune de HEAD et de sa branche suivie). */
  base: string;
  /** Bout de la plage : HEAD (push) ou la branche suivie (pull). */
  tip: string;
  commits: Commit[];
  files: FileChange[];
}

/** Commits d'un agent qui se suivent sur une branche, pas encore relus (src-tauri/src/agent_review.rs). */
export interface AgentBatch {
  agent: string;
  branch: string;
  base: string;
  tip: string;
  /** Du plus récent au plus ancien. */
  commits: Commit[];
  /** Le plus récent est le bout de la branche. */
  last: boolean;
  /** Au moins un est déjà sur une branche distante. */
  pushed: boolean;
}

export type RangeDirection = "push" | "pull";

export interface CommitDetails {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  committer: string;
  committerEmail: string;
  commitTime: number;
  subject: string;
  body: string;
  files: FileChange[];
}

export interface DiffLine {
  kind: "+" | "-" | " ";
  old: number | null;
  new: number | null;
  text: string;
  /** Dernière ligne du fichier, sans fin de ligne (« \ No newline at end of file »). */
  noEol?: boolean;
}

export interface Hunk {
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  binary: boolean;
  /** Pointeur Git LFS : montré comme le fichier qu'il désigne (`binary` aussi). */
  lfs?: boolean;
  /** Submodule : commit enregistré avant et après (au lieu de `Subproject commit …`). */
  submodule?: SubmoduleChange | null;
  truncated: boolean;
  hunks: Hunk[];
  /** Empreinte du diff brut, renvoyée avec une sélection de lignes (contrôle de fraîcheur). */
  fingerprint: string;
}

/** Changement d'un submodule dans un diff : `from` null = ajouté, `to` null = retiré. */
export interface SubmoduleChange {
  from: string | null;
  to: string | null;
  /** Copie de travail : modifications en cours dans le submodule. */
  dirty: boolean;
}

export type SubmoduleState = "ok" | "uninit" | "moved" | "conflict" | "missing";

/** Un submodule du dépôt (src-tauri/src/submodule.rs). */
export interface Submodule {
  /** Chemin depuis la racine du dépôt ouvert, imbriqués compris. */
  path: string;
  name: string;
  url: string | null;
  /** Commit enregistré par le dépôt qui le contient ; null en conflit. */
  recorded: string | null;
  /** Commit extrait ; null s'il n'est pas initialisé. */
  head: string | null;
  state: SubmoduleState;
  dirty: boolean;
  ahead: number | null;
  behind: number | null;
  depth: number;
  parent: string | null;
}

export interface SubCommit {
  sha: string;
  author: string;
  time: number;
  summary: string;
}

/** Commits entre deux versions d'un submodule. */
export interface SubmoduleLog {
  added: SubCommit[];
  removed: SubCommit[];
  unavailable: boolean;
  truncated: boolean;
}

/** Une issue (src-tauri/src/issues.rs). */
export interface IssueSummary {
  number: number;
  title: string;
  state: "open" | "closed";
  author: Person | null;
  assignees: Person[];
  labels: Label[];
  comments: number;
  url: string;
  updated: number;
  /** Titre du jalon. */
  milestone: string | null;
  /** Jalon tel que la forge l'attend (cf. `Milestone.id`). */
  milestoneId?: number | null;
}

export interface IssueDetail extends IssueSummary {
  body: string;
  created: number;
  commentsList: { id: string; author: Person | null; body: string; at: number }[];
}

export type IssueAction =
  | { type: "comment"; body: string }
  | { type: "close" }
  | { type: "reopen" }
  | { type: "assign"; login: string }
  | { type: "unassign"; login: string }
  /** Titre, description, assignés et étiquettes d'un bloc (les listes remplacent celles de l'issue). */
  | { type: "edit"; title: string; body: string; assignees: Person[]; labels: string[]; /** Absent : inchangé ; `null` : retiré. */ milestone?: number | null }
  /** Supprimer (GitLab : propriétaire du projet ; GitHub : administrateur du dépôt). */
  | { type: "delete" };

export interface NewIssue {
  title: string;
  body: string;
  assignees: Person[];
  /** Noms des étiquettes. */
  labels: string[];
  /** Jalon (cf. `Milestone.id`). */
  milestone?: number | null;
}

export interface CreatedIssue {
  number: number;
  url: string;
}

/** Modèle d'issue du dépôt (`.github/ISSUE_TEMPLATE/*.md`, `.gitlab/issue_templates/*.md`). */
export interface IssueTemplate {
  name: string;
  body: string;
  /** Titre proposé (souvent un préfixe, « [Bug] »), vide sinon. */
  title: string;
  /** Étiquettes proposées. */
  labels: string[];
}

/** Une exécution de CI (src-tauri/src/ci.rs). */
export interface CiRun {
  id: number;
  /** Numéro dans son workflow (GitHub `run_number`) ; absent chez GitLab. */
  number?: number | null;
  name: string;
  title: string | null;
  state: "success" | "failure" | "running" | "pending" | "canceled" | "skipped" | "manual" | "neutral";
  branch: string | null;
  sha: string;
  event: string | null;
  url: string | null;
  created: number;
  updated: number;
}

/** Où en est une exécution ou un job ; `name` : le workflow (vide chez GitLab) ou le job. */
export interface CiStatus {
  state: CiRun["state"];
  name: string;
  url: string | null;
}

/** Étape d'un job de CI (GitHub ; GitLab les écrit en sections dans le journal). */
export interface CiStep {
  number: number;
  name: string;
  state: string;
  /** Début et fin (secondes Unix), 0 si inconnus. */
  started: number;
  finished: number;
}

/** Job d'une exécution de CI (src-tauri/src/ci.rs). */
export interface CiJob {
  id: number;
  name: string;
  /** Étape du pipeline (GitLab). */
  stage: string | null;
  state: CiRun["state"];
  started: number;
  finished: number;
  url: string | null;
  steps: CiStep[];
}

/** Journal d'un job : texte brut ; `truncated` : seule la fin d'un très long journal. */
export interface CiLog {
  text: string;
  truncated: boolean;
  /** Lecture arrêtée avant la fin (journal de plus de 64 Mo). */
  cut?: boolean;
}

/** Signature d'un commit, vérifiée par git (src-tauri/src/signing.rs). */
export interface CommitSignature {
  status: "good" | "untrusted" | "bad" | "expired" | "revoked" | "unknown" | "none";
  kind: "gpg" | "ssh" | null;
  signer: string | null;
  key: string | null;
}

/** Commits d'un rebase interactif (src-tauri/src/rebase.rs). */
export interface RebasePlan {
  /** Dans l'ordre de la liste ; avec des merges, rangés par segment (`segment` : tronçon de la
   *  ligne principale, branche fusionnée — `side` — ou merge seul — `merge`). */
  commits: { sha: string; subject: string; message: string; author: string; time: number; pushed: boolean; segment: number; merge: boolean; side: boolean }[];
  base: string | null;
  /** La plage contient des merges : gardés (`--rebase-merges`). */
  merges: boolean;
}

export interface RebaseStep {
  sha: string;
  action: "pick" | "reword" | "edit" | "squash" | "fixup" | "drop";
  message: string | null;
}

/** Commits d'une release depuis le tag précédent (src-tauri/src/releases.rs). */
export interface ReleaseDraft {
  previous: string | null;
  commits: { sha: string; subject: string }[];
  /** PR / MR fusionnées dans la plage (lues dans les commits de merge) ; `mark` : `#` ou `!`. */
  pulls: { number: number; title: string; mark: string }[];
}

export interface NewRelease {
  repo: string;
  tag: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
}

export interface CreatedRelease {
  url: string;
  /** Codes `release_*_unsupported` (GitLab : ni brouillon ni pré-version). */
  warnings: string[];
}

/** Une release du dépôt (section « Releases »). */
export interface ReleaseSummary {
  /** Pour lire, modifier ou supprimer la release : numéro (GitHub), tag (GitLab). */
  id: string;
  name: string;
  tag: string;
  url: string;
  /** `upcoming` : GitLab, date de sortie à venir. */
  state: "published" | "draft" | "prerelease" | "upcoming";
  /** Secondes Unix. */
  at: number | null;
  author: string | null;
}

/** Un fichier joint à une release, ou une archive des sources (`source`). */
export interface ReleaseAsset {
  name: string;
  url: string;
  /** Octets (GitHub seulement). */
  size: number | null;
  /** Téléchargements (GitHub seulement). */
  downloads: number | null;
  source: boolean;
}

/** Une release, pour sa vue de détail (src-tauri/src/releases.rs). */
export interface ReleaseDetail {
  id: string;
  name: string;
  tag: string;
  url: string;
  state: ReleaseSummary["state"];
  at: number | null;
  author: Person | null;
  /** Pré-version (GitHub), même pour un brouillon (`state` dit alors « draft »). */
  prerelease: boolean;
  /** Notes, en Markdown. */
  body: string;
  /** Commit du tag selon la forge (GitLab seulement). */
  commit: string | null;
  assets: ReleaseAsset[];
}

/** Ce que « Modifier » enregistre (brouillon / pré-version : GitHub seulement). */
export interface ReleaseEdit {
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
}

/** Versions d'un fichier en conflit présentes dans l'index (tailles ; `null` : absente). */
export interface ConflictSides {
  base: number | null;
  ours: number | null;
  theirs: number | null;
  /** Submodule (gitlink) en conflit : le commit enregistré de chaque côté (`null` : absent). */
  submodule?: { base: string | null; ours: string | null; theirs: string | null } | null;
}

/** Un worktree du dépôt (src-tauri/src/worktrees.rs). */
export interface Worktree {
  path: string;
  head: string | null;
  /** `null` : HEAD détachée. */
  branch: string | null;
  main: boolean;
  /** Celui du dossier ouvert. */
  current: boolean;
  locked: string | null;
  /** Dossier disparu : à nettoyer. */
  prunable: string | null;
}

/** Bisect en cours (src-tauri/src/bisect.rs). */
export interface BisectState {
  bad: string | null;
  good: string[];
  skipped: string[];
  /** Commit extrait, à tester. */
  current: string | null;
  /** Commits qui restent à départager ; `null` tant qu'il manque un bon ou le mauvais. */
  remaining: number | null;
  steps: number | null;
  firstBad: string | null;
  /** Plus que des commits passés à tester : le premier mauvais est l'un de ceux-là. */
  possible: string[];
  /** Plage encore en jeu (mauvais compris), du plus récent au plus ancien. */
  candidates: string[];
  /** Termes choisis au début, à la place de bon (`old`) / mauvais (`new`) ; `null` : bon /
   *  mauvais. `good` / `bad` / `firstBad` gardent leur sens (ancien / nouveau). */
  terms: BisectTerms | null;
}

/** Paramètre d'un workflow lancé à la main (src-tauri/src/ci.rs). */
export interface DispatchInput {
  name: string;
  description: string;
  kind: "string" | "choice" | "boolean" | "number" | "environment" | string;
  required: boolean;
  default: string | null;
  options: string[];
}

/** Workflow GitHub qui se lance à la main (`workflow_dispatch`). */
export interface DispatchWorkflow {
  /** Nom du fichier, identifiant pour l'API. */
  file: string;
  name: string;
  inputs: DispatchInput[];
}

export interface BisectTerms {
  old: string;
  new: string;
}

/** Un auteur de l'historique (filtre du graphe, src-tauri/src/history.rs). */
export interface Author {
  /** Pour `authorCommits` : l'e-mail, ou `<>` suivi du nom quand il n'y en a pas. */
  id: string;
  name: string;
  email: string;
  count: number;
}

/** Une version d'un fichier binaire (aperçu du diff, src-tauri/src/history.rs). */
export interface BlobPreview {
  size: number;
  /** Type d'image reconnu à l'extension ; `null` pour les autres binaires. */
  mime: string | null;
  /** Data URL de l'image ; `null` si ce n'en est pas une, si elle est trop lourde ou si c'est
   *  un fichier LFS pas encore téléchargé. */
  data: string | null;
  /** Fichier rangé par Git LFS : `size` est celle du vrai fichier. */
  lfs?: { oid: string; downloaded: boolean } | null;
}

/** Verrou Git LFS posé sur le serveur ; `mine` : par le compte de ce dépôt. */
export interface LfsLock {
  id: string;
  path: string;
  owner: string;
  mine: boolean;
}

/** Git LFS dans un dépôt (src-tauri/src/lfs.rs). */
export interface LfsInfo {
  /** `git lfs` répond. */
  installed: boolean;
  /** Le dépôt suit des fichiers avec LFS (`filter=lfs` dans un `.gitattributes`). */
  used: boolean;
  /** Motifs suivis (`*.psd`…). */
  patterns: string[];
}

/** Où lire une version : `rev` = commit, `""` = index, `null` = copie de travail. */
export interface BlobSide {
  rev: string | null;
  file: string;
}

// --- Copie de travail (src-tauri/src/worktree.rs) ---------------------------

/** Comme `FileStatus`, plus « ? » (non suivi) et « U » (conflit). */
export type WorkFileStatus = FileStatus | "?" | "U";

export interface StatusFile {
  path: string;
  /** Ancien chemin d'un renommage indexé. */
  oldPath: string | null;
  status: WorkFileStatus;
}

export interface WorkStatus {
  /** HEAD → index. */
  staged: StatusFile[];
  /** Index → copie de travail, fichiers non suivis compris. */
  unstaged: StatusFile[];
  conflicted: StatusFile[];
  /** Fichiers en conflit que git a résolus comme la dernière fois (`rerere`), à relire. */
  reused?: string[];
  /** Opération laissée en cours par git (conflits à résoudre). */
  operation: Operation | null;
  /** Message préparé par git pour terminer un merge. */
  mergeMessage: string | null;
  /** Rebase interactif arrêté pour modifier ce commit (SHA d'origine). */
  rebaseEdit?: string | null;
}

export type Operation = "merge" | "rebase" | "cherry-pick" | "revert" | "am";

/** Contenu d'un fichier de patch, avant de l'appliquer (src-tauri/src/patch.rs). */
export interface PatchInfo {
  /** Commits du patch (les premiers ; `total` : leur nombre) ; aucun pour un simple diff. */
  commits: { subject: string; author: string }[];
  total: number;
  /** Lignes ajoutées et retirées : `null` pour un fichier binaire. */
  files: { path: string; additions: number | null; deletions: number | null }[];
}

// --- Branches et réseau (src-tauri/src/branches.rs) --------------------------

export interface OpResult {
  /** Modifications mises de côté puis réappliquées (auto-stash). */
  stashed: boolean;
  /** Le stash n'a pas pu être réappliqué proprement : il est conservé. */
  stashKept: boolean;
  /** L'opération s'est arrêtée sur des conflits (merge / rebase en cours). */
  conflicts: boolean;
  /** Rebase interactif arrêté sur un commit à modifier (`edit`), sans conflit. */
  stopped?: boolean;
}

/** Branche d'une pile (`main` ← A ← B) ; `elsewhere` : extraite dans un autre worktree, jamais déplacée. */
export interface StackBranch {
  name: string;
  elsewhere: boolean;
}

/** Secret ou gros fichier dans l'indexé, avant un commit (src-tauri/src/precheck.rs). */
export interface StagedFinding {
  file: string;
  /** Absente : le fichier entier. */
  line?: number;
  kind: "env" | "keystore" | "key" | "token" | "large";
  /** Service du token (`GitHub`…). */
  service?: string;
  /** Octets. */
  size?: number;
}

/** Branche d'une pile à pousser. */
export interface StackPush {
  name: string;
  /** Branche de la pile juste en dessous ; `null` : la branche principale. */
  below: string | null;
  remote: string;
  remoteBranch: string;
  /** Commit de la branche distante au dernier fetch. */
  remoteSha: string | null;
  /** Par rapport au dernier fetch. `gone` : suivie, mais disparue du serveur ; `force` : réécrite
   *  ici ; `diverged` : la distante a aussi des commits que la locale n'a jamais eus ; `other` :
   *  elle suit la branche principale ou celle d'une autre, jamais poussée. */
  state: "new" | "gone" | "upToDate" | "ahead" | "behind" | "force" | "diverged" | "other";
}

/** Ce que donnerait la sortie d'une branche de sa pile. */
export interface StackExit {
  /** Où vont les branches du dessus : nom complet, puis court (`origin/main`). */
  onto: string;
  ontoShort: string;
  /** Son contenu y est déjà (merge, squash ou rebase). */
  merged: boolean;
  /** Ses commits y sont tels quels : rien à rejouer. */
  contained: boolean;
  /** `direct` : juste au-dessus (sa PR / MR la vise) ; `merges` : contient un merge, ne se rejoue pas. */
  above: (StackBranch & { direct: boolean; merges: boolean })[];
}

/** Issue d'une sortie de la pile : le rebase de la courante, les branches rejouées, et celles
 *  restées en place (rebase arrêté sur un conflit, ou pas rejouables après lui). */
export interface Unstacked {
  result: OpResult;
  branches: Restacked[];
  left: string[];
}

/** Branche de la pile rejouée ; `conflict` : elle n'a pas bougé. */
export interface Restacked {
  branch: string;
  conflict: FixupResult["conflict"];
}

/** Ajout de l'indexé à un commit : `sha`, le commit recréé, ou `conflict`, et rien n'a changé. */
export interface FixupResult {
  sha: string | null;
  conflict: { sha: string; subject: string; files: string[] } | null;
}

/** Commit d'où viennent des lignes que l'indexé modifie : à qui proposer l'ajout. */
export interface FixupTarget {
  sha: string;
  subject: string;
  /** Lignes modifiées, ou voisines d'un ajout, qui viennent de ce commit. */
  lines: number;
  files: string[];
  pushed: boolean;
}

/** Ce que donnerait un merge ou un rebase, calculé sans toucher au dépôt. */
export interface Forecast {
  /** `unknown` : pas vérifié (plage avec des merges ou trop longue, outil de merge configuré, git trop ancien). */
  state: "clean" | "conflicts" | "upToDate" | "unknown";
  /** Fichiers en conflit (rebase : ceux du premier commit qui s'arrête). */
  files: string[];
  /** Rebase en conflit : rang du commit qui s'arrête, sur `total` ; 0 pour un merge. */
  step: number;
  total: number;
}

/** Côté d'un diff de la copie de travail. */
export type DiffArea = "unstaged" | "staged" | "untracked" | "conflicted";

/** Une ligne d'un diff : `FileDiff.hunks[hunk].lines[line]`. */
export interface LineRef {
  hunk: number;
  line: number;
}

/** Connexion OAuth à github.com en cours : code à saisir sur la page de GitHub. */
export interface DeviceStart {
  flowId: number;
  userCode: string;
  verificationUri: string;
  /** Validité du code, en secondes. */
  expiresIn: number;
  /** Délai minimal entre deux demandes du token, en secondes. */
  interval: number;
}

/** Demande du token : compte connecté, sinon toujours en attente (`interval` : nouveau délai). */
export interface DevicePollResult {
  account: Account | null;
  interval: number | null;
}

/** Clé du profil à mettre sur un compte : SSH d'authentification, SSH de signature, GPG. */
export type AccountKeyKind = "auth" | "signing" | "gpg";

/** Clé du profil et sa présence sur le compte (src-tauri/src/providers.rs). */
export interface AccountKey {
  kind: AccountKeyKind;
  /** Empreinte SSH (`SHA256:…`) ou identifiant long GPG. */
  label: string;
  present: boolean;
  /** La clé du profil n'a pas pu être lue. */
  error: string | null;
}

/** Un dépôt d'un compte GitHub / GitLab, à cloner (src-tauri/src/providers.rs). */
export interface ProviderRepo {
  /** `propriétaire/nom` (GitLab : avec les sous-groupes). */
  fullName: string;
  name: string;
  description: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  httpUrl: string;
  sshUrl: string | null;
  /** Dernière activité (ISO 8601). */
  updatedAt: string | null;
}

/** Où créer un dépôt sur un compte (src-tauri/src/providers.rs). */
export interface Namespace {
  /** GitHub : login de l'organisation (vide pour le compte) ; GitLab : identifiant numérique. */
  id: string;
  /** `moi`, `mon-org`, `groupe/sous-groupe` */
  path: string;
  kind: "user" | "org" | "group";
}

/** Le dépôt à créer (fenêtre « Publier »). */
export interface NewRepo {
  /** `Namespace.id` ; vide : le compte lui-même. */
  namespace: string;
  name: string;
  description: string;
  private: boolean;
}

export interface RepoList {
  repos: ProviderRepo[];
  /** Le compte a plus de dépôts que ceux lus. */
  truncated: boolean;
  /** Organisations GitHub dont les dépôts sont cachés au token (OAuth non approuvé, SSO). */
  restricted?: { org: string; reason: "oauth" | "saml" | string }[];
}

/** Phase d'un clone, telle que git l'écrit. */
export type ClonePhase = "counting" | "compressing" | "receiving" | "resolving" | "checkout";

export interface CloneProgress {
  phase: ClonePhase;
  /** Pourcentage de la phase, s'il est donné. */
  percent: number | null;
}

// --- Pull requests / merge requests (src-tauri/src/pulls.rs) ----------------

export interface DraftCommit {
  subject: string;
  body: string;
}

/** De quoi pré-remplir une PR / MR : commits de la branche absents de la cible, modèle du dépôt. */
export interface PullDraft {
  commits: DraftCommit[];
  template: string | null;
  /** Modèles nommés du dépôt, pour en choisir un. */
  templates: { name: string; body: string }[];
}

/** Demande de création d'une PR / MR. `sourceRepo` / `targetRepo` : `propriétaire/nom`. */
export interface NewPull {
  sourceRepo: string;
  sourceBranch: string;
  targetRepo: string;
  targetBranch: string;
  title: string;
  body: string;
  draft: boolean;
  assignees: Person[];
  reviewers: Person[];
  /** Noms des étiquettes. */
  labels: string[];
}

/** Un remote reconnu et le compte de son profil, trouvés par le backend pour un agent (un
 *  `PullContext` qui a toujours un compte). */
export interface AgentForge {
  remote: string;
  kind: ProviderKind;
  url: string;
  repo: string;
  account: string;
}

/** Action d'un agent sur la CI (cf. src-tauri/src/agent_forge.rs) : de quoi la dire et la faire. */
export type AgentCiAction =
  | { do: "retryRun"; run: number }
  | { do: "retryJob"; job: number; name: string }
  | { do: "play"; run: number; job: number; name: string }
  | { do: "cancel"; run: number; name: string | null; number: number | null; branch: string | null }
  | { do: "dispatch"; workflow: string; name: string; branch: string; inputs: Record<string, unknown>; variables: Record<string, string>; params: string };

/** Action vérifiée, à confirmer puis à renvoyer telle quelle à `agentCiRun`. */
export interface AgentCiPlan {
  forge: AgentForge;
  action: AgentCiAction;
  data: Record<string, unknown>;
}

/** PR / MR vérifiée, à ouvrir par `agentPullCreate` une fois le push fait. */
export interface AgentPullPlan {
  forge: AgentForge;
  request: NewPull;
  /** Push à faire avant (`remote` : à nommer, sinon celui de la branche suivie). */
  push: { branch: string; remote: string | null } | null;
}

/** Refus d'un outil d'agent par le backend. */
export interface AgentRefusal {
  error: string;
  extra?: Record<string, unknown>;
}

/** PR / MR créée, ou celle qui existait déjà pour ces branches (`existing`). */
export interface Pull {
  number: number;
  url: string;
  title: string;
  existing: boolean;
  /** Ce qui n'a pas pu être posé après la création (`pull_meta_failed`, `pull_reviewers_failed`). */
  warnings: string[];
}

/** Personne qui peut être assignée ou relire : `login` pour GitHub, `id` pour GitLab. */
export interface Person {
  id: number;
  login: string;
  name?: string | null;
  /** Adresse de l'image (téléchargée à l'affichage, cf. store/avatars). */
  avatar?: string | null;
}

export interface Label {
  name: string;
  /** `rrggbb`, sans `#`. */
  color?: string | null;
  description?: string | null;
}

/** Personnes et étiquettes proposées pour un dépôt (src-tauri/src/pulls.rs, en cache sur disque). */
/** Jalon ouvert d'un dépôt ; `id` : numéro chez GitHub, identifiant chez GitLab. */
export interface Milestone {
  id: number;
  title: string;
}

export interface PullOptions {
  people: Person[];
  labels: Label[];
  /** Jalons ouverts (absents d'un cache écrit avant eux). */
  milestones?: Milestone[];
  /** Lecture sur le provider, en secondes Unix. */
  fetchedAt: number;
  /** Pas encore lues pour ce dépôt : celles des autres dépôts du même propriétaire, en attendant. */
  fromOwner: boolean;
  truncated: boolean;
}

// --- Suivi des PR / MR (src-tauri/src/pull_view.rs) -------------------------

export type PullState = "open" | "draft" | "merged" | "closed";
export type ReviewState = "approved" | "changes" | "required";
export type ChecksState = "success" | "failure" | "pending" | "neutral";

export interface PullSummary {
  number: number;
  title: string;
  url: string;
  state: PullState;
  author: Person | null;
  sourceBranch: string;
  /** Branche source dans un autre dépôt (fork). */
  fork: boolean;
  /** Dépôt de la branche source d'un fork (`propriétaire/dépôt`), s'il est connu. */
  sourceRepo?: string;
  targetBranch: string;
  headSha: string | null;
  /** Secondes Unix. */
  createdAt: number;
  updatedAt: number;
  review: ReviewState | null;
  checks: ChecksState | null;
  reviewers: Person[];
  assignees: Person[];
  labels: Label[];
}

export interface PullList {
  pulls: PullSummary[];
  fetchedAt: number;
  truncated: boolean;
}

export interface PullReview {
  author: Person;
  state: "approved" | "changes" | "commented" | "pending";
  at: number | null;
  /** Son auteur peut écrire dans le dépôt ; sinon son approbation ne compte pas pour le merge. */
  counts: boolean;
}

/** Suggestion de code d'un commentaire. */
export interface PullSuggestion {
  /** Numéro chez GitLab. */
  id: number | null;
  /** Lignes remplacées (nouvelle version), et leur contenu. */
  start: number;
  line: number;
  before: string[];
  appliable: boolean;
  applied: boolean;
}

export interface PullComment {
  suggestions?: PullSuggestion[];
  id: string;
  author: Person | null;
  body: string;
  at: number;
}

export interface PullThread {
  id: string;
  resolvable: boolean;
  resolved: boolean;
  replyable: boolean;
  path: string | null;
  line: number | null;
  /** Côté de `line` : `old` pour une ligne supprimée (numéro de l'ancienne version). */
  side?: "old" | "new" | null;
  /** Première ligne d'un fil sur une plage. */
  startLine?: number | null;
  comments: PullComment[];
}

export interface PullCheck {
  name: string;
  /** `manual` : job GitLab qui attend d'être lancé. */
  state: ChecksState | "manual";
  url: string | null;
  /** Exécution (GitHub Actions) / pipeline (GitLab) et job du check : son journal se lit dans
   *  GitGR. Absents : check d'une autre application. */
  run?: number | null;
  job?: number | null;
}

export type MergeBlocker =
  | "not_open"
  | "draft"
  | "conflicts"
  | "behind"
  | "changes"
  | "approvals"
  | "checks"
  | "checks_pending"
  | "threads"
  | "checking"
  | "forbidden"
  | "blocked";

export type MergeMethod = "merge" | "squash" | "rebase";

export interface MergeInfo {
  canMerge: boolean;
  blockers: MergeBlocker[];
  methods: MergeMethod[];
  deleteBranch: boolean;
  /** Absent : pas permis ; sinon s'il est déjà demandé. */
  autoMerge: boolean | null;
}

export interface PullDetail extends PullSummary {
  body: string;
  reviews: PullReview[];
  threads: PullThread[];
  /** Il manque des relectures, des discussions ou des checks (trop nombreux, ou pas pu être lus). */
  partial: boolean;
  checksList: PullCheck[];
  merge: MergeInfo;
  canUpdate: boolean;
  /** Exécutions (GitHub) / pipeline (GitLab) dont relancer les jobs en échec ; vide : rien à relancer. */
  retry: number[];
}

/** Commentaire sur une ligne ou une plage du diff d'une PR / MR. */
export interface LineTarget {
  path: string;
  oldPath: string | null;
  at: LineAt;
  from: LineAt | null;
  body: string;
}

export type PullAction =
  | { type: "comment"; body: string }
  | { type: "reply"; thread: string; body: string }
  /** Nouveau fil sur une ligne ou une plage (`from` → `at`) du diff, au commit `sha` (tête affichée). */
  | ({ type: "lineComment"; sha: string } & LineTarget)
  | { type: "resolve"; thread: string; resolved: boolean }
  /** Remplace les lignes `start` à `line` par `lines` (vide : les retire), par un commit de la forge
   *  sur la branche de la PR / MR. `suggestion` : son numéro chez GitLab. */
  | { type: "applySuggestion"; suggestion: number | null; thread: string; path: string; start: number; line: number; lines: string[]; sha: string; author: Person | null }
  /** `comments` : la relecture en brouillon, publiée avec elle (écrite à la tête `sha`). */
  | { type: "review"; event: "approve" | "changes" | "comment"; body: string; comments?: LineTarget[]; sha?: string }
  | { type: "unapprove" }
  | { type: "setOpen"; open: boolean }
  | { type: "setDraft"; draft: boolean }
  /** Change la branche cible. */
  | { type: "setBase"; branch: string }
  | { type: "merge"; method: MergeMethod; deleteBranch: boolean; auto: boolean; sha?: string }
  | { type: "updateBranch" }
  | { type: "retryFailed"; runs: number[] }
  | { type: "edit"; title: string; body: string; reviewers: Person[]; assignees: Person[]; labels: string[] };
// --- Notifications (src-tauri/src/notifications.rs) -------------------------

export type NotificationReason = "review_requested" | "mention" | "comment" | "assigned" | "approval" | "ci_failed" | "author" | "state" | "other";

export interface Notification {
  /** Identifiant chez le provider. */
  id: string;
  account: string;
  kind: ProviderKind;
  /** Adresse de l'instance. */
  url: string;
  /** `propriétaire/nom`. */
  repo: string;
  subject: "pull" | "issue" | "ci" | "other";
  number: number | null;
  title: string;
  reason: NotificationReason;
  webUrl: string | null;
  /** Secondes Unix. */
  updatedAt: number;
}

export interface NotificationPoll {
  /** `false` : rien de changé depuis la lecture précédente (`items` vide). */
  changed: boolean;
  items: Notification[];
  /** Intervalle minimal demandé par le provider, en secondes. */
  minInterval: number | null;
}

/** Les trois versions d'un fichier en conflit, lues dans l'index (`null` : ajouté des deux
 *  côtés, pas de version commune), et le fichier de la copie de travail avec ses marqueurs. */
export interface ConflictVersions {
  base: string | null;
  ours: string;
  theirs: string;
  working: string;
  /** La copie de travail porte une résolution déjà faite, reprise par git (`rerere`). */
  reused?: boolean;
}

/** Options d'affichage d'un diff (réglages « Ignorer les espaces », « Fichier entier »). */
export interface DiffOpts {
  ignoreWs?: boolean;
  full?: boolean;
}
