// Textes du site, en français et en anglais (le français est plus long : les mises en page
// sont réglées sur lui).

import type { Asset, Os } from "./lib/release";

export type Lang = "fr" | "en";
export type Page = "home" | "download" | "changelog" | "open";

const ROUTES: Record<Lang, Record<Page, string>> = {
  fr: { home: "/", download: "/telecharger/", changelog: "/changelog/", open: "/ouvrir/" },
  en: { home: "/en/", download: "/en/download/", changelog: "/en/changelog/", open: "/en/open/" },
};

export const route = (lang: Lang, page: Page) => ROUTES[lang][page];
export const other = (lang: Lang): Lang => (lang === "fr" ? "en" : "fr");

export const OS_NAME: Record<Os, string> = { windows: "Windows", linux: "Linux", mac: "macOS" };

/** « 4,3 Mo » / « 4.3 MB ». */
export function size(bytes: number, lang: Lang) {
  const mb = bytes / 1_000_000;
  const n = new Intl.NumberFormat(lang, { maximumFractionDigits: mb < 10 ? 1 : 0 }).format(mb);
  return lang === "fr" ? `${n} Mo` : `${n} MB`;
}

/** « 1 déc. 2026 » / « Dec 1, 2026 ». */
export function date(iso: string, lang: Lang) {
  return new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(iso));
}

