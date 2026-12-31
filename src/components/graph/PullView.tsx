// Vue de suivi d'une PR / MR, à la place du graphe (Échap ou « Retour » pour revenir) :
// description, relectures, fils de discussion, checks / pipelines, fichiers modifiés avec le diff
// de GitGR, et les actions (commenter, répondre, résoudre, relire, merger, fermer…).
//
// Toute action visible des autres (commentaire, relecture, merge, fermeture) part d'un clic
// explicite ; merge et fermeture demandent en plus une confirmation.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, errorCode } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { personLabel, relativeTime } from "../../lib/format";
import { pullRef } from "../../lib/pulls";
import type { CiJob, FileChange, FileDiff, Hunk, MergeMethod, PullAction, PullCheck, PullDetail, PullSince, PullThread } from "../../lib/types";
import { hunkOf, linePositions, noteKey, numberOf, rangeStarts, sideOf, type LineAt } from "../../lib/diffPos";
import { draftsKey, useDrafts, useReviewDrafts } from "../../store/reviewDrafts";
import { FinishReview } from "./FinishReview";
import i18n from "../../i18n";
import { Picker } from "../Picker";
import { CiGroups } from "./CiGroups";
import { canPlay, CiJobPane, isActiveState, startJob } from "./CiRunDetail";
import { useLivePoll } from "../../lib/activity";
import type { PersonContext } from "../../store/avatars";
import { useOps } from "../../store/ops";
import { useGraph } from "../../store/graph";
import { detailEntry, usePullList, type PullContext } from "../../store/pullList";
import { Markdown, type RenderSuggestion } from "../Markdown";
import { Icon } from "../Icon";
import { PersonAvatar } from "../PersonAvatar";
import { PullEdit } from "./PullEdit";
import { DiffBody, DiffViewToggle, useEscape } from "./DiffBody";
import { DiffStats } from "./DiffStats";
import { commitSides } from "./BinaryPreview";
import { BackButton, DiffPath } from "./DiffView";
import { ChangeCounts, FileList, FileViewToggle, StatusBadge } from "./FileList";
import { useApp } from "../../store/app";
import { checkoutPull } from "./PullsSection";
import { CommitText } from "./CommitText";
import { confirmAction, ctrlEnter, drafts, RetryNotice, useDraft } from "./viewKit";
import { fileMenu } from "./menus";
import { openContextMenu } from "../ContextMenu";
import { useRefreshHint, useViewRefresh } from "../../lib/viewRefresh";
import { copyGitgrLink } from "../../store/links";
import { leaveStack } from "../../store/stack";
import { linesOf, moveSuggestion, suggestionBlock } from "../../lib/suggestion";
import { SuggestionBlock } from "./SuggestionBlock";
import { markReviewed, reviewedHead } from "../../store/reviewed";
import { setViewed, useViewedFiles } from "../../store/viewedFiles";

type Tab = "conversation" | "files" | "checks";
const TABS: Tab[] = ["conversation", "files", "checks"];

const draftKey = (path: string, ctx: PullContext, number: number, what: string) => `${path}|${ctx.remote}#${number}|${what}`;

/** Sa propre PR chez GitHub : ni approbation ni demande de changements (GitHub les refuse). */
const ownPull = (ctx: PullContext, d: PullDetail) => {
  const login = ctx.account?.split("|").pop() ?? null;
  return ctx.kind === "github" && !!login && d.author?.login.toLowerCase() === login.toLowerCase();
};

/** Abandonne la relecture en cours, après confirmation (les commentaires en attente sont perdus). */
async function discardReview(ctx: PullContext, number: number) {
  const count = useReviewDrafts.getState().drafts[draftsKey(ctx, number)]?.length ?? 0;
  if (!count) return;
  if (await confirmAction(i18n.t("prv.discardTitle", { count }), i18n.t("prv.discardBody"), i18n.t("prv.discardReview"), true)) useReviewDrafts.getState().clear(ctx, number);
}

/** Édition de la description en cours avec des changements (quitter la vue demande confirmation). */
const pullEditing = { dirty: false };

const onEditDirty = (dirty: boolean) => {
  pullEditing.dirty = dirty;
};

function useAgo() {
  const { t } = useTranslation();
  return (seconds: number | null | undefined) => {
    if (!seconds) return "";
    const r = relativeTime(seconds * 1000);
    return t(`time.${r.key}`, { count: r.count });
  };
}

