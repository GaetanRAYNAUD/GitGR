// « Terminer la relecture » d'une PR / MR (comme GitHub) : un message facultatif et la décision
// — commenter, approuver, demander des changements (GitHub) — envoyés d'un coup avec les
// commentaires en attente. Ouverte depuis le bandeau de l'onglet Fichiers et depuis la
// discussion, à la place de boutons « … et publier » répartis entre les deux.
//
// Clavier : le message a le focus ; Tab vers les choix (flèches entre eux), Ctrl+Entrée envoie,
// Échap ferme (le message reste en brouillon pour la prochaine fois).

import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../../lib/errors";
import { trapTab } from "../../lib/focusTrap";
import { useDismiss } from "../../lib/useDismiss";
import { useRestoreFocus } from "../../lib/useRestoreFocus";
import type { PullDetail } from "../../lib/types";
import { useApp } from "../../store/app";
import { detailEntry, type PullContext, usePullList } from "../../store/pullList";
import { draftsText, reviewPayload, useDrafts, useReviewDrafts } from "../../store/reviewDrafts";
import { Icon } from "../Icon";
import { ctrlEnter, useDraft } from "./viewKit";

export type ReviewEvent = "comment" | "approve" | "changes";

/** Décisions possibles : GitHub ne laisse ni approuver ni demander des changements sur sa propre
 *  PR ; GitLab n'a pas de demande de changements dans son API. */
export function reviewEvents(kind: PullContext["kind"], own: boolean): ReviewEvent[] {
  if (own) return ["comment"];
  return kind === "github" ? ["comment", "approve", "changes"] : ["comment", "approve"];
}

/** Ce qui empêche d'envoyer, ou `null`. */
export function reviewBlocker(event: ReviewEvent, body: string, drafts: number, stale: boolean): "stale" | "message" | "empty" | null {
  if (stale) return "stale";
  // GitHub exige un texte pour demander des changements.
  if (event === "changes" && !body.trim()) return "message";
  // Un simple commentaire sans rien : rien à envoyer.
  if (event === "comment" && !drafts && !body.trim()) return "empty";
  return null;
}

export function FinishReview({
  ctx,
  d,
  own,
  draftKey,
  onClose,
  onDiscard,
}: {
  ctx: PullContext;
  d: PullDetail;
  /** Sa propre PR (GitHub) : seulement commenter. */
  own: boolean;
  /** Clé du brouillon du message (gardé si la fenêtre est fermée sans envoyer). */
  draftKey: string;
  onClose: () => void;
  /** Abandonner les commentaires en attente (après confirmation, fenêtre fermée). */
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const pending = useDrafts(ctx, d.number);
  const act = usePullList((s) => s.act);
  const busy = usePullList((s) => detailEntry(s, ctx, d.number)?.busy ?? null) === "review";
  const [body, setBody] = useDraft(draftKey);
  const events = reviewEvents(ctx.kind, own);
  const [event, setEvent] = useState<ReviewEvent>("comment");
  const [error, setError] = useState<string | null>(null);
  const stale = pending.some((c) => c.sha !== d.headSha);
  const blocker = reviewBlocker(event, body, pending.length, stale);
  const login = ctx.account?.split("|").pop() ?? null;
  useDismiss(ref, true, () => !busy && onClose());
  useRestoreFocus();

  const send = async () => {
    if (blocker || busy) return;
    // Une autre action sur la PR / MR en cours (réponse, merge…) : rien ne part, on le dit.
    if (detailEntry(usePullList.getState(), ctx, d.number)?.busy) {
      setError("review_busy");
      return;
    }
    setError(null);
    const ok = await act(ctx, d.number, { type: "review", event, body, sha: d.headSha ?? undefined, ...reviewPayload(pending) });
    const failure = detailEntry(usePullList.getState(), ctx, d.number)?.actionError ?? null;
    // Commentaires publiés (même si la suite a échoué) : plus rien en attente.
    if (ok || failure?.startsWith("review_comments_published")) useReviewDrafts.getState().clear(ctx, d.number);
    if (ok) {
      setBody("");
      useApp.getState().notify(t(`prv.finish.done.${event}`, { count: pending.length }));
      onClose();
    } else setError(failure);
  };
  const copy = () =>
    void navigator.clipboard?.writeText(draftsText(pending)).then(
      () => useApp.getState().notify(t("prv.draftsCopied", { count: pending.length })),
      () => useApp.getState().notify(t("ci.log.copyFailed")),
    );

  const why = blocker === "stale" ? t("prv.reviewStale") : blocker === "message" ? t("prv.finish.needMessage") : blocker === "empty" ? t("prv.finish.empty") : null;
  return (
    <div className="overlay">
      <div className="dialog finish-review" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} ref={ref} onKeyDown={(e) => trapTab(e, ref.current)}>
        <h2 id={`${id}-title`}>{t("prv.finish.title")}</h2>
        <p className="muted finish-review-sub">
          {pending.length ? t("prv.finish.pending", { count: pending.length }) : t("prv.finish.none")}
          {login && ` · ${t("prv.as", { login })}`}
        </p>
        <label className="input-field">
          <span>{t("prv.finish.message")}</span>
          <textarea
            className="pf-input finish-review-body"
            rows={4}
            autoFocus
            value={body}
            disabled={busy}
            placeholder={t(event === "changes" ? "prv.finish.messageRequired" : "prv.finish.messageOptional")}
            aria-required={event === "changes" || undefined}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={ctrlEnter(() => void send())}
          />
        </label>
        <fieldset className="dialog-radios" disabled={busy}>
          <legend className="visually-hidden">{t("prv.finish.decision")}</legend>
          {events.map((ev) => (
            <label key={ev} className={ev === event ? "dialog-radio on" : "dialog-radio"}>
              <input type="radio" name={`${id}-event`} value={ev} checked={ev === event} onChange={() => setEvent(ev)} aria-describedby={`${id}-${ev}`} />
              <span className="dialog-radio-text">
                <span className="dialog-radio-label">{t(`prv.finish.event.${ev}`)}</span>
                <span id={`${id}-${ev}`} className="dialog-radio-hint">
                  {t(`prv.finish.hint.${ev}`, { count: pending.length })}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {own && <p className="muted finish-review-note">{t("prv.finish.own")}</p>}
        {error && (
          <p className="input-error" role="alert">
            {errorMessage(t, error)}
          </p>
        )}
        {/* La raison sur sa ligne, au-dessus des boutons (sinon elle les fait passer à la ligne). */}
        {why && (
          <p id={`${id}-why`} className="dialog-why finish-review-why">
            {why}
          </p>
        )}
        <div className="dialog-actions">
          {pending.length > 0 && (
            <button
              type="button"
              className="link danger-text finish-review-discard"
              disabled={busy}
              onClick={() => {
                onClose();
                onDiscard();
              }}
            >
              {t("prv.finish.discard", { count: pending.length })}
            </button>
          )}
          {stale && pending.length > 0 && (
            <button type="button" className="btn" onClick={copy}>
              <Icon name="copy" size={13} />
              {t("prv.copyDrafts")}
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {t("confirm.cancel")}
          </button>
          <button
            type="button"
            className="btn primary"
            aria-disabled={!!blocker || undefined}
            aria-describedby={why ? `${id}-why` : undefined}
            disabled={busy}
            title={t("prv.commentHint")}
            onClick={() => void send()}
          >
            {busy ? t("prv.sending") : t("prv.finish.send")}
          </button>
        </div>
      </div>
    </div>
  );
}
