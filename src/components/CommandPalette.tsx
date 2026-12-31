// Palette de commandes (Ctrl+P) : toutes les actions de l'app au même endroit, recherche floue,
// raccourci affiché à droite. Dépôt ouvert : ses actions, celles du fichier ouvert (diff, blame,
// historique), celles du commit sélectionné, le checkout de ses branches, les autres onglets.
// Sans recherche : rangées par groupe sous un en-tête, les dernières lancées en tête ; pendant
// une recherche, le groupe à droite de chaque ligne. ↑ / ↓ (Début, Fin, Pg↑, Pg↓), Entrée pour
// lancer, Échap pour fermer. Une commande impossible dit pourquoi sur sa ligne.

import { useLaneColors } from "../store/laneColors";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { create } from "zustand";
import { trapTab } from "../lib/focusTrap";
import { fuzzyFilter, fuzzyPositions } from "../lib/fuzzy";
import { Marked } from "./Marked";
import { keyLabel, keyParts, shortcutKeys } from "../lib/shortcuts";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { authorized, openAgentSettings, useAgents } from "../store/agents";
import { repoName, useApp } from "../store/app";
import { useBisect } from "../store/bisect";
import { useCiDispatch } from "../store/ciRuns";
import { verdictPalette } from "../lib/bisectWords";
import { goToHead, useGraph, WIP } from "../store/graph";
import { useGraphFind } from "../store/graphFind";
import { useNotifications } from "../store/notifications";
import { isNetworkOp, useOps } from "../store/ops";
import { useProfiles } from "../store/profiles";
import { usePublishDialog } from "../store/publish";
import { usePullDialog } from "../store/pulls";
import { reportFeedback, useIssueDialog } from "../store/issues";
import { closeCenterViews, useBlameView, useCiView, useConflictView, useFileHistoryView, useReflogView, useSearchView } from "../store/range";
import { usePullList } from "../store/pullList";
import { api } from "../lib/api";
import { openLost } from "./graph/StashesSection";
import { openAgentReview } from "../store/agents";
import { useWork } from "../store/worktree";
import { useSubmodules } from "../store/submodules";
import { useWorktrees } from "../store/worktrees";
import { groupOf } from "../lib/groups";
import { goneBranches } from "../lib/refs";
import { branchGroup, commitGroup, fetchGroup, pullGroup, pushGroup, stageGroup, switchGroup } from "../store/groupOps";
import { commitMenu, fileMenu, findFixupWhy } from "./graph/menus";
import { stashMenu } from "./graph/StashesSection";
import { useStashes } from "../store/stashes";
import { isHeader, isSub, type MenuItem } from "./ContextMenu";
import { Icon } from "./Icon";
import { useQuickOpen } from "./QuickOpen";
import { Keys } from "./ShortcutsList";

export const usePalette = create<{ open: boolean; show(): void; hide(): void }>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));

export interface Command {
  id: string;
  label: string;
  /** Groupe affiché à droite (Dépôt, Branches, Onglets…), aussi cherché. */
  group: string;
  /** Raccourci (forme canonique), lu dans la table des raccourcis. */
  keys?: string;
  /** Raison pour laquelle la commande est impossible (grisée, lue). */
  why?: string;
  /** Action destructive (en rouge dans les menus) : marquée de même, et lue. */
  danger?: boolean;
  /** Autres mots qui la trouvent (synonymes, alias git comme `co`), séparés par des espaces ;
   *  un mot égal à la recherche la met en tête. */
  keywords?: string;
  /** Couleur de voie de la branche (checkout), en pastille devant le libellé. */
  lane?: string;
  run(): void;
}

const keysOf = (id: string) => shortcutKeys(id, useApp.getState().settings.shortcuts)[0];

/** Ouvre le menu des branches récentes du dépôt (`detail` : son chemin), comme Ctrl+Maj+O. */
export const RECENT_BRANCHES_EVENT = "gitgr:recent-branches";

const RECENT_KEY = "gitgr.palette.recent";
const RECENT_MAX = 5;

