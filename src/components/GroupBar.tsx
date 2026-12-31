// Deuxième barre d'onglets : les dépôts du groupe de l'onglet actif, sous la barre de titre,
// visible seulement quand un dépôt d'un groupe est affiché. Tous les dépôts du groupe y sont
// (ouverts ou non : un clic ouvre celui qui ne l'est pas), avec leur pastille de couleur et
// leur état ; un dépôt introuvable est estompé. « + » : ajouter un dépôt récent, un dossier ou
// un clone au groupe. On les réordonne en les glissant, par Ctrl+Maj+Pg↑ / Pg↓ (focus dans la
// barre) ou par leur menu. Clavier : une tabulation, ← / → / Début / Fin, Maj+F10 pour le menu ;
// Alt+1…9 et Alt+Pg↑ / Pg↓ depuis tout le dépôt (App.tsx).

import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { groupOf } from "../lib/groups";
import { repoColor, repoName, useApp } from "../store/app";
import { groupKey } from "../lib/groups";
import { useProfiles } from "../store/profiles";
import { CloneDialog } from "./CloneDialog";
import { applyToGroupItem } from "./graph/sidebarMenu";
import { agentsSub, autoStashSub, locateRepo, patchItem, removeFromGroupUndoable, renameRepoDialog, rerereSub } from "./groupMenus";
import { TabColorPopover } from "./TabColorPopover";
import { TabIconPopover } from "./TabIconPopover";
import { TabMark } from "./TabMark";
import { type MenuItem, openContextMenu, openMenuBelow, useContextMenu } from "./ContextMenu";
import { Icon } from "./Icon";

/** Au plus, dépôts récents proposés par « + ». */
const RECENT_MAX = 12;
/** Distance (px) à parcourir avant qu'un appui devienne un glisser. */
const DRAG_THRESHOLD = 5;

/** Ouvre (ou montre) un dépôt du groupe. */
export function showGroupRepo(path: string) {
  const app = useApp.getState();
  if (app.tabs.includes(path)) app.activate(path);
  else void app.openPath(path);
}

