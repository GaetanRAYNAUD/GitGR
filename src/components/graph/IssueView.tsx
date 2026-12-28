// Une issue, ouverte à la place du graphe : titre, état, auteur, assignés, étiquettes, jalon,
// description et commentaires (Markdown, #12 et SHA cliquables) ; commenter (Ctrl+Entrée, en
// tant que le compte du remote, brouillon gardé jusqu'à l'envoi), fermer (avec confirmation) /
// rouvrir, s'assigner / se retirer, créer une branche pour elle, ouvrir sur la forge. « Modifier »
// rend titre, description, assignés et étiquettes modifiables, enregistrés d'un bloc (quitter
// avec des changements demande confirmation). « Supprimer » (confirmé) : seulement pour qui en a
// le droit sur la forge, sinon le refus est dit. En tête, le travail lié : branches dont le nom
// commence par son numéro (`12-…`) et PR / MR ouvertes depuis l'une d'elles (cf. lib/issues).

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { personLabel } from "../../lib/format";
import { useTranslation } from "react-i18next";
import { PROVIDER_NAMES } from "../../lib/providers";
import type { TFunction } from "i18next";
import { api, errorCode } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import type { IssueAction, IssueDetail } from "../../lib/types";
import { useGraph } from "../../store/graph";
import { detailKey, refreshLists, useIssues } from "../../store/issues";
import { useApp } from "../../store/app";
import { useDialogs } from "../../store/dialogs";
import { useOps } from "../../store/ops";
import { accountLogin, pullCtxKey, usePullList, type PullContext } from "../../store/pullList";
import { issueOfBranch } from "../../lib/issues";
import { pullRef } from "../../lib/pulls";
import { Icon } from "../Icon";
import { Markdown } from "../Markdown";
import { MilestonePicker, personKey, useIssuePicks } from "../issuePicks";
import { MultiPicker } from "../MultiPicker";
import { PersonAvatar } from "../PersonAvatar";
import { CommitText } from "./CommitText";
import { useEscape, useReturnFocus } from "./DiffBody";
import { BackButton } from "./DiffView";
import { confirmAction, ctrlEnter, RetryNotice, useCommitWhen, useDraft } from "./viewKit";
import { useRefreshHint, useViewRefresh } from "../../lib/viewRefresh";
import { copyGitgrLink } from "../../store/links";

/** Branche pour une issue (nom proposé `12-titre-court`), depuis la branche courante. */
export async function createIssueBranch(path: string, number: number, title: string) {
  const prefix = useApp.getState().settings.issueBranchPrefix ?? "";
  const name = await api.issueBranchName(number, title, prefix).catch(() => `${prefix}${number}`);
  const head = useGraph.getState().graphs[path]?.refs?.headBranch ?? "HEAD";
  await useOps.getState().newBranch(path, null, head, name);
}

/** Lien de l'issue copié. */
export const copyIssueLink = (url: string) => void navigator.clipboard?.writeText(url).catch(() => {});

/** Après une action : l'issue relue, et les listes de la section déjà lues (pas une requête
 *  pour un filtre jamais affiché). */
async function reload(ctx: PullContext, number: number) {
  await useIssues.getState().loadDetail(ctx, number);
  refreshLists(ctx);
}

/** Modification en cours avec des changements (quitter la vue demande confirmation). */
const issueEditing = { dirty: false };

/** Fermer : visible des autres, confirmé d'abord. */
const confirmClose = (t: TFunction, number: number, provider: string) => confirmAction(t("issues.closeConfirmTitle", { number }), t("issues.closeConfirmBody", { provider }), t("issues.close"));

