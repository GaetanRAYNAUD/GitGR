// Fenêtre « Nouvelle issue » (bouton + de la section Issues, palette) : sur quelle forge (un
// remote GitHub / GitLab du dépôt, avec le compte qui la crée), titre, modèle du dépôt,
// description (Markdown), assignés et étiquettes. Créée, sa vue s'ouvre à la place du graphe.
//
// Une saisie en cours n'est pas perdue par mégarde : un clic à côté ne ferme pas, Échap demande
// d'abord confirmation. Ctrl+Entrée crée, Tab reste dans la fenêtre.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { trapTab } from "../lib/focusTrap";
import { PROVIDER_NAMES } from "../lib/providers";
import type { IssueTemplate } from "../lib/types";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { useApp } from "../store/app";
import { useDialogs } from "../store/dialogs";
import { listKey, useIssueDialog, useIssues } from "../store/issues";
import { accountLogin, pullCtxKey, usePullContexts, type PullContext } from "../store/pullList";
import { useProfiles } from "../store/profiles";
import { Icon } from "./Icon";
import { useIssuePicks } from "./issuePicks";
import { MultiPicker } from "./MultiPicker";
import { Picker } from "./Picker";

export function IssueDialogHost() {
  const open = useIssueDialog((s) => s.open);
  return open ? <IssueDialog key={open.id} path={open.path} remote={open.remote} /> : null;
}

/** Après la création : listes déjà lues relues, vue de l'issue ouverte, message avec le lien. */
function announce(t: TFunction, path: string, ctx: PullContext, number: number, url: string) {
  const { lists, ensure, show } = useIssues.getState();
  for (const f of ["all", "mine", "mentioned"] as const) if (lists[listKey(ctx, f)]) void ensure(ctx, f, true);
  show(path, ctx, number);
  useApp.getState().notify(t("issues.created", { number }), false, [
    { label: t("issues.openForge"), onClick: () => void api.openUrl(url).catch(() => {}) },
    { label: t("pr.copy"), keep: true, onClick: () => void navigator.clipboard?.writeText(url).catch(() => {}) },
  ]);
}