/** Identifiants des dernières commandes lancées, la plus récente d'abord. */
export function recentCommands(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberCommand(id: string) {
  // Les actions d'un commit ou d'un fichier (son SHA, son chemin dans l'id) ne reviendraient
  // jamais : pas gardées.
  if (id.startsWith("commit:") || id.startsWith("file:")) return;
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentCommands().filter((x) => x !== id)].slice(0, RECENT_MAX)));
  } catch {
    // Stockage indisponible : la palette marche sans.
  }
}

/** Les commandes récentes d'abord (dans l'ordre où elles ont été lancées), puis les autres. */
export function withRecentFirst(list: Command[], recent: string[]): Command[] {
  const byId = new Map(list.map((c) => [c.id, c]));
  const first = recent.map((id) => byId.get(id)).filter((c): c is Command => !!c);
  const ids = new Set(first.map((c) => c.id));
  return [...first, ...list.filter((c) => !ids.has(c.id))];
}

/** Éléments d'un menu en commandes (en-têtes et séparateurs laissés de côté). Les sous-menus aussi,
 *  sauf avec `subs` : leurs éléments, dont le libellé se comprend seul, y sont alors à plat. */
function menuCommands(items: MenuItem[], prefix: string, group: string, unavailable: string, subs = false): Command[] {
  const out: Command[] = [];
  items.forEach((item, i) => {
    if (item === "sep" || isHeader(item)) return;
    if (isSub(item)) {
      if (subs) out.push(...menuCommands(item.items, `${prefix}:${i}`, group, unavailable));
      return;
    }
    out.push({ id: `${prefix}:${i}`, label: item.label, group, why: item.disabled ? (item.title ?? unavailable) : undefined, danger: item.danger, run: () => void item.onClick() });
  });
  return out;
}

/** Le fichier montré à la place du graphe (diff d'un commit ou en cours, blame, historique) et
 *  son menu, dans l'ordre où le centre les affiche ; `null` sans fichier ouvert. */
function openFileMenu(t: TFunction, path: string): { file: string; items: MenuItem[] } | null {
  if (useConflictView.getState().open[path]) return null;
  const diff = useGraph.getState().diffs[path];
  if (diff) {
    const f = diff.file;
    return { file: f.path, items: fileMenu(t, path, f.path, { rev: diff.sha, deleted: f.status === "D", change: diff.base ? undefined : f }) };
  }
  const work = useGraph.getState().graphs[path]?.selected === WIP ? useWork.getState().repos[path]?.diff : undefined;
  if (work) {
    const f = work.file;
    const at = work.area === "conflicted" ? undefined : { rev: null, change: f, load: () => api.workDiff(path, f.path, f.oldPath, work.area) };
    return { file: f.path, items: fileMenu(t, path, f.path, at) };
  }
  const blame = useBlameView.getState().open[path];
  if (blame) return { file: blame.file, items: fileMenu(t, path, blame.file, { rev: blame.rev ?? undefined, historyFile: blame.historyFile }) };
  const history = useFileHistoryView.getState().open[path];
  if (history) return { file: history, items: fileMenu(t, path, history) };
  return null;
}

