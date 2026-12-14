// Fenêtre « Créer la release » d'un tag (clic droit sur un tag) : forge du remote, nom, notes
// tirées des commits depuis le tag précédent (modifiables), brouillon / pré-version (GitHub ;
// GitLab publie tout de suite, et le dit), tag poussé d'abord. Créée avec le compte du profil
// du remote, toujours affiché. Le bouton dit ce qui va se passer (publier / enregistrer le
// brouillon).

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { api, errorCode } from "../lib/api";
import type { ReleaseSummary } from "../lib/types";
import { errorMessage } from "../lib/errors";
import { trapTab } from "../lib/focusTrap";
import { releaseNotes } from "../lib/releases";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { useApp } from "../store/app";
import { useOps } from "../store/ops";
import { accountLogin, type PullContext, usePullContexts } from "../store/pullList";
import { useDialogs } from "../store/dialogs";
import { useProfiles } from "../store/profiles";
import { Icon } from "./Icon";
import { NotesField } from "./NotesField";
import { Picker } from "./Picker";

export const useReleaseDialog = create<{ open: { path: string; tag: string } | null; show(path: string, tag: string): void; hide(): void }>((set) => ({
  open: null,
  show: (path, tag) => set({ open: { path, tag } }),
  hide: () => set({ open: null }),
}));

export function ReleaseDialogHost() {
  const open = useReleaseDialog((s) => s.open);
  return open ? <ReleaseDialog key={`${open.path}|${open.tag}`} path={open.path} tag={open.tag} /> : null;
}

const FORGE = { github: "GitHub", gitlab: "GitLab" } as const;