function IssueDialog({ path, remote }: { path: string; remote: string | null }) {
  const { t } = useTranslation();
  const close = useIssueDialog((s) => s.close);
  const contexts = usePullContexts(path);
  const ref = useRef<HTMLFormElement>(null);
  const [ctxKey, setCtxKey] = useState<string | null>(null);
  // Le remote demandé, sinon le premier avec un compte, sinon le premier.
  const ctx = contexts.find((c) => pullCtxKey(c) === ctxKey) ?? contexts.find((c) => c.remote === remote) ?? contexts.find((c) => c.account) ?? contexts[0] ?? null;
  const me = accountLogin(ctx?.account ?? null);

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [labels, setLabels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picks = useIssuePicks(ctx?.account ? ctx : null);

  // Modèles du dépôt, relus quand la forge change.
  const [templates, setTemplates] = useState<IssueTemplate[]>([]);
  const [templateName, setTemplateName] = useState<string | null>(null);
  const bodyEdited = useRef(false);
  const kind = ctx?.kind ?? null;
  const ctxRemote = ctx?.remote ?? null;
  useEffect(() => {
    setTemplates([]);
    if (!kind) return;
    let live = true;
    api.issueTemplates(path, kind, ctxRemote).then(
      (list) => live && setTemplates(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path, kind, ctxRemote]);
  /** Titre posé par le modèle précédent (remplacé par le suivant tant qu'on n'y a pas touché). */
  const templateTitle = useRef("");
  const useTemplate = async (tpl: IssueTemplate) => {
    if (bodyEdited.current && body.trim()) {
      const ok = await useDialogs.getState().choose({
        title: t("pr.templateReplaceTitle"),
        body: t("pr.templateReplaceBody", { name: tpl.name }),
        choices: [{ id: "replace", label: t("pr.templateReplace"), danger: true }],
      });
      if (ok !== "replace") return;
    }
    setBody(tpl.body);
    setTemplateName(tpl.name);
    bodyEdited.current = false;
    if (!title.trim() || title === templateTitle.current) setTitle(tpl.title);
    templateTitle.current = tpl.title;
    // Étiquettes du modèle ajoutées (celles déjà choisies restent).
    setLabels((cur) => [...cur, ...tpl.labels.filter((l) => !cur.includes(l))]);
  };

  // Autre forge : les personnes et étiquettes du dépôt précédent n'y ont pas cours.
  const shown = useRef(ctx ? pullCtxKey(ctx) : "");
  useEffect(() => {
    const k = ctx ? pullCtxKey(ctx) : "";
    if (shown.current === k) return;
    shown.current = k;
    setAssignees([]);
    setLabels([]);
  }, [ctx]);

  const dirty = (title.trim() !== "" && title !== templateTitle.current) || bodyEdited.current || assignees.length > 0 || (labels.length > 0 && !templateName);
  const [leaving, setLeaving] = useState(false);
  const cancel = useCallback(() => {
    if (busy) return;
    if (!dirty) return close();
    setLeaving((v) => !v);
  }, [busy, close, dirty]);
  const outside = useCallback(() => {
    if (!busy && !dirty) close();
  }, [busy, close, dirty]);
  useDismiss(ref, true, cancel, outside);
  useRestoreFocus();
  const leaveRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const wasLeaving = useRef(false);
  useEffect(() => {
    if (leaving) leaveRef.current?.focus();
    else if (wasLeaving.current) backRef.current?.focus();
    wasLeaving.current = leaving;
  }, [leaving]);

  const blocker = !ctx ? t("issues.noForge") : !ctx.account ? t("issues.noAccountFor", { forge: PROVIDER_NAMES[ctx.kind], remote: ctx.remote }) : null;
  const why = busy || blocker ? null : !title.trim() ? t("issues.whyTitle") : null;
  const ready = !blocker && !why && !busy;

  const submit = async () => {
    if (!ready || !ctx) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createIssue(ctx.kind, ctx.url, ctx.account, ctx.repo, { title: title.trim(), body, assignees: picks.persons(assignees), labels });
      close();
      announce(t, path, ctx, created.number, created.url);
    } catch (e) {
      setError(errorCode(e));
      setBusy(false);
    }
  };

  const contextLabel = (c: PullContext) => [c.remote, PROVIDER_NAMES[c.kind], c.repo].join(" · ");
  const picking = contexts.length > 1;

  return (
    <div className="overlay">
      <form
        className="dialog input-dialog pull-dialog issue-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="issue-dialog-title"
        ref={ref}
        onKeyDown={(e) => {
          trapTab(e, ref.current);
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.defaultPrevented) {
            e.preventDefault();
            void submit();
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="issue-dialog-title">{t("issues.newTitle")}</h2>
        {ctx && (
          <p className="account-hint dialog-as">
            <Icon name={ctx.kind} size={14} /> {t("issues.on", { forge: PROVIDER_NAMES[ctx.kind], repo: ctx.repo })}
            {me && <span className="muted"> · {t("release.as", { login: me })}</span>}
          </p>
        )}
        {blocker && (
          <div className="pull-blocker" role="status">
            <p>{blocker}</p>
            {ctx && !ctx.account && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  close();
                  useProfiles.getState().openPage();
                }}
              >
                {t("pr.manageAccounts")}
              </button>
            )}
          </div>
        )}

        <div className="dialog-cols">
          <div className="dialog-col">
            <label className="input-field">
              <span>{t("pr.titleField")}</span>
              <input autoFocus value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
            </label>
            {templates.length > 0 && (
              <div className="input-field">
                <span>{t("pr.template")}</span>
                <Picker
                  label={t("pr.template")}
                  disabled={busy}
                  items={() => templates.map((tpl) => ({ label: tpl.name, checked: tpl.name === templateName, onClick: () => void useTemplate(tpl) }))}
                >
                  <Icon name="file" size={14} />
                  <span className="picker-text">{templateName ?? t("pr.templateNone")}</span>
                </Picker>
              </div>
            )}
            <label className="input-field">
              <span>{t("issues.bodyField")}</span>
              <textarea
                className="pf-input pull-body"
                value={body}
                disabled={busy}
                rows={10}
                onChange={(e) => {
                  setBody(e.target.value);
                  bodyEdited.current = true;
                }}
              />
            </label>
          </div>
          <div className="dialog-col">
            {picking && ctx && (
              <div className="input-field">
                <span>{t("issues.forge")}</span>
                <Picker
                  label={t("issues.forge")}
                  disabled={busy}
                  items={() => contexts.map((c) => ({ label: contextLabel(c), checked: pullCtxKey(c) === pullCtxKey(ctx), onClick: () => setCtxKey(pullCtxKey(c)) }))}
                >
                  <Icon name={ctx.kind} size={14} />
                  <span className="picker-text">{contextLabel(ctx)}</span>
                </Picker>
              </div>
            )}
            {ctx?.account && (
              <div className="pull-people">
                <div className="pull-people-head">
                  <span className="eyebrow pull-people-title">{t("issues.people")}</span>
                  <span className="pull-people-status" role="status">
                    {picks.entry?.loading ? t("pr.loading") : picks.entry?.error ? errorMessage(t, picks.entry.error) : null}
                  </span>
                  <button type="button" className="link" disabled={busy || !!picks.entry?.loading} onClick={picks.refresh}>
                    {t("pr.refresh")}
                  </button>
                </div>
                <div className="pull-assign-field">
                  <MultiPicker
                    label={t("pr.assignees")}
                    options={picks.personOptions}
                    selected={assignees}
                    onChange={(ids) => {
                      picks.keep(ids);
                      setAssignees(ids);
                    }}
                    disabled={busy}
                    placeholder={t("pr.searchPeople")}
                  />
                  {/* Seulement si le compte est dans la liste (GitLab a besoin de son identifiant). */}
                  {me && picks.people.has(me.toLowerCase()) && !assignees.includes(me.toLowerCase()) && (
                    <button type="button" className="link pull-assign-me" disabled={busy} onClick={() => setAssignees([...assignees, me.toLowerCase()])}>
                      {t("pr.assignMe")}
                    </button>
                  )}
                </div>
                <MultiPicker label={t("pr.labels")} options={picks.labelOptions} selected={labels} onChange={setLabels} disabled={busy} placeholder={t("pr.searchLabels")} />
              </div>
            )}
          </div>
        </div>
        {error && (
          <p className="input-error" role="alert">
            {errorMessage(t, error)}
          </p>
        )}
        {busy && (
          <p className="visually-hidden" role="status">
            {t("issues.creating")}
          </p>
        )}
        {leaving ? (
          <div className="dialog-actions pull-leave" role="group" aria-labelledby="issue-leave">
            <span id="issue-leave" className="dialog-why">
              {t("issues.leave")}
            </span>
            <button ref={leaveRef} type="button" className="btn" onClick={() => setLeaving(false)}>
              {t("pr.keepEditing")}
            </button>
            <button type="button" className="btn danger" onClick={close}>
              {t("pr.discard")}
            </button>
          </div>
        ) : (
          <div className="dialog-actions">
            {why && (
              <span id="issue-why" className="dialog-why">
                {why}
              </span>
            )}
            <button ref={backRef} type="button" className="btn" onClick={cancel} disabled={busy}>
              {t("confirm.cancel")}
            </button>
            <button type="submit" className="btn primary" disabled={!ready} aria-describedby={why ? "issue-why" : undefined} aria-keyshortcuts="Control+Enter" title={t("pr.submitKeys")}>
              {busy ? t("issues.creating") : t("issues.create")}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