export function IssueView({ path, ctx, number }: { path: string; ctx: PullContext; number: number }) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const returnFocus = useReturnFocus(sectionRef);
  const close = useIssues((s) => s.close);
  useViewRefresh(() => void useIssues.getState().loadDetail(ctx, number));
  const refreshHint = useRefreshHint(t("issues.refreshOne"));
  const back = useCallback(async () => {
    if (issueEditing.dirty && !(await confirmAction(t("prv.leaveEditTitle"), t("prv.leaveEditBody"), t("prv.leaveEditOk"), true))) return;
    issueEditing.dirty = false;
    returnFocus();
    close(path);
  }, [close, path, returnFocus, t]);
  const onBack = useCallback(() => void back(), [back]);
  useEscape(onBack);
  const [editing, setEditing] = useState(false);
  // Modification refermée (enregistrée ou annulée) : le focus revient au bouton « Modifier ».
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const entry = useIssues((s) => s.details[detailKey(ctx, number)]);
  const d = entry?.detail;
  const [draft, setDraft] = useDraft(`issue|${path}|${ctx.remote}#${number}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { when, full } = useCommitWhen();
  const people = { kind: ctx.kind, url: ctx.url, account: ctx.account };
  const me = accountLogin(ctx.account);
  const mine = !!me && !!d?.assignees.some((a) => a.login.toLowerCase() === me.toLowerCase());

  /** `confirmed` : la fermeture a déjà été choisie dans une fenêtre (celle de la suppression). */
  const act = async (name: string, action: IssueAction, confirmed = false): Promise<boolean | undefined> => {
    // Une action en cours : les boutons restent focalisables (aria-disabled), le clic est ignoré.
    if (busy) return;
    if (action.type === "delete") {
      // Le texte conseille de fermer plutôt : le choix est proposé, pas seulement dit.
      const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const choice = await useDialogs.getState().choose({
        repo: path,
        title: t("issues.deleteConfirmTitle", { number }),
        body: t("issues.deleteConfirmBody", { provider: PROVIDER_NAMES[ctx.kind] }),
        choices: [...(d?.state === "open" ? [{ id: "close", label: t("issues.close") }] : []), { id: "delete", label: t("issues.delete"), danger: true }],
      });
      if (prev?.isConnected) prev.focus();
      if (choice === "close") return act("state", { type: "close" }, true);
      if (choice !== "delete") return;
    }
    if (action.type === "close" && !confirmed && !(await confirmClose(t, number, PROVIDER_NAMES[ctx.kind]))) return;
    setBusy(name);
    setError(null);
    try {
      await api.issueAction(ctx.kind, ctx.url, ctx.account, ctx.repo, number, action);
      if (action.type === "delete") {
        // La vue s'en va : le focus revient d'où on l'avait ouverte.
        returnFocus();
        useIssues.getState().forget(path, ctx, number);
        useApp.getState().notify(t("issues.deleted", { number }));
        return true;
      }
      if (action.type === "comment") setDraft("");
      await reload(ctx, number);
      return true;
    } catch (e) {
      setError(errorCode(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const comment = () => {
    if (draft.trim()) void act("comment", { type: "comment", body: draft });
  };
  const text = (v: string, k: number) => <CommitText key={k} path={path} text={v} />;

  return (
    <section ref={sectionRef} className="pull-view issue-view" aria-label={d ? `${t("issues.label", { number })} ${d.title}` : t("issues.label", { number })}>
      <header className="diff-head pull-view-head">
        <BackButton onClick={back} />
        {d && (
          <span className={`pull-state ${d.state === "open" ? "open" : "closed"}`}>
            <Icon name={d.state === "open" ? "comment" : "check"} size={12} />
            {t(`issues.state.${d.state}`)}
          </span>
        )}
        <span className="mono muted">#{number}</span>
        <span className="pull-view-title" title={d?.title}>
          {d ? d.title : entry?.error ? "" : t("details.loading")}
        </span>
        <button className={entry?.loading ? "icon-btn running" : "icon-btn"} aria-label={t("issues.refreshOne")} {...refreshHint} onClick={() => void useIssues.getState().loadDetail(ctx, number)}>
          <Icon name="fetch" size={14} />
        </button>
        {d && (
          <button className="icon-btn" aria-label={t("pr.copy")} title={t("pr.copy")} onClick={() => copyIssueLink(d.url)}>
            <Icon name="copy" size={14} />
          </button>
        )}
        {d && (
          <button className="icon-btn" aria-label={t("links.copy")} title={`${t("links.copy")}\n${t("links.copyHint")}`} onClick={() => copyGitgrLink(ctx, "issue", number)}>
            <Icon name="share" size={14} />
          </button>
        )}
        {d && (
          <button className="icon-btn" aria-label={t("issues.openForge", { provider: PROVIDER_NAMES[ctx.kind] })} title={t("issues.openForge", { provider: PROVIDER_NAMES[ctx.kind] })} onClick={() => void api.openUrl(d.url).catch(() => {})}>
            <Icon name="external" size={14} />
          </button>
        )}
      </header>
      {entry?.error && <RetryNotice error={entry.error} onRetry={() => void useIssues.getState().loadDetail(ctx, number)} />}
      {d && editing && (
        <div className="issue-body">
          <IssueEdit
            ctx={ctx}
            d={d}
            busy={busy === "edit"}
            error={error}
            onCancel={() => {
              setEditing(false);
              setError(null);
            }}
            onSave={async (edit) => {
              if (await act("edit", edit)) setEditing(false);
            }}
          />
        </div>
      )}
      {d && !editing && (
        <div className="issue-body">
          <div className="pull-view-meta">
            {d.author && <PersonAvatar ctx={people} person={d.author} size={16} />}
            <span title={full(d.created)}>{t("issues.openedBy", { name: d.author ? personLabel(d.author) : t("prv.ghost"), when: when(d.created) })}</span>
            {d.milestone && (
              <span className="issue-milestone" title={t("issues.milestone", { name: d.milestone })}>
                <Icon name="milestone" size={11} />
                {d.milestone}
              </span>
            )}
            {d.labels.map((l) => (
              <span key={l.name} className="pull-label" style={l.color ? ({ "--label": `#${l.color}` } as React.CSSProperties) : undefined}>
                {l.name}
              </span>
            ))}
            <span className="issue-assignees">
              {d.assignees.length ? t("issues.assignedTo", { names: d.assignees.map((a) => a.name ?? a.login).join(", ") }) : t("issues.unassigned")}
            </span>
          </div>
          <IssueLinks path={path} ctx={ctx} number={number} onLeave={returnFocus} />
          <div className="issue-actions">
            {me && (
              <button className="btn sm" aria-disabled={!!busy || undefined} onClick={() => void act("assign", mine ? { type: "unassign", login: me } : { type: "assign", login: me })}>
                {t(mine ? "issues.unassignMe" : "issues.assignMe")}
              </button>
            )}
            <button className="btn sm" aria-disabled={!!busy || undefined} onClick={() => !busy && void createIssueBranch(path, d.number, d.title)}>
              {t("issues.branch")}
            </button>
            <button ref={editRef} className="btn sm" aria-disabled={!!busy || undefined} onClick={() => !busy && setEditing(true)}>
              {t("issues.edit")}
            </button>
            <button className="btn sm" aria-disabled={!!busy || undefined} onClick={() => void act("state", { type: d.state === "open" ? "close" : "reopen" })}>
              {t(d.state === "open" ? "issues.close" : "issues.reopen")}
            </button>
            <button className="btn sm danger-text issue-delete" aria-disabled={!!busy || undefined} title={t("issues.deleteHint", { provider: PROVIDER_NAMES[ctx.kind] })} onClick={() => void act("delete", { type: "delete" })}>
              {busy === "delete" ? t("issues.deleting") : t("issues.deleteShort")}
            </button>
          </div>
          {error && (
            <p className="notice error issue-error" role="alert">
              <Icon name="alert" size={14} />
              <span>{errorMessage(t, error)}</span>
            </p>
          )}
          <div className="issue-desc">
            <Markdown text={d.body} className="pull-text issue-text" empty={<p className="muted">{t("issues.noBody")}</p>} renderText={text} />
          </div>
          {d.commentsList.length > 0 && (
            <ol className="issue-comments" aria-label={t("issues.commentsLabel", { count: d.commentsList.length })}>
              {d.commentsList.map((c) => (
                <li key={c.id} className="issue-comment">
                  <div className="issue-comment-head">
                    {c.author && <PersonAvatar ctx={people} person={c.author} size={16} />}
                    <strong>{c.author ? personLabel(c.author) : t("prv.ghost")}</strong>
                    <span className="muted" title={full(c.at)}>
                      {when(c.at)}
                    </span>
                  </div>
                  <Markdown text={c.body} className="pull-text" renderText={text} />
                </li>
              ))}
            </ol>
          )}
          <div className="issue-reply">
            <textarea
              className="pf-input"
              rows={3}
              value={draft}
              placeholder={t("issues.commentPlaceholder")}
              aria-label={t("issues.comment")}
              aria-keyshortcuts="Control+Enter"
              readOnly={busy === "comment"}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={ctrlEnter(comment)}
            />
            <div className="pull-compose-actions">
              {me && <span className="muted pull-as">{t("prv.as", { login: me })}</span>}
              <button className="btn sm primary" disabled={!draft.trim()} aria-disabled={!!busy || undefined} title={t("prv.commentHint")} aria-keyshortcuts="Control+Enter" onClick={comment}>
                {busy === "comment" ? t("prv.sending") : t("issues.comment")}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

