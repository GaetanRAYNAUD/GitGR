import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, inTauri } from "../lib/api";
import { repoColor, repoName, useApp } from "../store/app";
import { groupKey, groupState, nextGroupName, tabUnits, type TabUnit, unitKeyOf } from "../lib/groups";
import { addToGroupSub, agentsSub, autoStashSub, groupActions, groupColor, patchItem, rerereSub } from "./groupMenus";
import { TabColorPopover } from "./TabColorPopover";
import { TabIconPopover } from "./TabIconPopover";
import { TabMark } from "./TabMark";
import { type MenuItem, openContextMenu, openMenuBelow, useContextMenu } from "./ContextMenu";
import { Icon } from "./Icon";
import { NotificationsBell } from "./NotificationsBell";
import { reportFeedback } from "../store/issues";
import { Logo } from "./Logo";
import { activeProfile, useProfiles } from "../store/profiles";
import { useShortcuts } from "../lib/useShortcut";

/** Distance (px) à parcourir avant qu'un appui devienne un glisser. */
const DRAG_THRESHOLD = 5;
/** Arrêt (ms) au-dessus du milieu d'un onglet avant que le lâcher y groupe l'onglet glissé. */
const JOIN_DELAY = 450;

/** Réordonnancement des onglets au glisser-déposer, à la souris.
 *  Événements pointer plutôt que le drag & drop HTML5 : ce dernier est intercepté
 *  par Tauri sous Windows (dépôt de fichiers), et ceci donne un réordonnancement en direct.
 *  Un onglet de dépôt lâché sur le milieu d'un autre onglet (`over`) les groupe : sur un dépôt,
 *  un nouveau groupe ; sur un groupe, il y entre. Les clés sont celles des unités
 *  (chemin d'un dépôt, `group:<id>`). */