const fr = {
  meta: {
    description: "Client Git de bureau rapide et léger : graphe des commits, plusieurs identités par dépôt, GitHub et GitLab intégrés. Gratuit et open source.",
    home: "GitGR — client Git de bureau",
    download: "Télécharger GitGR",
    changelog: "Changelog de GitGR",
    open: "Ouvrir dans GitGR",
  },
  nav: {
    label: "Navigation principale",
    download: "Télécharger",
    changelog: "Changelog",
    source: "Code source",
    lang: "English",
    langShort: "EN",
    skip: "Aller au contenu",
  },
  theme: { toDark: "Passer en thème sombre", toLight: "Passer en thème clair" },
  head: {
    title: "Le client Git de bureau qui met le bon profil sur chaque dépôt.",
    pitch: "Graphe des commits, une identité par dépôt et par remote, GitHub et GitLab intégrés. Pour Windows, Linux et macOS.",
    free: "Gratuit et open source (MIT), sans compte.",
    news: "Nouveautés de la {v}",
    others: "Autres systèmes",
  },
  dl: {
    button: "Télécharger pour {os}",
    shortButton: "Télécharger",
    untested: "non testé",
  },
  features: {
    profiles: {
      branch: "feature/profils",
      title: "Jamais la mauvaise identité",
      text: "Un profil réunit nom, e-mail, clé SSH, signature et comptes GitHub / GitLab. Des règles (hôte, organisation, dossier) le choisissent pour chaque dépôt, et chaque remote peut avoir le sien. Avant un commit ou un push, GitGR prévient si un autre profil correspond mieux. Votre configuration Git n'est pas touchée.",
      alt: "Page des profils de GitGR : le profil « Boulot », choisi d'office pour les dépôts de gitlab.exemple.fr.",
    },
    graph: {
      branch: "feature/graphe",
      title: "Tout part du graphe",
      text: "Clic droit sur un commit ou une branche, glisser-déposer pour un merge, un rebase ou un cherry-pick, palette de commandes (Ctrl+P). Rebase interactif, bisect, worktrees, et annuler / rétablir les opérations par le reflog. Les modifications en cours sont mises de côté au changement de branche : rien n'est perdu.",
      alt: "Graphe des commits de GitGR : voies colorées, branches et tags, auteurs, dates et SHA.",
    },
    agents: {
      branch: "feature/agents",
      title: "Vos agents passent par GitGR",
      text: "Claude Code, Cursor ou tout client MCP font leurs commits, push et pulls par GitGR : avec l'identité, la signature, la clé SSH et le compte du profil du dépôt. Chaque dépôt est autorisé au premier appel, les actions destructives vous sont demandées, et tout ce que l'agent fait se voit dans l'app et s'annule.",
      alt: "Brancher Claude Code sur GitGR (Réglages › Agents) :",
    },
    forges: {
      branch: "feature/forges",
      title: "GitHub et GitLab dans l'app",
      text: "Pull requests et merge requests : création, relecture ligne à ligne, checks et fusion. Exécutions de CI avec leurs journaux, issues, releases. github.com, GitHub Enterprise, gitlab.com et GitLab auto-hébergé, avec le compte du bon profil.",
      alt: "Vue d'une merge request dans GitGR : description, relecteurs et fil de discussion sur le code.",
    },
    conflicts: {
      branch: "feature/conflits",
      title: "Des conflits qui se règlent",
      text: "Trois panneaux alignés : votre version, le résultat, l'autre version. Les modifications sans conflit sont déjà appliquées, les mots modifiés des deux côtés se fusionnent d'un clic, et le résultat reste modifiable à la main.",
      alt: "Résolution d'un conflit dans GitGR, en trois panneaux : notre branche, le résultat et la branche fusionnée.",
    },
    light: {
      branch: "perf/leger",
      title: "Léger et rapide",
      text: "Tauri et Rust plutôt qu'un navigateur embarqué de plus : l'app démarre vite et reste fluide sur les gros dépôts.",
      facts: [
        ["Installateur Windows", "{size}"],
        ["Historique", "plus de 100 000 commits, affichage virtualisé"],
        ["Mises à jour", "en arrière-plan, depuis l'app"],
        ["Langues", "français et anglais, thème clair et sombre"],
      ],
    },
  },
  close: {
    title: "GitGR {v}, prêt à installer",
    text: "Gratuit, open source sous licence MIT. Le code est sur GitHub, les problèmes et idées aussi.",
    issues: "Signaler un problème",
  },
  download: {
    title: "Télécharger GitGR {v}",
    published: "Publiée le {d}",
    yours: "Votre système",
    files: "Fichiers de la release",
    older: "Versions précédentes sur GitHub",
    notes: "Notes de la {v}",
    kinds: { setup: "Installateur", appimage: "AppImage", deb: "Paquet .deb", rpm: "Paquet .rpm", dmg: "Image disque" },
    hints: {
      setup: "Windows 10 et 11, 64 bits.",
      appimage: "Toutes distributions ; se met à jour depuis l'app.",
      deb: "Debian, Ubuntu et dérivées ; mises à jour par le gestionnaire de paquets.",
      rpm: "Fedora, openSUSE et dérivées ; mises à jour par le gestionnaire de paquets.",
      dmg: "Mac Intel et Apple Silicon.",
    },
    install: {
      windows:
        "L'installateur n'est pas signé : SmartScreen demande « Informations complémentaires », puis « Exécuter quand même ». Les versions suivantes s'installent depuis l'app.",
      linux: "AppImage : rendez le fichier exécutable (chmod +x), puis lancez-le. Avec le .deb ou le .rpm, l'app prévient quand une version sort.",
      mac: "Non testé, et sans signature Apple. À la première ouverture, clic droit sur l'app puis « Ouvrir », ou dans un terminal :",
    },
    git: "GitGR utilise le Git installé sur votre machine : il le détecte au démarrage.",
  },
  changelog: {
    title: "Changelog",
    intro: "Ce qui change dans chaque version de GitGR, de la plus récente à la plus ancienne.",
    onGithub: "Release sur GitHub",
    notice: "",
  },
  open: {
    title: "Ouvrir dans GitGR",
    description: "Lien GitGR : ouvre une pull request, une issue, un commit ou une exécution de CI dans GitGR.",
    button: "Ouvrir dans GitGR",
    web: "Voir sur {provider}",
    missing: "Pas encore GitGR ?",
    download: "Télécharger GitGR",
    about: "Cette page ouvre dans GitGR les liens partagés depuis l'app : pull requests, issues, commits et exécutions de CI. Pour en obtenir un, « Copier le lien GitGR » dans le menu de l'élément.",
    invalid: "Ce lien GitGR n'est pas valide : il a peut-être été coupé en le copiant.",
    received: "Reçu :",
    recover: "Copiez-le de nouveau depuis GitGR (« Copier le lien GitGR »), ou demandez à qui l'a partagé de le renvoyer.",
    noscript: "Cette page a besoin de JavaScript pour ouvrir le lien dans GitGR.",
    status: {
      opening: "Ouverture dans GitGR… Votre navigateur peut vous demander de confirmer.",
      opened: "GitGR est ouvert : vous pouvez fermer cet onglet.",
      failed: "GitGR ne s'est pas ouvert ? Installez-le ou mettez-le à jour, puis réessayez.",
      unsure: "Si GitGR ne s'est pas ouvert, installez-le ou mettez-le à jour, puis réessayez.",
      mobile: "GitGR est une app de bureau : ouvrez ce lien sur votre ordinateur.",
    },
    kinds: {
      pull: "Pull request #{id}",
      mr: "Merge request !{id}",
      issue: "Issue #{id}",
      commit: "Commit",
      run: "Exécution de workflow #{id}",
      pipeline: "Pipeline #{id}",
    },
    fromLink: "Une fois GitGR installé, revenez ici pour ouvrir {what}.",
  },
  footer: { license: "Licence MIT", made: "GitGR, client Git de bureau" },
};