export function GroupBar() {
  const { t } = useTranslation();
  const active = useApp((s) => s.active);
  const groups = useApp((s) => s.groups);
  const repos = useApp((s) => s.repos);
  const summaries = useApp((s) => s.summaries);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const profilesOpen = useProfiles((s) => s.pageOpen);
  const barRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLButtonElement>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [cloning, setCloning] = useState<string | null>(null);
  /** Dépôt dont on choisit la couleur (fenêtre sous lui). */
  const [coloring, setColoring] = useState<string | null>(null);
  /** Dépôt dont on choisit l'icône (fenêtre sous lui). */
  const [iconing, setIconing] = useState<string | null>(null);
  /** Dépôt en cours de glisser (réordonnancement en direct). */
  const [dragging, setDragging] = useState<string | null>(null);
  /** Le dernier appui était un glisser : le clic qui suit n'ouvre rien. */
  const dragged = useRef(false);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const g = groupOf(groups, active);
  const edges = useBarOverflow(barRef, active, g?.repos.length ?? 0);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || !active || !bar.contains(document.activeElement) || (document.activeElement as HTMLElement | null)?.dataset.groupRepo === active) return;
    setFocused(active);
    bar.querySelector<HTMLElement>(`[data-group-repo="${CSS.escape(active)}"]`)?.focus();
  }, [active]);
  if (!g || settingsOpen || profilesOpen) return cloning ? <CloneHost id={cloning} onClose={() => setCloning(null)} /> : null;

  const repoOf = (p: string) => repos.find((r) => r.path === p);
  /** Plus dans les récents, ou illisible (dossier déplacé, supprimé). */
  const isMissing = (p: string) => !repoOf(p) || !!summaries[p]?.error;
  const nameOf = (p: string) => {
    const r = repoOf(p);
    return r ? repoName(r) : (p.split(/[\\/]/).pop() ?? p);
  };
  const stop = focused && g.repos.includes(focused) ? focused : active && g.repos.includes(active) ? active : g.repos[0];
  const focusRepo = (p: string) => {
    setFocused(p);
    barRef.current?.querySelector<HTMLElement>(`[data-group-repo="${CSS.escape(p)}"]`)?.focus();
  };

  /** Déplace `p` d'un cran ; le focus le suit. */
  const shift = (p: string, delta: number) => {
    const to = g.repos.indexOf(p) + delta;
    if (to < 0 || to >= g.repos.length) return;
    useApp.getState().moveInGroup(p, to);
    requestAnimationFrame(() => focusRepo(p));
  };

  /** Menu d'un dépôt du groupe : les mêmes actions qu'un onglet de dépôt seul, plus sa place
   *  dans le groupe ; un dépôt introuvable : le localiser ou le retirer. */
  const repoMenu = (p: string): MenuItem[] => {
    const app = useApp.getState();
    const i = g.repos.indexOf(p);
    const r = repoOf(p);
    const open = app.tabs.includes(p);
    const move: MenuItem[] = [
      { label: t("groups.moveLeft"), keys: { label: t("groups.moveLeftKeys"), aria: "Control+Shift+PageUp" }, disabled: i <= 0, onClick: () => shift(p, -1) },
      { label: t("groups.moveRight"), keys: { label: t("groups.moveRightKeys"), aria: "Control+Shift+PageDown" }, disabled: i >= g.repos.length - 1, onClick: () => shift(p, 1) },
    ];
    const remove: MenuItem = { label: t("groups.removeRepo", { group: g.name }), onClick: () => removeFromGroupUndoable(t, p) };
    const sections = applyToGroupItem(t, p);
    if (isMissing(p)) return [{ header: nameOf(p), plain: true }, { label: t("groups.locate"), title: t("groups.locateHint"), onClick: () => void locateRepo(t, p) }, remove, "sep", ...move];
    return [
      { header: nameOf(p), plain: true },
      { label: t("tabs.rename"), onClick: () => void renameRepoDialog(t, p) },
      { label: t("tabs.originalName"), disabled: !r?.alias, title: r?.alias ? undefined : t("tabs.originalNameNone"), onClick: () => app.rename(p, null) },
      { label: t("tabs.color"), onClick: () => setColoring(p) },
      { label: t("tabIcon.menu"), onClick: () => setIconing(p) },
      patchItem(t, p),
      autoStashSub(t, p),
      rerereSub(t, p),
      ...(sections ? [{ ...sections, label: t("sidebar.applyToGroupFrom") }] : []),
      ...[agentsSub(t, p)].filter((x): x is MenuItem => !!x),
      "sep",
      ...move,
      remove,
      "sep",
      { label: t("groups.closeRepo"), title: t("groups.closeRepoHint"), disabled: !open, onClick: () => app.closeTab(p) },
    ];
  };

  /** Glisser un dépôt dans la barre : réordonné en direct (événements pointer, comme les
   *  onglets : le glisser-déposer HTML5 est pris par Tauri sous Windows). */
  const onPointerDown = (e: ReactPointerEvent, p: string) => {
    if (e.button !== 0) return;
    stopDrag.current?.();
    const startX = e.clientX;
    let moved = false;
    dragged.current = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved) {
        if (Math.abs(ev.clientX - startX) < DRAG_THRESHOLD) return;
        moved = true;
        dragged.current = true;
        setDragging(p);
      }
      const others = Array.from(barRef.current?.querySelectorAll<HTMLElement>("[data-group-repo]") ?? []).filter((el) => el.dataset.groupRepo !== p);
      const index = others.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.left + r.width / 2 < ev.clientX;
      }).length;
      useApp.getState().moveInGroup(p, index);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      stopDrag.current = null;
      setDragging(null);
    };
    stopDrag.current = onUp;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const addMenu = () => {
    const app = useApp.getState();
    // Récents pas déjà dans ce groupe ; ceux d'un autre groupe grisés (un dépôt n'est que dans
    // un groupe : on l'en retire d'abord).
    const recent = app.repos.filter((r) => !g.repos.includes(r.path)).slice(0, RECENT_MAX);
    const items: MenuItem[] = [{ header: t("groups.addHeader", { group: g.name }), plain: true }];
    for (const r of recent) {
      const other = groupOf(app.groups, r.path);
      items.push({
        label: repoName(r),
        title: other ? t("groups.inOther", { group: other.name }) : r.path,
        disabled: !!other,
        swatch: repoColor(r.path, r.color),
        onClick: () => app.addToGroup(g.id, r.path),
      });
    }
    if (!recent.length) items.push({ label: t("groups.noRecent"), disabled: true, onClick: () => {} });
    items.push(
      "sep",
      {
        label: t("groups.addFolder"),
        onClick: async () => {
          useApp.setState({ joinGroup: g.id });
          await app.pickAndOpen(t("welcome.pickTitle"));
          // Fenêtre annulée : le prochain dépôt ouvert n'entre pas dans le groupe.
          useApp.setState({ joinGroup: null });
        },
      },
      { label: t("groups.addClone"), onClick: () => setCloning(g.id) },
    );
    if (plusRef.current) openMenuBelow(plusRef.current, items);
  };

  const onKey = (e: ReactKeyboardEvent, p: string) => {
    const i = g.repos.indexOf(p);
    const n = g.repos.length;
    // Ctrl+Maj+Pg↑ / Pg↓ : le dépôt qui a le focus change de place (pas le groupe dans la barre
    // principale : l'événement s'arrête ici).
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "PageUp" || e.key === "PageDown")) {
      e.preventDefault();
      e.stopPropagation();
      shift(p, e.key === "PageUp" ? -1 : 1);
      return;
    }
    const to = e.key === "ArrowRight" ? g.repos[(i + 1) % n] : e.key === "ArrowLeft" ? g.repos[(i - 1 + n) % n] : e.key === "Home" ? g.repos[0] : e.key === "End" ? g.repos[n - 1] : null;
    if (to) {
      e.preventDefault();
      focusRepo(to);
    } else if (e.key === "ArrowUp") {
      // ↑ : l'onglet du groupe, dans la barre principale.
      e.preventDefault();
      document.querySelector<HTMLElement>(`.titlebar [data-tab-path="${CSS.escape(groupKey(g.id))}"] .tab-main`)?.focus();
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      useContextMenu.getState().open(box.left, box.bottom, repoMenu(p));
    }
  };

  return (
    <div className="group-bar">
      <span className="group-bar-name" aria-hidden="true" title={g.name}>
        <Icon name="folder" size={13} />
        <span>{g.name}</span>
      </span>
      <div
        className={["group-bar-repos", dragging && "dragging", edges.start && "cut-start", edges.end && "cut-end"].filter(Boolean).join(" ")}
        role="tablist"
        aria-label={t("groups.barLabel", { name: g.name })}
        ref={barRef}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null);
        }}
      >
        {g.repos.map((p, i) => {
          const r = repoOf(p);
          const sum = summaries[p];
          const missing = isMissing(p);
          const data = missing ? undefined : sum?.data;
          const pending = !!data && data.changes > 0;
          const sync = !!data && (data.ahead > 0 || data.behind > 0);
          const on = p === active;
          const state = [
            missing ? t("groups.missing") : null,
            pending ? t("tabs.pending", { count: data!.changes }) : null,
            sync ? [data!.ahead ? `↑${data!.ahead}` : "", data!.behind ? `↓${data!.behind}` : ""].filter(Boolean).join(" ") : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <button
              key={p}
              role="tab"
              aria-selected={on}
              aria-description={state || undefined}
              aria-keyshortcuts={i < 9 ? `Alt+${i + 1}` : undefined}
              tabIndex={p === stop ? 0 : -1}
              data-group-repo={p}
              className={["group-repo", on && "on", missing && "missing", dragging === p && "dragged"].filter(Boolean).join(" ")}
              title={[p, state, i < 9 ? `Alt+${i + 1}` : null, t("groups.dragHint")].filter(Boolean).join("\n")}
              onPointerDown={(e) => onPointerDown(e, p)}
              onClick={() => {
                if (dragged.current) {
                  dragged.current = false;
                  return;
                }
                showGroupRepo(p);
              }}
              onFocus={() => setFocused(p)}
              onKeyDown={(e) => onKey(e, p)}
              onContextMenu={(e) => openContextMenu(e, repoMenu(p))}
            >
              <TabMark className={["tab-dot", pending && "pending", sync && "sync"].filter(Boolean).join(" ")} color={repoColor(p, r?.color)} icon={r?.icon} />
              <span className="group-repo-name">{nameOf(p)}</span>
              {missing && (
                <span className="group-repo-missing">
                  <Icon name="alert" size={12} />
                  {t("groups.missingShort")}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <button ref={plusRef} className="group-bar-add" aria-label={t("groups.add", { group: g.name })} title={t("groups.add", { group: g.name })} aria-haspopup="menu" onClick={addMenu}>
        <Icon name="plus" size={14} />
      </button>
      {cloning && <CloneHost id={cloning} onClose={() => setCloning(null)} />}
      {coloring && repoOf(coloring) && (
        <TabColorPopover
          anchor={barRef.current?.querySelector<HTMLElement>(`[data-group-repo="${CSS.escape(coloring)}"]`) ?? null}
          value={repoOf(coloring)?.color}
          onChange={(c) => useApp.getState().setRepoColor(coloring, c)}
          name={nameOf(coloring)}
          onClose={() => {
            const p = coloring;
            setColoring(null);
            requestAnimationFrame(() => focusRepo(p));
          }}
        />
      )}
      {iconing && repoOf(iconing) && (
        <TabIconPopover
          anchor={barRef.current?.querySelector<HTMLElement>(`[data-group-repo="${CSS.escape(iconing)}"]`) ?? null}
          repo={iconing}
          name={nameOf(iconing)}
          color={repoColor(iconing, repoOf(iconing)?.color)}
          value={repoOf(iconing)?.icon}
          onChange={(icon) => useApp.getState().setRepoIcon(iconing, icon)}
          onClose={() => {
            const p = iconing;
            setIconing(null);
            requestAnimationFrame(() => focusRepo(p));
          }}
        />
      )}
    </div>
  );
}

/** Dépôts plus larges que la barre : molette verticale = défilement horizontal, dépôt affiché
 *  ramené dans le champ, bords coupés en fondu (`cut-start` / `cut-end`). */
function useBarOverflow(bar: React.RefObject<HTMLDivElement | null>, active: string | null, count: number) {
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const measure = () => {
      const over = el.scrollWidth > el.clientWidth + 1;
      const start = over && el.scrollLeft > 1;
      const end = over && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((p) => (p.start === start && p.end === end ? p : { start, end }));
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.deltaY || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    measure();
    el.querySelector<HTMLElement>(".group-repo.on")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", onWheel);
    };
  }, [bar, active, count]);
  return edges;
}

/** Fenêtre « Cloner » dont le dépôt cloné entre dans le groupe `id`. */
function CloneHost({ id, onClose }: { id: string; onClose: () => void }) {
  useEffect(() => {
    useApp.setState({ joinGroup: id });
  }, [id]);
  return (
    <CloneDialog
      onClose={() => {
        useApp.setState({ joinGroup: null });
        onClose();
      }}
    />
  );
}