function useTabDrag(container: React.RefObject<HTMLDivElement | null>, onJoin: (source: string, target: string) => void) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /** Onglet survolé en son milieu, pendant l'arrêt qui arme le groupement. */
  const [arming, setArming] = useState<string | null>(null);
  /** Retire les écouteurs du glisser en cours (aussi appelé au démontage). */
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = (e: ReactPointerEvent, path: string) => {
    if (e.button !== 0) return;
    stop.current?.();
    const startX = e.clientX;
    let moved = false;
    /** Onglet sur lequel le dépôt sera groupé au lâcher (armé après un arrêt). */
    let target: string | null = null;
    /** Onglet survolé en son milieu, en attente de l'arrêt qui arme le groupement. */
    let pending: string | null = null;
    let timer = 0;
    let lastX = startX;

    const others = () =>
      Array.from(container.current?.querySelectorAll<HTMLElement>("[data-tab-path]") ?? []).filter((el) => el.dataset.tabPath !== path);
    /** Nouvelle position = nombre d'autres onglets dont le milieu est à gauche du pointeur. */
    const reorder = (x: number) => {
      const index = others().filter((el) => {
        const r = el.getBoundingClientRect();
        return r.left + r.width / 2 < x;
      }).length;
      useApp.getState().moveUnit(path, index);
    };
    const disarm = () => {
      window.clearTimeout(timer);
      pending = null;
      setArming(null);
      if (target) {
        target = null;
        setOver(null);
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (!moved) {
        if (Math.abs(ev.clientX - startX) < DRAG_THRESHOLD) return;
        moved = true;
        setDragging(path);
      }
      lastX = ev.clientX;
      // Un dépôt arrêté au-dessus du milieu (la moitié centrale) d'un autre onglet : il y sera
      // groupé. Le temps de cet arrêt, l'ordre ne bouge pas ; un lâcher avant réordonne.
      const into = path.startsWith("group:")
        ? undefined
        : others().find((el) => {
            const r = el.getBoundingClientRect();
            return ev.clientX > r.left + r.width / 4 && ev.clientX < r.right - r.width / 4 && ev.clientY >= r.top && ev.clientY <= r.bottom + 8;
          });
      const key = into?.dataset.tabPath ?? null;
      if (!key) {
        disarm();
        reorder(ev.clientX);
        return;
      }
      if (key === pending || key === target) return;
      disarm();
      pending = key;
      setArming(key);
      timer = window.setTimeout(() => {
        target = pending;
        setArming(null);
        setOver(target);
      }, JOIN_DELAY);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.clearTimeout(timer);
      stop.current = null;
      setDragging(null);
      setOver(null);
      setArming(null);
      if (moved && target) onJoin(path, target);
      else if (moved && pending) reorder(lastX);
    };

    stop.current = onUp;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return { dragging, over, arming, onPointerDown };
}

/** macOS : le script de Tauri lance le déplacement natif dès l'appui sur la zone, et ce
 *  déplacement avale le relâchement : le double-clic n'arrive jamais (agrandir ne marche pas).
 *  Ici, les zones portent `data-mac-drag` à la place : le déplacement ne commence qu'une fois la
 *  souris bougée, et le double-clic agrandit / restaure la fenêtre comme une barre de titre macOS. */
const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
const dragRegion = isMac ? { "data-mac-drag": "" } : { "data-tauri-drag-region": "" };

function useMacDragRegion() {
  useEffect(() => {
    if (!inTauri || !isMac) return;
    let start: { x: number; y: number } | null = null;
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || !(e.target instanceof HTMLElement) || !e.target.hasAttribute("data-mac-drag")) return;
      e.preventDefault();
      if (e.detail === 2) {
        start = null;
        void api.window.toggleMaximize();
      } else start = { x: e.screenX, y: e.screenY };
    };
    const onMove = (e: MouseEvent) => {
      if (!start) return;
      if (!(e.buttons & 1)) start = null;
      else if (Math.hypot(e.screenX - start.x, e.screenY - start.y) >= DRAG_THRESHOLD) {
        start = null;
        void api.window.startDragging();
      }
    };
    const onUp = () => {
      start = null;
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);
}

/** Onglets plus larges que leur zone : défilement horizontal (la molette aussi), onglet actif
 *  ramené dans le champ, bords coupés en fondu et menu de tous les onglets. */
function useTabOverflow(container: React.RefObject<HTMLDivElement | null>, active: string | null, count: number) {
  const [edges, setEdges] = useState({ over: false, start: false, end: false });

  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => {
      const over = el.scrollWidth > el.clientWidth + 1;
      const start = over && el.scrollLeft > 1;
      const end = over && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((p) => (p.over === over && p.start === start && p.end === end ? p : { over, start, end }));
    };
    // Molette verticale = défilement horizontal (la barre n'a pas de défilement vertical).
    const onWheel = (e: WheelEvent) => {
      if (!e.deltaY || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    measure();
    // La rangée, et chaque onglet : un renommage change la largeur du contenu sans toucher à
    // celle de la rangée quand elle déborde déjà.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const tab of el.children) ro.observe(tab);
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", onWheel);
    };
  }, [container, count]);

  // Onglet actif (raccourci, sélecteur rapide, nouvel onglet) : toujours visible.
  useEffect(() => {
    if (!active) return;
    const tab = container.current?.querySelector<HTMLElement>(`[data-tab-path="${CSS.escape(active)}"]`);
    tab?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [container, active, count]);

  return edges;
}

/** macOS, plein écran : les boutons natifs sont cachés, leur place à gauche est rendue. */
function useMacFullscreen() {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!isMac) return;
    let off: (() => void) | undefined;
    let gone = false;
    void api.window.onFullscreenChange((f) => !gone && setFullscreen(f)).then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  return fullscreen;
}

/** Fenêtre agrandie : le bouton du milieu devient « Restaurer ». */
function useMaximized() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void api.window.onMaximizedChange((m) => !gone && setMaximized(m)).then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  return maximized;
}

/** Barre de titre personnalisée : logo, onglets de dépôts, réglages, contrôles de fenêtre.
 *  Les zones vides déplacent la fenêtre (double-clic = agrandir), cf. `dragRegion`. */