/** Commandes possibles maintenant (onglet actif, branches, état du dépôt). */
export function buildCommands(t: TFunction): Command[] {
  const app = useApp.getState();
  const path = app.active && !app.settingsOpen ? app.active : null;
  const ops = useOps.getState();
  const cmd = (id: string, label: string, group: string, run: () => void, why?: string | null): Command => ({
    id,
    label,
    group,
    keys: keysOf(id),
    why: why ?? undefined,
    // Mots de la commande (`checkout:main` : ceux de « checkout »), s'il y en a.
    keywords: t(`palette.keywords.${id.split(":")[0]}`, { defaultValue: "" }) || undefined,
    run,
  });
  const g = t("palette.groups.app");
  const appCommands: Command[] = [
    cmd("openRepo", t("shortcuts.items.openRepo"), g, () => app.pickAndOpen(t("welcome.pickTitle"))),
    cmd("quickOpen", t("shortcuts.items.quickOpen"), g, () => useQuickOpen.getState().show()),
    cmd("home", t("shortcuts.items.home"), g, () => app.activate(null)),
    cmd("settings", t("palette.settings"), g, () => app.openSettings()),
    cmd("profiles", t("palette.profiles"), g, () => useProfiles.getState().openPage()),
    cmd("shortcuts", t("shortcuts.items.shortcuts"), g, () => {
      useApp.setState({ settingsSection: "keys", settingsOpen: false });
      requestAnimationFrame(() => useApp.getState().openSettings());
    }),
    cmd("notifications", t("shortcuts.items.notifications"), g, () => useNotifications.getState().setPanel(true)),
    cmd("agentActivity", t("agents.activity"), g, openAgentSettings),
    cmd("reportBug", t("feedback.reportBug"), g, () => reportFeedback("bug")),
    cmd("suggestIdea", t("feedback.suggest"), g, () => reportFeedback("idea")),
    // Thème : les deux autres que celui en cours.
    ...(["system", "light", "dark"] as const)
      .filter((theme) => theme !== app.settings.theme)
      .map((theme) => cmd(`theme:${theme}`, t("palette.theme", { theme: t(`settings.theme${theme[0].toUpperCase()}${theme.slice(1)}`) }), g, () => app.updateSettings({ theme }))),
  ];
  // Dépôt ouvert : ses commandes d'abord (le plus utile sans rien taper), puis celles de l'app.
  const list: Command[] = [];
  if (path) {
    const r = t("palette.groups.repo");
    const refs = useGraph.getState().graphs[path]?.refs ?? null;
    const running = ops.running[path];
    const operation = useWork.getState().repos[path]?.status?.operation ?? null;
    const busy = running ? t("repo.busy") : null;
    const blocked = busy ?? (operation ? t("repo.blockedBy", { op: t(`op.${operation}`) }) : null);
    const detached = !!refs && !refs.headBranch;
    const noRemote = !!refs && refs.remotes.length === 0;
    const changes = useWork.getState().repos[path]?.status;
    // Statut pas encore lu (panneau jamais ouvert) : le résumé du dépôt.
    const dirty = changes ? changes.staged.length + changes.unstaged.length + changes.conflicted.length > 0 : (app.summaries[path]?.data?.changes ?? 0) > 0;
    list.push(
      cmd("toGraph", t("shortcuts.items.toGraph"), r, () => {
        // Une résolution de conflit a sa propre sortie (confirmation) : on ne la ferme pas.
        if (!useConflictView.getState().open[path]) {
          useGraph.getState().closeDiff(path);
          usePullList.getState().close(path);
          closeCenterViews(path);
        }
        requestAnimationFrame(() => document.querySelector<HTMLElement>(".graph-scroll")?.focus());
      }),
      cmd("graphHead", t("shortcuts.items.graphHead"), r, () => {
        goToHead(t, path);
        requestAnimationFrame(() => document.querySelector<HTMLElement>(".graph-scroll")?.focus());
      }, refs && !refs.head ? t("graph.noHead") : null),
      cmd("commit", t("palette.commit"), r, () => {
        useGraph.getState().select(path, WIP);
        requestAnimationFrame(() => document.getElementById(`summary-${path}`)?.focus());
      }, dirty ? null : t("palette.nothingToCommit")),
      cmd("recentBranches", t("shortcuts.items.recentBranches"), r, () => window.dispatchEvent(new CustomEvent(RECENT_BRANCHES_EVENT, { detail: path }))),
      cmd("closeTab", t("shortcuts.items.closeTab"), r, () => app.closeTab(path)),
      cmd("refresh", t("shortcuts.items.refresh"), r, () => app.refreshRepo(path)),
      cmd("undo", t("shortcuts.items.undo"), r, () => void ops.replay(path, "undo"), busy),
      cmd("redo", t("shortcuts.items.redo"), r, () => void ops.replay(path, "redo"), busy),
      // Agents : seulement s'ils peuvent agir ici (autorisé ou en train d'agir).
      ...(authorized(path) || useAgents.getState().active[path]
        ? [cmd("agentRevoke", t("agents.revokeHere"), r, () => useAgents.getState().revoke(path))]
        : []),
      cmd("fetch", t("shortcuts.items.fetch"), r, () => void ops.fetch(path), noRemote ? t("palette.noRemote") : busy),
      cmd("pull", t("shortcuts.items.pull"), r, () => void ops.pull(path), noRemote ? t("palette.noRemote") : detached ? t("errors.detached_head") : blocked),
      noRemote
        ? cmd("publish", t("publish.button"), r, () => usePublishDialog.getState().show(path), busy)
        : cmd("push", t("shortcuts.items.push"), r, () => void ops.push(path), detached ? t("errors.detached_head") : blocked),
      cmd("branch", t("shortcuts.items.branch"), r, () => void ops.newBranch(path, null, refs?.headBranch ?? "HEAD"), blocked),
      cmd("deleteGone", t("branch.goneMenu", { count: goneBranches(refs ?? null).length }), r, () => void ops.deleteGoneBranches(path), goneBranches(refs ?? null).length ? busy : t("branch.goneNone")),
      cmd("stash", t("shortcuts.items.stash"), r, () => void ops.stash(path), blocked),
      cmd("pop", t("shortcuts.items.pop"), r, () => void ops.pop(path), refs?.stashes ? blocked : t("palette.noStash")),
      cmd("findFixup", t("fixup.findMenu"), r, () => void ops.findFixup(path), blocked ?? findFixupWhy(t, path)),
      cmd("patch", t("patchFile.menu"), r, () => void ops.importPatch(path), blocked),
      cmd("find", t("shortcuts.items.find"), r, () => useGraphFind.getState().open(path)),
      cmd("authorFilter", t("authorFilter.byAuthorButton"), r, () => useGraphFind.getState().showAuthors(path, [])),
      cmd("searchChanges", t("palette.searchChanges"), r, () => useSearchView.getState().show(path)),
      cmd("reflog", t("palette.reflog"), r, () => useReflogView.getState().show(path, "HEAD")),
      cmd("lost", t("palette.lost"), r, () => openLost(path)),
      cmd("agentReview", t("agentReview.title"), r, () => openAgentReview(path)),
      cmd("ci", t("ci.title"), r, () => useCiView.getState().show(path, null), noRemote ? t("palette.noRemote") : null),
      cmd("ciDispatch", t("palette.ciDispatch"), r, () => useCiDispatch.getState().show(path), noRemote ? t("palette.noRemote") : null),
      cmd("createPull", t("palette.createPull"), r, () => usePullDialog.getState().show(path), noRemote ? t("palette.noRemote") : null),
      cmd("createIssue", t("palette.createIssue"), r, () => useIssueDialog.getState().show(path), noRemote ? t("palette.noRemote") : null),
    );
    // Profil du dépôt : les autres profils, un clic pour en changer.
    const profiles = useProfiles.getState();
    const current = profiles.repoProfiles[path]?.active ?? null;
    for (const p of profiles.profiles)
      if (p.id !== current) list.push(cmd(`profile:${p.id}`, t("palette.useProfile", { name: p.name }), r, () => void profiles.setActive(path, p.id), blocked));
    // Bisect en cours : les verdicts sur le commit à tester, l'automatique, l'interruption.
    const bisect = useBisect.getState();
    const bs = bisect.states[path];
    if (bisect.runs[path]) list.push(cmd("bisectInterrupt", t("palette.bisectInterrupt"), r, () => void bisect.stopRun(path)));
    else if (bs && !bs.firstBad && !bs.possible.length && bs.remaining !== null && bs.current) {
      const sha = bs.current.slice(0, 7);
      list.push(
        cmd("bisectGood", verdictPalette(t, bs.terms, "good", sha), r, () => void ops.bisect(path, "good", null), busy),
        cmd("bisectBad", verdictPalette(t, bs.terms, "bad", sha), r, () => void ops.bisect(path, "bad", null), busy),
        cmd("bisectSkip", t("palette.bisectSkip", { sha }), r, () => void ops.bisect(path, "skip", null), busy),
        cmd("bisectRun", t("palette.bisectRun"), r, () => void ops.bisectRun(path), busy),
      );
    }
    if (bs && !bisect.runs[path]) list.push(cmd("bisectStop", t("palette.bisectStop"), r, () => void ops.bisectReset(path), busy));
    // Nouveau worktree sur une nouvelle branche partant du commit courant.
    if (refs?.head) {
      const from = refs.headBranch ?? refs.head.slice(0, 7);
      list.push(cmd("newWorktree", t("palette.newWorktree", { from }), r, () => void useWorktrees.getState().create(path, { start: refs.headBranch ?? refs.head!, startLabel: from })));
    }
    // Submodules : tout mettre à jour, ouvrir l'un d'eux, revenir au dépôt parent.
    const subs = useSubmodules.getState();
    const subList = subs.lists[path] ?? [];
    if (subList.length) {
      const late = subList.some((s) => s.state === "uninit" || s.state === "moved");
      list.push(cmd("submodulesUpdate", t("palette.submodulesUpdate"), r, () => void subs.update(path, [], { confirm: true }), late ? busy : t("submodules.allUpToDate")));
      for (const s of subList.filter((x) => x.head)) list.push(cmd(`submoduleOpen:${s.path}`, t("palette.submoduleOpen", { name: s.path }), r, () => void subs.open(path, s.path)));
    }
    list.push(cmd("submoduleAdd", t("palette.submoduleAdd"), r, () => void subs.add(path), busy));
    if (subs.parents[path]) list.push(cmd("parentRepo", t("shortcuts.items.parentRepo"), r, () => subs.openParent(path)));
    if (running && isNetworkOp(running)) list.push(cmd("cancelNetwork", t("repo.netCancelOp", { op: t(`repo.${running}`) }), r, () => void api.cancelNetwork(path)));
    // Fichier ouvert au milieu : les actions de son clic droit, comme sur son titre.
    const open = openFileMenu(t, path);
    if (open) list.push(...menuCommands(open.items, `file:${open.file}`, t("palette.groups.file", { file: open.file }), t("palette.unavailableFile")));
    // Commit sélectionné dans le graphe : les actions de son clic droit (un stash : les siennes,
    // jamais reset / revert sur son commit interne).
    const sha = useGraph.getState().graphs[path]?.selected;
    const stash = sha ? useStashes.getState().lists[path]?.list.find((s) => s.sha === sha) : undefined;
    if (stash) {
      list.push(...menuCommands(stashMenu(t, path, stash, () => {}), `commit:${stash.sha}`, t("stashes.panelTitle"), t("palette.unavailableStash")));
    } else if (sha && sha !== WIP) {
      list.push(...menuCommands(commitMenu(t, path, sha, refs), `commit:${sha}`, t("palette.groups.commit", { sha: sha.slice(0, 7) }), t("palette.unavailableCommit"), true));
    }
    const b = t("palette.groups.branches");
    for (const ref of refs?.refs ?? []) {
      if (ref.kind !== "local" || ref.short === refs?.headBranch) continue;
      const lane = useLaneColors.getState().byRepo[path]?.[ref.name];
      list.push({ ...cmd(`checkout:${ref.short}`, t("palette.checkout", { branch: ref.short }), b, () => void ops.checkout(path, ref.short), blocked), lane });
    }
  }
  list.push(...appCommands);
  // Groupes de dépôts : y aller ; celui du dépôt affiché : Fetch / Pull / Push du groupe, créer
  // une branche dans le groupe, le basculer sur une branche, tout indexer, commiter.
  const tabsGroup = t("palette.groups.tabs");
  const current = groupOf(app.groups, path);
  for (const g of app.groups) {
    if (g.id !== current?.id) list.push(cmd(`group:${g.id}`, t("palette.goGroup", { name: g.name }), tabsGroup, () => app.activateGroup(g.id)));
  }
  if (current) {
    list.push(
      cmd("groupFetch", t("palette.groupFetch", { name: current.name }), tabsGroup, () => void fetchGroup(current.id)),
      cmd("groupPull", t("palette.groupPull", { name: current.name }), tabsGroup, () => void pullGroup(current.id)),
      cmd("groupPush", t("palette.groupPush", { name: current.name }), tabsGroup, () => void pushGroup(current.id)),
      cmd("groupBranch", t("palette.groupBranch", { name: current.name }), tabsGroup, () => void branchGroup(current.id)),
      cmd("groupSwitch", t("palette.groupSwitch", { name: current.name }), tabsGroup, () => void switchGroup(current.id)),
      cmd("groupStage", t("palette.groupStage", { name: current.name }), tabsGroup, () => void stageGroup(current.id)),
      cmd("groupCommit", t("palette.groupCommit", { name: current.name }), tabsGroup, () => void commitGroup(current.id)),
    );
  }
  for (const tab of app.tabs) {
    if (tab === path) continue;
    const entry = app.repos.find((x) => x.path === tab);
    list.push(cmd(`tab:${tab}`, t("palette.goTab", { name: entry ? repoName(entry) : tab }), tabsGroup, () => app.activate(tab)));
  }
  return list;
}

