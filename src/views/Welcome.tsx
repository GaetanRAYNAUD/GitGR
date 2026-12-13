// Accueil : un lanceur. La recherche a le focus en arrivant ; taper filtre, ↓ entre dans la
// liste, Entrée ouvre. Les dépôts récents et les groupes sont mêlés par date (un groupe prend la
// place de son dépôt le plus récemment ouvert), une ligne chacun avec l'état aligné en colonnes.
//
// Clavier de la liste (un seul arrêt de tabulation, `aria-activedescendant`) : ↑ / ↓, Début /
// Fin ; Entrée ouvre ; → / ← déplie ou replie un groupe (ou va à son premier dépôt / à son
// groupe) ; Suppr retire de la liste (avec « Annuler ») ; Maj+F10 ou Menu : le menu de la
// ligne ; une lettre reprend la recherche ; ↑ sur la première ligne y retourne.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { CloneDialog } from "../components/CloneDialog";
import { Icon } from "../components/Icon";
import { InitDialog } from "../components/InitDialog";
import { api } from "../lib/api";
import { dueRecent } from "../lib/autoFetch";
import { groupKey, groupOf } from "../lib/groups";
import { openContextMenu, useContextMenu, type MenuItem } from "../components/ContextMenu";
import { addToGroupSub, groupActions, groupColor, locateRepo, removeFromGroupUndoable, renameGroupDialog } from "../components/groupMenus";
import { relativeTime } from "../lib/format";
import type { RepoEntry, RepoGroup, RepoSummary } from "../lib/types";
import { repoColor, repoName, useApp } from "../store/app";
import { TabMark } from "../components/TabMark";
import { useShortcuts } from "../lib/useShortcut";
import { forgetUndoable, useForgetLater } from "../store/forgetLater";

function useRelativeTime() {
  const { t } = useTranslation();
  return (ms: number) => {
    const r = relativeTime(ms);
    return t(`time.${r.key}`, { count: r.count });
  };
}

/** Dépôts récents dont l'état est lu à l'accueil (les plus récents d'abord). */
const STATE_LIMIT = 40;
/** Lectures en parallèle. */
const STATE_WORKERS = 4;

/** État de chaque dépôt récent (branche, avance / retard d'après le dernier fetch, fichiers
 *  pas encore commités), lu en arrière-plan sans retarder l'affichage de la liste ;
 *  `"error"` : illisible (dossier déplacé ou supprimé…). */
function useRepoStates(repos: RepoEntry[]): Record<string, RepoSummary | "error"> {
  const [states, setStates] = useState<Record<string, RepoSummary | "error">>({});
  const key = repos
    .slice(0, STATE_LIMIT)
    .map((r) => r.path)
    .join("\n");
  useEffect(() => {
    let live = true;
    const queue = key ? key.split("\n") : [];
    const worker = async () => {
      // Accueil quitté : on s'arrête (le dépôt ouvert a besoin de git).
      for (let p = queue.shift(); p !== undefined && live; p = queue.shift()) {
        const path = p;
        const state = await api.repoSummary(path).catch((): "error" => "error");
        if (live) setStates((s) => ({ ...s, [path]: state }));
      }
    };
    for (let i = 0; i < STATE_WORKERS; i++) void worker();
    return () => {
      live = false;
    };
  }, [key]);

  // Tant que l'accueil est affiché : un fetch espacé des dépôts récents qui ne sont pas en onglet
  // (ceux-là sont récupérés à part), un seul à la fois, pour que leur retard soit à jour. Même
  // rythme que les onglets inactifs (deux fois le réglage du fetch automatique).
  const minutes = useApp((s) => s.settings.autoFetchMinutes) ?? 10;
  const statesRef = useRef(states);
  statesRef.current = states;
  useEffect(() => {
    if (minutes <= 0) return;
    let live = true;
    let busy = false;
    const tick = async () => {
      if (busy || !live) return;
      const due = dueRecent(statesRef.current, useApp.getState().tabs, (p) => recentTried.get(p) ?? 0, Date.now(), 2 * minutes * 60_000);
      if (!due) return;
      busy = true;
      recentTried.set(due, Date.now());
      try {
        await api.fetch(due);
        const state = await api.repoSummary(due);
        if (live) setStates((s) => ({ ...s, [due]: state }));
      } catch {
        // Silencieux (réseau, identifiants) : réessayé au prochain intervalle.
      } finally {
        busy = false;
      }
    };
    // Premier passage après un moment : l'accueil s'affiche d'abord.
    const first = setTimeout(() => void tick(), RECENT_FETCH_FIRST_MS);
    const id = setInterval(() => void tick(), RECENT_FETCH_TICK_MS);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(id);
    };
  }, [minutes]);
  return states;
}