export function TitleBar() {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const tabs = useApp((s) => s.tabs);
  const groups = useApp((s) => s.groups);
  const active = useApp((s) => s.active);
  const summaries = useApp((s) => s.summaries);
  const repos = useApp((s) => s.repos);
  const activate = useApp((s) => s.activate);
  const closeTab = useApp((s) => s.closeTab);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const profilesOpen = useProfiles((s) => s.pageOpen);
  // Profil de chaque dépôt : dit sur l'onglet quand deux onglets portent le même nom (dépôts
  // homonymes de clients différents), toujours dans l'infobulle.
  const profileList = useProfiles((s) => s.profiles);
  const repoProfiles = useProfiles((s) => s.repoProfiles);
  const profileState = { profiles: profileList, repoProfiles };
  const tabsRef = useRef<HTMLDivElement>(null);
  /** Entrées de la barre : un dépôt seul, ou un groupe (un seul onglet pour ses dépôts). */
  const units = tabUnits(tabs, groups);
  const keys = units.map((u) => u.key);
  const activeKey = unitKeyOf(groups, active);
  /** Onglet lâché sur un autre : un groupe se forme, ou le dépôt rejoint le groupe. */
  const join = (source: string, target: string) => {
    const app = useApp.getState();
    if (target.startsWith("group:")) app.addToGroup(target.slice(6), source);
    else app.createGroup(nextGroupName(app.groups, t("groups.defaultName")), [target, source]);
  };
  const { dragging, over, arming, onPointerDown } = useTabDrag(tabsRef, join);
  const edges = useTabOverflow(tabsRef, activeKey, units.length);
  const maximized = useMaximized();
  const fullscreen = useMacFullscreen();
  useMacDragRegion();
  /** Onglet en cours de renommage (F2, double-clic). */
  const [editing, setEditing] = useState<string | null>(null);
  /** Onglet dont on choisit la couleur (fenêtre sous l'onglet). */
  const [coloring, setColoring] = useState<string | null>(null);
  /** Onglet dont on choisit l'icône (fenêtre sous l'onglet). */
  const [iconing, setIconing] = useState<string | null>(null);
  /** Onglet qui a le focus clavier (← / → le déplacent sans changer d'onglet actif) ; à défaut,
   *  l'arrêt de tabulation du groupe est l'onglet actif, ou le premier. */
  const [focused, setFocused] = useState<string | null>(null);
  /** Onglet à refocaliser une fois rendu (fin du renommage, fenêtre Couleur fermée, Suppr). */
  const refocus = useRef<string | null>(null);

  const stop = focused && keys.includes(focused) ? focused : activeKey && keys.includes(activeKey) ? activeKey : keys[0];

  const focusTab = (path: string) => {
    setFocused(path);
    tabsRef.current?.querySelector<HTMLElement>(`[data-tab-path="${CSS.escape(path)}"] .tab-main`)?.focus();
  };

  useEffect(() => {
    const path = refocus.current;
    if (path === null || editing || coloring || iconing) return;
    refocus.current = null;
    if (keys.includes(path)) focusTab(path);
    // Dernier onglet fermé au clavier : le focus passe à l'accueil plutôt qu'au vide.
    else if (path === "") document.querySelector<HTMLElement>(".titlebar .brand")?.focus();
  });

  const repoOf = (path: string) => repos.find((r) => r.path === path);
  const nameOf = (path: string) => {
    const r = repoOf(path);
    return r ? repoName(r) : path;
  };

  /** Ferme plusieurs onglets ; `keep` devient l'onglet actif si l'actif en fait partie. */
  const closeMany = (paths: string[], keep: string) => {
    if (paths.includes(useApp.getState().active ?? "")) activate(keep);
    for (const p of paths) closeTab(p);
  };

  const tabMenu = (path: string): MenuItem[] => {
    const r = repoOf(path);
    const { rename } = useApp.getState();
    const flat = (list: TabUnit[]) => list.flatMap((u) => (u.kind === "repo" ? [u.path] : u.open));
    const at = units.findIndex((u) => u.key === path);
    const others = flat(units.filter((u) => u.key !== path));
    const right = flat(units.slice(at + 1));
    const agent = agentsSub(t, path);
    return [
      { label: t("tabs.rename"), onClick: () => setEditing(path) },
      {
        label: t("tabs.originalName"),
        disabled: !r?.alias,
        title: r?.alias ? undefined : t("tabs.originalNameNone"),
        onClick: () => rename(path, null),
      },
      { label: t("tabs.color"), onClick: () => setColoring(path) },
      { label: t("tabIcon.menu"), onClick: () => setIconing(path) },
      patchItem(t, path),
      autoStashSub(t, path),
      rerereSub(t, path),
      ...(agent ? [agent] : []),
      addToGroupSub(t, path, (id) => setEditing(groupKey(id))),
      "sep",
      { label: t("tabs.closeTab"), onClick: () => closeTab(path) },
      { label: t("tabs.closeOthers"), disabled: others.length === 0, onClick: () => closeMany(others, path) },
      { label: t("tabs.closeRight"), disabled: right.length === 0, onClick: () => closeMany(right, path) },
    ];
  };

  /** Menu d'un onglet de groupe. */
  const groupMenu = (unit: TabUnit & { kind: "group" }): MenuItem[] =>
    groupActions(t, unit.group, { rename: () => setEditing(unit.key), color: () => setColoring(unit.key), icon: () => setIconing(unit.key) });

  /** Liste de tous les onglets (bouton au bout de la rangée quand elle déborde). */
  const allTabsMenu = (): MenuItem[] =>
    units.map((u) =>
      u.kind === "repo"
        ? { label: nameOf(u.path), checked: u.key === activeKey, swatch: repoColor(u.path, repoOf(u.path)?.color), onClick: () => activate(u.path) }
        : { label: u.group.name, checked: u.key === activeKey, swatch: groupColor(u.group), onClick: () => useApp.getState().activateGroup(u.group.id) },
    );

  /** Clavier dans la rangée d'onglets : ← / → / Début / Fin déplacent le focus, Entrée / Espace
   *  activent (bouton), Suppr ferme, F2 renomme, Maj+F10 / touche Menu ouvrent le menu. */
  const onTabKeyDown = (e: ReactKeyboardEvent, path: string) => {
    const i = keys.indexOf(path);
    const unit = units[i];
    let to: string | undefined;
    if (e.key === "ArrowRight") to = keys[(i + 1) % keys.length];
    else if (e.key === "ArrowLeft") to = keys[(i - 1 + keys.length) % keys.length];
    else if (e.key === "Home") to = keys[0];
    else if (e.key === "End") to = keys[keys.length - 1];
    else if (e.key === "ArrowDown" && unit?.kind === "group") {
      const bar = document.querySelector<HTMLElement>('.group-bar [role="tab"][tabindex="0"]');
      if (!bar) return;
      e.preventDefault();
      bar.focus();
      return;
    } else if (e.key === "Delete") {
      e.preventDefault();
      refocus.current = keys[i + 1] ?? keys[i - 1] ?? "";
      setFocused(null);
      if (unit?.kind === "group") useApp.getState().closeGroup(unit.group.id);
      else closeTab(path);
      return;
    } else if (e.key === "F2") {
      e.preventDefault();
      setEditing(path);
      return;
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      useContextMenu.getState().open(box.left, box.bottom, unit?.kind === "group" ? groupMenu(unit) : tabMenu(path));
      return;
    } else return;
    e.preventDefault();
    if (to) focusTab(to);
  };

  return (
    <header className={isMac ? (fullscreen ? "titlebar mac fullscreen" : "titlebar mac") : "titlebar"} {...dragRegion}>
      <button
        className={active === null ? "brand on" : "brand"}
        aria-current={active === null ? "page" : undefined}
        onClick={() => activate(null)}
        title={`${t("tabs.home")} (${shortcut.label("home")})`}
        aria-label={`${t("tabs.home")} – ${t("app.name")}`}
      >
        <Logo size={20} tile={false} />
        <span>{t("app.name")}</span>
      </button>

      <div
        className={["tabs", dragging && "dragging", edges.start && "cut-start", edges.end && "cut-end"].filter(Boolean).join(" ")}
        role="tablist"
        aria-label={t("tabs.list")}
        ref={tabsRef}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null);
        }}
        {...dragRegion}
      >
        {units.map((unit, _i, all) => {
          const path = unit.key;
          const group = unit.kind === "group" ? unit.group : null;
          const name = group ? group.name : nameOf(path);
          const profile = group ? null : activeProfile(path, profileState)?.name ?? null;
          const twin = !group && all.some((u) => u.kind !== "group" && u.key !== path && nameOf(u.key) === name);
          const on = path === activeKey;
          // Travail en attente (fichiers pas encore commités, commits à pousser / tirer) :
          // une marque sur la pastille, le détail dans l'infobulle ; pour un groupe, celui de
          // tous ses dépôts (ouverts ou non, d'après leur dernier état lu).
          const sum = group ? undefined : summaries[path]?.data;
          const gs = group ? groupState(group, (p) => summaries[p]?.data) : null;
          const pending = gs ? gs.pending.length > 0 : !!sum && sum.changes > 0;
          const sync = gs ? gs.sync.length > 0 : !!sum && (sum.ahead > 0 || sum.behind > 0);
          const state = gs
            ? [
                gs.pending.length ? t("groups.pendingIn", { list: gs.pending.map(nameOf).join(", ") }) : null,
                gs.sync.length ? t("groups.syncIn", { list: gs.sync.map(nameOf).join(", ") }) : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : [
                pending ? t("tabs.pending", { count: sum!.changes }) : null,
                sync ? [sum!.ahead ? `↑${sum!.ahead}` : "", sum!.behind ? `↓${sum!.behind}` : ""].filter(Boolean).join(" ") : null,
              ]
                .filter(Boolean)
                .join(" · ");
          const Main = editing === path ? "div" : "button";
          const close = () => (group ? useApp.getState().closeGroup(group.id) : closeTab(path));
          const finishRename = (v: string) => {
            if (v === name) return;
            if (group) useApp.getState().renameGroup(group.id, v);
            else useApp.getState().rename(path, v === repoOf(path)?.name ? null : v);
          };
          return (
            <div
              key={path}
              data-tab-path={path}
              className={["tab", group && "tab-group", on && "on", dragging === path && "dragged", over === path && "drop-into", arming === path && "drop-arming"].filter(Boolean).join(" ")}
              title={group ? [t("groups.tabTitle", { count: group.repos.length }), state].filter(Boolean).join("\n") : [path, profile && t("tabs.profile", { name: profile }), state, t("tabs.renameHint")].filter(Boolean).join("\n")}
              onAuxClick={(e) => e.button === 1 && close()}
              onContextMenu={(e) => openContextMenu(e, unit.kind === "group" ? groupMenu(unit) : tabMenu(path))}
            >
              {/* Pendant le renommage, pas de <button> autour du champ (contenu interactif
                  imbriqué : clics et sélection du texte pris par le bouton). */}
              <Main
                role="tab"
                aria-selected={on}
                aria-label={group ? t("groups.tabLabel", { name, count: group.repos.length }) : undefined}
                aria-description={[profile && t("tabs.profile", { name: profile }), state].filter(Boolean).join(" · ") || undefined}
                tabIndex={editing === path ? undefined : path === stop ? 0 : -1}
                className="tab-main"
                onClick={editing === path ? undefined : () => (group ? useApp.getState().activateGroup(group.id) : activate(path))}
                onDoubleClick={() => setEditing(path)}
                onFocus={editing === path ? undefined : () => setFocused(path)}
                onKeyDown={editing === path ? undefined : (e: ReactKeyboardEvent) => onTabKeyDown(e, path)}
                onPointerDown={editing === path ? undefined : (e: ReactPointerEvent) => onPointerDown(e, path)}
              >
                <TabMark
                  className={["tab-dot", pending && "pending", sync && "sync"].filter(Boolean).join(" ")}
                  color={group ? groupColor(group) : repoColor(path, repoOf(path)?.color)}
                  icon={group ? group.icon : repoOf(path)?.icon}
                />
                {group && <Icon name="folder" size={14} className="tab-group-icon" />}
                {editing === path ? (
                  <input
                    className="tab-rename"
                    autoFocus
                    defaultValue={name}
                    placeholder={group ? undefined : repoOf(path)?.name}
                    aria-label={t(group ? "groups.rename" : "tabs.rename")}
                    title={t("tabs.renameHint")}
                    size={Math.max(name.length, 4)}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") {
                        refocus.current = path;
                        e.currentTarget.blur();
                      }
                      if (e.key === "Escape") {
                        refocus.current = path;
                        e.currentTarget.value = name;
                        e.currentTarget.blur();
                      }
                    }}
                    onBlur={(e) => {
                      finishRename(e.currentTarget.value.trim());
                      setEditing(null);
                    }}
                  />
                ) : (
                  <span className="tab-name">{name}</span>
                )}
                {twin && profile && editing !== path && (
                  <span className="tab-profile" aria-hidden="true">
                    {profile}
                  </span>
                )}
              </Main>
              {/* Hors tabulation : au clavier, Suppr ferme l'onglet qui a le focus. */}
              <button
                className="tab-close"
                tabIndex={-1}
                aria-label={t(group ? "groups.closeNamed" : "tabs.close", { name })}
                title={group ? t("groups.close") : `${t("tabs.closeTab")} (${shortcut.label("closeTab")})`}
                onClick={close}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          );
        })}
      </div>

      {edges.over && (
        <button
          className="tab-new"
          aria-label={t("tabs.all")}
          aria-haspopup="menu"
          title={`${t("tabs.all")} (${shortcut.label("quickOpen")})`}
          onClick={(e) => openMenuBelow(e.currentTarget, allTabsMenu())}
        >
          <Icon name="chevron" size={15} />
        </button>
      )}
      <button className="tab-new" aria-label={t("tabs.new")} title={`${t("tabs.new")} (${shortcut.label("home")})`} onClick={() => activate(null)}>
        <Icon name="plus" size={15} />
      </button>

      {coloring && (repoOf(coloring) || groups.some((g) => groupKey(g.id) === coloring)) && (
        <TabColorPopover
          anchor={tabsRef.current?.querySelector<HTMLElement>(`[data-tab-path="${CSS.escape(coloring)}"]`) ?? null}
          value={coloring.startsWith("group:") ? groups.find((g) => groupKey(g.id) === coloring)?.color : repoOf(coloring)?.color}
          onChange={(c) => (coloring.startsWith("group:") ? useApp.getState().setGroupColor(coloring.slice(6), c) : useApp.getState().setRepoColor(coloring, c))}
          name={coloring.startsWith("group:") ? (groups.find((g) => groupKey(g.id) === coloring)?.name ?? "") : nameOf(coloring)}
          onClose={() => {
            refocus.current = coloring;
            setColoring(null);
          }}
        />
      )}
      {iconing &&
        (() => {
          const group = iconing.startsWith("group:") ? groups.find((g) => groupKey(g.id) === iconing) : undefined;
          const repo = group ? undefined : repoOf(iconing);
          if (!group && !repo) return null;
          return (
            <TabIconPopover
              anchor={tabsRef.current?.querySelector<HTMLElement>(`[data-tab-path="${CSS.escape(iconing)}"]`) ?? null}
              repo={group ? null : iconing}
              name={group ? group.name : nameOf(iconing)}
              color={group ? groupColor(group) : repoColor(iconing, repo?.color)}
              value={group ? group.icon : repo?.icon}
              onChange={(icon) => (group ? useApp.getState().setGroupIcon(group.id, icon) : useApp.getState().setRepoIcon(iconing, icon))}
              onClose={() => {
                refocus.current = iconing;
                setIconing(null);
              }}
            />
          );
        })()}

      <div className="titlebar-spacer" {...dragRegion} />

      <NotificationsBell />

      <button className="wc" aria-label={t("feedback.button")} title={t("feedback.button")} onClick={() => reportFeedback("bug")}>
        <Icon name="bug" size={16} />
      </button>

      <button
        className={profilesOpen ? "wc on" : "wc"}
        aria-label={t("settings.accounts")}
        aria-pressed={profilesOpen}
        title={t("settings.accounts")}
        onClick={() => (profilesOpen ? useProfiles.getState().closePage() : useProfiles.getState().openPage())}
      >
        <Icon name="user" size={16} />
      </button>
      <button
        className={settingsOpen ? "wc on" : "wc"}
        aria-label={t("settings.title")}
        aria-pressed={settingsOpen}
        title={t("settings.title")}
        onClick={() => (settingsOpen ? useApp.getState().closeSettings() : useApp.getState().openSettings())}
      >
        <Icon name="settings" size={16} />
      </button>

      {/* macOS : les boutons natifs de la fenêtre, à gauche (cf. `create_main_window`). */}
      {!isMac && (
        <div className="window-controls">
          <button className="wc" aria-label={t("window.minimize")} title={t("window.minimize")} onClick={() => api.window.minimize()}>
            <Icon name="minimize" size={15} />
          </button>
          <button
            className="wc"
            aria-label={t(maximized ? "window.restore" : "window.maximize")}
            title={t(maximized ? "window.restore" : "window.maximize")}
            onClick={() => api.window.toggleMaximize()}
          >
            <Icon name={maximized ? "restore" : "maximize"} size={13} />
          </button>
          <button className="wc wc-close" aria-label={t("window.close")} title={t("window.close")} onClick={() => api.window.close()}>
            <Icon name="close" size={15} />
          </button>
        </div>
      )}
    </header>
  );
}
