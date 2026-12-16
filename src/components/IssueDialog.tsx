// Fenêtre « Nouvelle issue » (bouton + de la section Issues, palette) : sur quelle forge (un
// remote GitHub / GitLab du dépôt, avec le compte qui la crée), titre, modèle du dépôt,
// description (Markdown), assignés et étiquettes. Créée, sa vue s'ouvre à la place du graphe.
//
// « Signaler un bug » / « Proposer une amélioration » (`feedback`) : la même fenêtre sur le dépôt
// de GitGR, en une colonne : compte github.com (s'il y en a plusieurs), type (bug ou idée, avec
// son modèle), titre et description ; ni assignés ni étiquettes (réservés aux membres du dépôt).
// Le texte peut aussi partir dans le navigateur, sur la page de GitHub déjà remplie.
//
// Une saisie en cours n'est pas perdue par mégarde : un clic à côté ne ferme pas, Échap demande
// d'abord confirmation. Ctrl+Entrée crée, Tab reste dans la fenêtre.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { FEEDBACK_KINDS, FEEDBACK_REPO, feedbackAccounts, feedbackEnv, feedbackIssueUrl, feedbackTemplate, type FeedbackKind } from "../lib/feedback";
import { trapTab } from "../lib/focusTrap";
import { onRadioGroupKeyDown } from "../lib/radioKeys";
import { PROVIDER_NAMES } from "../lib/providers";
import type { IssueTemplate } from "../lib/types";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { useApp } from "../store/app";
import { useDialogs } from "../store/dialogs";
import { type IssueDialogOpen, refreshLists, useIssueDialog, useIssues } from "../store/issues";
import { accountLogin, pullCtxKey, usePullContexts, type PullContext } from "../store/pullList";
import { useProfiles } from "../store/profiles";
import { Icon } from "./Icon";
import { MilestonePicker, useIssuePicks } from "./issuePicks";
import { MultiPicker } from "./MultiPicker";
import { Picker } from "./Picker";
import { copyGitgrLink } from "../store/links";

export function IssueDialogHost() {
  const open = useIssueDialog((s) => s.open);
  return open ? <IssueDialog key={open.id} open={open} /> : null;
}

/** Après la création : listes déjà lues relues, vue de l'issue ouverte, message avec le lien.
 *  Sans dépôt (bug / idée sur GitGR) : le message seul. */
function announce(t: TFunction, path: string | null, ctx: PullContext, number: number, url: string) {
  if (path) {
    refreshLists(ctx);
    useIssues.getState().show(path, ctx, number);
  }
  useApp.getState().notify(t(path ? "issues.created" : "feedback.created", { number }), false, [
    { label: t("issues.openForge", { provider: PROVIDER_NAMES[ctx.kind] }), onClick: () => void api.openUrl(url).catch(() => {}) },
    { label: t("pr.copy"), keep: true, onClick: () => void navigator.clipboard?.writeText(url).catch(() => {}) },
    ...(path ? [{ label: t("links.copy"), keep: true, onClick: () => copyGitgrLink(ctx, "issue", number) }] : []),
  ]);
}

