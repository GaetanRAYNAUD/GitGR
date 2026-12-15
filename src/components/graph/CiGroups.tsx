// Liste de jobs ou de checks rangés par état, commune à l'écran CI (jobs d'une exécution) et à
// l'onglet Checks d'une PR / MR : un résumé (« 3 / 5 réussis · 1 en échec · 1 en cours ») avec sa
// barre, puis les groupes dans l'ordre de ce qui demande de l'attention (en échec, en cours,
// à lancer, ignorés / annulés, réussis), les réussis et les ignorés repliés d'office.
//
// Clavier : un arbre à une tabulation — ↑ / ↓ entre les lignes visibles (en-têtes de groupe
// compris), → déplie / ← replie un groupe (← sur un élément remonte à son groupe), Entrée sur un
// élément = `onEnter` (le journal), Maj+F10 / touche Menu = `onMenu`.

import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../Icon";
import { CI_ICONS } from "./CiView";

export type StateGroup = "failure" | "pending" | "manual" | "neutral" | "success";
export const STATE_GROUPS: StateGroup[] = ["failure", "pending", "manual", "neutral", "success"];

/** Groupe d'un état de job / check (états des exécutions de CI et des checks d'une PR / MR). */
export function groupOf(state: string): StateGroup {
  if (state === "failure") return "failure";
  if (state === "running" || state === "pending") return "pending";
  if (state === "manual") return "manual";
  if (state === "success") return "success";
  return "neutral";
}

export interface GroupItem {
  /** Identifiant stable (id du job, ou rang du check). */
  key: string;
  name: string;
  state: string;
  /** Précision à droite (durée, étape GitLab). */
  meta?: string | null;
  /** Texte lu avant le nom (étape GitLab). */
  prefix?: string | null;
  /** Suivi jusqu'à la fin : une cloche, et ce texte (infobulle, lecteurs d'écran). */
  watched?: string | null;
}

interface Props {
  items: GroupItem[];
  selected: string | null;
  onSelect: (key: string) => void;
  label: string;
  /** Entrée sur un élément (passer au journal). */
  onEnter?: () => void;
  onMenu?: (key: string, at: { x: number; y: number }) => void;
  /** Bouton à droite du résumé (« Relancer les jobs en échec »). */
  action?: ReactNode;
  /** Préfixe des identifiants DOM (deux listes dans la même page). */
  idPrefix: string;
  /** Libellé d'un état (`ci.jobState.*`, `prv.checks.*`). */
  stateLabel: (state: string) => string;
}

