// Section « Submodules » de la barre latérale : les dépôts rangés dans celui-ci (affichée dès
// qu'il y a un `.gitmodules`), imbriqués en arbre, avec leur état. Clic ou Entrée : ouvrir
// dans un onglet ; clic droit : initialiser, mettre à jour, enregistrer le commit…

import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, errorCode } from "../../lib/api";
import { sectionKey } from "../../lib/layout";
import type { RepoUi, Submodule } from "../../lib/types";
import { useApp } from "../../store/app";
import { useOps } from "../../store/ops";
import { useGraph, WIP } from "../../store/graph";
import { useConflictView } from "../../store/range";
import { outdated, subDir, useSubmodules } from "../../store/submodules";
import { useWork } from "../../store/worktree";
import { openContextMenu, type MenuItem } from "../ContextMenu";
import { Icon } from "../Icon";
import { ResizableBlock } from "../Splitter";

export const SUBMODULES_SECTION = "submodules";

const NONE: Submodule[] = [];
const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {});

/** État d'un submodule en toutes lettres (lu, et en infobulle). */
export function submoduleState(t: TFunction, s: Submodule): string {
  const parts: string[] = [];
  if (s.state === "uninit") parts.push(t("submodules.notInitialized"));
  else if (s.state === "conflict") parts.push(t("submodules.conflict"));
  else if (s.state === "missing") parts.push(t("submodules.missing"));
  else if (s.state === "moved") {
    const ahead = s.ahead ?? 0;
    const behind = s.behind ?? 0;
    if (ahead > 0 && behind === 0) parts.push(t("submodules.ahead", { count: ahead }));
    else if (behind > 0 && ahead === 0) parts.push(t("submodules.behind", { count: behind }));
    else parts.push(t("submodules.otherCommit"));
  } else if (!s.dirty) parts.push(t("submodules.upToDate"));
  if (s.dirty) parts.push(t("submodules.dirty"));
  return parts.join(", ");
}

/** Marque courte après le nom : +2 / −1 (commits de plus / de moins que le commit enregistré
 *  par le parent ; pas ↑ ↓, qui disent « à pousser / à tirer » pour une branche), ≠, ou rien. */
function shortMark(s: Submodule): string {
  if (s.state !== "moved") return "";
  const ahead = s.ahead ?? 0;
  const behind = s.behind ?? 0;
  if (ahead > 0 && behind === 0) return `+${ahead}`;
  if (behind > 0 && ahead === 0) return `−${behind}`;
  return "≠";
}

const stagedLink = (s: Submodule) => ({ path: s.path, oldPath: null, status: "M" as const });

export function submoduleMenu(t: TFunction, path: string, s: Submodule): MenuItem[] {
  const store = useSubmodules.getState();
  const busy = !!useOps.getState().running[path];
  const why = busy ? t("repo.busy") : undefined;
  const items: MenuItem[] = [{ header: s.path }];
  if (s.head) items.push({ label: t("submodules.openTab"), onClick: () => void store.open(path, s.path) });
  if (s.state === "uninit") items.push({ label: t("submodules.init"), disabled: busy, title: why, onClick: () => void store.update(path, [s.path]) });
  const record: MenuItem = {
    label: t("submodules.record"),
    title: s.depth > 0 ? t("submodules.recordNested") : (why ?? t("submodules.recordHint")),
    disabled: busy || s.depth > 0,
    onClick: () => void useWork.getState().stage(path, [stagedLink(s)]),
  };
  if (s.state === "conflict" && s.depth === 0) {
    items.push({ label: t("submodules.resolve"), onClick: () => useConflictView.getState().show(path, s.path) });
    // Le commit extrait dans le submodule tranche le conflit (comme `git add`).
    if (s.head) items.push(record);
  }
  if (s.state === "moved") {
    const reset: MenuItem = { label: t("submodules.reset"), title: why ?? t("submodules.resetHint"), disabled: busy, onClick: () => void store.update(path, [s.path], { confirm: true }) };
    // Des commits de plus seulement : le plus probable est de les enregistrer, pas de revenir en arrière.
    const forward = (s.ahead ?? 0) > 0 && (s.behind ?? 0) === 0;
    items.push(...(forward ? [record, reset] : [reset, record]));
    if (s.depth === 0)
      items.push({
        label: t("submodules.showCommits"),
        onClick: () => {
          // La vue des modifications en cours ne se montre que sur la ligne « Modifications en cours ».
          useGraph.getState().select(path, WIP);
          void useWork.getState().openDiff(path, stagedLink(s), "unstaged");
        },
      });
  }
  // Réglages du submodule : seulement ceux de ce dépôt (un imbriqué se règle depuis le sien).
  if (s.depth === 0)
    items.push(
      "sep",
      { label: t("submodules.changeUrl"), disabled: busy, title: why, onClick: () => void store.setUrl(path, s) },
      { label: t("submodules.changeBranch"), disabled: busy, title: why, onClick: () => void store.setBranch(path, s) },
      { label: t("submodules.removeMenu"), danger: true, disabled: busy, title: why, onClick: () => void store.remove(path, s) },
    );
  items.push("sep", { label: t("menu.copyPath"), onClick: () => copy(s.path) });
  if (s.recorded) items.push({ label: t("submodules.copyRecorded"), onClick: () => copy(s.recorded!) });
  if (s.head && s.head !== s.recorded) items.push({ label: t("submodules.copyHead"), onClick: () => copy(s.head!) });
  if (s.url) items.push({ label: t("submodules.copyUrl"), onClick: () => copy(s.url!) });
  if (s.head)
    items.push({
      label: t("worktrees.openFolder"),
      onClick: () => void api.openRepoFile(subDir(path, s.path), "", "open").catch((e) => useApp.setState({ error: errorCode(e) })),
    });
  return items;
}

