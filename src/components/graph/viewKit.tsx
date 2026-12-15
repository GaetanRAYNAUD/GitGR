// Briques communes des vues ouvertes à la place du graphe (historique, blame, reflog,
// recherche, plage, stash) : date courte d'un commit, bandeau d'erreur avec « Réessayer »,
// clavier d'une liste de commits à une tabulation.

import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../../lib/errors";
import { commitDate } from "../../lib/format";
import { Icon } from "../Icon";
import { useApp } from "../../store/app";
import { useDialogs } from "../../store/dialogs";

/** Date d'un commit comme dans le graphe : relative sur les 7 derniers jours, sinon courte ;
 *  `full` : la date complète (infobulle). */
export function useCommitWhen() {
  const { t, i18n } = useTranslation();
  const when = (seconds: number) => {
    const d = commitDate(seconds * 1000, i18n.language);
    return d.key === "date" ? d.text : t(`time.${d.key}`, { count: d.count });
  };
  const full = (seconds: number) => new Date(seconds * 1000).toLocaleString(i18n.language);
  return { when, full };
}

/** Erreur en bandeau au-dessus du contenu déjà affiché, avec « Réessayer ». */
export function RetryNotice({ error, onRetry, children }: { error: string; onRetry?: () => void; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="notice error blame-error" role="alert">
      <Icon name="alert" />
      <span>{errorMessage(t, error)}</span>
      {children}
      {onRetry && (
        <button type="button" className="link notice-action" onClick={onRetry}>
          {t("graph.retry")}
        </button>
      )}
    </div>
  );
}

/** Clavier d'une liste à une tabulation (`role="listbox"`, ligne active `active`) :
 *  ↑ / ↓ / Pg↑ / Pg↓ / Début / Fin → `go(i)`, Entrée → `enter(shift)`, Maj+F10 ou touche
 *  Menu → `menu()`. Renvoie le gestionnaire `onKeyDown` de la liste. */
export function listKeys(count: number, active: number, h: { go: (i: number) => void; enter?: (shift: boolean) => void; menu?: () => void; space?: () => void }) {
  return (e: React.KeyboardEvent) => {
    if (count === 0 || e.target !== e.currentTarget) return;
    const to: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + 10, PageUp: active - 10, Home: 0, End: count - 1 };
    if (e.key in to && !e.ctrlKey && !e.altKey) h.go(Math.max(0, Math.min(count - 1, to[e.key])));
    else if (e.key === "Enter" && h.enter) h.enter(e.shiftKey);
    else if (e.key === " " && h.space) h.space();
    else if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && h.menu) h.menu();
    else return;
    e.preventDefault();
  };
}

/** Rend visible la ligne `id` de la liste qui défile. */
/** Le fichier de même chemin dans la nouvelle liste (son statut, son ancien chemin y sont
 *  à jour), sinon le premier : le fichier ouvert reste ouvert d'un commit à l'autre. */
export const samePath = <F extends { path: string }>(f: F | null, list: F[]): F | null => (f && list.find((x) => x.path === f.path)) || list[0] || null;

export const scrollRow = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "nearest" });

/** Brouillons (commentaire, réponses) par PR / MR ou issue : gardés en changeant d'onglet, en fermant la
 *  vue ou en passant à une autre PR, jusqu'à l'envoi. Rien ne part sans clic. */
export const drafts = new Map<string, string>();
/** Brouillon gardé dans `drafts` : comme `useState`, mais retrouvé au remontage. */
export function useDraft(key: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => drafts.get(key) ?? "");
  const set = useCallback(
    (v: string) => {
      if (v) drafts.set(key, v);
      else drafts.delete(key);
      setValue(v);
    },
    [key],
  );
  return [value, set];
}

/** Confirmation (fenêtre de l'app) sur l'onglet de `repo`, d'office celui affiché ; le focus
 *  revient ensuite à l'élément qui l'avait. */
export async function confirmAction(title: string, body: string, label: string, danger = false, repo = useApp.getState().active ?? undefined) {
  const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const ok = (await useDialogs.getState().choose({ repo, title, body, choices: [{ id: "ok", label, danger }] })) === "ok";
  if (prev?.isConnected) prev.focus();
  return ok;
}

/** Ctrl+Entrée dans un champ de texte : `send`. */
export const ctrlEnter = (send: () => void) => (e: React.KeyboardEvent) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    send();
  }
};
