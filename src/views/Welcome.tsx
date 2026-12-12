import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CloneDialog } from "../components/CloneDialog";
import { Icon, type IconName } from "../components/Icon";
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

function useRelativeTime() {
  const { t } = useTranslation();
  return (ms: number) => {
    const r = relativeTime(ms);
    return t(`time.${r.key}`, { count: r.count });
  };
}

function Action({
  icon,
  title,
  hint,
  onClick,
  soon,
}: {
  icon: IconName;
  title: string;
  hint: string;
  onClick?: () => void;
  soon?: string;
}) {
  return (
    <button className="action" onClick={onClick} disabled={!onClick}>
      <span className="action-icon">
        <Icon name={icon} size={20} />
      </span>
      <span>
        <span className="action-title">
          {title}
          {soon && <span className="soon">{soon}</span>}
        </span>
        <span className="action-hint">{hint}</span>
      </span>
    </button>
  );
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

/** Branche, avance / retard et travail en attente d'un dépôt récent. */
function RepoState({ state }: { state: RepoSummary | "error" | undefined }) {
  const { t } = useTranslation();
  if (!state) return null;
  if (state === "error") return <span className="repo-state muted">{t("welcome.unreadable")}</span>;
  const sync = [state.ahead ? `↑${state.ahead}` : "", state.behind ? `↓${state.behind}` : ""].filter(Boolean).join(" ");
  return (
    <span className="repo-state">
      <span className="repo-branch" title={state.upstream ? t("welcome.tracking", { upstream: state.upstream }) : undefined}>
        <Icon name={state.branch ? "branch" : "commit"} size={12} />
        {state.branch ?? t("repo.detached")}
      </span>
      {sync && (
        <span className="mono repo-sync" title={t("welcome.syncHint")}>
          {sync}
        </span>
      )}
      {state.changes > 0 && <span className="repo-pending">{t("welcome.pending", { count: state.changes })}</span>}
    </span>
  );
}

/** Groupes dépliés à l'accueil, gardés le temps de la session (retour à l'accueil). */
const unfoldedGroups = new Set<string>();

/** Écran d'accueil : actions d'ouverture et dépôts récents. */
export function Welcome() {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const repos = useApp((s) => s.repos);
  const git = useApp((s) => s.git);
  const openPath = useApp((s) => s.openPath);
  const pickAndOpen = useApp((s) => s.pickAndOpen);
  const forget = useApp((s) => s.forget);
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
  const [cloning, setCloning] = useState(false);
  const ago = useRelativeTime();
  const states = useRepoStates(repos);

  const needle = q.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!needle) return repos;
    return repos.filter((r) => repoName(r).toLowerCase().includes(needle) || r.path.toLowerCase().includes(needle) || !!groupOf(groups, r.path)?.name.toLowerCase().includes(needle));
  }, [repos, needle, groups]);
  /** Liste mêlée par date : un groupe prend la place de son dépôt le plus récemment ouvert. */
  const entries = useMemo(() => {
    const out: ({ kind: "repo"; repo: RepoEntry } | { kind: "group"; group: RepoGroup; members: RepoEntry[] })[] = [];
    const seen = new Set<string>();
    for (const r of filtered) {
      const g = groupOf(groups, r.path);
      if (!g) out.push({ kind: "repo", repo: r });
      else if (!seen.has(g.id)) {
        seen.add(g.id);
        const members = g.repos.map((p) => repos.find((x) => x.path === p)).filter((x): x is RepoEntry => !!x && filtered.includes(x));
        out.push({ kind: "group", group: g, members });
      }
    }
    return out;
  }, [filtered, groups, repos]);

  /** Clic droit sur un dépôt récent : l'ajouter à un groupe (ou l'en retirer). */
  const repoMenu = (r: RepoEntry): MenuItem[] => {
    const app = useApp.getState();
    const own = groupOf(app.groups, r.path);
    return [
      { header: repoName(r), plain: true },
      addToGroupSub(t, r.path),
      ...(own ? [{ label: t("groups.removeRepo", { group: own.name }), onClick: () => removeFromGroupUndoable(t, r.path) }] : []),
    ];
  };

  const repoRow = (r: RepoEntry, inGroup = false) => (
    <div key={r.path} className={inGroup ? "repo-row in-group" : "repo-row"} onContextMenu={(e) => openContextMenu(e, repoMenu(r))}>
      <button className="repo-open" onClick={() => openPath(r.path)} title={r.path}>
        <TabMark className="lg" color={repoColor(r.path, r.color)} icon={r.icon} />
        <span className="repo-text">
          <span className="repo-name">{repoName(r)}</span>
          <span className="repo-path mono">{r.path}</span>
          <RepoState state={states[r.path]} />
        </span>
        <span className="repo-when">{t("welcome.openedAt", { when: ago(r.lastOpened) })}</span>
      </button>
      <button className="icon-btn" aria-label={t("welcome.forget", { name: repoName(r) })} title={t("welcome.forget", { name: repoName(r) })} onClick={() => forget(r.path)}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );

  /** Ligne d'un groupe : son nom, un résumé de l'état de ses dépôts ; dépliée, ses dépôts dessous. */
  const groupRow = (g: RepoGroup, members: RepoEntry[]) => {
    const open = !!needle || unfolded.has(g.id);
    const st = (p: string) => states[p];
    const nameOf = (p: string) => {
      const r = repos.find((x) => x.path === p);
      return r ? repoName(r) : (p.split(/[\\/]/).pop() ?? p);
    };
    const behind = g.repos.filter((p) => { const x = st(p); return x && x !== "error" && x.behind > 0; });
    const pending = g.repos.filter((p) => { const x = st(p); return x && x !== "error" && x.changes > 0; });
    const lost = g.repos.filter((p) => !repos.some((r) => r.path === p) || st(p) === "error");
    const summary = [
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
    const last = Math.max(0, ...g.repos.map((p) => repos.find((r) => r.path === p)?.lastOpened ?? 0));
    const toggle = () =>
      setUnfolded((u) => {
        const n = new Set(u);
        if (n.has(g.id)) n.delete(g.id);
        else n.add(g.id);
        return n;
      });
    const menu = () => groupActions(t, g, { rename: () => void renameGroupDialog(t, g) });
    return (
      <div key={groupKey(g.id)} className="repo-group">
        <div className="repo-row group-row" onContextMenu={(e) => openContextMenu(e, menu())}>
          {/* Chevron à gauche, comme les arbres de la barre latérale (la colonne de droite est
              celle du « Retirer de la liste » des dépôts). */}
          <button className="icon-btn group-fold" aria-expanded={open} aria-label={t(open ? "groups.fold" : "groups.unfold", { name: g.name })} title={needle ? t("groups.foldSearch") : t(open ? "groups.fold" : "groups.unfold", { name: g.name })} onClick={toggle} disabled={!!needle}>
            <Icon name="chevron" size={14} className={open ? "chev" : "chev closed"} />
          </button>
          <button
            className="repo-open"
            onClick={() => useApp.getState().activateGroup(g.id)}
            title={t("groups.openGroup", { name: g.name })}
            onKeyDown={(e) => {
              // → / ← : déplier / replier ; Maj+F10 : le menu du groupe.
              if (e.key === "ArrowRight" && !open) {
                e.preventDefault();
                toggle();
              } else if (e.key === "ArrowLeft" && open && !needle) {
                e.preventDefault();
                toggle();
              } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                useContextMenu.getState().open(box.left, box.bottom, menu());
              }
            }}
          >
            <TabMark className="lg" color={groupColor(g)} icon={g.icon} />
            <span className="repo-text">
              <span className="repo-name">
                <Icon name="folder" size={14} className="group-icon" />
                {g.name}
              </span>
              <span className="repo-state" title={detail || undefined}>
                {summary}
              </span>
            </span>
            {last > 0 && <span className="repo-when">{t("welcome.openedAt", { when: ago(last) })}</span>}
          </button>
        </div>
        {open && members.map((r) => repoRow(r, true))}
        {/* Dépôts introuvables du groupe : signalés, à retirer ou localiser. */}
        {open &&
          lost
            .filter((p) => !repos.some((r) => r.path === p))
            .map((p) => (
              <div key={p} className="repo-row in-group missing">
                <span className="repo-open repo-missing">
                  <Icon name="alert" size={14} />
                  <span className="repo-text">
                    <span className="repo-name">{nameOf(p)}</span>
                    <span className="repo-path mono">{p}</span>
                    <span className="repo-state">{t("groups.missing")}</span>
                  </span>
                </span>
                <button className="btn sm" onClick={() => void locateRepo(t, p)}>
                  {t("groups.locate")}
                </button>
                <button className="btn sm" onClick={() => removeFromGroupUndoable(t, p)}>
                  {t("groups.removeShort")}
                </button>
              </div>
            ))}
      </div>
    );
  };

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div>
          <h1>{t("welcome.title")}</h1>
          <p className="muted">{t("welcome.subtitle")}</p>
        </div>

        <div className="actions">
          <Action
            icon="folder"
            title={t("welcome.open")}
            hint={t("welcome.openHint", { keys: shortcut.label("openRepo") })}
            onClick={() => pickAndOpen(t("welcome.pickTitle"))}
          />
          <Action icon="pull" title={t("welcome.clone")} hint={t("welcome.cloneHint")} onClick={() => setCloning(true)} />
          <Action icon="plus" title={t("welcome.init")} hint={t("welcome.initHint")} soon={t("welcome.soon")} />
        </div>

        <section>
          <div className="section-head">
            <h2 className="eyebrow">{t("welcome.recent")}</h2>
            {repos.length > 0 && (
              <label className="search">
                <Icon name="search" size={15} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={t("welcome.search")}
                  aria-label={t("welcome.search")}
                />
              </label>
            )}
          </div>

          <div className="card repo-list">
            {repos.length === 0 && <p className="empty">{t("welcome.empty")}</p>}
            {repos.length > 0 && filtered.length === 0 && <p className="empty">{t("welcome.noMatch", { q })}</p>}
            {entries.map((e) => (e.kind === "repo" ? repoRow(e.repo) : groupRow(e.group, e.members)))}
          </div>
        </section>

        {/* Pied : Git détecté à gauche, version de GitGR à droite (ouvre « À propos »). */}
        <div className="welcome-foot">
          {git?.found && (
            <p className="git-ok">
              <Icon name="check" size={15} />
              {t("welcome.gitDetected", { version: git.version })}
            </p>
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
      </div>
      {cloning && <CloneDialog onClose={() => setCloning(false)} />}
    </div>
  );
}
