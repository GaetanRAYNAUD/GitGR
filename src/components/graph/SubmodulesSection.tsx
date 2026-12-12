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
import { useConflictView } from "../../store/range";
import { subDir, useSubmodules } from "../../store/submodules";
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

/** Marque courte après le SHA : ↑2, ↓1, ≠, ou rien. */
function shortMark(s: Submodule): string {
  if (s.state !== "moved") return "";
  const ahead = s.ahead ?? 0;
  const behind = s.behind ?? 0;
  if (ahead > 0 && behind === 0) return `↑${ahead}`;
  if (behind > 0 && ahead === 0) return `↓${behind}`;
  return "≠";
}

export function submoduleMenu(t: TFunction, path: string, s: Submodule): MenuItem[] {
  const store = useSubmodules.getState();
  const busy = !!useOps.getState().running[path];
  const why = busy ? t("repo.busy") : undefined;
  const items: MenuItem[] = [{ header: s.path }];
  if (s.head) items.push({ label: t("submodules.openTab"), onClick: () => void store.open(path, s.path) });
  if (s.state === "uninit") items.push({ label: t("submodules.init"), disabled: busy, title: why, onClick: () => void store.update(path, [s.path]) });
  if (s.state === "conflict" && s.depth === 0) items.push({ label: t("submodules.resolve"), onClick: () => useConflictView.getState().show(path, s.path) });
  if (s.state === "moved") {
    items.push(
      { label: t("submodules.reset"), title: why ?? t("submodules.resetHint"), disabled: busy, onClick: () => void store.update(path, [s.path], { confirm: true }) },
      {
        label: t("submodules.record"),
        title: s.depth > 0 ? t("submodules.recordNested") : (why ?? t("submodules.recordHint")),
        disabled: busy || s.depth > 0,
        onClick: () => void useWork.getState().stage(path, [{ path: s.path, oldPath: null, status: "M" }]),
      },
    );
    if (s.depth === 0)
      items.push({ label: t("submodules.showCommits"), onClick: () => void useWork.getState().openDiff(path, { path: s.path, oldPath: null, status: "M" }, "unstaged") });
  }
  items.push("sep", { label: t("menu.copyPath"), onClick: () => copy(s.path) });
  if (s.recorded) items.push({ label: t("submodules.copySha"), onClick: () => copy(s.recorded!) });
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

  if (list.length === 0) return null;
  const q = query.toLowerCase();
  const items = q ? list.filter((s) => s.path.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)) : list;
  if (q && items.length === 0) return null;
  const open = q !== "" || !ui.collapsed.includes(SUBMODULES_SECTION);
  const name = t("submodules.section");
  const toggleOpen = () =>
    setUi(path, { ...ui, collapsed: open ? [...ui.collapsed, SUBMODULES_SECTION] : ui.collapsed.filter((k) => k !== SUBMODULES_SECTION) });
  const late = list.filter((s) => s.state === "uninit" || s.state === "moved").length;
  const allOk = late === 0;
  const updateAll = { label: t("submodules.updateAll"), disabled: allOk || busy, title: allOk ? t("submodules.allUpToDate") : busy ? t("repo.busy") : undefined, onClick: () => void useSubmodules.getState().update(path, [], { confirm: true }) };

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
              const cls = ["side-item", "submodule-item", s.state === "uninit" ? "uninit" : "", s.state === "missing" || s.state === "conflict" ? "problem" : ""].filter(Boolean).join(" ");
              return (
                <li key={s.path} role="none">
                  <button
                    className={cls}
                    role="treeitem"
                    aria-level={2}
                    data-ti={`submodule:${s.path}`}
                    data-ti-parent={`section:${SUBMODULES_SECTION}`}
                    style={{ "--depth": s.depth } as React.CSSProperties}
                    aria-label={s.parent ? s.path.slice(s.parent.length + 1) : s.path}
                    aria-description={state}
                    title={[s.path, s.url, state].filter(Boolean).join("\n")}
                    onClick={() => {
                      if (s.head) void useSubmodules.getState().open(path, s.path);
                    }}
                    onContextMenu={(e) => openContextMenu(e, submoduleMenu(t, path, s))}
                  >
                    {(s.state === "missing" || s.state === "conflict") && (
                      <span className="worktree-mark gone" aria-hidden="true">
                        <Icon name="alert" size={12} />
                      </span>
                    )}
                    <span className="side-label submodule-path">{s.parent ? s.path.slice(s.parent.length + 1) : s.path}</span>
                    <span className="side-meta submodule-meta">
                      {s.state === "uninit" ? (
                        "—"
                      ) : (
                        <>
                          <span className="mono">{(s.head ?? s.recorded ?? "").slice(0, 7)}</span>
                          {mark && <span className="submodule-shift">{mark}</span>}
                          {s.dirty && <span className="submodule-dirty">●</span>}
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