export function CiGroups({ items, selected, onSelect, label, onEnter, onMenu, action, idPrefix, stateLabel }: Props) {
  const { t } = useTranslation();
  const [folded, setFolded] = useState<Set<StateGroup>>(() => new Set(["success", "neutral"]));
  const [cursor, setCursor] = useState<string | null>(null);
  const count = (g: StateGroup) => items.filter((x) => groupOf(x.state) === g).length;
  const groups = STATE_GROUPS.filter((g) => count(g) > 0);
  // Un élément choisi dans un groupe replié (choix d'office, clavier) : son groupe est déplié,
  // une fois ; on peut ensuite le replier.
  const selGroup = items.find((x) => x.key === selected);
  const selState = selGroup ? groupOf(selGroup.state) : null;
  useEffect(() => {
    if (!selState) return;
    setFolded((f) => {
      if (!f.has(selState)) return f;
      const next = new Set(f);
      next.delete(selState);
      return next;
    });
  }, [selected, selState]);
  const isFolded = (g: StateGroup) => folded.has(g);
  const toggle = (g: StateGroup) =>
    setFolded((f) => {
      const next = new Set(f);
      if (!next.delete(g)) next.add(g);
      return next;
    });

  // Lignes visibles, dans l'ordre : en-têtes de groupe et éléments des groupes dépliés.
  type Node = { kind: "group"; g: StateGroup } | { kind: "item"; x: GroupItem; g: StateGroup };
  const nodes: Node[] = groups.flatMap((g) => [{ kind: "group" as const, g }, ...(isFolded(g) ? [] : items.filter((x) => groupOf(x.state) === g).map((x) => ({ kind: "item" as const, x, g })))]);
  const nodeId = (n: Node) => (n.kind === "group" ? `${idPrefix}-g-${n.g}` : `${idPrefix}-i-${n.x.key}`);
  const activeKey = cursor && nodes.some((n) => nodeId(n) === cursor) ? cursor : selected ? `${idPrefix}-i-${selected}` : nodes[0] ? nodeId(nodes[0]) : null;
  const at = Math.max(0, nodes.findIndex((n) => nodeId(n) === activeKey));
  const move = (i: number) => {
    const n = nodes[Math.max(0, Math.min(nodes.length - 1, i))];
    if (!n) return;
    setCursor(nodeId(n));
    if (n.kind === "item") onSelect(n.x.key);
    requestAnimationFrame(() => document.getElementById(nodeId(n))?.scrollIntoView({ block: "nearest" }));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const n = nodes[at];
    if (!n) return;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "ArrowDown") (handled(), move(at + 1));
    else if (e.key === "ArrowUp") (handled(), move(at - 1));
    else if (e.key === "Home") (handled(), move(0));
    else if (e.key === "End") (handled(), move(nodes.length - 1));
    else if (e.key === "ArrowRight" && n.kind === "group" && isFolded(n.g)) (handled(), toggle(n.g));
    else if (e.key === "ArrowRight" && n.kind === "group") (handled(), move(at + 1));
    else if (e.key === "ArrowLeft" && n.kind === "group" && !isFolded(n.g)) (handled(), toggle(n.g));
    else if (e.key === "ArrowLeft" && n.kind === "item") (handled(), setCursor(`${idPrefix}-g-${n.g}`));
    else if ((e.key === "Enter" || e.key === " ") && n.kind === "group") (handled(), toggle(n.g));
    else if (e.key === "Enter" && n.kind === "item" && onEnter) (handled(), onEnter());
    else if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && n.kind === "item" && onMenu) {
      handled();
      const box = document.getElementById(nodeId(n))?.getBoundingClientRect();
      if (box) onMenu(n.x.key, { x: box.left + 12, y: box.bottom });
    }
  };

  const ok = count("success");
  const others = STATE_GROUPS.filter((g) => g !== "success" && count(g) > 0).map((g) => t(`prv.checkGroup.${g}`, { count: count(g) }));
  return (
    <div className="ci-groups">
      <div className="checks-summary">
        <span className="checks-total">{t("prv.checksPassed", { ok, total: items.length })}</span>
        {others.length > 0 && <span className="muted">{others.join(" · ")}</span>}
        {action}
      </div>
      {/* Un seul élément : la barre ne dit rien de plus que le résumé. */}
      {items.length > 1 && (
        <div className="checks-bar" role="img" aria-label={t("prv.checksPassed", { ok, total: items.length })}>
          {STATE_GROUPS.map((g) => count(g) > 0 && <span key={g} className={`checks-seg ${g}`} style={{ flex: count(g) }} />)}
        </div>
      )}
      <ul id={`${idPrefix}-tree`} className="ci-group-tree" role="tree" tabIndex={0} aria-label={label} aria-activedescendant={activeKey ?? undefined} onKeyDown={onKeyDown}>
        {nodes.map((n) =>
          n.kind === "group" ? (
            <li
              key={nodeId(n)}
              id={nodeId(n)}
              role="treeitem"
              aria-level={1}
              aria-expanded={!isFolded(n.g)}
              className={nodeId(n) === activeKey ? "checks-group-h active" : "checks-group-h"}
              onClick={() => {
                setCursor(nodeId(n));
                toggle(n.g);
              }}
            >
              <Icon name="chevron" size={12} className={isFolded(n.g) ? "chev closed" : "chev"} />
              {t(`prv.checkGroupTitle.${n.g}`, { count: count(n.g) })}
            </li>
          ) : (
            <li
              key={nodeId(n)}
              id={nodeId(n)}
              role="treeitem"
              aria-level={2}
              aria-selected={n.x.key === selected}
              aria-label={[n.x.prefix, n.x.name, stateLabel(n.x.state), n.x.meta, n.x.watched].filter(Boolean).join(", ")}
              className={[n.x.key === selected ? "ci-job on" : "ci-job", nodeId(n) === activeKey ? "active" : ""].filter(Boolean).join(" ")}
              onClick={() => {
                setCursor(nodeId(n));
                onSelect(n.x.key);
              }}
              onContextMenu={
                onMenu
                  ? (e) => {
                      e.preventDefault();
                      onMenu(n.x.key, { x: e.clientX, y: e.clientY });
                    }
                  : undefined
              }
            >
              <span className={`ci-dot ci-${n.x.state}`} title={stateLabel(n.x.state)}>
                {n.x.state === "running" || (n.x.state === "pending" && idPrefix.startsWith("check")) ? <span className="check-spinner" aria-hidden="true" /> : <Icon name={CI_ICONS[n.x.state] ?? "commit"} size={12} />}
              </span>
              <span className="ci-job-name">
                {n.x.prefix && <span className="muted ci-job-stage">{n.x.prefix} · </span>}
                {n.x.name}
                {n.x.watched && (
                  <span className="ci-watched" title={n.x.watched}>
                    <Icon name="bell" size={12} />
                  </span>
                )}
              </span>
              {n.x.meta && <span className="muted ci-job-time">{n.x.meta}</span>}
            </li>
          ),
        )}
      </ul>
    </div>
  );
}