/** Dernier essai de fetch d'un dépôt récent depuis l'accueil (millisecondes), pour la session. */
const recentTried = new Map<string, number>();
const RECENT_FETCH_FIRST_MS = 5_000;
const RECENT_FETCH_TICK_MS = 30_000;

/** Groupes dépliés à l'accueil, gardés le temps de la session (retour à l'accueil). */
const unfoldedGroups = new Set<string>();

/** Ligne de la liste : un dépôt (seul ou dans un groupe déplié), un groupe, ou un dépôt
 *  introuvable d'un groupe déplié. */
type Item =
  | { kind: "repo"; key: string; repo: RepoEntry; parent: string | null }
  | { kind: "group"; key: string; group: RepoGroup; members: RepoEntry[]; open: boolean }
  | { kind: "missing"; key: string; path: string; parent: string };

/** Un caractère tapé (pas un raccourci) : il reprend la recherche. */
const typed = (e: KeyboardEvent) => e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== " ";

/** Écran d'accueil : recherche, actions d'ouverture et dépôts récents. */
export function Welcome() {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const allRepos = useApp((s) => s.repos);
  const hidden = useForgetLater((s) => s.hidden);
  const repos = useMemo(() => (hidden.length ? allRepos.filter((r) => !hidden.includes(r.path)) : allRepos), [allRepos, hidden]);
  const git = useApp((s) => s.git);
  const openPath = useApp((s) => s.openPath);
  const pickAndOpen = useApp((s) => s.pickAndOpen);
  const groups = useApp((s) => s.groups);
  const [q, setQ] = useState("");
  /** Groupes dépliés (leurs dépôts listés dessous). */
  const [unfolded, setUnfoldedState] = useState<Set<string>>(() => new Set(unfoldedGroups));
  const setUnfolded = (next: (u: Set<string>) => Set<string>) =>
    setUnfoldedState((u) => {
      const n = next(u);
      unfoldedGroups.clear();
      for (const id of n) unfoldedGroups.add(id);
      return n;
    });
  const [dialog, setDialog] = useState<"clone" | "init" | null>(null);
  const ago = useRelativeTime();
  // Tous les récents, masqués compris : masquer ou rendre un dépôt ne relance pas les lectures.
  const states = useRepoStates(allRepos);
  const searchRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  /** Ligne active de la liste (sa clé), gardée quand la liste change. */
  const [activeKey, setActiveKey] = useState<string | null>(null);

  // En arrivant sur l'accueil (clic sur Accueil, Ctrl+T, onglet fermé…), la recherche prend le
  // focus, sauf si une fenêtre ou un menu l'a.
  useEffect(() => {
    if (document.activeElement?.closest('[role="dialog"], [role="menu"]')) return;
    searchRef.current?.focus();
  }, []);

  const needle = q.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!needle) return repos;
    return repos.filter(
      (r) =>
        repoName(r).toLowerCase().includes(needle) || r.path.toLowerCase().includes(needle) || !!groupOf(groups, r.path)?.name.toLowerCase().includes(needle),
    );
  }, [repos, needle, groups]);

  /** Lignes affichées, dans l'ordre : un groupe prend la place de son dépôt le plus récent ;
   *  déplié (ou pendant une recherche), ses dépôts suivent, puis ses dépôts introuvables. */
  const items = useMemo(() => {
    const out: Item[] = [];
    const seen = new Set<string>();
    for (const r of filtered) {
      const g = groupOf(groups, r.path);
      if (!g) {
        out.push({ kind: "repo", key: r.path, repo: r, parent: null });
        continue;
      }
      if (seen.has(g.id)) continue;
      seen.add(g.id);
      const members = g.repos.map((p) => repos.find((x) => x.path === p)).filter((x): x is RepoEntry => !!x && filtered.includes(x));
      const open = !!needle || unfolded.has(g.id);
      const key = groupKey(g.id);
      out.push({ kind: "group", key, group: g, members, open });
      if (!open) continue;
      for (const m of members) out.push({ kind: "repo", key: m.path, repo: m, parent: key });
      for (const p of g.repos) if (!allRepos.some((x) => x.path === p)) out.push({ kind: "missing", key: `missing:${p}`, path: p, parent: key });
    }
    return out;
  }, [filtered, groups, repos, allRepos, needle, unfolded]);

  // Ligne active disparue (retirée, filtrée) : on reste à la même hauteur dans la liste.
  const lastAt = useRef(0);
  const found = items.findIndex((i) => i.key === activeKey);
  const at = found >= 0 ? found : activeKey ? Math.min(lastAt.current, items.length - 1) : 0;
  lastAt.current = Math.max(0, at);
  const active: Item | undefined = items[at];

  // La ligne active reste visible quand on la déplace au clavier.
  useEffect(() => {
    if (!active) return;
    document.getElementById(rowId(active.key))?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const nameOf = (p: string) => {
    const r = allRepos.find((x) => x.path === p);
    return r ? repoName(r) : (p.split(/[\\/]/).pop() ?? p);
  };

  const toggle = (id: string) =>
    setUnfolded((u) => {
      const n = new Set(u);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  /** Entrée / clic : ouvre le dépôt ou le groupe ; un dépôt introuvable se localise. */
  const activate = (item: Item | undefined) => {
    if (!item) return;
    if (item.kind === "repo") void openPath(item.repo.path);
    else if (item.kind === "group") useApp.getState().activateGroup(item.group.id);
    else void locateRepo(t, item.path);
  };

  /** Suppr : retire le dépôt de la liste (ou le dépôt introuvable de son groupe). */
  const remove = (item: Item | undefined) => {
    if (!item) return;
    if (item.kind === "repo") forgetUndoable(t, item.repo.path);
    else if (item.kind === "missing") removeFromGroupUndoable(t, item.path);
  };

  /** Clic droit sur un dépôt récent : l'ajouter à un groupe (ou l'en retirer), le retirer. */
  const repoMenu = (r: RepoEntry): MenuItem[] => {
    const app = useApp.getState();
    const own = groupOf(app.groups, r.path);
    return [
      { header: repoName(r), plain: true },
      addToGroupSub(t, r.path),
      ...(own ? [{ label: t("groups.removeRepo", { group: own.name }), onClick: () => removeFromGroupUndoable(t, r.path) }] : []),
      "sep",
      { label: t("welcome.forgetShort"), keys: { label: t("shortcuts.keyNames.Delete"), aria: "Delete" }, onClick: () => forgetUndoable(t, r.path) },
    ];
  };

  const menuOf = (item: Item): MenuItem[] | null => {
    if (item.kind === "repo") return repoMenu(item.repo);
    if (item.kind === "group") return groupActions(t, item.group, { rename: () => void renameGroupDialog(t, item.group) });
    return [
      { header: nameOf(item.path), plain: true },
      { label: t("groups.locate"), onClick: () => void locateRepo(t, item.path) },
      { label: t("groups.removeShort"), onClick: () => removeFromGroupUndoable(t, item.path) },
    ];
  };

  const focusRow = (i: number) => {
    const item = items[Math.max(0, Math.min(items.length - 1, i))];
    if (item) setActiveKey(item.key);
  };

  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!active) return;
    const parentIndex = active.kind !== "group" && active.parent ? items.findIndex((i) => i.key === active.parent) : -1;
    switch (e.key) {
      case "ArrowDown":
        focusRow(at + 1);
        break;
      case "ArrowUp":
        if (at === 0) searchRef.current?.focus();
        else focusRow(at - 1);
        break;
      case "Home":
        focusRow(0);
        break;
      case "End":
        focusRow(items.length - 1);
        break;
      case "Enter":
        activate(active);
        break;
      case "Delete":
        remove(active);
        break;
      case "ArrowRight":
        if (active.kind !== "group") return;
        if (!active.open) toggle(active.group.id);
        else focusRow(at + 1);
        break;
      case "ArrowLeft":
        if (active.kind === "group" && active.open && !needle) toggle(active.group.id);
        else if (parentIndex >= 0) focusRow(parentIndex);
        else return;
        break;
      case "Escape":
        if (!q) return;
        setQ("");
        searchRef.current?.focus();
        break;
      default: {
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          const row = document.getElementById(rowId(active.key));
          const menu = menuOf(active);
          if (row && menu) {
            const box = row.getBoundingClientRect();
            useContextMenu.getState().open(box.left + 24, box.bottom, menu);
          }
          break;
        }
        if (typed(e)) {
          // La lettre part dans la recherche (son `onChange` la reçoit avec le focus).
          searchRef.current?.focus();
          return;
        }
        return;
      }
    }
    e.preventDefault();
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && items.length) {
      e.preventDefault();
      focusRow(0);
      treeRef.current?.focus();
    } else if (e.key === "Enter" && items.length) {
      e.preventDefault();
      activate(items[0]);
    } else if (e.key === "Escape" && q) {
      e.preventDefault();
      e.stopPropagation();
      setQ("");
    }
  };

  /** Colonnes d'état d'un dépôt : branche, ↑↓, fichiers en attente. Vides tant que l'état
   *  n'est pas lu (pas de saut de mise en page). */
  const stateCells = (path: string) => {
    const st = states[path];
    if (st === "error")
      return (
        <>
          <span className="wl-branch wl-unreadable" title={t("welcome.unreadable")}>
            {t("welcome.unreadableShort")}
          </span>
          <span />
          <span />
        </>
      );
    if (!st)
      return (
        <>
          <span />
          <span />
          <span />
        </>
      );
    return (
      <>
        <span className="wl-branch mono" title={st.upstream ? t("welcome.tracking", { upstream: st.upstream }) : undefined}>
          <Icon name={st.branch ? "branch" : "commit"} size={12} />
          <span className="wl-ellipsis">{st.branch ?? t("repo.detached")}</span>
        </span>
        <span className="wl-sync mono" title={st.ahead || st.behind ? t("welcome.syncHint") : undefined}>
          {st.ahead > 0 && <span>↑{st.ahead}</span>}
          {st.behind > 0 && <span>↓{st.behind}</span>}
        </span>
        <span className="wl-pending" title={st.changes ? t("welcome.pending", { count: st.changes }) : undefined}>
          {st.changes > 0 && t("welcome.pendingShort", { count: st.changes })}
        </span>
      </>
    );
  };

  const groupSummary = (group: RepoGroup) => {
    // Un dépôt masqué (retrait en attente d'« Annuler ») ne compte plus.
    const g = hidden.length ? { ...group, repos: group.repos.filter((p) => !hidden.includes(p)) } : group;
    const st = (p: string) => states[p];
    const behind = g.repos.filter((p) => {
      const x = st(p);
      return x && x !== "error" && x.behind > 0;
    });
    const pending = g.repos.filter((p) => {
      const x = st(p);
      return x && x !== "error" && x.changes > 0;
    });
    const lost = g.repos.filter((p) => !allRepos.some((r) => r.path === p) || st(p) === "error");
    const text = [
      t("groups.count", { count: g.repos.length }),
      behind.length ? t("groups.behind", { count: behind.length }) : null,
      pending.length ? t("groups.pending", { count: pending.length }) : null,
      lost.length ? t("groups.missingCount", { count: lost.length }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    // Le résumé compte ; son infobulle nomme les dépôts.
    const detail = [
      behind.length ? t("groups.behindIn", { list: behind.map(nameOf).join(", ") }) : null,
      pending.length ? t("groups.pendingIn", { list: pending.map(nameOf).join(", ") }) : null,
      lost.length ? t("groups.missingIn", { list: lost.map(nameOf).join(", ") }) : null,
    ]
      .filter(Boolean)
      .join("\n");
    return { text, detail };
  };

  const row = (item: Item, i: number) => {
    const on = i === at;
    const common = {
      id: rowId(item.key),
      role: "treeitem",
      "aria-selected": on,
      onMouseDown: (e: React.MouseEvent) => {
        // Le clic garde le focus dans la liste (pas sur un bouton de la ligne).
        if (!(e.target as HTMLElement).closest("button")) e.preventDefault();
        setActiveKey(item.key);
        treeRef.current?.focus();
      },
      onContextMenu: (e: React.MouseEvent) => {
        setActiveKey(item.key);
        const menu = menuOf(item);
        if (menu) openContextMenu(e, menu);
      },
    } as const;

    if (item.kind === "group") {
      const g = item.group;
      const last = Math.max(0, ...g.repos.map((p) => allRepos.find((r) => r.path === p)?.lastOpened ?? 0));
      const sum = groupSummary(g);
      return (
        <div
          key={item.key}
          {...common}
          aria-level={1}
          aria-expanded={item.open}
          aria-label={`${g.name}, ${sum.text}`}
          className={on ? "wl-row wl-group active" : "wl-row wl-group"}
          title={t("groups.openGroup", { name: g.name })}
          onClick={() => activate(item)}
        >
          <button
            type="button"
            tabIndex={-1}
            className="wl-fold"
            aria-label={t(item.open ? "groups.fold" : "groups.unfold", { name: g.name })}
            title={needle ? t("groups.foldSearch") : t(item.open ? "groups.fold" : "groups.unfold", { name: g.name })}
            disabled={!!needle}
            onClick={(e) => {
              e.stopPropagation();
              toggle(g.id);
            }}
          >
            <Icon name="chevron" size={13} className={item.open ? "chev" : "chev closed"} />
          </button>
          <span className="wl-name">
            <TabMark className="lg" color={groupColor(g)} icon={g.icon} />
            <span className="wl-ellipsis">{g.name}</span>
          </span>
          <span className="wl-summary" title={sum.detail || undefined}>
            {sum.text}
          </span>
          <span className="wl-when">{last > 0 ? ago(last) : ""}</span>
          <span />
        </div>
      );
    }

    if (item.kind === "missing") {
      return (
        <div
          key={item.key}
          {...common}
          aria-level={2}
          aria-label={`${nameOf(item.path)}, ${t("groups.missing")}`}
          className={on ? "wl-row wl-missing nested active" : "wl-row wl-missing nested"}
          title={item.path}
        >
          <span />
          <span className="wl-name">
            <Icon name="alert" size={13} className="wl-alert" />
            <span className="wl-ellipsis">{nameOf(item.path)}</span>
          </span>
          <span className="wl-path wl-missing-path">
            <span className="mono wl-ellipsis">{item.path}</span>
            <span className="wl-missing-label" title={t("groups.missing")}>
              {t("welcome.missingShort")}
            </span>
            <button type="button" tabIndex={-1} className="btn sm" onClick={() => void locateRepo(t, item.path)}>
              {t("groups.locate")}
            </button>
            <button type="button" tabIndex={-1} className="btn sm" onClick={() => removeFromGroupUndoable(t, item.path)}>
              {t("groups.removeShort")}
            </button>
          </span>
          <span />
        </div>
      );
    }

    const r = item.repo;
    return (
      <div
        key={item.key}
        {...common}
        aria-level={item.parent ? 2 : 1}
        aria-label={repoName(r)}
        className={["wl-row", item.parent && "nested", on && "active"].filter(Boolean).join(" ")}
        title={r.path}
        onClick={() => activate(item)}
      >
        <span />
        <span className="wl-name">
          <TabMark className="lg" color={repoColor(r.path, r.color)} icon={r.icon} />
          <span className="wl-ellipsis">{repoName(r)}</span>
        </span>
        <span className="wl-path mono wl-ellipsis">{r.path}</span>
        {stateCells(r.path)}
        <span />
        <span className="wl-when">{ago(r.lastOpened)}</span>
        <button
          type="button"
          tabIndex={-1}
          className="icon-btn wl-forget"
          aria-label={t("welcome.forget", { name: repoName(r) })}
          title={t("welcome.forget", { name: repoName(r) })}
          onClick={(e) => {
            e.stopPropagation();
            forgetUndoable(t, r.path);
          }}
        >
          <Icon name="close" size={13} />
        </button>
      </div>
    );
  };

  /** Ouvrir, Cloner, Initialiser : dans la barre, ou au centre (plus grands, Ouvrir en
   *  principal) quand la liste est vide. */
  const actions = (empty: boolean) => {
    const cls = empty ? "btn" : "btn sm";
    const size = empty ? 15 : 14;
    return (
      <>
        <button
          type="button"
          className={empty ? "btn primary" : cls}
          autoFocus={empty}
          onClick={() => pickAndOpen(t("welcome.pickTitle"))}
          title={t("welcome.openHint", { keys: shortcut.label("openRepo") })}
          aria-keyshortcuts={shortcut.aria("openRepo") || undefined}
        >
          <Icon name="folder" size={size} />
          {t("welcome.open")}
        </button>
        <button type="button" className={cls} onClick={() => setDialog("clone")} title={t("welcome.cloneHint")}>
          <Icon name="pull" size={size} />
          {t("welcome.clone")}
        </button>
        <button type="button" className={cls} onClick={() => setDialog("init")} title={t("welcome.initHint")}>
          <Icon name="plus" size={size} />
          {t("welcome.init")}
        </button>
      </>
    );
  };

  return (
    <div className="welcome">
      <h1 className="visually-hidden">{t("welcome.title")}</h1>
      {repos.length > 0 && (
        <div className="welcome-bar">
          <label className="search welcome-search">
            <Icon name="search" size={14} />
            <input
              ref={searchRef}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setActiveKey(null);
              }}
              onKeyDown={onSearchKey}
              placeholder={t("welcome.search")}
              aria-label={t("welcome.search")}
              aria-controls="welcome-tree"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <div className="welcome-actions">{actions(false)}</div>
        </div>
      )}

      <div className="welcome-body">
        {repos.length === 0 ? (
          <div className="welcome-empty">
            <p className="welcome-empty-title">{t("welcome.empty")}</p>
            <p className="muted">{t("welcome.emptyHint")}</p>
            <div className="welcome-empty-actions">{actions(true)}</div>
          </div>
        ) : items.length === 0 ? (
          <p className="welcome-nomatch" role="status">
            {t("welcome.noMatch", { q })}
          </p>
        ) : (
          <div
            ref={treeRef}
            id="welcome-tree"
            className="welcome-tree"
            role="tree"
            tabIndex={0}
            aria-label={t("welcome.recent")}
            aria-description={t("welcome.treeKeys")}
            aria-activedescendant={active ? rowId(active.key) : undefined}
            onKeyDown={onTreeKey}
          >
            {items.map(row)}
          </div>
        )}
      </div>

      {/* Pied : Git détecté à gauche, version de GitGR à droite (ouvre « À propos »). */}
      <div className="statusbar welcome-foot">
        {git?.found && (
          <span className="status-item git-ok">
            <Icon name="check" size={13} />
            {t("welcome.gitDetected", { version: git.version })}
          </span>
        )}
        <button
          type="button"
          className="welcome-version"
          title={t("welcome.aboutHint")}
          onClick={() => {
            useApp.setState({ settingsSection: "about" });
            useApp.getState().openSettings();
          }}
        >
          {t("welcome.version", { version: __APP_VERSION__ })}
        </button>
      </div>
      {dialog === "clone" && <CloneDialog onClose={() => setDialog(null)} />}
      {dialog === "init" && <InitDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Identifiant DOM d'une ligne (clé : chemin ou `group:…`, rendue sûre pour un id). */
function rowId(key: string): string {
  // `_` est échappé lui aussi : deux clés différentes ne donnent jamais le même id.
  return "wl-" + key.replace(/[^A-Za-z0-9-]/g, (c) => "_" + c.charCodeAt(0).toString(36) + "_");
}
