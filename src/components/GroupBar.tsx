// Deuxième barre d'onglets : les dépôts du groupe de l'onglet actif, sous la barre de titre,
// visible seulement quand un dépôt d'un groupe est affiché. Tous les dépôts du groupe y sont
// (ouverts ou non : un clic ouvre celui qui ne l'est pas), avec leur pastille de couleur et
// leur état ; un dépôt introuvable est estompé. « + » : ajouter un dépôt récent, un dossier ou
// un clone au groupe. Clavier : une tabulation, ← / → / Début / Fin, Maj+F10 pour le menu ;
// Alt+1…9 et Alt+Pg↑ / Pg↓ depuis tout le dépôt (App.tsx).

import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { groupOf } from "../lib/groups";
import { repoColor, repoName, useApp } from "../store/app";
import { useProfiles } from "../store/profiles";
import { CloneDialog } from "./CloneDialog";
import { type MenuItem, openContextMenu, openMenuBelow, useContextMenu } from "./ContextMenu";
import { Icon } from "./Icon";

/** Au plus, dépôts récents proposés par « + ». */
const RECENT_MAX = 12;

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
  const g = groupOf(groups, active);
  if (!g || settingsOpen || profilesOpen) return cloning ? <CloneHost id={cloning} onClose={() => setCloning(null)} /> : null;

  const repoOf = (p: string) => repos.find((r) => r.path === p);
  const nameOf = (p: string) => {
    const r = repoOf(p);
    return r ? repoName(r) : (p.split(/[\\/]/).pop() ?? p);
  };
  const stop = focused && g.repos.includes(focused) ? focused : active && g.repos.includes(active) ? active : g.repos[0];
  const focusRepo = (p: string) => {
    setFocused(p);
    barRef.current?.querySelector<HTMLElement>(`[data-group-repo="${CSS.escape(p)}"]`)?.focus();
  };

  const repoMenu = (p: string): MenuItem[] => [
    { header: nameOf(p) },
    { label: t("groups.removeRepo", { group: g.name }), onClick: () => useApp.getState().removeFromGroup(p) },
  ];

  const addMenu = () => {
    const app = useApp.getState();
    // Récents hors de tout groupe (un dépôt n'est que dans un groupe).
    const recent = app.repos.filter((r) => !groupOf(app.groups, r.path)).slice(0, RECENT_MAX);
    const items: MenuItem[] = [{ header: t("groups.addHeader", { group: g.name }) }];
    for (const r of recent) items.push({ label: repoName(r), title: r.path, swatch: repoColor(r.path, r.color), onClick: () => app.addToGroup(g.id, r.path) });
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
    const to = e.key === "ArrowRight" ? g.repos[(i + 1) % n] : e.key === "ArrowLeft" ? g.repos[(i - 1 + n) % n] : e.key === "Home" ? g.repos[0] : e.key === "End" ? g.repos[n - 1] : null;
    if (to) {
      e.preventDefault();
      focusRepo(to);
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      useContextMenu.getState().open(box.left, box.bottom, repoMenu(p));
    }
  };

  return (
    <div className="group-bar">
      <span className="group-bar-name" aria-hidden="true">
        <Icon name="folder" size={13} />
        {g.name}
      </span>
      <div
        className="group-bar-repos"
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
          const missing = !r || !!sum?.error;
          const data = sum?.data;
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
              className={["group-repo", on && "on", missing && "missing"].filter(Boolean).join(" ")}
              title={[p, state, i < 9 ? `Alt+${i + 1}` : null].filter(Boolean).join("\n")}
              onClick={() => showGroupRepo(p)}
              onFocus={() => setFocused(p)}
              onKeyDown={(e) => onKey(e, p)}
              onContextMenu={(e) => openContextMenu(e, repoMenu(p))}
            >
              <span className={["dot", "tab-dot", pending && "pending", sync && "sync"].filter(Boolean).join(" ")} style={{ background: repoColor(p, r?.color) }} />
              <span className="group-repo-name">{nameOf(p)}</span>
              {missing && <span className="group-repo-missing">{t("groups.missingShort")}</span>}
            </button>
          );
        })}
      </div>
      <button ref={plusRef} className="group-bar-add" aria-label={t("groups.add", { group: g.name })} title={t("groups.add", { group: g.name })} aria-haspopup="menu" onClick={addMenu}>
        <Icon name="plus" size={14} />
      </button>
      {cloning && <CloneHost id={cloning} onClose={() => setCloning(null)} />}
    </div>
  );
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
