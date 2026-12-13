// Diff d'un submodule : « a1b2c3d → 9f8e7d6 » et les commits entre les deux, lus dans le
// submodule (au lieu de deux lignes `Subproject commit …`). Liste à une tabulation : ↑ / ↓,
// Entrée ouvre ce commit dans l'onglet du submodule, Maj+F10 copie le SHA.

import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import type { SubCommit, SubmoduleChange, SubmoduleLog } from "../../lib/types";
import { useSubmodules } from "../../store/submodules";
import { openContextMenu, openMenuBelow } from "../ContextMenu";
import { Icon } from "../Icon";
import { listKeys, RetryNotice, scrollRow, useCommitWhen } from "./viewKit";

const short = (sha: string | null) => (sha ?? "").slice(0, 7);

/** `actions` : boutons « Ouvrir » / « Initialiser » sous la liste (sans : la vue d'un conflit
 *  a les siens). `sides` : noms des deux côtés d'un conflit (« notre branche », « branche
 *  mergée ») ; le résumé dit alors de quel côté sont les commits, pas « avant → après ». */
export function SubmoduleDiff({ path, sub, change, actions = true, sides }: { path: string; sub: string; change: SubmoduleChange; actions?: boolean; sides?: [string, string] }) {
  const { t } = useTranslation();
  const { when, full } = useCommitWhen();
  const uid = useId();
  const [log, setLog] = useState<SubmoduleLog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [tries, setTries] = useState(0);
  const info = useSubmodules((s) => s.lists[path]?.find((x) => x.path === sub));
  const same = change.from === change.to;

  useEffect(() => {
    if (same) return;
    let live = true;
    setLog(null);
    setError(null);
    setActive(0);
    api.submoduleLog(path, sub, change.from, change.to).then(
      (l) => live && setLog(l),
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [path, sub, change.from, change.to, same, tries]);

  const rows: { c: SubCommit; removed: boolean }[] = log ? [...log.added.map((c) => ({ c, removed: false })), ...log.removed.map((c) => ({ c, removed: true }))] : [];
  const open = () => void useSubmodules.getState().open(path, sub);
  /** Entrée ou double-clic sur un commit : il est sélectionné dans l'onglet du submodule. */
  const openAt = (sha: string) => void useSubmodules.getState().open(path, sub, sha);
  const initialized = info ? info.head !== null : !log?.unavailable;
  const copy = (sha: string) => void navigator.clipboard?.writeText(sha).catch(() => {});
  const go = (i: number) => {
    setActive(i);
    scrollRow(`${uid}-${i}`);
  };

  // En toutes lettres : ce qui a bougé et dans quel sens (pas seulement « +3 commits »).
  const added = log?.added.length ?? 0;
  const removed = log?.removed.length ?? 0;
  const counted = !!log && !log.unavailable;
  const conflictSummary = () => {
    if (!sides || !counted) return null;
    const [ours, theirs] = sides;
    if (added && !removed) return t("submodules.sideAhead", { count: added, side: theirs, other: ours });
    if (removed && !added) return t("submodules.sideAhead", { count: removed, side: ours, other: theirs });
    return t("submodules.sidesDiverge", { ours, theirs });
  };
  const summary =
    change.from && change.to
      ? same
        ? t("submodules.diffSame", { sha: short(change.to) })
        : sides
          ? conflictSummary()
          : counted
            ? removed && !added
              ? t("submodules.diffBack", { count: removed, from: short(change.from), to: short(change.to) })
              : t("submodules.diffAhead", { count: added, from: short(change.from), to: short(change.to) })
            : t("submodules.diffMoved", { from: short(change.from), to: short(change.to) })
      : change.to
        ? t("submodules.diffAdded", { sha: short(change.to) })
        : t("submodules.diffRemoved", { sha: short(change.from) });

  return (
    <div className="submodule-diff">
      <p className="submodule-diff-head">
        <Icon name="submodule" size={15} />
        <span className="kind-tag">{t("submodules.tag")}</span>
        {sides && change.from && change.to && !same && (
          <span className="mono">
            {short(change.from)} · {short(change.to)}
          </span>
        )}
        {summary && <span>{summary}</span>}
      </p>
      {change.dirty && (
        <p className="muted submodule-diff-note">
          {t("submodules.diffDirty")}
          {same && <> {t("submodules.commitFirst")}</>}
        </p>
      )}
      {error && <RetryNotice error={error} onRetry={() => setTries((n) => n + 1)} />}
      {!same && !log && !error && <p className="muted">{t("diff.loading")}</p>}
      {log?.unavailable && <p className="muted">{t(initialized ? "submodules.notFetched" : "submodules.initToSee")}</p>}
      {rows.length > 0 && initialized && <p className="muted submodule-diff-help">{t("submodules.commitsHelp")}</p>}
      {rows.length > 0 && (
        <ul
          className="submodule-commits"
          role="listbox"
          tabIndex={0}
          aria-label={t("submodules.commitsLabel", { name: sub })}
          aria-activedescendant={`${uid}-${active}`}
          onKeyDown={listKeys(rows.length, active, {
            go,
            enter: () => initialized && rows[active] && openAt(rows[active].c.sha),
            menu: () => {
              const el = document.getElementById(`${uid}-${active}`);
              if (el) openMenuBelow(el, [{ label: t("submodules.copySha"), onClick: () => copy(rows[active].c.sha) }]);
            },
          })}
        >
          {rows.map(({ c, removed }, i) => (
            <li
              key={`${removed ? "-" : "+"}${c.sha}`}
              id={`${uid}-${i}`}
              role="option"
              aria-selected={i === active}
              aria-description={removed ? t("submodules.removedCommit") : undefined}
              className={["submodule-commit", i === active ? "active" : "", removed ? "removed" : ""].filter(Boolean).join(" ")}
              onClick={() => setActive(i)}
              onDoubleClick={() => initialized && openAt(c.sha)}
              onContextMenu={(e) => openContextMenu(e, [{ label: t("submodules.copySha"), onClick: () => copy(c.sha) }])}
            >
              <span className="mono muted">{short(c.sha)}</span>
              <span className="submodule-commit-summary">{c.summary}</span>
              <span className="muted submodule-commit-author" title={c.author}>
                {c.author}
              </span>
              <time className="muted submodule-commit-when" dateTime={new Date(c.time * 1000).toISOString()} title={full(c.time)}>
                {when(c.time)}
              </time>
            </li>
          ))}
        </ul>
      )}
      {log?.truncated && <p className="muted">{t("submodules.truncated")}</p>}
      {actions && <p className="submodule-diff-actions">
        {initialized ? (
          <button type="button" className="btn sm" onClick={open}>
            {t("submodules.openTab")}
          </button>
        ) : (
          <button type="button" className="btn sm" onClick={() => void useSubmodules.getState().update(path, [sub])}>
            {t("submodules.init")}
          </button>
        )}
      </p>}
    </div>
  );
}