type EditAction = Extract<IssueAction, { type: "edit" }>;

/** Titre, description, assignés et étiquettes de l'issue, enregistrés d'un bloc. */
function IssueEdit({ ctx, d, busy, error, onCancel, onSave }: { ctx: PullContext; d: IssueDetail; busy: boolean; error: string | null; onCancel: () => void; onSave: (edit: EditAction) => void }) {
  const editId = useId();
  const { t } = useTranslation();
  const [title, setTitle] = useState(d.title);
  const [body, setBody] = useState(d.body);
  const [assignees, setAssignees] = useState(() => d.assignees.map(personKey));
  const [labels, setLabels] = useState(() => d.labels.map((l) => l.name));
  const [milestone, setMilestone] = useState<number | null>(d.milestoneId ?? null);
  const seedMilestone = useMemo(() => (d.milestoneId != null && d.milestone ? { id: d.milestoneId, title: d.milestone } : null), [d.milestoneId, d.milestone]);
  const picks = useIssuePicks(ctx, d.assignees, d.labels, seedMilestone);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const dirty =
    title !== d.title || body !== d.body || !same(assignees, d.assignees.map(personKey)) || !same(labels, d.labels.map((l) => l.name)) || milestone !== (d.milestoneId ?? null);
  useEffect(() => {
    issueEditing.dirty = dirty;
  }, [dirty]);
  useEffect(
    () => () => {
      issueEditing.dirty = false;
    },
    [],
  );
  const cancel = async () => {
    if (dirty && !(await confirmAction(t("prv.leaveEditTitle"), t("prv.leaveEditBody"), t("prv.leaveEditOk"), true))) return;
    onCancel();
  };
  const save = () => {
    // Jalon envoyé seulement s'il change (une issue lue sans son identifiant ne le perd pas).
    const changed = milestone !== (d.milestoneId ?? null);
    if (!busy && title.trim()) onSave({ type: "edit", title: title.trim(), body, assignees: picks.persons(assignees), labels, ...(changed ? { milestone } : {}) });
  };
  return (
    <form
      className="pull-card pull-edit issue-edit"
      aria-label={t("issues.editLabel", { number: d.number })}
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
        <span>{t("pr.titleField")}</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} readOnly={busy} autoFocus autoComplete="off" />
      </label>
      <label className="input-field">
        <span>{t("issues.bodyField")}</span>
        <textarea className="pf-input pull-body" rows={10} value={body} onChange={(e) => setBody(e.target.value)} readOnly={busy} />
      </label>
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
      <MultiPicker label={t("pr.labels")} options={picks.labelOptions} selected={labels} onChange={setLabels} disabled={busy} placeholder={t("pr.searchLabels")} />
      <MilestonePicker label={t("issues.milestoneField")} none={t("issues.milestoneNone")} milestones={picks.milestones} value={milestone} onChange={setMilestone} disabled={busy} />
      {error && (
        <p className="input-error" role="alert">
          {errorMessage(t, error)}
        </p>
      )}
      <div className="pull-compose-actions">
        {!title.trim() && (
          <span id={`${editId}-why`} className="muted">
            {t("issues.whyTitle")}
          </span>
        )}
        <span className="status-spacer" />
        <button type="button" className="btn" onClick={() => void cancel()} disabled={busy}>
          {t("confirm.cancel")}
        </button>
        <button
          type="submit"
          className="btn primary"
          disabled={!title.trim()}
          aria-disabled={busy || undefined}
          aria-describedby={!title.trim() ? `${editId}-why` : undefined}
          aria-keyshortcuts="Control+Enter"
          title={t("pr.submitKeys")}
        >
          {busy ? t("prv.saving") : t("prv.save")}
        </button>
      </div>
    </form>
  );
}

