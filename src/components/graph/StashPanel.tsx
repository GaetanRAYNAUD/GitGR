// Panneau de droite quand un stash est sélectionné (dans le graphe ou la section « Stashes ») :
// comme pour un commit, le graphe reste au milieu ; ici son message, d'où il part, de quoi
// l'appliquer / le pop / le supprimer (et le reste de son menu : branche, renommer… par
// « Plus d'actions » ou un clic droit sur l'en-tête), et ses fichiers (suivis, puis non suivis
// mis de côté avec lui, marqués en permanence). Un fichier s'ouvre dans le diff, à la place du
// graphe, comme ceux d'un commit.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { EMPTY_TREE, stashLabel } from "../../lib/stashes";
import type { FileChange, StashChanges, StashEntry } from "../../lib/types";
import { useApp } from "../../store/app";
import { useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { useLostView } from "../../store/range";
import { openContextMenu, openMenuBelow } from "../ContextMenu";
import { Icon } from "../Icon";
import { ChangeCounts, FileList, FileViewToggle } from "./FileList";
import { fileMenu } from "./menus";
import { stashMenu } from "./StashesSection";
import { RetryNotice, useCommitWhen } from "./viewKit";

type StashFile = FileChange & { untracked?: boolean };

/** `lost` : stash retiré de la pile, montré par « Travail perdu », qui porte ses actions. */
export function StashPanel({ path, entry, lost = false }: { path: string; entry: StashEntry; lost?: boolean }) {
  const { t } = useTranslation();
  const { when, full: fullDate } = useCommitWhen();
  const fileView = useApp((s) => s.settings.fileView ?? "list");
  const running = useOps((s) => !!s.running[path]);
  const diff = useGraph((s) => s.diffs[path]);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<{ sha: string; changes: StashChanges } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    api.stashChanges(path, entry.sha).then(
      (changes) => live && setData({ sha: entry.sha, changes }),
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [path, entry.sha, reload]);

  const changes = data?.sha === entry.sha ? data.changes : null;
  const files = useMemo<StashFile[]>(
    () => (changes ? [...changes.files, ...changes.untrackedFiles.map((f) => ({ ...f, untracked: true }))] : []),
    [changes],
  );
  // Diff d'un fichier : par rapport au commit de départ ; un non suivi, depuis l'arbre vide.
  const open = (f: StashFile) => {
    if (f.untracked && changes?.untracked) void useGraph.getState().openDiff(path, changes.untracked, f, EMPTY_TREE);
    else void useGraph.getState().openDiff(path, entry.sha, f);
  };
  const isOpen = (f: StashFile) =>
    !!diff && diff.file.path === f.path && (f.untracked ? diff.sha === changes?.untracked : diff.sha === entry.sha && !diff.base);

  const ops = useOps.getState();
  const { text, branch } = stashLabel(entry.message);
  const busy = running ? t("repo.busy") : undefined;
  const untrackedCount = changes?.untrackedFiles.length ?? 0;
  const notFound = () => useApp.getState().notify(t("sidebar.notFound"));
  const menu = () => stashMenu(t, path, entry, notFound);

  return (
    <>
      <div className="details-head stash-panel-head" onContextMenu={(e) => !lost && openContextMenu(e, menu())}>
        <p className="eyebrow">
          <Icon name="stash" size={13} /> {t(lost ? "lost.stashTitle" : "stashes.panelTitle")}
        </p>
        <h2 className="details-subject">{text}</h2>
        <div className="stash-panel-meta muted">
          {branch && <span>{t("stashes.onBranch", { branch })}</span>}
          <time dateTime={new Date(entry.time * 1000).toISOString()} title={fullDate(entry.time)}>
            {when(entry.time)}
          </time>
          <span>
            {t("stashes.from")}{" "}
            <button
              type="button"
              className="link mono"
              title={t("stashes.showBase")}
              aria-label={t("stashes.baseLabel", { sha: entry.base.slice(0, 7) })}
              onClick={() => void useGraph.getState().reveal(path, entry.base).then((ok) => (ok ? lost && useLostView.getState().close(path) : notFound()))}
            >
              {entry.base.slice(0, 7)}
            </button>
          </span>
        </div>
        {/* Pendant une commande : focalisables, la raison lue ; le clic ne fait rien. */}
        {!lost && (
          <div className="stash-panel-actions">
            <button type="button" className="btn sm primary" aria-disabled={running || undefined} aria-description={busy} title={busy ?? t("stashes.pop")} onClick={() => !running && void ops.applyStash(path, entry.sha, true)}>
              {t("stashes.popShort")}
            </button>
            <button type="button" className="btn sm" aria-disabled={running || undefined} aria-description={busy} title={busy ?? t("stashes.apply")} onClick={() => !running && void ops.applyStash(path, entry.sha, false)}>
              {t("stashes.applyShort")}
            </button>
            <button type="button" className="btn sm danger-text" aria-disabled={running || undefined} aria-description={busy} title={busy} onClick={() => !running && void ops.dropStash(path, entry.sha, text)}>
              {t("stashes.drop")}
            </button>
            <button type="button" className="icon-btn" aria-haspopup="menu" aria-label={t("stashes.more")} title={t("stashes.more")} onClick={(e) => openMenuBelow(e.currentTarget, menu())}>
              <Icon name="more" size={14} />
            </button>
          </div>
        )}
      </div>

      {files.length > 0 && (
        <div className="section-h">
          <span className="section-h-label">{t("details.files", { count: files.length })}</span>
          {untrackedCount > 0 && <span className="muted section-h-note">{t("stashes.ofWhichUntracked", { count: untrackedCount })}</span>}
          <ChangeCounts files={files} />
          <FileViewToggle />
        </div>
      )}
      {error && <RetryNotice error={error} onRetry={() => setReload((n) => n + 1)} />}
      {!changes && !error && (
        <p className="details-note muted" role="status">
          {t("prv.loading")}
        </p>
      )}
      {changes && files.length === 0 && <p className="details-note muted">{t("stashes.noFiles")}</p>}
      {changes && files.length > 0 && (
        <FileList
          repo={path}
          files={files}
          view={fileView}
          label={t("details.files", { count: files.length })}
          isActive={isOpen}
          onOpen={open}
          onContextMenu={(e, f) =>
            openContextMenu(
              e,
              [
                // Le fichier seul, sans réappliquer le stash (pas un fichier que le stash supprime) ;
                // seulement depuis la pile : un stash supprimé y est d'abord remis.
                ...(lost
                  ? []
                  : [
                      {
                        label: t("stashes.restoreFile"),
                        disabled: !!running || f.status === "D",
                        title: f.status === "D" ? t("stashes.restoreDeleted") : busy,
                        onClick: () => void ops.restoreFromStash(path, entry.sha, f.path, !!f.untracked),
                      },
                      "sep" as const,
                    ]),
                ...fileMenu(t, path, f.path, {
                  change: f,
                  load: () => (f.untracked ? api.rangeDiff(path, EMPTY_TREE, changes.untracked!, f.path, f.oldPath) : api.rangeDiff(path, changes.base, changes.tip, f.path, f.oldPath)),
                }),
              ],
            )
          }
          describe={(f) => (f.untracked ? t("stashes.untracked") : null)}
          actions={(f) => (f.untracked ? <span className="side-meta file-tag">{t("stashes.untracked")}</span> : null)}
        />
      )}
    </>
  );
}
