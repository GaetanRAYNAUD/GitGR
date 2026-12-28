// Une release GitHub / GitLab, ouverte à la place du graphe depuis la section « Releases » :
// état, nom, tag et commit (montrés dans le graphe), auteur et date, notes en Markdown, fichiers
// joints (taille et téléchargements chez GitHub ; un clic ouvre le lien), puis les commits
// depuis le tag précédent, repliés (lus en local). « Modifier » rend nom, notes, brouillon et
// pré-version (GitHub) modifiables ; « Publier » sort un brouillon ; « Supprimer » (confirmé)
// retire la release de la forge, le tag reste.

import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { personLabel } from "../../lib/format";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { PROVIDER_NAMES } from "../../lib/providers";
import type { ReleaseDetail, ReleaseDraft, ReleaseEdit } from "../../lib/types";
import { useApp } from "../../store/app";
import { useOps } from "../../store/ops";
import { useGraph } from "../../store/graph";
import { pullCtxKey } from "../../store/pullList";
import { latestRelease, type OpenRelease, releaseKey, useReleases } from "../../store/releases";
import { Icon } from "../Icon";
import { Markdown } from "../Markdown";
import { NotesField } from "../NotesField";
import { PersonAvatar } from "../PersonAvatar";
import { formatSize } from "./BinaryPreview";
import { CommitText } from "./CommitText";
import { useEscape, useReturnFocus } from "./DiffBody";
import { BackButton } from "./DiffView";
import { confirmAction, ctrlEnter, RetryNotice, useCommitWhen } from "./viewKit";
import { useRefreshHint, useViewRefresh } from "../../lib/viewRefresh";

/** Modification en cours avec des changements (quitter la vue demande confirmation). */
const releaseEditing = { dirty: false };