/** Branches (locales, et celles du remote sans copie locale) et PR / MR ouvertes liées à l'issue. */
function IssueLinks({ path, ctx, number, onLeave }: { path: string; ctx: PullContext; number: number; onLeave: () => void }) {
  const { t } = useTranslation();
  const refs = useGraph((s) => s.graphs[path]?.refs?.refs);
  const pulls = usePullList((s) => s.lists[pullCtxKey(ctx)]?.list?.pulls);
  useEffect(() => {
    void usePullList.getState().ensure(ctx);
    // `ctx` est rendu par sa clé.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pullCtxKey(ctx), ctx.account]);
  const issuePrefix = useApp((s) => s.settings.issueBranchPrefix ?? "");
  const prefix = `${ctx.remote}/`;
  const local = (refs ?? []).filter((r) => r.kind === "local" && issueOfBranch(r.short, issuePrefix) === number);
  const remote = (refs ?? []).filter(
    (r) => r.kind === "remote" && r.short.startsWith(prefix) && issueOfBranch(r.short, issuePrefix) === number && !local.some((l) => l.short === r.short.slice(prefix.length)),
  );
  const linked = (pulls ?? []).filter((p) => !p.fork && issueOfBranch(p.sourceBranch, issuePrefix) === number);
  if (!local.length && !remote.length && !linked.length) return null;
  const term = ctx.kind === "gitlab" ? "mr" : "pr";
  /** La vue s'en va : le graphe montre le commit de la branche. */
  const showBranch = (sha: string) => {
    onLeave();
    useIssues.getState().close(path);
    void useGraph.getState().reveal(path, sha);
  };
  return (
    <div className="issue-links" role="group" aria-label={t(`issues.linked_${term}`)}>
      <span className="muted">{t(`issues.linked_${term}`)}</span>
      {[...local, ...remote].map((r) => (
        <button key={r.name} type="button" className="issue-link mono" title={t("issues.showBranch", { branch: r.short })} onClick={() => showBranch(r.target)}>
          <Icon name="branch" size={12} />
          {r.short}
        </button>
      ))}
      {linked.map((p) => (
        <button key={p.number} type="button" className="issue-link" title={t(`issues.showPull_${term}`, { ref: pullRef(ctx.kind, p.number) })} onClick={() => usePullList.getState().show(path, ctx, p.number)}>
          <Icon name="pr" size={12} />
          <span className="mono">{pullRef(ctx.kind, p.number)}</span>
          <span className="issue-link-title">{p.title}</span>
        </button>
      ))}
    </div>
  );
}
