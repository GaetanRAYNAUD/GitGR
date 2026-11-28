// Une issue, ouverte à la place du graphe : titre, état, auteur, assignés, étiquettes, jalon,
// description et commentaires (Markdown, #12 et SHA cliquables) ; commenter (Ctrl+Entrée, en
// tant que le compte du remote, brouillon gardé jusqu'à l'envoi), fermer (avec confirmation) /
// rouvrir, s'assigner / se retirer, créer une branche pour elle, ouvrir sur la forge.

import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, errorCode } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import type { IssueAction } from "../../lib/types";
import { useGraph } from "../../store/graph";
import { detailKey, listKey, useIssues } from "../../store/issues";
import { useOps } from "../../store/ops";
import { accountLogin, type PullContext } from "../../store/pullList";
import { Icon } from "../Icon";
import { Markdown } from "../Markdown";
import { PersonAvatar } from "../PersonAvatar";
import { CommitText } from "./CommitText";
import { useEscape, useReturnFocus } from "./DiffBody";
import { BackButton } from "./DiffView";
import { confirmAction, ctrlEnter, RetryNotice, useCommitWhen, useDraft } from "./viewKit";

/** Branche pour une issue (nom proposé `12-titre-court`), depuis la branche courante. */
export async function createIssueBranch(path: string, number: number, title: string) {
  const name = await api.issueBranchName(number, title, "").catch(() => `issue-${number}`);
  const head = useGraph.getState().graphs[path]?.refs?.headBranch ?? "HEAD";
  await useOps.getState().newBranch(path, null, head, name);
}

/** Lien de l'issue copié. */
export const copyIssueLink = (url: string) => void navigator.clipboard?.writeText(url).catch(() => {});

/** Après une action : l'issue relue, et les listes de la section déjà lues (pas une requête
 *  pour un filtre jamais affiché). */
async function reload(ctx: PullContext, number: number) {
  await useIssues.getState().loadDetail(ctx, number);
  const { lists, ensure } = useIssues.getState();
  for (const f of ["all", "mine", "mentioned"] as const) if (lists[listKey(ctx, f)]) void ensure(ctx, f, true);
}

/** Fermer : visible des autres, confirmé d'abord. */
const confirmClose = (t: TFunction, number: number) => confirmAction(t("issues.closeConfirmTitle", { number }), t("issues.closeConfirmBody"), t("issues.close"));

export function IssueView({ path, ctx, number }: { path: string; ctx: PullContext; number: number }) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const returnFocus = useReturnFocus(sectionRef);
  const close = useIssues((s) => s.close);
  const back = useCallback(() => {
    returnFocus();
    close(path);
  }, [close, path, returnFocus]);
  useEscape(back);
  const entry = useIssues((s) => s.details[detailKey(ctx, number)]);
  const d = entry?.detail;
  const [draft, setDraft] = useDraft(`issue|${path}|${ctx.remote}#${number}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { when, full } = useCommitWhen();
  const people = { kind: ctx.kind, url: ctx.url, account: ctx.account };
  const me = accountLogin(ctx.account);
  const mine = !!me && !!d?.assignees.some((a) => a.login.toLowerCase() === me.toLowerCase());

  const act = async (name: string, action: IssueAction) => {
    // Une action en cours : les boutons restent focalisables (aria-disabled), le clic est ignoré.
    if (busy) return;
    if (action.type === "close" && !(await confirmClose(t, number))) return;
    setBusy(name);
    setError(null);
    try {
      await api.issueAction(ctx.kind, ctx.url, ctx.account, ctx.repo, number, action);
      if (action.type === "comment") setDraft("");
      await reload(ctx, number);
    } catch (e) {
      setError(errorCode(e));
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
        <button className={entry?.loading ? "icon-btn running" : "icon-btn"} aria-label={t("issues.refreshOne")} title={t("issues.refreshOne")} onClick={() => void useIssues.getState().loadDetail(ctx, number)}>
          <Icon name="fetch" size={14} />
        </button>
        {d && (
          <button className="icon-btn" aria-label={t("pr.copy")} title={t("pr.copy")} onClick={() => copyIssueLink(d.url)}>
            <Icon name="copy" size={14} />
          </button>
        )}
        {d && (
          <button className="icon-btn" aria-label={t("issues.openForge")} title={t("issues.openForge")} onClick={() => void api.openUrl(d.url).catch(() => {})}>
            <Icon name="external" size={14} />
          </button>
        )}
      </header>
      {entry?.error && <RetryNotice error={entry.error} onRetry={() => void useIssues.getState().loadDetail(ctx, number)} />}
      {d && (
        <div className="issue-body">
          <div className="pull-view-meta">
            {d.author && <PersonAvatar ctx={people} person={d.author} size={16} />}
            <span title={full(d.created)}>{t("issues.openedBy", { name: d.author?.name ?? d.author?.login ?? "?", when: when(d.created) })}</span>
            {d.milestone && (
              <span className="issue-milestone" title={t("issues.milestone", { name: d.milestone })}>
                <Icon name="tag" size={11} />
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
          <div className="issue-actions">
            {me && (
              <button className="btn sm" aria-disabled={!!busy || undefined} onClick={() => void act("assign", mine ? { type: "unassign", login: me } : { type: "assign", login: me })}>
                {t(mine ? "issues.unassignMe" : "issues.assignMe")}
              </button>
            )}
            <button className="btn sm" aria-disabled={!!busy || undefined} onClick={() => !busy && void createIssueBranch(path, d.number, d.title)}>
              {t("issues.branch")}
            </button>
            <button className="btn sm" aria-disabled={!!busy || undefined} onClick={() => void act("state", { type: d.state === "open" ? "close" : "reopen" })}>
              {t(d.state === "open" ? "issues.close" : "issues.reopen")}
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
                    <strong>{c.author?.name ?? c.author?.login}</strong>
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