type Dict = typeof fr;

const en: Dict = {
  meta: {
    description:
      "A fast, lightweight desktop Git client with a visual commit graph, multiple identities per repository and built-in GitHub / GitLab support. Free and open source.",
    home: "GitGR — desktop Git client",
    download: "Download GitGR",
    changelog: "GitGR changelog",
    open: "Open in GitGR",
  },
  nav: {
    label: "Main navigation",
    download: "Download",
    changelog: "Changelog",
    source: "Source code",
    lang: "Français",
    langShort: "FR",
    skip: "Skip to content",
  },
  theme: { toDark: "Switch to dark theme", toLight: "Switch to light theme" },
  head: {
    title: "The desktop Git client that puts the right profile on every repository.",
    pitch: "Commit graph, one identity per repository and per remote, GitHub and GitLab built in. For Windows, Linux and macOS.",
    free: "Free and open source (MIT), no account.",
    news: "What's new in {v}",
    others: "Other systems",
  },
  dl: { button: "Download for {os}", shortButton: "Download", untested: "untested" },
  features: {
    profiles: {
      branch: "feature/profiles",
      title: "Never the wrong identity",
      text: "A profile holds a name, email, SSH key, signing key and GitHub / GitLab accounts. Rules (host, organization, folder) pick it for each repository, and each remote can have its own. Before a commit or a push, GitGR warns you when another profile fits better. Your Git configuration stays untouched.",
      alt: "GitGR profiles page: the “Boulot” (work) profile, picked automatically for gitlab.exemple.fr repositories.",
    },
    graph: {
      branch: "feature/graph",
      title: "Everything starts from the graph",
      text: "Right-click a commit or a branch, drag and drop to merge, rebase or cherry-pick, command palette (Ctrl+P). Interactive rebase, bisect, worktrees, and undo / redo of operations through the reflog. Pending changes are set aside when you switch branches: nothing gets lost.",
      alt: "GitGR commit graph: colored lanes, branches and tags, authors, dates and SHAs.",
    },
    agents: {
      branch: "feature/agents",
      title: "Your agents go through GitGR",
      text: "Claude Code, Cursor or any MCP client commit, push and pull through GitGR: with the identity, signing, SSH key and account of the repository's profile. Each repository is allowed on the first call, destructive actions are asked to you, and everything the agent does shows in the app and can be undone.",
      alt: "Connect Claude Code to GitGR (Settings › Agents):",
    },
    forges: {
      branch: "feature/forges",
      title: "GitHub and GitLab inside the app",
      text: "Pull requests and merge requests: create, review line by line, checks and merge. CI runs with their logs, issues, releases. github.com, GitHub Enterprise, gitlab.com and self-hosted GitLab, with the right profile's account.",
      alt: "A merge request in GitGR: description, reviewers and a discussion thread on the code.",
    },
    conflicts: {
      branch: "feature/conflicts",
      title: "Conflicts you can actually settle",
      text: "Three aligned panes: your version, the result, the other version. Non-conflicting changes are already applied, words changed on both sides merge in one click, and the result stays editable by hand.",
      alt: "Resolving a conflict in GitGR, in three panes: our branch, the result and the merged branch.",
    },
    light: {
      branch: "perf/lightweight",
      title: "Light and fast",
      text: "Tauri and Rust instead of yet another bundled browser: the app starts quickly and stays smooth on large repositories.",
      facts: [
        ["Windows installer", "{size}"],
        ["History", "100,000+ commits, virtualized rendering"],
        ["Updates", "in the background, from the app"],
        ["Languages", "French and English, light and dark theme"],
      ],
    },
  },
  close: {
    title: "GitGR {v}, ready to install",
    text: "Free and open source under the MIT license. The code lives on GitHub, and so do issues and ideas.",
    issues: "Report an issue",
  },
  download: {
    title: "Download GitGR {v}",
    published: "Released {d}",
    yours: "Your system",
    files: "Release files",
    older: "Previous versions on GitHub",
    notes: "Notes for {v}",
    kinds: { setup: "Installer", appimage: "AppImage", deb: ".deb package", rpm: ".rpm package", dmg: "Disk image" },
    hints: {
      setup: "Windows 10 and 11, 64-bit.",
      appimage: "Any distribution; updates itself from the app.",
      deb: "Debian, Ubuntu and derivatives; updated by the package manager.",
      rpm: "Fedora, openSUSE and derivatives; updated by the package manager.",
      dmg: "Intel and Apple Silicon Macs.",
    },
    install: {
      windows: "The installer is not signed: SmartScreen asks for “More info”, then “Run anyway”. Later versions install from the app.",
      linux: "AppImage: make the file executable (chmod +x), then run it. With the .deb or .rpm, the app tells you when a new version is out.",
      mac: "Untested, and without an Apple signature. On first launch, right-click the app and choose “Open”, or in a terminal:",
    },
    git: "GitGR uses the Git installed on your machine: it detects it at startup.",
  },
  changelog: {
    title: "Changelog",
    intro: "What changes in each GitGR version, newest first.",
    onGithub: "Release on GitHub",
    notice: "The release notes are written in French.",
  },
  open: {
    title: "Open in GitGR",
    description: "GitGR link: opens a pull request, an issue, a commit or a CI run in GitGR.",
    button: "Open in GitGR",
    web: "View on {provider}",
    missing: "Don't have GitGR yet?",
    download: "Download GitGR",
    about: "This page opens links shared from GitGR in the app: pull requests, issues, commits and CI runs. To get one, use “Copy GitGR link” in the item's menu.",
    invalid: "This GitGR link isn't valid: it may have been cut off when copied.",
    received: "Received:",
    recover: "Copy it again from GitGR (“Copy GitGR link”), or ask whoever shared it to send it again.",
    noscript: "This page needs JavaScript to open the link in GitGR.",
    status: {
      opening: "Opening in GitGR… Your browser may ask you to confirm.",
      opened: "GitGR is open: you can close this tab.",
      failed: "GitGR didn't open? Install or update it, then try again.",
      unsure: "If GitGR didn't open, install or update it, then try again.",
      mobile: "GitGR is a desktop app: open this link on your computer.",
    },
    kinds: {
      pull: "Pull request #{id}",
      mr: "Merge request !{id}",
      issue: "Issue #{id}",
      commit: "Commit",
      run: "Workflow run #{id}",
      pipeline: "Pipeline #{id}",
    },
    fromLink: "Once GitGR is installed, come back here to open {what}.",
  },
  footer: { license: "MIT license", made: "GitGR, desktop Git client" },
};

export const t = (lang: Lang): Dict => (lang === "fr" ? fr : en);

/** Remplace les {clés} d'un texte. */
export const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? `{${k}}`);

/** Titres des sections du changelog (écrits en français) pour la page anglaise. */
export function sectionTitle(title: string, lang: Lang) {
  if (lang === "fr") return title;
  return ({ "Nouveautés et améliorations": "New features and improvements", Corrections: "Fixes" } as Record<string, string>)[title] ?? title;
}

export const kindLabel = (a: Asset, lang: Lang) => t(lang).download.kinds[a.kind];