export function PullView({ path, ctx, number }: { path: string; ctx: PullContext; number: number }) {
  const { t } = useTranslation();
  const entry = usePullList((s) => detailEntry(s, ctx, number));
  const close = usePullList((s) => s.close);
  const load = usePullList((s) => s.loadDetail);
  /** Relectures demandées : l'onglet Fichiers relit aussi ses cases « Vu ». */
  const [asked, setAsked] = useState(0);
  const refresh = () => {
    setAsked((n) => n + 1);
    void load(ctx, number);
  };
  useViewRefresh(refresh);
  const refreshHint = useRefreshHint(t("prv.refresh"));
  const back = useCallback(async () => {
    if (pullEditing.dirty && !(await confirmAction(t("prv.leaveEditTitle"), t("prv.leaveEditBody"), t("prv.leaveEditOk"), true))) return;
    pullEditing.dirty = false;
    close(path);
  }, [close, path, t]);
  const onBack = useCallback(() => void back(), [back]);
  useEscape(onBack);
  const [tab, setTab] = useState<Tab>("conversation");
  /** Fenêtre « Terminer la relecture ». */
  const [finishing, setFinishing] = useState(false);
  /** Commentaires en attente de la relecture : leur nombre sur l'onglet Fichiers. */
  const drafted = useDrafts(ctx, number).length;
  /** Onglets déjà ouverts : gardés montés (masqués), pour ne rien perdre en passant de l'un à l'autre. */
  const [seen, setSeen] = useState<Set<Tab>>(() => new Set<Tab>(["conversation"]));
  const tabsRef = useRef<HTMLDivElement>(null);
  /** Fichier à ouvrir dans l'onglet Fichiers (« Voir dans le diff » d'un fil) ; `n` relance le même. */
  const [want, setWant] = useState<{ file: string; n: number } | null>(null);
  const showFile = (file: string) => {
    setWant((w) => ({ file, n: (w?.n ?? 0) + 1 }));
    pick("files");
  };
  const pick = (x: Tab, focus = false) => {
    setTab(x);
    setSeen((prev) => (prev.has(x) ? prev : new Set(prev).add(x)));
    if (focus) tabsRef.current?.querySelector<HTMLElement>(`#pull-tab-${x}`)?.focus();
  };
  /** Onglets au clavier : ← / → / Début / Fin. */
  const onTabsKey = (e: React.KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    const to =
      e.key === "ArrowRight"
        ? TABS[(i + 1) % TABS.length]
        : e.key === "ArrowLeft"
          ? TABS[(i + TABS.length - 1) % TABS.length]
          : e.key === "Home"
            ? TABS[0]
            : e.key === "End"
              ? TABS[TABS.length - 1]
              : null;
    if (!to) return;
    e.preventDefault();
    pick(to, true);
  };
  const ago = useAgo();
  const d = entry?.detail ?? null;
  const term = ctx.kind === "gitlab" ? "mr" : "pr";
  const people: PersonContext = { kind: ctx.kind, url: ctx.url, account: ctx.account };
  const number_ = pullRef(ctx.kind, number);

  if (!d) {
    return (
      <section className="pull-view" aria-label={number_}>
        <header className="diff-head">
          <BackButton onClick={onBack} />
          <span className="mono">{number_}</span>
          <span className="pull-view-title">{entry?.error ? "" : t("prv.loading")}</span>
        </header>
        {entry?.error && <RetryNotice error={entry.error} onRetry={() => void load(ctx, number)} />}
      </section>
    );
  }

  const unresolved = d.threads.filter((th) => th.resolvable && !th.resolved).length;
  const passed = d.checksList.filter((c) => c.state === "success").length;
  return (
    <section className="pull-view" aria-label={`${number_} ${d.title}`}>
      <header className="diff-head pull-view-head">
        <BackButton onClick={onBack} />
        <span className={`pull-state ${d.state}`}>
          <Icon name={d.state === "merged" ? "merge" : "pr"} size={13} />
          {t(`prv.state.${d.state}`)}
        </span>
        <span className="mono muted">{number_}</span>
        <span className="pull-view-title" title={d.title}>
          {d.title}
        </span>
        <button className={entry?.loading ? "icon-btn running" : "icon-btn"} aria-label={t("prv.refresh")} {...refreshHint} onClick={refresh}>
          <Icon name="fetch" size={15} />
        </button>
        <button className="mini" onClick={() => checkoutPull(path, ctx, d)} title={t("prv.checkoutHint")}>
          <Icon name="branch" size={13} />
          {t("prv.checkout")}
        </button>
        <button className="icon-btn" aria-label={t("pr.copy")} title={t("pr.copy")} onClick={() => void navigator.clipboard?.writeText(d.url).catch(() => {})}>
          <Icon name="link" size={15} />
        </button>
        <button className="icon-btn" aria-label={t("links.copy")} title={`${t("links.copy")}\n${t("links.copyHint")}`} onClick={() => copyGitgrLink(ctx, "pull", number)}>
          <Icon name="share" size={15} />
        </button>
        <button className="icon-btn" aria-label={t("pr.open")} title={t("pr.open")} onClick={() => void api.openUrl(d.url).catch(() => {})}>
          <Icon name="external" size={15} />
        </button>
      </header>
      {/* Relecture en échec : la PR / MR déjà lue reste affichée. */}
      {entry?.error && <RetryNotice error={entry.error} onRetry={() => void load(ctx, number)} />}
      <div className="pull-view-meta">
        {d.author && <PersonAvatar ctx={people} person={d.author} size={18} />}
        <span>{t("prv.openedBy", { name: d.author ? personLabel(d.author) : t("prv.ghost"), ago: ago(d.createdAt) })}</span>
        <span className="mono pull-route">
          {d.fork && (
            <span className="pull-fork" title={d.sourceRepo ? t("prv.forkOf", { repo: d.sourceRepo }) : undefined}>
              {d.sourceRepo ?? t("prv.fork")}
            </span>
          )}
          {d.sourceBranch}
          <Icon name="arrow" size={12} />
          {d.targetBranch}
        </span>
        {d.labels.map((l) => (
          <span key={l.name} className="pull-label" style={l.color ? ({ "--label": `#${l.color}` } as React.CSSProperties) : undefined}>
            {l.name}
          </span>
        ))}
      </div>
      <div className="pull-tabs" role="tablist" aria-label={number_} ref={tabsRef} onKeyDown={onTabsKey}>
        {TABS.map((x) => (
          <button
            key={x}
            id={`pull-tab-${x}`}
            role="tab"
            aria-selected={tab === x}
            aria-controls={`pull-panel-${x}`}
            tabIndex={tab === x ? 0 : -1}
            className={tab === x ? "on" : undefined}
            onClick={() => pick(x)}
          >
            {t(`prv.tab.${x}`)}
            {x === "conversation" && unresolved > 0 && (
              <span className="badge" title={t("prv.unresolvedCount", { count: unresolved })}>
                <span aria-hidden="true">{unresolved}</span>
                <span className="visually-hidden">{t("prv.unresolvedCount", { count: unresolved })}</span>
              </span>
            )}
            {x === "files" && drafted > 0 && (
              <span className="tab-count" title={t("prv.draftsCount", { count: drafted })}>
                <span aria-hidden="true">{drafted}</span>
                <span className="visually-hidden">{t("prv.draftsCount", { count: drafted })}</span>
              </span>
            )}
            {/* Un check en échec l'emporte sur ceux encore en cours. */}
            {x === "checks" && d.checks && <span className={`checks-dot ${d.checksList.some((c) => c.state === "failure") ? "failure" : d.checks}`} />}
            {x === "checks" && d.checksList.length > 0 && (
              <span className="tab-count" title={t("prv.checksCount", { ok: passed, total: d.checksList.length, count: passed })}>
                {passed}/{d.checksList.length}
              </span>
            )}
          </button>
        ))}
      </div>
      {TABS.filter((x) => seen.has(x)).map((x) => (
        <div key={x} id={`pull-panel-${x}`} role="tabpanel" aria-labelledby={`pull-tab-${x}`} className="pull-view-body" hidden={tab !== x}>
          {x === "conversation" && <Conversation path={path} ctx={ctx} d={d} people={people} term={term} onShowFile={showFile} onFinish={() => setFinishing(true)} />}
          {x === "files" && <Files path={path} ctx={ctx} d={d} want={want} asked={asked} onFinish={() => setFinishing(true)} />}
          {x === "checks" && <Checks ctx={ctx} d={d} />}
        </div>
      ))}
      {finishing && (
        <FinishReview
          ctx={ctx}
          d={d}
          own={ownPull(ctx, d)}
          draftKey={draftKey(path, ctx, d.number, "review")}
          onClose={() => {
            setFinishing(false);
            // Le bouton qui l'a ouverte a pu disparaître (relecture envoyée) : le focus revient à
            // l'onglet plutôt que de tomber sur la page.
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) document.getElementById(`pull-tab-${tab}`)?.focus();
            });
          }}
          onDiscard={() => void discardReview(ctx, d.number)}
        />
      )}
    </section>
  );
}

/** Texte d'une PR / MR ou d'un commentaire : Markdown, avec les liens des messages de commit
 *  (`#12`, `!5`, SHA) dans le texte. */
function Body({ path, text, empty, renderSuggestion }: { path: string; text: string; empty?: React.ReactNode; renderSuggestion?: RenderSuggestion }) {
  return <Markdown text={text} className="pull-text" empty={empty} renderSuggestion={renderSuggestion} renderText={(v, k) => <CommitText key={k} path={path} text={v} />} />;
}