export function ReleaseView({ path, open }: { path: string; open: OpenRelease }) {
  const { t, i18n } = useTranslation();
  const { ctx, id } = open;
  const sectionRef = useRef<HTMLElement>(null);
  const returnFocus = useReturnFocus(sectionRef);
  const close = useReleases((s) => s.close);
  const back = useCallback(async () => {
    if (releaseEditing.dirty && !(await confirmAction(t("prv.leaveEditTitle"), t("prv.leaveEditBody"), t("prv.leaveEditOk"), true))) return;
    releaseEditing.dirty = false;
    returnFocus();
    close(path);
  }, [close, path, returnFocus, t]);
  const onBack = useCallback(() => void back(), [back]);
  useEscape(onBack);
  const entry = useReleases((s) => s.details[releaseKey(ctx, id)]);
  const list = useReleases((s) => s.lists[pullCtxKey(ctx)]?.list);
  const d = entry?.detail;
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { when, full } = useCommitWhen();
  const provider = PROVIDER_NAMES[ctx.kind];
  const github = ctx.kind === "github";
  const name = d?.name ?? open.name;
  const tag = d?.tag ?? open.tag;
  const latest = !!d && !!list && latestRelease(list)?.id === d.id;
  const tagRef = useGraph((s) => s.graphs[path]?.refs?.refs.find((r) => r.kind === "tag" && r.short === tag));
  const reload = () => void useReleases.getState().loadDetail(ctx, id);
  useViewRefresh(reload);
  const refreshHint = useRefreshHint(t("releaseView.refresh"));

  /** La vue s'en va : le graphe montre le commit. */
  const reveal = (sha: string) => {
    returnFocus();
    close(path);
    void useGraph.getState().reveal(path, sha);
  };

  const save = async (name: string, edit: ReleaseEdit) => {
    if (busy) return false;
    setBusy(name);
    setError(null);
    try {
      const detail = await api.updateRelease(ctx.kind, ctx.url, ctx.account, ctx.repo, id, edit);
      useReleases.getState().setDetail(ctx, detail);
      return true;
    } catch (e) {
      setError(errorCode(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const publish = async () => {
    if (!d || busy) return;
    if (!(await confirmAction(t("releaseView.publishConfirmTitle", { name: d.name }), t("releaseView.publishConfirmBody", { provider }), t("releaseView.publish")))) return;
    if (await save("publish", { name: d.name, body: d.body, draft: false, prerelease: d.prerelease })) useApp.getState().notify(t("releaseView.published", { name: d.name }));
  };
  const remove = async () => {
    if (!d || busy) return;
    if (!(await confirmAction(t("releaseView.deleteConfirmTitle", { name: d.name }), t("releaseView.deleteConfirmBody", { provider, tag: d.tag }), t("releaseView.delete"), true))) return;
    setBusy("delete");
    setError(null);
    try {
      await api.deleteRelease(ctx.kind, ctx.url, ctx.account, ctx.repo, id);
      // La vue s'en va : le focus revient d'où on l'avait ouverte.
      returnFocus();
      useReleases.getState().forget(path, ctx, id);
      useApp.getState().notify(t("releaseView.deleted", { name: d.name }));
    } catch (e) {
      // Déjà supprimée ailleurs : retirée ici aussi.
      if (errorCode(e) === "release_not_found") {
        returnFocus();
        useReleases.getState().forget(path, ctx, id);
      } else setError(errorCode(e));
    } finally {
      setBusy(null);
    }
  };

  const state = d ? (latest ? "latest" : d.state) : null;
  const units: [string, string, string] = [t("binary.bytes"), t("binary.kb"), t("binary.mb")];
  const files = d?.assets.filter((a) => !a.source) ?? [];
  const sources = d?.assets.filter((a) => a.source) ?? [];
  const text = (v: string, k: number) => <CommitText key={k} path={path} text={v} />;
  const by = d?.author ? personLabel(d.author) : undefined;
  const assetKeys = useRoving();

  return (
    <section ref={sectionRef} className="pull-view release-view" aria-label={t("releaseView.label", { name })}>
      <header className="diff-head pull-view-head">
        <BackButton onClick={back} />
        {state && (
          <span className={`pull-state release-pill ${state}`}>
            <Icon name="tag" size={12} />
            {t(`releaseView.state.${state}`)}
          </span>
        )}
        <span className="pull-view-title" title={name}>
          {name}
        </span>
        <button className={entry?.loading ? "icon-btn running" : "icon-btn"} aria-label={t("releaseView.refresh")} {...refreshHint} onClick={reload}>
          <Icon name="fetch" size={14} />
        </button>
        {d && (
          <button className="icon-btn" aria-label={t("pr.copy")} title={t("pr.copy")} onClick={() => void navigator.clipboard?.writeText(d.url).catch(() => {})}>
            <Icon name="copy" size={14} />
          </button>
        )}
        {d && (
          <button className="icon-btn" aria-label={t("issues.openForge", { provider })} title={t("issues.openForge", { provider })} onClick={() => void api.openUrl(d.url).catch(() => {})}>
            <Icon name="external" size={14} />
          </button>
        )}
      </header>
      {entry?.error && (
        <RetryNotice error={entry.error} onRetry={reload}>
          {entry.error === "release_not_found" && (
            <button className="link notice-action" onClick={() => useReleases.getState().forget(path, ctx, id)}>
              {t("releaseView.forget")}
            </button>
          )}
        </RetryNotice>
      )}
      {!d && !entry?.error && (
        <p className="side-empty release-loading" role="status">
          {t("details.loading")}
        </p>
      )}
      {d && editing && (
        <div className="issue-body">
          <ReleaseEditForm
            d={d}
            github={github}
            busy={busy === "edit"}
            error={error}
            onCancel={() => {
              setEditing(false);
              setError(null);
            }}
            onSave={async (edit) => {
              if (await save("edit", edit)) setEditing(false);
            }}
          />
        </div>
      )}
      {d && !editing && (
        <div className="issue-body">
          <div className="pull-view-meta">
            {d.author && <PersonAvatar ctx={{ kind: ctx.kind, url: ctx.url, account: ctx.account }} person={d.author} size={16} />}
            {d.at !== null && (
              <span title={full(d.at)}>
                {by ? t(`releaseView.by.${d.state === "draft" ? "draft" : "published"}`, { name: by, when: when(d.at) }) : t(`releaseView.at.${d.state === "draft" ? "draft" : "published"}`, { when: when(d.at) })}
              </span>
            )}
            {tagRef ? (
              <button type="button" className="issue-link mono" title={t("releases.showTag", { tag })} onClick={() => reveal(tagRef.target)}>
                <Icon name="tag" size={12} />
                {tag}
              </button>
            ) : (
              <span className="release-tag-missing" title={t("releases.tagMissing", { tag })}>
                <Icon name="tag" size={12} />
                <span className="mono">{tag}</span>
                <span>{t("releaseView.tagMissingShort")}</span>
              </span>
            )}
            {tagRef ? (
              <button type="button" className="issue-link mono" title={t("releaseView.showCommit")} onClick={() => reveal(tagRef.target)}>
                <Icon name="commit" size={12} />
                {tagRef.target.slice(0, 7)}
              </button>
            ) : (
              d.commit && (
                <span className="release-tag-missing mono" title={d.commit}>
                  <Icon name="commit" size={12} />
                  {d.commit.slice(0, 7)}
                </span>
              )
            )}
          </div>
          <div className="issue-actions">
            <button ref={editRef} className="btn sm" aria-disabled={!!busy || undefined} onClick={() => !busy && setEditing(true)}>
              {t("releaseView.edit")}
            </button>
            {d.state === "draft" && (
              <button className="btn sm" aria-disabled={!!busy || undefined} onClick={() => void publish()}>
                {busy === "publish" ? t("releaseView.publishing") : t("releaseView.publish")}
              </button>
            )}
            <button className="btn sm danger-text issue-delete" aria-disabled={!!busy || undefined} title={t("releaseView.deleteHint", { provider })} onClick={() => void remove()}>
              {busy === "delete" ? t("releaseView.deleting") : t("releaseView.delete")}
            </button>
          </div>
          {error && (
            <p className="notice error issue-error" role="alert">
              <Icon name="alert" size={14} />
              <span>{errorMessage(t, error)}</span>
            </p>
          )}
          <div className="issue-desc release-desc">
            <h3 className="release-block-h">{t("releaseView.notes")}</h3>
            <Markdown text={d.body} className="pull-text issue-text" empty={<p className="muted release-no-notes">{t("releaseView.noNotes")}</p>} renderText={text} />
          </div>
          <div className="release-block">
            <h3 className="release-block-h">
              {t("releaseView.assets")}
              <span className="section-count">{files.length}</span>
            </h3>
            {files.length === 0 && <p className="muted release-block-empty">{t(sources.length ? "releaseView.onlySources" : "releaseView.noAssets")}</p>}
            {[...files, ...sources].length > 0 && (
              <ul className="release-assets" aria-label={t("releaseView.assets")} onKeyDown={assetKeys.onKeyDown}>
                {[...files, ...sources].map((a, i) => (
                  <li key={a.url}>
                    <button
                      type="button"
                      className={a.source ? "release-asset source" : "release-asset"}
                      title={t("releaseView.assetHint", { url: a.url })}
                      aria-label={[
                        a.source ? t("releaseView.source", { name: a.name.slice(tag.length + 1) }) : a.name,
                        a.size !== null ? formatSize(a.size, i18n.language, units) : null,
                        a.downloads !== null ? t("releaseView.downloads", { count: a.downloads, n: a.downloads.toLocaleString(i18n.language) }) : null,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                      {...assetKeys.item(i)}
                      onClick={() => void api.openUrl(a.url).catch(() => {})}
                    >
                      <Icon name={a.source ? "folder" : "file"} size={13} />
                      <span className={a.source ? "release-asset-name" : "release-asset-name mono"}>{a.source ? t("releaseView.source", { name: a.name.slice(tag.length + 1) }) : a.name}</span>
                      <span className="release-asset-size">{a.size !== null ? formatSize(a.size, i18n.language, units) : ""}</span>
                      <span className="release-asset-dl">{a.downloads !== null ? t("releaseView.downloads", { count: a.downloads, n: a.downloads.toLocaleString(i18n.language) }) : ""}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <ReleaseCommits path={path} tag={tag} local={!!tagRef} onReveal={reveal} />
        </div>
      )}
    </section>
  );
}

/** Commits du tag précédent à ce tag, lus en local, repliés d'office. */
function ReleaseCommits({ path, tag, local, onReveal }: { path: string; tag: string; local: boolean; onReveal: (sha: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ tag: string; data?: ReleaseDraft; error?: string } | null>(null);
  useEffect(() => {
    if (!local) return;
    let live = true;
    api
      .releaseDraft(path, tag)
      .then((data) => live && setDraft({ tag, data }))
      .catch((e) => live && setDraft({ tag, error: errorCode(e) }));
    return () => {
      live = false;
    };
  }, [path, tag, local]);
  const keys = useRoving();
  const fetching = useOps((s) => !!s.running[path]);
  if (!local || (draft?.tag === tag && draft.error)) {
    return (
      <div className="release-block">
        <h3 className="release-block-h">{t("releaseView.commits")}</h3>
        <p className="muted release-block-empty">
          {local ? t("releaseView.commitsError", { error: errorMessage(t, draft?.error ?? "") }) : t("releaseView.commitsNoTag", { tag })}{" "}
          {!local && (
            <button type="button" className="link" aria-disabled={fetching || undefined} title={fetching ? t("releaseView.otherOp") : undefined} onClick={() => !fetching && void useOps.getState().fetch(path)}>
              {t("releaseView.fetchTags")}
            </button>
          )}
        </p>
      </div>
    );
  }
  const data = draft?.tag === tag ? draft.data : undefined;
  const empty = !data || data.commits.length === 0;
  const label = !data
    ? t("release.loading")
    : data.previous
      ? t("releaseView.commitsSince", { count: data.commits.length, previous: data.previous })
      : t("releaseView.commitsFirst", { count: data.commits.length });
  return (
    <div className="release-block">
      <h3 className="release-block-h release-fold-h">
        <button type="button" className="release-fold" aria-expanded={open} aria-controls={`release-commits-${tag}`} aria-disabled={empty || undefined} onClick={() => !empty && setOpen((o) => !o)}>
          <Icon name="chevron" size={13} className={open ? "chev" : "chev closed"} />
          {label}
        </button>
      </h3>
      {open && data && (
        <ul id={`release-commits-${tag}`} className="release-commits" onKeyDown={keys.onKeyDown}>
          {data.commits.map((c, i) => (
            <li key={c.sha}>
              <button type="button" className="release-commit" title={t("releaseView.showCommit")} {...keys.item(i)} onClick={() => onReveal(c.sha)}>
                <span className="mono release-commit-sha">{c.sha.slice(0, 7)}</span>
                <span className="release-commit-subject">{c.subject}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Nom, notes, brouillon et pré-version (GitHub) de la release, enregistrés d'un bloc. */
function ReleaseEditForm({ d, github, busy, error, onCancel, onSave }: { d: ReleaseDetail; github: boolean; busy: boolean; error: string | null; onCancel: () => void; onSave: (edit: ReleaseEdit) => void }) {
  const { t } = useTranslation();
  // Nom égal au tag : la forge n'en a pas, le champ reste vide.
  const initialName = d.name === d.tag ? "" : d.name;
  const [name, setName] = useState(initialName);
  const [body, setBody] = useState(d.body);
  const [draft, setDraft] = useState(d.state === "draft");
  const [prerelease, setPrerelease] = useState(d.prerelease);
  const dirty = name !== initialName || body !== d.body || draft !== (d.state === "draft") || prerelease !== d.prerelease;
  useEffect(() => {
    releaseEditing.dirty = dirty;
  }, [dirty]);
  useEffect(
    () => () => {
      releaseEditing.dirty = false;
    },
    [],
  );
  const cancel = async () => {
    if (dirty && !(await confirmAction(t("prv.leaveEditTitle"), t("prv.leaveEditBody"), t("prv.leaveEditOk"), true))) return;
    onCancel();
  };
  const save = () => {
    // Nom effacé : celui du tag, comme la forge l'affiche.
    if (!busy) onSave({ name: name.trim() || d.tag, body, draft, prerelease });
  };
  return (
    <form
      className="pull-card pull-edit issue-edit"
      aria-label={t("releaseView.editLabel", { name: d.name })}
      onKeyDown={(e) => {
        // Échap annule la modification (avec confirmation), pas toute la vue.
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          void cancel();
        }
        ctrlEnter(save)(e);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label className="input-field">
        <span>{t("release.name")}</span>
        <input value={name} placeholder={d.tag} onChange={(e) => setName(e.target.value)} readOnly={busy} autoFocus autoComplete="off" />
      </label>
      <NotesField label={t("release.notesLabel")} className="pf-input pull-body" rows={14} value={body} onChange={setBody} readOnly={busy} />
      {github && (
        <div className="release-checks">
          <label className="menu-check">
            <input type="checkbox" checked={draft} disabled={busy} onChange={(e) => setDraft(e.target.checked)} />
            {t("releaseView.draftField")}
          </label>
          <label className="menu-check">
            <input type="checkbox" checked={prerelease} disabled={busy} onChange={(e) => setPrerelease(e.target.checked)} />
            {t("release.prerelease")}
          </label>
        </div>
      )}
      {error && (
        <p className="input-error" role="alert">
          {errorMessage(t, error)}
        </p>
      )}
      <div className="pull-compose-actions">
        <span className="muted">{t("releaseView.saveKeys")}</span>
        <span className="status-spacer" />
        <button type="button" className="btn" onClick={() => void cancel()} disabled={busy}>
          {t("confirm.cancel")}
        </button>
        <button type="submit" className="btn primary" aria-disabled={busy || undefined} aria-keyshortcuts="Control+Enter" title={t("pr.submitKeys")}>
          {busy ? t("prv.saving") : t("prv.save")}
        </button>
      </div>
    </form>
  );
}

/** Une liste de boutons, un seul arrêt de Tab : ↑ / ↓, Début / Fin s'y déplacent. */
function useRoving() {
  const [active, setActive] = useState(0);
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > li > button")];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const next = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (next === null || next < 0 || next >= items.length) return;
    e.preventDefault();
    items[next].focus();
  };
  return { onKeyDown, item: (i: number) => ({ tabIndex: i === active ? 0 : -1, onFocus: () => setActive(i) }) };
}