export function SubmodulesSection({ path, query, ui }: { path: string; query: string; ui: RepoUi }) {
  const { t } = useTranslation();
  const setUi = useApp((s) => s.setRepoUi);
  // Liste chargée par le bandeau du dépôt (`SubmoduleBanner`), monté même section masquée.
  const list = useSubmodules((s) => s.lists[path]) ?? NONE;
  const busy = useOps((s) => !!s.running[path]);
  const stale = useSubmodules((s) => s.stale[path]);

  if (list.length === 0) return null;
  const q = query.toLowerCase();
  const items = q ? list.filter((s) => s.path.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)) : list;
  if (q && items.length === 0) return null;
  const open = q !== "" || !ui.collapsed.includes(SUBMODULES_SECTION);
  const name = t("submodules.section");
  const toggleOpen = () =>
    setUi(path, { ...ui, collapsed: open ? [...ui.collapsed, SUBMODULES_SECTION] : ui.collapsed.filter((k) => k !== SUBMODULES_SECTION) });
  // Comme le bandeau : pas initialisés, ou laissés en retard par une opération ; pas ceux que
  // l'utilisateur a déplacés exprès (« Tout mettre à jour » les ramènerait en arrière).
  const lateList = outdated(list, stale ?? []);
  const late = lateList.length;
  const allOk = late === 0;
  const updateAll = {
    label: t("submodules.updateAll"),
    disabled: allOk || busy,
    title: allOk ? t("submodules.allUpToDate") : busy ? t("repo.busy") : undefined,
    onClick: () => void useSubmodules.getState().update(path, lateList.map((s) => s.path), { confirm: true }),
  };

  return (
    <div className="side-group">
      <button
        className="section-h section-btn"
        role="treeitem"
        aria-level={1}
        aria-expanded={open}
        aria-description={late ? t("submodules.lateCount", { count: late }) : undefined}
        data-ti={`section:${SUBMODULES_SECTION}`}
        onClick={toggleOpen}
        onContextMenu={(e) =>
          openContextMenu(e, [
            { label: t(open ? "sidebar.collapse" : "sidebar.expand"), onClick: toggleOpen },
            { label: t("sidebar.hideSection"), onClick: () => setUi(path, { ...ui, hidden: [...ui.hidden, SUBMODULES_SECTION] }) },
            "sep",
            updateAll,
            { label: t("submodules.addMenu"), disabled: busy, title: busy ? t("repo.busy") : undefined, onClick: () => void useSubmodules.getState().add(path) },
          ])
        }
      >
        <Icon name="chevron" size={13} className={open ? "chev" : "chev closed"} />
        <span className="section-icon">
          <Icon name="submodule" size={15} />
        </span>
        <span className="section-name">{name}</span>
        {late > 0 && (
          <span className="submodule-late" title={t("submodules.lateCount", { count: late })} aria-hidden="true">
            <Icon name="alert" size={12} />
          </span>
        )}
        <span className="section-count">{list.length}</span>
      </button>
      {open && (
        <ResizableBlock layoutKey={sectionKey(SUBMODULES_SECTION)} label={t("layout.section", { name })} className="side-content">
          <ul role="group" aria-label={name}>
            {items.map((s) => {
              const state = submoduleState(t, s);
              const mark = shortMark(s);
              const cls = ["side-item", "submodule-item", s.state === "uninit" ? "uninit" : ""].filter(Boolean).join(" ");
              const name = s.parent ? s.path.slice(s.parent.length + 1) : s.path;
              return (
                <li key={s.path} role="none">
                  <button
                    className={cls}
                    role="treeitem"
                    aria-level={2 + s.depth}
                    data-ti={`submodule:${s.path}`}
                    data-ti-parent={`section:${SUBMODULES_SECTION}`}
                    style={{ "--depth": s.depth } as React.CSSProperties}
                    aria-label={name}
                    aria-description={s.parent ? `${state} · ${t("submodules.inParent", { parent: s.parent })}` : state}
                    title={[s.path, s.url, state].filter(Boolean).join("\n")}
                    onClick={() => {
                      // Pas encore initialisé : rien à ouvrir, on l'initialise.
                      if (s.head) void useSubmodules.getState().open(path, s.path);
                      else if (s.state === "uninit" && !busy) void useSubmodules.getState().update(path, [s.path]);
                    }}
                    onContextMenu={(e) => openContextMenu(e, submoduleMenu(t, path, s))}
                  >
                    {(s.state === "missing" || s.state === "conflict") && (
                      <span className={s.state === "conflict" ? "worktree-mark gone conflict" : "worktree-mark gone"} aria-hidden="true">
                        <Icon name="alert" size={12} />
                      </span>
                    )}
                    <span className="side-label submodule-path">{name}</span>
                    {/* L'état d'abord, près du nom ; le SHA cède la place en premier. */}
                    <span className="side-meta submodule-meta">
                      {s.state === "uninit" ? (
                        <span className="submodule-uninit">{t("submodules.notInitialized")}</span>
                      ) : (
                        <>
                          {mark && <span className="submodule-shift">{mark}</span>}
                          {s.dirty && <span className="submodule-dirty">●</span>}
                          <span className="mono submodule-sha">{(s.head ?? s.recorded ?? "").slice(0, 7)}</span>
                        </>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </ResizableBlock>
      )}
    </div>
  );
}