function Conversation({
  path,
  ctx,
  d,
  people,
  term,
  onShowFile,
  onFinish,
}: {
  path: string;
  ctx: PullContext;
  d: PullDetail;
  people: PersonContext;
  term: "pr" | "mr";
  onShowFile: (file: string) => void;
  /** Ouvre « Terminer la relecture » (commentaires en attente). */
  onFinish: () => void;
}) {
  const { t } = useTranslation();
  const ago = useAgo();
  const entry = usePullList((s) => detailEntry(s, ctx, d.number));
  const act = usePullList((s) => s.act);
  const busy = entry?.busy ?? null;
  const [text, setText] = useDraft(draftKey(path, ctx, d.number, "comment"));
  const [editing, setEditing] = useState(false);
  const login = ctx.account?.split("|").pop() ?? null;
  // GitHub refuse qu'on relise sa propre PR : pas de bouton qui échouerait.
  const own = ownPull(ctx, d);
  const run = async (action: PullAction) => {
    const ok = await act(ctx, d.number, action);
    if (ok && (action.type === "comment" || action.type === "review")) setText("");
    return ok;
  };
  // Relecture en brouillon (commentaires sur des lignes) : avec elle, l'approbation et la demande
  // de changements passent par « Terminer la relecture » (une fenêtre, comme GitHub).
  const pending = useDrafts(ctx, d.number);
  // Brouillons écrits sur une version précédente (poussée depuis) : à reprendre.
  const stale = pending.some((c) => c.sha !== d.headSha);
  const review = (event: "approve" | "changes") => void run({ type: "review", event, body: text, sha: d.headSha ?? undefined });
  const open = d.state === "open" || d.state === "draft";

  return (
    <div className="pull-conv">
      {editing ? (
        <PullEdit
          ctx={ctx}
          d={d}
          onDone={() => setEditing(false)}
          onDirty={onEditDirty}
        />
      ) : (
        <div className="pull-card pull-desc">
          {d.canUpdate && (
            <button className="link pull-edit-btn" onClick={() => setEditing(true)}>
              {t("prv.edit")}
            </button>
          )}
          <Body path={path} text={d.body} empty={<p className="muted">{t("prv.noBody")}</p>} />
          {d.assignees.length > 0 && (
            <p className="pull-assignees muted">
              {t("prv.assigneesLabel")}
              {d.assignees.map((a) => (
                <span key={a.login} className="pull-person">
                  <PersonAvatar ctx={people} person={a} size={16} />
                  {personLabel(a)}
                </span>
              ))}
            </p>
          )}
        </div>
      )}

      {d.reviews.length > 0 && (
        <div className="pull-card">
          <div className="eyebrow">{t("prv.reviews")}</div>
          <ul className="pull-reviews">
            {d.reviews.map((r) => (
              <li key={r.author.login}>
                <PersonAvatar ctx={people} person={r.author} size={18} />
                <span>{personLabel(r.author)}</span>
                {r.state === "approved" && !r.counts ? (
                  <span className="review-state" title={t("prv.reviewState.approvedOutsideHint")}>
                    {t("prv.reviewState.approvedOutside")}
                  </span>
                ) : (
                  <span className={`review-state ${r.state}`}>{t(`prv.reviewState.${r.state}`)}</span>
                )}
                {r.at && <span className="muted">{ago(r.at)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {d.threads.map((th) => (
        <ThreadCard path={path} key={th.id} ctx={ctx} d={d} th={th} people={people} onShowFile={onShowFile} />
      ))}

      {open && (
        <div className="pull-card pull-compose">
          <textarea
            className="pf-input"
            rows={4}
            value={text}
            placeholder={t("prv.commentPlaceholder")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={ctrlEnter(() => {
              if (!busy && text.trim()) void run({ type: "comment", body: text });
            })}
            disabled={!!busy}
            aria-label={t("prv.comment")}
            title={t("prv.commentHint")}
          />
          {pending.length > 0 && (
            <p className="pull-review-pending">
              <Icon name="comment" size={13} />
              <span role="status">{t(stale ? "prv.reviewPendingStale" : "prv.reviewPending", { count: pending.length })}</span>
              <button className="link" onClick={() => onShowFile(pending[0].path)}>
                {t("prv.reviewShow")}
              </button>
            </p>
          )}
          <div className="pull-compose-actions">
            {login && <span className="muted pull-as">{t("prv.as", { login })}</span>}
            <button className="btn" disabled={!!busy || !text.trim()} onClick={() => void run({ type: "comment", body: text })}>
              {busy === "comment" ? t("prv.sending") : t("prv.comment")}
            </button>
            <span className="status-spacer" />
            {pending.length > 0 ? (
              <button className="btn primary" disabled={!!busy} onClick={onFinish}>
                {t("prv.finish.open", { count: pending.length })}
              </button>
            ) : (
              <>
                {ctx.kind === "github" && !own && (
                  <button className="btn" disabled={!!busy || !text.trim()} title={t("prv.changesHint")} onClick={() => review("changes")}>
                    {t("prv.requestChanges")}
                  </button>
                )}
                {!own && (
                  <button className="btn primary" disabled={!!busy} onClick={() => review("approve")}>
                    {busy === "review" ? t("prv.sending") : t("prv.approve")}
                  </button>
                )}
              </>
            )}
            {ctx.kind === "gitlab" && d.reviews.some((r) => r.state === "approved" && r.author.login.toLowerCase() === ctx.account?.split("|").pop()?.toLowerCase()) && (
              <button className="btn" disabled={!!busy} onClick={() => void run({ type: "unapprove" })}>
                {t("prv.unapprove")}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Erreur de la dernière action : entre la zone de commentaire et le merge, d'où partent
          les actions, plutôt qu'en haut de la discussion. */}
      {entry?.actionError && (
        <p className="input-error" role="alert">
          {errorMessage(t, entry.actionError)}
        </p>
      )}

      <MergeBox path={path} ctx={ctx} d={d} term={term} />
    </div>
  );
}

function ThreadCard({
  path,
  ctx,
  d,
  th,
  people,
  onShowFile,
}: {
  path: string;
  ctx: PullContext;
  d: PullDetail;
  th: PullThread;
  people: PersonContext;
  onShowFile: (file: string) => void;
}) {
  const { t } = useTranslation();
  const ago = useAgo();
  // Un fil général (sans fichier) n'a pas d'en-tête pour se déplier : jamais replié.
  const [folded, setFolded] = useState(th.resolved && !!th.path);
  return (
    <div className={th.resolved ? "pull-card pull-thread resolved" : "pull-card pull-thread"}>
      {th.path && (
        <div className="pull-thread-head">
          <button className="pull-thread-path mono" onClick={() => setFolded((f) => !f)} aria-expanded={!folded}>
            <Icon name="chevron" size={12} className={folded ? "chev closed" : "chev"} />
            <Icon name="file" size={13} />
            <span className="pull-thread-file">
              {th.path}
              {th.line != null && (th.startLine && th.startLine !== th.line ? `:${th.startLine}-${th.line}` : `:${th.line}`)}
            </span>
            {th.resolved && <span className="pull-resolved">{t("prv.resolved")}</span>}
          </button>
          <button className="mini" onClick={() => onShowFile(th.path!)}>
            {t("prv.showInDiff")}
          </button>
        </div>
      )}
      {!folded &&
        th.comments.map((c) => (
          <div key={c.id} className="pull-comment">
            <div className="pull-comment-head">
              {c.author && <PersonAvatar ctx={people} person={c.author} size={18} />}
              <strong>{c.author ? personLabel(c.author) : t("prv.ghost")}</strong>
              <span className="muted">{ago(c.at)}</span>
            </div>
            <Body path={path} text={c.body} renderSuggestion={(lines, n, nested) => <SuggestionBlock ctx={ctx} d={d} th={th} comment={c} n={n} nested={nested} lines={lines} />} />
          </div>
        ))}
      {!folded && <ThreadActions path={path} ctx={ctx} d={d} th={th} />}
    </div>
  );
}

/** Fil de relecture sous sa ligne dans le diff. Résolu : replié sur une ligne, comme dans la
 *  discussion, dépliable. */
function DiffThread({ path, ctx, d, th }: { path: string; ctx: PullContext; d: PullDetail; th: PullThread }) {
  const { t } = useTranslation();
  const ago = useAgo();
  const [folded, setFolded] = useState(th.resolved);
  const lines = th.startLine && th.startLine !== th.line ? t("prv.lines", { from: th.startLine, to: th.line }) : null;
  return (
    <div className={th.resolved ? "diff-thread resolved" : "diff-thread"}>
      {th.resolved ? (
        <button className="link diff-thread-fold" aria-expanded={!folded} onClick={() => setFolded((f) => !f)}>
          <Icon name="chevron" size={12} className={folded ? "chev closed" : "chev"} />
          {[lines, t("prv.resolved"), t("prv.commentCount", { count: th.comments.length })].filter(Boolean).join(" · ")}
        </button>
      ) : (
        lines && <span className="muted diff-thread-state">{lines}</span>
      )}
      {!folded && (
        <>
          {th.comments.map((c) => (
            <div key={c.id} className="diff-thread-comment">
              <strong>{c.author ? personLabel(c.author) : t("prv.ghost")}</strong> <span className="muted diff-thread-when">{ago(c.at)}</span>
              <Markdown text={c.body} className="pull-text" renderSuggestion={(lines, n, nested) => <SuggestionBlock ctx={ctx} d={d} th={th} comment={c} n={n} nested={nested} lines={lines} />} />
            </div>
          ))}
          <ThreadActions path={path} ctx={ctx} d={d} th={th} />
        </>
      )}
    </div>
  );
}

/** Répondre à un fil et le résoudre / rouvrir : sous un fil de la discussion et dans le diff. */
function ThreadActions({ path, ctx, d, th }: { path: string; ctx: PullContext; d: PullDetail; th: PullThread }) {
  const { t } = useTranslation();
  const act = usePullList((s) => s.act);
  const busy = usePullList((s) => detailEntry(s, ctx, d.number)?.busy ?? null);
  // Réponse en cours (null = fermée) : le texte survit au changement d'onglet et à la fermeture.
  const key = draftKey(path, ctx, d.number, `reply:${th.id}`);
  const [reply, setReplyState] = useState<string | null>(() => drafts.get(key) ?? null);
  const setReply = (v: string | null) => {
    if (v) drafts.set(key, v);
    else drafts.delete(key);
    setReplyState(v);
  };
  // Réponse fermée (Annuler, Échap, envoi) : le focus revient à « Répondre », pas au début de la page.
  const replyBtn = useRef<HTMLButtonElement>(null);
  const backFocus = useRef(false);
  useEffect(() => {
    if (reply === null && backFocus.current) {
      backFocus.current = false;
      replyBtn.current?.focus();
    }
  }, [reply]);
  const closeReply = (keepDraft: boolean) => {
    backFocus.current = true;
    if (keepDraft) setReplyState(null);
    else setReply(null);
  };
  const sendReply = async () => {
    if (reply === null || !reply.trim() || busy) return;
    if (await act(ctx, d.number, { type: "reply", thread: th.id, body: reply })) closeReply(false);
  };
  if (!th.replyable && !th.resolvable) return null;
  const kept = reply === null && !!drafts.get(key);
  return (
        <div className={reply === null ? "pull-thread-actions" : "pull-thread-actions replying"}>
          {reply === null ? (
            th.replyable && (
              // Échap a fermé la réponse en gardant son texte : « Répondre » le rouvre, et le dit.
              <button ref={replyBtn} className="link" onClick={() => setReply(drafts.get(key) ?? "")}>
                {kept ? t("prv.replyDraft") : t("prv.reply")}
              </button>
            )
          ) : (
            <div className="pull-reply">
              <textarea
                className="pf-input"
                rows={3}
                autoFocus
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                onKeyDown={(e) => {
                  // Comme un nouveau fil : Échap ferme la réponse et garde le texte.
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    closeReply(true);
                  } else ctrlEnter(() => void sendReply())(e);
                }}
                aria-label={t("prv.reply")}
                title={t("prv.commentHint")}
                disabled={!!busy}
              />
              <div className="pull-compose-actions">
                <span className="status-spacer" />
                <button className="btn" onClick={() => closeReply(false)} disabled={!!busy}>
                  {t("confirm.cancel")}
                </button>
                <button className="btn primary" disabled={!!busy || !reply.trim()} onClick={() => void sendReply()}>
                  {t("prv.reply")}
                </button>
              </div>
            </div>
          )}
          {th.resolvable && (
            <button className="link" disabled={!!busy} onClick={() => void act(ctx, d.number, { type: "resolve", thread: th.id, resolved: !th.resolved })}>
              {th.resolved ? t("prv.unresolve") : t("prv.resolve")}
            </button>
          )}
        </div>
  );
}

/** Libellé d'une ligne : « 12 », ou « 12 (supprimée) » côté ancienne version. */
function lineName(t: TFunction, at: LineAt): string {
  return sideOf(at) === "old" ? t("prv.lineDeleted", { line: numberOf(at) }) : String(numberOf(at));
}

/** Début de la plage d'un brouillon de ligne, et la tête où il a été choisi : une suggestion rouverte
 *  sans sa plage ne remplacerait que la dernière ligne. */
const draftRanges = new Map<string, { head: string | null; from: LineAt }>();
function keptRange(draft: string, head: string | null, starts: LineAt[]): LineAt | null {
  const kept = draftRanges.get(draft);
  // Tête changée depuis : la ligne du même numéro, si une plage peut encore y commencer.
  const from = kept?.head === head ? kept?.from : starts.find((x) => kept && numberOf(x) === numberOf(kept.from));
  if (from && drafts.get(draft)) return from;
  draftRanges.delete(draft);
  return null;
}

/** Nouveau fil sur une ligne (ou une plage qui finit sur elle) du diff : sous la ligne,
 *  Ctrl+Entrée envoie, Échap ferme (le texte reste en brouillon pour cette ligne), « Annuler »
 *  l'oublie. « Ajouter à la relecture » le garde pour une relecture publiée d'un coup. */
function LineComposer({
  ctx,
  d,
  draft,
  at,
  hunk,
  source,
  onSend,
  onDraft,
  onClose,
}: {
  ctx: PullContext;
  d: PullDetail;
  draft: string;
  at: LineAt;
  /** Bloc où choisir le début d'une plage. */
  hunk: Hunk | undefined;
  /** Bloc où lire le contenu des lignes (suggestion). */
  source: Hunk | undefined;
  onSend: (body: string, from: LineAt | null) => Promise<boolean>;
  onDraft: (body: string, from: LineAt | null) => void;
  onClose: (keep: boolean) => void;
}) {
  const { t } = useTranslation();
  const busy = usePullList((s) => detailEntry(s, ctx, d.number)?.busy ?? null);
  const [text, setText] = useDraft(draft);
  const starts = useMemo(() => (hunk ? rangeStarts(hunk, at) : []), [hunk, at]);
  const [from, setFromState] = useState<LineAt | null>(() => keptRange(draft, d.headSha, starts));
  const textRef = useRef<HTMLTextAreaElement>(null);
  /** Bloc de suggestion pour les lignes choisies (côté nouvelle version seulement). */
  const suggestion = (start: LineAt | null) => (source && sideOf(at) === "new" ? suggestionBlock(ctx.kind, linesOf(source, at, start)) : null);
  const setFrom = (start: LineAt | null) => {
    const [was, now] = [suggestion(from), suggestion(start)];
    if (was && now) {
      const moved = moveSuggestion(text, was, now);
      if (moved !== text) setText(moved);
    }
    if (start) draftRanges.set(draft, { head: d.headSha, from: start });
    else draftRanges.delete(draft);
    setFromState(start);
  };
  const suggesting = /^`{3,}suggestion/m.test(text);
  const suggest = () => {
    const block = suggestion(from);
    if (!block) return;
    const before = text.trim() ? `${text.replace(/\s+$/, "")}\n\n` : "";
    setText(before + block);
    // Le curseur au bout du code proposé, prêt à le modifier.
    requestAnimationFrame(() => {
      const caret = before.length + block.lastIndexOf("\n");
      textRef.current?.focus();
      textRef.current?.setSelectionRange(caret, caret);
    });
  };
  const login = ctx.account?.split("|").pop();
  const what = from ? { key: "prv.rangeComment", from: numberOf(from), to: lineName(t, at) } : { key: "prv.lineComment", line: lineName(t, at) };
  const send = async () => {
    if (busy || !text.trim()) return;
    if (await onSend(text, from)) {
      setText("");
      onClose(false);
    }
  };
  const keep = () => {
    if (busy || !text.trim()) return;
    onDraft(text, from);
    setText("");
    onClose(false);
  };
  return (
    <div className="diff-thread diff-compose">
      {starts.length > 0 && (
        <div className="diff-compose-range">
          <span className="muted">{t("prv.rangeLabel")}</span>
          <Picker
            label={t("prv.rangeLabel")}
            disabled={!!busy}
            items={() => [
              { label: t("prv.rangeOne", { line: lineName(t, at) }), checked: !from, onClick: () => setFrom(null) },
              "sep",
              ...starts.map((x) => ({ label: t("prv.rangeFrom", { line: numberOf(x) }), checked: !!from && numberOf(from) === numberOf(x), onClick: () => setFrom(x) })),
            ]}
          >
            <span className="picker-text">{from ? t("prv.rangeFrom", { line: numberOf(from) }) : t("prv.rangeOne", { line: lineName(t, at) })}</span>
          </Picker>
        </div>
      )}
      <textarea
        ref={textRef}
        className={suggesting ? "pf-input code" : "pf-input"}
        rows={suggesting ? 7 : 3}
        autoFocus
        value={text}
        placeholder={t(`${what.key}Placeholder`, what)}
        aria-label={t(what.key, what)}
        title={t("prv.commentHint")}
        disabled={!!busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose(true);
            return;
          }
          ctrlEnter(() => void send())(e);
        }}
      />
      <div className="pull-compose-actions">
        {source && sideOf(at) === "new" && (
          <button className="link" disabled={!!busy || suggesting} title={t("prv.suggestion.writeHint")} onClick={suggest}>
            {t("prv.suggestion.write")}
          </button>
        )}
        {login && <span className="muted pull-as">{t("prv.as", { login })}</span>}
        <span className="status-spacer" />
        <button
          className="btn"
          disabled={!!busy}
          onClick={() => {
            setText("");
            onClose(false);
          }}
        >
          {t("confirm.cancel")}
        </button>
        <button className="btn" disabled={!!busy || !text.trim()} title={t("prv.addToReviewHint")} onClick={keep}>
          {t("prv.addToReview")}
        </button>
        <button className="btn primary" disabled={!!busy || !text.trim()} onClick={() => void send()}>
          {busy === "lineComment" ? t("prv.sending") : t("prv.comment")}
        </button>
      </div>
    </div>
  );
}

/** Brouillon : « marquez-la comme prête » seulement pour qui peut le faire. */
const blockerKey = (b: string, canUpdate: boolean) => (b === "draft" && !canUpdate ? "prv.blocker.draftOther" : `prv.blocker.${b}`);

function MergeBox({ path, ctx, d, term }: { path: string; ctx: PullContext; d: PullDetail; term: "pr" | "mr" }) {
  const { t } = useTranslation();
  const act = usePullList((s) => s.act);
  const busy = usePullList((s) => detailEntry(s, ctx, d.number)?.busy ?? null);
  const [method, setMethod] = useState<MergeMethod | null>(null);
  const [deleteBranch, setDeleteBranch] = useState<boolean | null>(null);
  const m = d.merge;
  const chosen = method && m.methods.includes(method) ? method : (m.methods[0] ?? "merge");
  const del = deleteBranch ?? m.deleteBranch;
  const open = d.state === "open" || d.state === "draft";
  // Merge automatique : il ne reste que des checks en cours (ou une relecture attendue chez GitHub).
  const waitable = m.blockers.length > 0 && m.blockers.every((b) => b === "checks_pending" || (ctx.kind === "github" && (b === "approvals" || b === "checks")));

  const confirm = (title: string, body: string, label: string, danger = false) => confirmAction(title, body, label, danger, path);

  const merge = async (auto: boolean) => {
    const label = auto ? t("prv.autoMerge") : t(`prv.method.${chosen}`);
    const deleting = del && !d.fork;
    const ok = await confirm(
      t(`prv.mergeConfirm_${term}`, { ref: pullRef(ctx.kind, d.number) }),
      [
        t(auto ? "prv.autoMergeBody" : "prv.mergeBody", { source: d.sourceBranch, target: d.targetBranch, method: t(`prv.methodName.${chosen}`) }),
        deleting ? t("prv.mergeBodyDelete", { branch: d.sourceBranch }) : null,
      ]
        .filter(Boolean)
        .join(" "),
      label,
    );
    if (!ok) return;
    if (!(await act(ctx, d.number, { type: "merge", method: chosen, deleteBranch: deleting, auto, sha: d.headSha ?? undefined })) || auto) return;
    // Fusionnée : récupérer la cible, et proposer d'y revenir si on était sur la branche de la PR.
    const ops = useOps.getState();
    await ops.fetch(path, true);
    const refs = useGraph.getState().graphs[path]?.refs;
    const local = refs?.refs.find((r) => r.kind === "local" && r.short === refs.headBranch);
    if (!d.fork && local?.upstream === `${ctx.remote}/${d.sourceBranch}`) {
      const back = await confirm(t("prv.backTitle", { target: d.targetBranch }), t("prv.backBody", { source: d.sourceBranch, target: d.targetBranch }), t("prv.backOk"));
      // La locale de la cible, si elle existe déjà, est mise à jour par le checkout lui-même.
      if (back) await ops.checkoutRemote(path, `${ctx.remote}/${d.targetBranch}`);
    }
    // Des branches étaient empilées dessus : proposer de les rejouer sur la cible, sans ses commits.
    const merged = d.fork ? undefined : refs?.refs.find((r) => r.kind === "local" && r.upstream === `${ctx.remote}/${d.sourceBranch}`);
    if (merged) await leaveStack(path, merged.short, { onto: `refs/remotes/${ctx.remote}/${d.targetBranch}` });
  };

  const setOpen = async (value: boolean) => {
    if (!value && !(await confirm(t(`prv.closeConfirm_${term}`, { ref: pullRef(ctx.kind, d.number) }), t("prv.closeBody"), t(`prv.close_${term}`), true))) return;
    await act(ctx, d.number, { type: "setOpen", open: value });
  };

  return (
    <div className="pull-card pull-merge">
      {open && (
        <>
          <div className="pull-merge-status">
            <Icon name={m.canMerge ? "check" : "alert"} size={16} className={m.canMerge ? "ok" : "warn"} />
            <div>
              {m.canMerge ? (
                <strong>{t("prv.ready")}</strong>
              ) : (
                <ul className="pull-blockers">
                  {m.blockers.map((b) => (
                    <li key={b}>{t(blockerKey(b, d.canUpdate))}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          {d.partial && (
            <div className="pull-merge-status">
              <Icon name="alert" size={16} className="warn" />
              <span>{t("prv.partial", { host: ctx.kind === "github" ? "GitHub" : "GitLab" })}</span>
            </div>
          )}
          <div className="pull-merge-actions">
            {m.methods.length > 1 && (
              <select className="pf-input" value={chosen} onChange={(e) => setMethod(e.target.value as MergeMethod)} aria-label={t("prv.methodLabel")} disabled={!!busy}>
                {m.methods.map((x) => (
                  <option key={x} value={x}>
                    {t(`prv.methodName.${x}`)}
                  </option>
                ))}
              </select>
            )}
            {!d.fork && (
              <label className="menu-check">
                <input type="checkbox" checked={del} onChange={(e) => setDeleteBranch(e.target.checked)} disabled={!!busy} />
                {t("prv.deleteBranch", { branch: d.sourceBranch })}
              </label>
            )}
            <span className="status-spacer" />
            {m.blockers.includes("behind") && (
              <button className="btn" disabled={!!busy || !d.canUpdate} onClick={() => void act(ctx, d.number, { type: "updateBranch" })}>
                {ctx.kind === "gitlab" ? t("prv.rebase") : t("prv.updateBranch")}
              </button>
            )}
            {m.autoMerge === true ? (
              <span className="muted">{t("prv.autoMergeOn")}</span>
            ) : (
              m.autoMerge === false &&
              waitable && (
                <button className="btn" disabled={!!busy} onClick={() => void merge(true)}>
                  {t("prv.autoMerge")}
                </button>
              )
            )}
            <button className="btn primary" disabled={!!busy || !m.canMerge} title={m.canMerge ? undefined : m.blockers.map((b) => t(blockerKey(b, d.canUpdate))).join("\n")} onClick={() => void merge(false)}>
              <Icon name="merge" size={14} />
              {busy === "merge" ? t("prv.merging") : t(`prv.method.${chosen}`)}
            </button>
          </div>
        </>
      )}
      {d.state === "merged" && (
        <p className="pull-merged">
          <Icon name="merge" size={15} /> {t(`prv.merged_${term}`)}
        </p>
      )}
      {d.canUpdate && (
        <div className="pull-merge-actions secondary">
          {open && (
            <button className="link" disabled={!!busy} onClick={() => void act(ctx, d.number, { type: "setDraft", draft: d.state !== "draft" })}>
              {d.state === "draft" ? t("prv.markReady") : t("prv.markDraft")}
            </button>
          )}
          {d.state !== "merged" && (
            <button className={open ? "link danger-text" : "link"} disabled={!!busy} onClick={() => void setOpen(!open)}>
              {open ? t(`prv.close_${term}`) : t(`prv.reopen_${term}`)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Files({ path, ctx, d, want, asked, onFinish }: { path: string; ctx: PullContext; d: PullDetail; want: { file: string; n: number } | null; asked: number; onFinish: () => void }) {
  const { t } = useTranslation();
  const [files, setFiles] = useState<FileChange[] | null>(null);
  /** Ancêtre commun (avant des fichiers) : l'aperçu des images le lit à cette version. */
  const [base, setBase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [diffReload, setDiffReload] = useState(0);
  const [file, setFile] = useState<FileChange | null>(null);
  const [diff, setDiff] = useState<{ data: FileDiff | null; error: string | null } | null>(null);
  const fileView = useApp((s) => s.settings.fileView ?? "list");
  const ignoreWs = useApp((s) => !!s.settings.diffIgnoreWs);
  const full = useApp((s) => !!s.settings.diffFull);
  const target = `${ctx.remote}/${d.targetBranch}`;
  const head = d.headSha;
  const act = usePullList((s) => s.act);
  // Erreur d'une action lancée depuis le diff (nouveau fil, réponse, résolution).
  const actionError = usePullList((s) => detailEntry(s, ctx, d.number)?.actionError ?? null);
  /** Ligne où l'on écrit un nouveau fil. */
  const [composing, setComposing] = useState<LineAt | null>(null);
  const pending = useDrafts(ctx, d.number);
  const reviewBusy = usePullList((s) => detailEntry(s, ctx, d.number)?.busy ?? null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** Après l'envoi ou la fermeture de la saisie : retour à la grille du diff. */
  const backToGrid = () => requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>("[role=grid]")?.focus());
  const viewed = useViewedFiles(path, ctx, d.number, target, head, !!files, asked);
  const states = viewed.states;
  // « Depuis ma relecture » : la dernière version relue, retenue à l'arrivée de la tête affichée
  // (la relecture qu'on envoie, ou le dernier fichier coché, ne vide pas la liste sous les yeux).
  const live = d.state === "open" || d.state === "draft";
  const key = draftsKey(ctx, d.number);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reviewed = useMemo(() => reviewedHead(ctx, d.number), [key, head]);
  const canSince = live && !!head && !!reviewed && reviewed !== head;
  const [sinceOn, setSinceOn] = useState(false);
  const since = sinceOn && canSince;
  // D'un diff à l'autre, les numéros de l'ancien côté changent : la saisie serait sous une autre ligne.
  useEffect(() => setComposing(null), [file, since]);
  const [part, setPart] = useState<{ of: string; data?: PullSince & { files: FileChange[] }; error?: string } | null>(null);
  const partOf = `${reviewed} ${head} ${target}`;
  const changes = part?.of === partOf ? part.data : undefined;
  const partError = part?.of === partOf ? part.error : undefined;
  /** Fichiers de la liste : ceux de la PR / MR, ou ceux qui ont changé depuis la relecture. */
  const shown = since ? (changes?.files ?? null) : files;
  /** Départ du diff affiché ; `null` : l'ancêtre commun avec la cible. */
  const from = since ? (changes?.base ?? null) : null;
  const inPull = useMemo(() => new Map(files?.map((f) => [f.path, f])), [files]);
  // Fichier revenu à sa version d'avant la PR / MR : il a changé, mais n'y est plus. Rien à cocher.
  const checkable = shown?.filter((f) => inPull.has(f.path)) ?? [];
  const seen = states ? checkable.filter((f) => states[f.path] === "viewed").length : 0;
  const allSeen = live && !!states && !!files?.length && files.every((f) => states[f.path] === "viewed");
  useEffect(() => {
    if (allSeen && head) markReviewed(ctx, d.number, head);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSeen, head, key]);
  const mark = (f: FileChange) => {
    if (head && states && inPull.has(f.path)) void setViewed(ctx, d.number, head, f.path, states[f.path] !== "viewed");
  };
  /** Commenter une ligne (ou une ligne supprimée) d'un fichier texte, à la tête affichée. */
  const canComment = !!head && !!file && !!diff?.data && !diff.data.binary && (!since || inPull.has(file.path));

  useEffect(() => {
    let live = true;
    setFiles(null);
    setBase(null);
    setError(null);
    if (!head) {
      setError("pull_head_missing");
      return;
    }
    (async () => {
      try {
        await api.ensurePullHead(path, ctx.remote, ctx.kind, d.number, head, target);
        const [list, from] = await Promise.all([api.pullFiles(path, target, head), api.pullBase(path, target, head).catch(() => null)]);
        if (!live) return;
        setFiles(list);
        setBase(from);
      } catch (e) {
        if (live) setError(errorCode(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [path, ctx.remote, ctx.kind, d.number, head, target, reload]);

  useEffect(() => {
    if (!since || !files || !reviewed || !head || changes || partError) return;
    let live = true;
    setPart(null);
    (async () => {
      const r = await api.pullSince(path, ctx.remote, target, reviewed, head);
      return { ...r, files: await api.compareFiles(path, r.base, head) };
    })().then(
      (data) => live && setPart({ of: partOf, data }),
      (e) => live && setPart({ of: partOf, error: errorCode(e) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [since, !files, path, ctx.remote, target, partOf, partError]);

  const loadDiff = (f: FileChange, opts?: { ignoreWs: boolean; full: boolean }) => (from ? api.rangeDiff(path, from, head!, f.path, f.oldPath, opts) : api.pullFileDiff(path, target, head!, f.path, f.oldPath, opts));
  useEffect(() => {
    if (!file || !head || (since && !from)) return;
    let live = true;
    setDiff(null);
    loadDiff(file, { ignoreWs, full }).then(
      (data) => live && setDiff({ data, error: null }),
      (e) => live && setDiff({ data: null, error: errorCode(e) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, target, head, file, from, since, ignoreWs, full, diffReload]);

  // Aucun fichier demandé : le premier qui a des commentaires (en attente, puis fils), sinon le
  // premier de la liste, ouvert d'office.
  useEffect(() => {
    if (!files?.length || want) return;
    setFile((cur) => cur ?? files.find((f) => pending.some((c) => c.path === f.path)) ?? files.find((f) => comments.has(f.path)) ?? files[0]);
    // À l'arrivée de la liste seulement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  // D'une liste à l'autre : le même fichier s'il y est (son statut peut différer), sinon le premier.
  const wasSince = useRef(false);
  useEffect(() => {
    if (!shown) return;
    const switched = since || wasSince.current;
    wasSince.current = since;
    setFile((cur) => {
      const same = shown.find((f) => f.path === cur?.path);
      if (same) return cur && same.status === cur.status && same.oldPath === cur.oldPath ? cur : same;
      return switched ? (shown[0] ?? null) : cur;
    });
  }, [shown, since]);

  // Fichier demandé depuis un fil (« Voir dans le diff ») : ouvert dès que la liste est là.
  useEffect(() => {
    if (!want || !files) return;
    const f = files.find((x) => x.path === want.file);
    if (!f) return;
    setSinceOn(false);
    setFile(f);
  }, [want, files]);

  /** Fils sur le code, par fichier. */
  const comments = useMemo(() => {
    const m = new Map<string, number>();
    for (const th of d.threads) if (th.path) m.set(th.path, (m.get(th.path) ?? 0) + 1);
    return m;
  }, [d.threads]);

  // Fils de relecture du fichier ouvert, sous leur ligne dans le diff (côté ancienne version
  // pour une ligne supprimée), puis les commentaires en attente de la relecture, puis la saisie.
  const notes = useMemo(() => {
    const m = new Map<string, React.ReactNode>();
    if (!file) return m;
    const byLine = new Map<string, PullThread[]>();
    for (const th of d.threads)
      if (th.path === file.path && th.line) {
        // Depuis la relecture, l'ancien côté a d'autres numéros de ligne.
        if (from && th.side === "old") continue;
        const k = noteKey(th.side === "old" ? "old" : "new", th.line);
        byLine.set(k, [...(byLine.get(k) ?? []), th]);
      }
    const mine = new Map<string, typeof pending>();
    for (const c of pending)
      if (c.path === file.path) {
        if (from && sideOf(c.at) === "old") continue;
        const k = noteKey(sideOf(c.at), numberOf(c.at));
        mine.set(k, [...(mine.get(k) ?? []), c]);
      }
    // Ancien nom : celui de la PR / MR, un renommage d'avant la relecture n'est pas dans ce diff.
    const oldPath = (inPull.get(file.path) ?? file).oldPath ?? null;
    const composeKey = composing ? noteKey(sideOf(composing), numberOf(composing)) : null;
    const keys = new Set([...byLine.keys(), ...mine.keys(), ...(composeKey ? [composeKey] : [])]);
    for (const k of keys)
      m.set(
        k,
        <div className="diff-threads">
          {(byLine.get(k) ?? []).map((th) => (
            <DiffThread key={th.id} path={path} ctx={ctx} d={d} th={th} />
          ))}
          {(mine.get(k) ?? []).map((c) => (
            <div key={c.id} className="diff-thread draft">
              <div className="diff-thread-comment">
                <strong>{t("prv.draftAuthor")}</strong>
                <span className="pull-draft-badge">{t("prv.draftBadge")}</span>
                {c.from && <span className="muted diff-thread-state">{t("prv.lines", { from: numberOf(c.from), to: numberOf(c.at) })}</span>}
                <Markdown text={c.body} className="pull-text" renderSuggestion={(lines, n) => <SuggestionBlock ctx={ctx} d={d} n={n} lines={lines} />} />
              </div>
              <div className="pull-thread-actions">
                <button
                  className="link"
                  onClick={() => {
                    useReviewDrafts.getState().remove(ctx, d.number, c.id);
                    useApp.getState().notify(t("prv.draftRemoved"), false, [{ label: t("undo.undo"), onClick: () => useReviewDrafts.getState().restore(ctx, d.number, c) }]);
                  }}
                >
                  {t("prv.draftRemove")}
                </button>
              </div>
            </div>
          ))}
          {composing && composeKey === k && head && (
            <LineComposer
              key={`${file.path}:${k}`}
              ctx={ctx}
              d={d}
              at={composing}
              source={diff?.data ? hunkOf(diff.data.hunks, composing) : undefined}
              hunk={diff?.data && !from ? hunkOf(diff.data.hunks, composing) : undefined}
              draft={draftKey(path, ctx, d.number, `line:${file.path}:${k}`)}
              onSend={(body, from) => act(ctx, d.number, { type: "lineComment", path: file.path, oldPath, at: composing, from, sha: head, body })}
              onDraft={(body, from) => useReviewDrafts.getState().add(ctx, d.number, { path: file.path, oldPath, at: composing, from, body: body.trim(), sha: head })}
              onClose={() => {
                setComposing(null);
                backToGrid();
              }}
            />
          )}
        </div>,
      );
    return m;
  }, [d, file, t, composing, head, path, ctx, act, diff, pending, from, inPull]);
  /** Diff et fichier affichés : une réponse arrivée après un changement n'ouvre pas de saisie. */
  const composeFor = useRef("");
  composeFor.current = `${partOf} ${since} ${file?.path}`;
  // Depuis la relecture, seules les lignes ajoutées se commentent, à leur place dans le diff de la
  // PR / MR : la forge refuse une ligne qui n'y est pas (rétablie depuis), et avec elle toute la relecture.
  const compose = (at: LineAt) => {
    if (!from) return setComposing(at);
    const refuse = () => useApp.getState().notify(t("prv.sinceComment"));
    const f = file && inPull.get(file.path);
    if (at.old !== null || !f) return refuse();
    const asked = composeFor.current;
    void api.pullFileDiff(path, target, head!, f.path, f.oldPath).then(
      (data) => {
        if (composeFor.current !== asked) return;
        const own = data.hunks.flatMap(linePositions).find((x) => x.new === at.new);
        if (own) setComposing(own);
        else refuse();
      },
      (e) => useApp.setState({ error: errorCode(e) }),
    );
  };

  /** Brouillons écrits sur une autre version de la PR / MR (poussée depuis) : leurs lignes ne
   *  correspondent plus, on ne les publie pas. */
  const stale = pending.some((c) => c.sha !== head);
  const login = ctx.account?.split("|").pop() ?? null;

  if (error) return <RetryNotice error={error} onRetry={() => setReload((n) => n + 1)} />;
  if (!files) return <p className="muted pull-pad">{t("prv.loading")}</p>;
  return (
    <div className="pull-files">
      <div className="pull-file-list">
        <div className="section-h">
          <span>{t("details.files", { count: (shown ?? files).length })}</span>
          <ChangeCounts files={shown ?? files} />
          {files.length > 0 && <FileViewToggle />}
        </div>
        {canSince && (
          <div className="pull-filters" role="group" aria-label={t("prv.sinceGroup")}>
            <button type="button" className={since ? undefined : "on"} aria-pressed={!since} onClick={() => setSinceOn(false)}>
              {t("prv.sinceAll")}
            </button>
            <button type="button" className={since ? "on" : undefined} aria-pressed={since} title={t("prv.sinceHint", { sha: reviewed.slice(0, 7) })} onClick={() => setSinceOn(true)}>
              {t("prv.since")}
            </button>
          </div>
        )}
        {since && changes && (changes.mixed || changes.conflicts.length > 0) && (
          <p className="details-note muted" title={changes.conflicts.join("\n") || undefined}>
            {changes.mixed ? t("prv.sinceMixed") : t("prv.sinceConflicts", { count: changes.conflicts.length })}
          </p>
        )}
        {checkable.length > 0 && states && (
          <p className="details-note muted" title={t(ctx.kind === "github" ? "prv.viewedGithub" : "prv.viewedLocal")}>
            <span role="status">{t("prv.viewedCount", { count: seen, total: checkable.length })}</span> · {t("prv.viewedKey")}
          </p>
        )}
        {viewed.error && (
          <p className="details-note muted" role="alert">
            {t("prv.viewedError", { error: errorMessage(t, viewed.error) })}{" "}
            <button type="button" className="link" onClick={viewed.retry}>
              {t("graph.retry")}
            </button>
          </p>
        )}
        {since && partError ? (
          <RetryNotice error={partError} onRetry={() => setPart(null)} />
        ) : !shown ? (
          <p className="details-note muted">{t("prv.loading")}</p>
        ) : shown.length === 0 ? (
          <p className="details-note muted">{t(since ? "prv.sinceNone" : "prv.noFiles")}</p>
        ) : (
          <FileList
            repo={path}
            files={shown}
            view={fileView}
            label={t("details.files", { count: shown.length })}
            isActive={(f) => file?.path === f.path}
            onOpen={setFile}
            onSpace={states ? ([f]) => mark(f) : undefined}
            dim={(f) => states?.[f.path] === "viewed"}
            describe={(f) => (states?.[f.path] ? t(`prv.${states[f.path]}`) : null)}
            onContextMenu={(e, f) => openContextMenu(e, fileMenu(t, path, f.path, head ? { change: f, load: () => loadDiff(f) } : undefined))}
            // Fils de discussion sur le fichier : toujours visibles (cf. .pull-file-list .file-actions).
            actions={(f) => {
              const mine = pending.filter((c) => c.path === f.path).length;
              const threads = comments.get(f.path);
              if (!mine && !threads && !states) return null;
              return (
                <>
                  {mine > 0 && (
                    <span className="side-meta pull-draft-count" title={t("prv.draftsOnFile", { count: mine })}>
                      <Icon name="comment" size={12} /> {mine}
                    </span>
                  )}
                  {threads && (
                    <span className="side-meta" title={t("prv.threadsOnFile", { count: threads })}>
                      <Icon name="comment" size={12} /> {threads}
                    </span>
                  )}
                  {states?.[f.path] === "changed" && (
                    <span className="viewed-changed" title={t("prv.changed")}>
                      <Icon name="edit" size={12} />
                    </span>
                  )}
                  {states && inPull.has(f.path) && (
                    // Au clavier et au lecteur d'écran : Espace sur la ligne, qui dit son état.
                    <input
                      type="checkbox"
                      tabIndex={-1}
                      aria-hidden="true"
                      title={t("prv.markViewed")}
                      checked={states[f.path] === "viewed"}
                      onMouseDown={(e) => e.preventDefault()}
                      onChange={() => mark(f)}
                    />
                  )}
                </>
              );
            }}
          />
        )}
      </div>
      <div className="pull-file-diff">
        {pending.length > 0 && (
          <div className="pull-review-bar">
            <Icon name="comment" size={13} />
            <span className="pull-review-text" role="status">
              {t("prv.reviewBar", { count: pending.length })}
              {stale ? ` ${t("prv.reviewStale")}` : login ? ` · ${t("prv.as", { login })}` : ""}
            </span>
            <span className="status-spacer" />
            <button className="btn sm primary" disabled={!!reviewBusy} onClick={onFinish}>
              {t("prv.finish.open", { count: pending.length })}
            </button>
          </div>
        )}
        {file && (!since || shown?.length) ? (
          <>
            <header className="diff-head">
              <StatusBadge status={file.status} />
              <DiffPath file={file} onContextMenu={(e) => openContextMenu(e, fileMenu(t, path, file.path, head ? { change: file, load: () => loadDiff(file) } : undefined))} />
              {diff?.data && <DiffStats diff={diff.data} />}
              <span className="status-spacer" />
              {/* Un push a pu retirer le fichier ouvert de la PR / MR : rien à cocher. */}
              {states && files.some((f) => f.path === file.path) && (
                <label className="viewed-check" title={states[file.path] === "changed" ? t("prv.changed") : t("prv.markViewed")}>
                  <input type="checkbox" checked={states[file.path] === "viewed"} onChange={() => mark(file)} />
                  {t("prv.viewedLabel")}
                </label>
              )}
              <DiffViewToggle />
            </header>
            {head && (
              <p className="muted reflog-hint" title={t("prv.diffKeys")}>
                {t("prv.diffKeys")}
              </p>
            )}
            {actionError && (
              <p className="input-error pull-pad" role="alert">
                {errorMessage(t, actionError)}
              </p>
            )}
            <div className="diff-body" ref={bodyRef}>
              <DiffBody
                data={diff?.data ?? undefined}
                error={diff?.error ?? undefined}
                onRetry={() => setDiffReload((n) => n + 1)}
                resetKey={file.path}
                copyAs={file}
                notes={notes}
                lineMenu={canComment ? (at) => (!at ? [] : [{ label: t("prv.lineComment", { line: lineName(t, at) }), onClick: () => compose(at) }]) : undefined}
                onComment={canComment ? compose : undefined}
                blame={file.status === "D" || !head ? undefined : { path, file: file.path, rev: head, beforeReveal: () => usePullList.getState().close(path) }}
                binarySides={head && (from ?? base) ? commitSides(path, file, head, from ?? base) : undefined}
              />
            </div>
          </>
        ) : (
          <p className="muted pull-pad">{t("prv.pickFile")}</p>
        )}
      </div>
    </div>
  );
}


/** Onglet Checks : à gauche les checks rangés par état (comme les jobs de l'écran CI), à droite
 *  celui qu'on a choisi — étapes et journal quand c'est un job de GitHub Actions ou de GitLab
 *  (le même panneau que l'écran CI), sinon le lien vers l'application qui l'a lancé. Le premier
 *  en échec (sinon en cours) est choisi d'office. */
function Checks({ ctx, d }: { ctx: PullContext; d: PullDetail }) {
  const { t } = useTranslation();
  const act = usePullList((s) => s.act);
  const busy = usePullList((s) => detailEntry(s, ctx, d.number)?.busy ?? null);
  const actionError = usePullList((s) => detailEntry(s, ctx, d.number)?.actionError ?? null);
  const [sel, setSel] = useState<string | null>(null);
  const [toLog, setToLog] = useState(0);
  /** Demande de focus du journal déjà servie : un autre check choisi ensuite ne le reprend pas. */
  const served = useRef(0);
  if (d.checksList.length === 0) return <p className="muted pull-pad">{t("prv.noChecks")}</p>;
  const keyed = d.checksList.map((c, i) => ({ c, key: `${c.name}|${c.job ?? i}` }));
  const first = keyed.find((x) => x.c.state === "failure") ?? keyed.find((x) => x.c.state === "pending") ?? keyed[0];
  const chosen = keyed.find((x) => x.key === sel) ?? first;
  const failing = d.checksList.filter((c) => c.state === "failure").length;
  return (
    <div className="ci-detail pull-checks">
      <div className="ci-detail-side">
        <div className="ci-detail-head">
          <span className="ci-detail-title">
            {t("prv.checksOf")}
            {d.headSha && <span className="mono muted"> · {d.headSha.slice(0, 7)}</span>}
          </span>
        </div>
        {actionError && (
          <p className="details-note" role="alert">
            {errorMessage(t, actionError)}
          </p>
        )}
        <CiGroups
          idPrefix="check"
          label={t("prv.tab.checks")}
          items={keyed.map((x) => ({ key: x.key, name: x.c.name, state: x.c.state }))}
          selected={chosen.key}
          onSelect={setSel}
          onEnter={() => {
            // Check d'une autre application : Entrée l'ouvre dans le navigateur.
            if (!chosen.c.run || !chosen.c.job) {
              if (chosen.c.url) void api.openUrl(chosen.c.url).catch(() => {});
            } else setToLog((n) => n + 1);
          }}
          stateLabel={(s) => t(`prv.checks.${s}`)}
          action={
            d.canUpdate &&
            d.retry.length > 0 &&
            failing > 0 && (
              <button className="mini checks-retry" disabled={!!busy} onClick={() => void act(ctx, d.number, { type: "retryFailed", runs: d.retry })}>
                <Icon name="fetch" size={13} />
                {busy === "retryFailed" ? t("prv.retrying") : t("ci.retryFailed", { count: failing })}
              </button>
            )
          }
        />
      </div>
      <CheckPane
        key={chosen.key}
        ctx={ctx}
        check={chosen.c}
        onPlayed={() => {
          // Le job lancé quitte « À lancer » dans la liste, et reste celui affiché.
          setSel(chosen.key);
          void usePullList.getState().loadDetail(ctx, d.number);
        }}
        focusLog={toLog > served.current ? toLog : 0}
        onLogFocused={() => (served.current = toLog)}
        onEscape={() => document.getElementById("check-tree")?.focus()}
      />
    </div>
  );
}

/** Le check choisi : son job (étapes, journal) lu sur la forge, relu tant qu'il tourne. */
function CheckPane({ ctx, check, onPlayed, focusLog, onLogFocused, onEscape }: { ctx: PullContext; check: PullCheck; onPlayed: () => void; focusLog: number; onLogFocused: () => void; onEscape: () => void }) {
  const { t } = useTranslation();
  const [jobs, setJobs] = useState<CiJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const { run, job: jobId } = check;
  useEffect(() => {
    if (!run || !jobId) return;
    let live = true;
    api.ciJobs(ctx.kind, ctx.url, ctx.account, ctx.repo, run).then(
      (list) => {
        if (!live) return;
        setJobs(list);
        setError(null);
        setNow(Math.floor(Date.now() / 1000));
      },
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [ctx.kind, ctx.url, ctx.account, ctx.repo, run, jobId, tick]);
  const job = jobs?.find((j) => j.id === jobId) ?? null;
  const active = !!job && isActiveState(job.state);
  useLivePoll(active, 10_000, job ? `${job.id}:${job.state}` : "", () => setTick((n) => n + 1));
  if (!run || !jobId)
    return (
      <section className="ci-job-view checks-external" aria-label={check.name}>
        <div className="ci-job-head">
          <span className={`pull-state ci-state ci-${check.state === "pending" ? "running" : check.state}`}>{t(`prv.checks.${check.state}`)}</span>
          <span className="ci-job-title" title={check.name}>
            {check.name}
          </span>
          {check.url && (
            <button className="btn sm" onClick={() => void api.openUrl(check.url!).catch(() => {})}>
              <Icon name="external" size={13} />
              {t("prv.checkOpen")}
            </button>
          )}
        </div>
        <p className="muted pull-pad">{t("prv.checkExternal")}</p>
      </section>
    );
  if (error && !jobs) return <RetryNotice error={error} onRetry={() => setTick((n) => n + 1)} />;
  if (!job) return <p className="muted pull-pad">{jobs ? t("prv.checkGone") : t("details.loading")}</p>;
  const retry = async (j: CiJob) => {
    if (isActiveState(j.state)) return;
    try {
      useApp.getState().notify(await startJob(ctx, j, t));
      setJobs((list) => list && list.map((x) => (x.id === j.id ? { ...x, state: "pending", started: 0, finished: 0 } : x)));
      setTick((n) => n + 1);
      if (canPlay(ctx.kind, j)) onPlayed();
    } catch (e) {
      useApp.setState({ error: errorCode(e) });
    }
  };
  return <CiJobPane ctx={ctx} job={job} now={now} tick={tick} focusLog={focusLog} onLogFocused={onLogFocused} onEscape={onEscape} onRetry={(j) => void retry(j)} />;
}