function ReleaseDialog({ path, tag }: { path: string; tag: string }) {
  const { t } = useTranslation();
  const hide = useReleaseDialog((s) => s.hide);
  const ref = useRef<HTMLFormElement>(null);
  const contexts = usePullContexts(path);
  const [ctxKey, setCtxKey] = useState<string | null>(null);
  const ctx: PullContext | undefined = contexts.find((c) => c.remote === ctxKey) ?? contexts.find((c) => c.remote === "origin") ?? contexts[0];
  const [name, setName] = useState(tag);
  const [notes, setNotes] = useState<string | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
  const [draft, setDraft] = useState(false);
  const [prerelease, setPrerelease] = useState(false);
  const [pushFirst, setPushFirst] = useState(true);
  /** Case « Pousser d'abord » touchée : la vérification du remote ne la change plus. */
  const pushTouched = useRef(false);
  /** Le tag sur le remote choisi (`null` : pas encore lu, ou illisible). */
  const [onRemote, setOnRemote] = useState<"absent" | "same" | "other" | null>(null);
  /** Release du même tag déjà sur la forge. */
  const [existing, setExisting] = useState<ReleaseSummary | null>(null);
  /** Étape en cours : tag poussé, puis release créée. */
  const [busy, setBusy] = useState<"push" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const touched = useRef(false);

  // Une saisie commencée n'est pas jetée par un clic à côté : Échap demande d'abord.
  const cancel = async () => {
    // Une confirmation déjà ouverte (Échap l'a demandée) : Échap la ferme, pas une deuxième.
    if (busy || useDialogs.getState().current) return;
    if (touched.current) {
      const ok = await useDialogs.getState().choose({
        title: t("release.discardTitle"),
        body: t("release.discardBody"),
        choices: [{ id: "discard", label: t("release.discard"), danger: true }],
      });
      if (ok !== "discard") return;
    }
    hide();
  };
  useDismiss(ref, true, () => void cancel(), () => {});
  useRestoreFocus();

  useEffect(() => {
    let live = true;
    api.releaseDraft(path, tag).then(
      (d) => {
        if (!live) return;
        setPrevious(d.previous);
        setNotes(
          releaseNotes(
            d.commits,
            {
              feat: t("release.notes.feat"),
              fix: t("release.notes.fix"),
              other: t("release.notes.other"),
              breaking: t("release.notes.breaking"),
              pullRequests: t("release.notes.pullRequests"),
              mergeRequests: t("release.notes.mergeRequests"),
              scopeSep: t("release.notes.scopeSep"),
            },
            d.pulls,
          ),
        );
      },
      (e) => live && (setNotes(""), setError(errorCode(e))),
    );
    return () => {
      live = false;
    };
  }, [path, tag, t]);

  // Le tag déjà sur le remote : « Pousser d'abord » décochée d'office (sinon cochée).
  const remoteName = ctx?.remote ?? null;
  useEffect(() => {
    setOnRemote(null);
    if (!remoteName) return;
    let live = true;
    api.remoteTag(path, remoteName, tag).then(
      (state) => {
        if (!live) return;
        setOnRemote(state);
        if (!pushTouched.current) setPushFirst(state === "absent");
      },
      () => live && setOnRemote(null),
    );
    return () => {
      live = false;
    };
  }, [path, remoteName, tag]);
  // Une release de ce tag existe déjà sur la forge : dite avant l'envoi, avec son lien.
  const ctxKind = ctx?.kind;
  const ctxUrl = ctx?.url;
  const ctxAccount = ctx?.account ?? null;
  const ctxRepo = ctx?.repo;
  useEffect(() => {
    // Autre forge (ou sans compte) : la release vue sur la précédente ne compte plus.
    setExisting(null);
    if (!ctxKind || !ctxUrl || !ctxRepo || !ctxAccount) return;
    let live = true;
    api.listReleases(ctxKind, ctxUrl, ctxAccount, ctxRepo).then(
      (list) => live && setExisting(list.find((r) => r.tag === tag) ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [ctxKind, ctxUrl, ctxAccount, ctxRepo, tag]);

  const why = !ctx
    ? t("release.noForge")
    : !ctx.account
      ? t("release.noAccount", { remote: ctx.remote })
      : existing
        ? t("release.exists", { tag })
        : notes === null
        ? t("release.loading")
        : !name.trim()
          ? t("release.nameMissing")
          : null;
  const ready = !why && !busy;
  // Brouillon et pré-version : seulement sur GitHub (cachés, et pas envoyés, ailleurs).
  const github = ctx?.kind === "github";
  const asDraft = github && draft;

  const submit = async () => {
    if (!ready || !ctx) return;
    setError(null);
    if (pushFirst) {
      setBusy("push");
      if (!(await useOps.getState().pushTag(path, tag, ctx.remote))) {
        setError("release_push_failed");
        setBusy(null);
        return;
      }
    }
    setBusy("create");
    try {
      const r = await api.createRelease(ctx.kind, ctx.url, ctx.account, { repo: ctx.repo, tag, name: name.trim(), body: notes ?? "", draft: asDraft, prerelease: github && prerelease });
      hide();
      const open = r.url ? [{ label: t("release.open"), onClick: () => void api.openUrl(r.url) }] : undefined;
      useApp.getState().notify(t(asDraft ? "release.savedDraft" : "release.created", { tag }), false, open);
      // Un avertissement de la forge : à part, pour qu'un succès n'ait pas l'air d'une erreur.
      const warn = r.warnings.map((w) => t(`release.warnings.${w}`)).join(" ");
      if (warn) useApp.getState().notify(warn, true);
    } catch (e) {
      setError(errorCode(e));
      setBusy(null);
    }
  };

  return (
    <div className="overlay">
      <form
        ref={ref}
        className="dialog input-dialog release-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="release-title"
        onKeyDown={(e) => {
          trapTab(e, ref.current);
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void submit();
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="release-title">{t("release.title", { tag })}</h2>
        <p className="muted dialog-sub">{previous ? t("release.since", { previous }) : notes === null ? " " : t("release.first")}</p>

        {contexts.length > 1 && ctx && (
          <div className="input-field">
            <span>{t("release.forge")}</span>
            <Picker
              label={t("release.forge")}
              disabled={!!busy}
              items={() =>
                contexts.map((c) => ({
                  label: [c.remote, FORGE[c.kind], c.repo, c.account && t("release.as", { login: accountLogin(c.account) })].filter(Boolean).join(" · "),
                  checked: c.remote === ctx.remote,
                  onClick: () => setCtxKey(c.remote),
                }))
              }
            >
              <Icon name={ctx.kind} size={15} />
              <span className="picker-text">{`${ctx.remote} · ${ctx.repo}`}</span>
            </Picker>
          </div>
        )}
        {ctx && (
          <p className="account-hint dialog-as">
            <Icon name={ctx.kind} size={14} /> {t("release.on", { forge: FORGE[ctx.kind], repo: ctx.repo })}
            {ctx.account ? (
              <span className="muted"> · {t("release.as", { login: accountLogin(ctx.account) })}</span>
            ) : (
              <>
                {" "}
                <button type="button" className="link" onClick={() => useProfiles.getState().openPage()}>
                  {t("pr.manageAccounts")}
                </button>
              </>
            )}
          </p>
        )}

        <label className="input-field">
          <span>{t("release.name")}</span>
          <input
            autoFocus
            type="text"
            value={name}
            disabled={!!busy}
            onChange={(e) => {
              setName(e.target.value);
              touched.current = true;
            }}
          />
        </label>
        <NotesField
          label={t("release.notesLabel")}
          className="pf-input release-notes mono"
          rows={12}
          value={notes ?? ""}
          disabled={!!busy || notes === null}
          aria-busy={notes === null || undefined}
          placeholder={notes === null ? t("release.loading") : t("release.notesEmpty")}
          onChange={(v) => {
            setNotes(v);
            touched.current = true;
          }}
        />
        {github ? (
          <div className="release-checks">
            <label className="menu-check">
              <input type="checkbox" checked={draft} disabled={!!busy} onChange={(e) => setDraft(e.target.checked)} />
              {t("release.draft")}
            </label>
            <label className="menu-check">
              <input type="checkbox" checked={prerelease} disabled={!!busy} onChange={(e) => setPrerelease(e.target.checked)} />
              {t("release.prerelease")}
            </label>
          </div>
        ) : (
          ctx && <p className="account-hint">{t("release.publicNow", { forge: FORGE[ctx.kind] })}</p>
        )}
        {ctx && (
          <label className="menu-check">
            <input
              type="checkbox"
              checked={pushFirst}
              disabled={!!busy}
              onChange={(e) => {
                pushTouched.current = true;
                setPushFirst(e.target.checked);
              }}
            />
            {t("release.pushFirst", { tag, remote: ctx.remote })}
          </label>
        )}
        {ctx && onRemote && onRemote !== "absent" && (
          <p className="account-hint">{t(onRemote === "same" ? "release.tagOnRemote" : "release.tagOtherOnRemote", { tag, remote: ctx.remote })}</p>
        )}
        {existing && (
          <p className="input-error" role="alert">
            {t("release.existsLong", { tag })}{" "}
            {existing.url && (
              <button type="button" className="link" onClick={() => void api.openUrl(existing.url)}>
                {t("release.open")}
              </button>
            )}
          </p>
        )}
        {error && (
          <p className="input-error" role="alert">
            {errorMessage(t, error)}
          </p>
        )}
        <p className="visually-hidden" role="status">
          {busy === "push" ? t("release.pushing", { tag }) : busy === "create" ? t("release.creating") : ""}
        </p>
        <div className="dialog-actions">
          {why && (
            <span id="release-why" className="dialog-why">
              {why}
            </span>
          )}
          <button type="button" className="btn" onClick={() => void cancel()} disabled={!!busy}>
            {t("confirm.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={!ready} aria-describedby={why ? "release-why" : undefined} aria-keyshortcuts="Control+Enter" title={t("pr.submitKeys")}>
            {busy === "push" ? t("release.pushing", { tag }) : busy === "create" ? t("release.creating") : t(asDraft ? "release.saveDraft" : "release.publish")}
          </button>
        </div>
      </form>
    </div>
  );
}