export function CommandPaletteHost() {
  const open = usePalette((s) => s.open);
  return open ? <CommandPalette /> : null;
}

/** Ligne de la liste : un en-tête de groupe, ou une commande (`i` : sa place parmi les commandes). */
export type PaletteRow = { head: string } | { c: Command; i: number };

/** Sans recherche, la liste rangée sous des en-têtes : les `recent` premières sous « Récentes »,
 *  puis un en-tête à chaque changement de groupe. Pendant une recherche, sans en-têtes (le
 *  groupe est montré sur chaque ligne). */
export function paletteRows(results: Command[], searching: boolean, recent: number, recentLabel: string): PaletteRow[] {
  if (searching) return results.map((c, i) => ({ c, i }));
  const rows: PaletteRow[] = [];
  let last: string | null = null;
  results.forEach((c, i) => {
    const head = i < recent ? recentLabel : c.group;
    if (head !== last) rows.push({ head });
    last = head;
    rows.push({ c, i });
  });
  return rows;
}

const PAGE = 8;

function CommandPalette() {
  const { t } = useTranslation();
  const hide = usePalette((s) => s.hide);
  const ref = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  /** Raison annoncée après Entrée sur une commande impossible (rien n'est lancé). */
  const [said, setSaid] = useState<string | null>(null);
  useDismiss(ref, true, hide);
  useRestoreFocus();
  // Lues à l'ouverture : la palette se ferme avant d'agir, rien ne change pendant qu'elle est là.
  const all = useMemo(() => buildCommands(t), [t]);
  const recent = useMemo(() => recentCommands(), []);
  const searching = !!q.trim();
  const matched = useMemo(
    () => (searching ? fuzzyFilter(all, q, (c) => c.label, (c) => c.group, (c) => c.keywords?.split(/\s+/) ?? []) : withRecentFirst(all, recent)),
    [all, q, recent, searching],
  );
  // Aucun résultat dans un dépôt ouvert : chercher le texte dans le graphe, plutôt qu'une impasse.
  const path = useApp((s) => (s.active && !s.settingsOpen ? s.active : null));
  const results = useMemo<Command[]>(() => {
    if (matched.length || !path) return matched;
    const text = q.trim();
    return [
      {
        id: "find",
        label: t("palette.findInGraph", { text }),
        group: t("palette.groups.repo"),
        keys: keysOf("find"),
        run: () => {
          useGraphFind.getState().open(path);
          useGraphFind.getState().setQuery(path, text);
        },
      },
    ];
  }, [matched, path, q, t]);
  const nRecent = searching ? 0 : recent.filter((id) => all.some((c) => c.id === id)).length;
  const rows = useMemo(() => paletteRows(results, searching, nRecent, t("palette.groups.recent")), [results, searching, nRecent, t]);
  const at = Math.min(cursor, Math.max(0, results.length - 1));
  const names = t("shortcuts.keyNames", { returnObjects: true }) as Record<string, string>;
  const spoken = (keys: string) => keyParts(keys).map((k) => keyLabel(k, names)).join("+");
  useEffect(() => {
    document.getElementById(`palette-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const run = (c: Command) => {
    if (c.why) {
      // Rien à lancer : la raison est déjà sur la ligne, on la redit pour un lecteur d'écran.
      setSaid(c.why);
      return;
    }
    hide();
    rememberCommand(c.id);
    // Après la fermeture (focus rendu) : une fenêtre ouverte par la commande garde le sien.
    requestAnimationFrame(() => c.run());
  };

  const status = said ?? (!searching ? "" : matched.length ? t("palette.count", { count: matched.length }) : t("palette.none"));

  return (
    <div className="overlay quick-overlay">
      <div className="dialog quick-open palette" role="dialog" aria-modal="true" aria-label={t("palette.title")} ref={ref} onKeyDown={(e) => trapTab(e, ref.current)}>
        <label className="search quick-search">
          <Icon name="search" size={14} />
          <input
            autoFocus
            value={q}
            placeholder={t("palette.placeholder")}
            aria-label={t("palette.title")}
            aria-describedby="palette-hint"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[at] ? `palette-${at}` : undefined}
            spellCheck={false}
            onChange={(e) => {
              setQ(e.target.value);
              setCursor(0);
              setSaid(null);
            }}
            onKeyDown={(e) => {
              const n = results.length;
              const move: Record<string, number> = { ArrowDown: (at + 1) % (n || 1), ArrowUp: (at + n - 1) % (n || 1), PageDown: Math.min(n - 1, at + PAGE), PageUp: Math.max(0, at - PAGE), Home: 0, End: n - 1 };
              if ((e.key === "Home" || e.key === "End") && e.currentTarget.value) return;
              if (e.key in move) {
                e.preventDefault();
                if (n) setCursor(Math.max(0, move[e.key]));
                setSaid(null);
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (results[at]) run(results[at]);
              }
            }}
          />
        </label>
        {matched.length === 0 && <p className="muted quick-empty">{t("palette.none")}</p>}
        {results.length > 0 && (
          <ul className="quick-list" id="palette-list" role="listbox" aria-label={t("palette.listLabel")}>
            {rows.map((row, r) => {
              if ("head" in row) {
                return (
                  <li key={`head:${r}`} role="presentation" className="eyebrow palette-head">
                    {row.head}
                  </li>
                );
              }
              const { c, i } = row;
              const on = i === at;
              // Ligne active d'une commande impossible : sa raison à la place du groupe.
              const aside = on && c.why ? c.why : searching ? c.group : null;
              return (
                <li
                  key={c.id}
                  id={`palette-${i}`}
                  role="option"
                  aria-selected={on}
                  aria-disabled={c.why ? true : undefined}
                  aria-label={[c.label, c.group, c.keys && spoken(c.keys)].filter(Boolean).join(", ")}
                  aria-description={[c.why, c.danger && t("menu.destructive")].filter(Boolean).join(" · ") || undefined}
                  className={[on ? "quick-item on" : "quick-item", c.why && "disabled", c.danger && "danger"].filter(Boolean).join(" ")}
                  title={c.why}
                  onMouseMove={() => i !== at && setCursor(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    run(c);
                  }}
                >
                  {c.lane && <span className="side-lane" aria-hidden="true" style={{ "--lane": c.lane } as React.CSSProperties} />}
                  <span className="quick-name">
                    <Marked text={c.label} at={searching ? fuzzyPositions(q, c.label) : null} />
                  </span>
                  {aside && <span className={on && c.why ? "quick-path palette-why" : "quick-path"}>{aside}</span>}
                  {c.keys && <Keys combo={c.keys} />}
                </li>
              );
            })}
          </ul>
        )}
        <div role="status" className="visually-hidden">
          {status}
        </div>
        {results.length > 0 && (
          <p className="muted quick-hint" id="palette-hint">
            {t("palette.hint")}
          </p>
        )}
      </div>
    </div>
  );
}