function IssueDialog({ open }: { open: IssueDialogOpen }) {
  const { t } = useTranslation();
  const { path, remote } = open;
  const feedback = open.feedback ?? null;
  const close = useIssueDialog((s) => s.close);
  const repoContexts = usePullContexts(path ?? "");
  // Bug / idée : un contexte par compte github.com, tous sur le dépôt de GitGR.
  const profiles = useProfiles((s) => s.profiles);
  const contexts = useMemo(
    () => (feedback ? feedbackAccounts(profiles).map((a): PullContext => ({ remote: "", kind: "github", url: a.url, repo: FEEDBACK_REPO, account: a.id })) : repoContexts),
    [feedback, profiles, repoContexts],
  );
  const keyOf = useCallback((c: PullContext) => (feedback ? (c.account ?? "") : pullCtxKey(c)), [feedback]);
  const ref = useRef<HTMLFormElement>(null);
  const [ctxKey, setCtxKey] = useState<string | null>(null);
  // Le remote demandé, sinon le premier avec un compte, sinon le premier.
  const ctx = contexts.find((c) => keyOf(c) === ctxKey) ?? contexts.find((c) => c.remote === remote) ?? contexts.find((c) => c.account) ?? contexts[0] ?? null;
  const me = accountLogin(ctx?.account ?? null);

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [labels, setLabels] = useState<string[]>([]);
  const [milestone, setMilestone] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picks = useIssuePicks(!feedback && ctx?.account ? ctx : null);

  // Modèles du dépôt, relus quand la forge change.
  const [templates, setTemplates] = useState<IssueTemplate[]>([]);
  const [templateName, setTemplateName] = useState<string | null>(null);
  const bodyEdited = useRef(false);
  const kind = ctx?.kind ?? null;
  const ctxRemote = ctx?.remote ?? null;
  // Bug / idée : le type choisi (titre de la fenêtre), ses modèles écrits par l'app.
  const [fbKind, setFbKind] = useState<FeedbackKind | null>(feedback);
  const gitVersion = useApp((s) => s.git?.version ?? null);
  useEffect(() => {
    if (!feedback) return;
    let live = true;
    void feedbackEnv(gitVersion).then((env) => {
      if (!live) return;
      const list = FEEDBACK_KINDS.map((k) => feedbackTemplate(t, k, env));
      setTemplates(list);
      const first = list[FEEDBACK_KINDS.indexOf(feedback)];
      // Texte déjà saisi pendant la lecture de l'environnement : gardé.
      if (!bodyEdited.current) setBody(first.body);
      setTemplateName(first.name);
      setLabels(first.labels);
    });
    return () => {
      live = false;
    };
    // Une fois, à l'ouverture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (feedback) return;
    setTemplates([]);
    if (!kind || !path) return;
    let live = true;
    api.issueTemplates(path, kind, ctxRemote).then(
      (list) => live && setTemplates(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [feedback, path, kind, ctxRemote]);
  /** Titre posé par le modèle précédent (remplacé par le suivant tant qu'on n'y a pas touché). */
  const templateTitle = useRef("");
  /** Étiquettes ajoutées par le modèle choisi (retirées si on en prend un autre). */
  const templateLabels = useRef<string[]>([]);
  /** `null` : aucun modèle (description vide). */
  const useTemplate = async (tpl: IssueTemplate | null) => {
    if (bodyEdited.current && body.trim()) {
      const ok = await useDialogs.getState().choose({
        title: t("pr.templateReplaceTitle"),
        body: tpl ? t("pr.templateReplaceBody", { name: tpl.name }) : t("pr.templateClearBody"),
        // Bug / idée : on s'est trompé de type, le texte écrit reste bon.
        choices: [...(feedback ? [{ id: "keep", label: t("feedback.keepText") }] : []), { id: "replace", label: t("pr.templateReplace"), danger: true }],
      });
      if (ok === "keep" && feedback && tpl) {
        setTemplateName(tpl.name);
        setFbKind(FEEDBACK_KINDS[templates.indexOf(tpl)] ?? feedback);
        setLabels(tpl.labels);
        return;
      }
      if (ok !== "replace") return;
    }
    setBody(tpl?.body ?? "");
    setTemplateName(tpl?.name ?? null);
    bodyEdited.current = false;
    if (!title.trim() || title === templateTitle.current) setTitle(tpl?.title ?? "");
    templateTitle.current = tpl?.title ?? "";
    if (!tpl) {
      setLabels(labels.filter((l) => !templateLabels.current.includes(l)));
      templateLabels.current = [];
      return;
    }
    if (feedback) {
      // Bug / idée : l'étiquette du type seulement (pas de choix à garder).
      setFbKind(FEEDBACK_KINDS[templates.indexOf(tpl)] ?? feedback);
      setLabels(tpl.labels);
      return;
    }
    // Étiquettes du modèle ajoutées (celles choisies à la main restent) ; celles du modèle
    // précédent s'en vont : une issue « bug » passée en « idée » ne garde pas « bug ».
    const base = labels.filter((l) => !templateLabels.current.includes(l));
    const added = tpl.labels.filter((l) => !base.includes(l));
    templateLabels.current = added;
    setLabels([...base, ...added]);
  };

  // Autre forge : les personnes et étiquettes du dépôt précédent n'y ont pas cours.
  const shown = useRef(ctx ? pullCtxKey(ctx) : "");
  useEffect(() => {
    const k = ctx ? pullCtxKey(ctx) : "";
    if (feedback || shown.current === k) return;
    shown.current = k;
    setAssignees([]);
    setLabels([]);
    setTemplateName(null);
    templateLabels.current = [];
  }, [ctx, feedback]);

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

  const blocker = !ctx ? t(feedback ? "feedback.noAccount" : "issues.noForge") : !ctx.account ? t("issues.noAccountFor", { forge: PROVIDER_NAMES[ctx.kind], remote: ctx.remote }) : null;
  /** Bug / idée sans compte github.com : l'action principale part dans le navigateur. */
  const browserOnly = !!feedback && !ctx;
  // Bug / idée : le modèle tel quel n'apprend rien, il faut au moins une phrase.
  const untouched = !!feedback && templates.some((tpl) => tpl.name === templateName && tpl.body.trim() === body.trim());
  const why =
    busy || (blocker && !browserOnly)
      ? null
      : !title.trim()
        ? t(feedback ? "feedback.whyTitle" : "issues.whyTitle")
        : untouched
          ? t(`feedback.whyBody.${fbKind ?? feedback}`)
          : null;
  const ready = !blocker && !why && !busy;
  const browserReady = !why && !busy;

  const submit = async () => {
    if (browserOnly) return void (browserReady && inBrowser());
    if (!ready || !ctx) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createIssue(ctx.kind, ctx.url, ctx.account, ctx.repo, {
        title: title.trim(),
        body,
        assignees: picks.persons(assignees),
        labels,
        // Un jalon d'une autre forge (choisi avant d'en changer) n'est pas envoyé.
        milestone: picks.milestones.some((m) => m.id === milestone) ? milestone : null,
      });
      close();
      announce(t, path, ctx, created.number, created.url);
    } catch (e) {
      setError(errorCode(e));
      setBusy(false);
    }
  };

  const contextLabel = (c: PullContext) => (feedback ? (accountLogin(c.account) ?? "") : [c.remote, PROVIDER_NAMES[c.kind], c.repo].join(" · "));
  const picking = contexts.length > 1;
  /** Bug / idée : le texte part dans le navigateur, sur la page de GitHub déjà remplie. */
  const inBrowser = async () => {
    if (!browserReady) return;
    // Fermée seulement une fois le navigateur ouvert : sinon le texte saisi reste là.
    try {
      await api.openUrl(feedbackIssueUrl({ title: title.trim(), body, labels }));
      close();
    } catch (e) {
      setError(errorCode(e));
    }
  };

  /** Page des comptes : la saisie en cours n'est pas jetée sans le demander. */
  const toAccounts = async () => {
    if (dirty) {
      const ok = await useDialogs.getState().choose({
        title: t(feedback ? "feedback.leave" : "issues.leave"),
        body: t("feedback.leaveForAccounts"),
        choices: [{ id: "leave", label: t("pr.discard"), danger: true }],
      });
      if (ok !== "leave") return;
    }
    close();
    useProfiles.getState().openPage();
  };

  const forgeField = picking && ctx && (
    <div className="input-field">
      <span>{t(feedback ? "feedback.account" : "issues.forge")}</span>
      <Picker
        label={t(feedback ? "feedback.account" : "issues.forge")}
        disabled={busy}
        items={() => contexts.map((c) => ({ label: contextLabel(c), checked: keyOf(c) === keyOf(ctx), onClick: () => setCtxKey(keyOf(c)) }))}
      >
        <Icon name={ctx.kind} size={14} />
        <span className="picker-text">{contextLabel(ctx)}</span>
      </Picker>
    </div>
  );
  /** Modèle d'issue (liste du dépôt). */
  const templateField = templates.length > 0 && (
    <div className="input-field">
      <span>{t("pr.template")}</span>
      <Picker
        label={t("pr.template")}
        disabled={busy}
        items={() => [
          { label: t("pr.templateNone"), checked: !templateName, onClick: () => void useTemplate(null) },
          "sep",
          ...templates.map((tpl) => ({ label: tpl.name, checked: tpl.name === templateName, onClick: () => void useTemplate(tpl) })),
        ]}
      >
        <Icon name="file" size={14} />
        <span className="picker-text">{templateName ?? t("pr.templateNone")}</span>
      </Picker>
    </div>
  );
  /** Bug / idée : deux choix, côte à côte (← / → pour changer). */
  const kindField = templates.length > 0 && (
    <div className="input-field">
      <span id="feedback-kind">{t("feedback.kind")}</span>
      <div className="segmented feedback-kind" role="radiogroup" aria-labelledby="feedback-kind" onKeyDown={onRadioGroupKeyDown}>
        {FEEDBACK_KINDS.map((k, i) => {
          const on = (fbKind ?? feedback) === k;
          return (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              className={on ? "seg on" : "seg"}
              disabled={busy}
              onClick={() => !on && templates[i] && void useTemplate(templates[i])}
            >
              <Icon name={k === "idea" ? "wand" : "bug"} size={14} />
              {t(`feedback.kinds.${k}`)}
            </button>
          );
        })}
      </div>
    </div>
  );
  const textFields = (
    <>
      {/* Signalement : le type d'abord (il change le titre de la fenêtre et le modèle), le focus
          reste sur le titre ; le compte, s'il y a le choix, en dernier. */}
      {feedback && kindField}
      <label className="input-field">
        <span>{t("pr.titleField")}</span>
        <input
          autoFocus
          value={title}
          disabled={busy}
          placeholder={feedback ? t(`feedback.titleHint.${fbKind ?? feedback}`) : undefined}
          onChange={(e) => setTitle(e.target.value)}
          autoComplete="off"
        />
      </label>
      {!feedback && templateField}
      <label className="input-field">
        <span>{t(feedback ? "feedback.bodyField" : "issues.bodyField")}</span>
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
      {feedback && forgeField}
      {feedback && (
        <p className="feedback-note">
          {t(browserOnly ? "feedback.noAccount" : "feedback.public")}
          {browserOnly && (
            <>
              {" "}
              <button type="button" className="link" disabled={busy} onClick={() => void toAccounts()}>
                {t("feedback.connect")}
              </button>
            </>
          )}
        </p>
      )}
    </>
  );

  return (
    <div className="overlay">
      <form
        className={`dialog input-dialog pull-dialog issue-dialog${feedback ? " feedback-dialog" : ""}`}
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
        <h2 id="issue-dialog-title">{feedback ? t(`feedback.title.${fbKind ?? feedback}`) : t("issues.newTitle")}</h2>
        {(ctx || feedback) && (
          <p className="account-hint dialog-as">
            <Icon name={ctx?.kind ?? "github"} size={14} /> {t("issues.on", { forge: PROVIDER_NAMES[ctx?.kind ?? "github"], repo: ctx?.repo ?? FEEDBACK_REPO })}
            {/* Bug / idée avec plusieurs comptes : le compte est dans son champ, pas répété ici. */}
            {me && !(feedback && picking) && <span className="muted"> · {t("release.as", { login: me })}</span>}
          </p>
        )}
        {/* Bug / idée sans compte : pas un blocage, la note sous la description le dit. */}
        {blocker && !browserOnly && (
          <div className="pull-blocker" role="status">
            <p>{blocker}</p>
            {ctx && !ctx.account && (
              <button type="button" className="link" onClick={() => void toAccounts()}>
                {t("pr.manageAccounts")}
              </button>
            )}
          </div>
        )}

        {feedback ? (
          <div className="dialog-col">{textFields}</div>
        ) : (
          <div className="dialog-cols">
            <div className="dialog-col">{textFields}</div>
            <div className="dialog-col">
              {forgeField}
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
                  {picks.milestones.length > 0 && (
                    <MilestonePicker label={t("issues.milestoneField")} none={t("issues.milestoneNone")} milestones={picks.milestones} value={milestone} onChange={setMilestone} disabled={busy} />
                  )}
                </div>
              )}
            </div>
          </div>
        )}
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
              {t(feedback ? "feedback.leave" : "issues.leave")}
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
            {feedback && !browserOnly && (
              <button type="button" className="btn" disabled={busy || !browserReady} aria-describedby={why ? "issue-why" : undefined} onClick={() => void inBrowser()}>
                {t("feedback.inBrowser")}
              </button>
            )}
            {browserOnly ? (
              <button
                type="submit"
                className="btn primary"
                disabled={!browserReady}
                aria-describedby={why ? "issue-why" : undefined}
                aria-keyshortcuts="Control+Enter"
                title={t("pr.submitKeys")}
              >
                {t("feedback.inBrowser")}
              </button>
            ) : (
              <button type="submit" className="btn primary" disabled={!ready} aria-describedby={why ? "issue-why" : undefined} aria-keyshortcuts="Control+Enter" title={t("pr.submitKeys")}>
                {busy ? t("issues.creating") : t("issues.create")}
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
