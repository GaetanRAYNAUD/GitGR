// Suggestion de code d'un commentaire de relecture : les lignes actuelles puis celles proposées,
// et « Appliquer », qui ajoute un commit sur la branche de la PR / MR par la forge.

import { useTranslation } from "react-i18next";
import type { PullComment, PullDetail, PullThread } from "../../lib/types";
import { useApp } from "../../store/app";
import { detailEntry, type PullContext, usePullList } from "../../store/pullList";
import { draftsKey, useReviewDrafts } from "../../store/reviewDrafts";
import { confirmAction } from "./viewKit";

export function SuggestionBlock({ ctx, d, th, comment, n, nested, lines }: { ctx: PullContext; d: PullDetail; th?: PullThread; comment?: PullComment; n: number; nested?: boolean; lines: string[] }) {
  const { t } = useTranslation();
  const act = usePullList((s) => s.act);
  const busy = usePullList((s) => detailEntry(s, ctx, d.number)?.busy ?? null);
  // GitHub : toutes celles d'un commentaire portent sur ses lignes. GitLab : chacune les siennes.
  const s = comment?.suggestions?.[ctx.kind === "github" ? 0 : n];
  const open = d.state === "open" || d.state === "draft";
  // GitLab applique son propre texte ; GitHub reçoit les lignes lues ici, sûres hors liste et citation.
  const can = !!s?.appliable && !!th?.path && !!d.headSha && open && (ctx.kind === "gitlab" || (d.canUpdate && !nested));
  const apply = async () => {
    if (!s || !can || busy) return;
    // Le commit change la version de la PR / MR : une relecture en attente n'y serait plus publiable.
    const waiting = useReviewDrafts.getState().drafts[draftsKey(ctx, d.number)]?.filter((c) => c.sha === d.headSha).length ?? 0;
    if (waiting && !(await confirmAction(t("prv.suggestion.pendingTitle"), t("prv.suggestion.pendingBody", { count: waiting }), t("prv.suggestion.apply")))) return;
    const ok = await act(ctx, d.number, { type: "applySuggestion", suggestion: s.id, thread: th!.id, path: th!.path!, start: s.start, line: s.line, lines, sha: d.headSha!, author: comment?.author ?? null });
    if (ok) useApp.getState().notify(t("prv.suggestion.done", { branch: d.sourceBranch }));
  };
  return (
    <div className="suggestion">
      <div className="suggestion-head">
        <span>{s ? t("prv.suggestion.title", { count: s.line - s.start + 1, from: s.start, to: s.line }) : t("prv.suggestion.short")}</span>
        <span className="status-spacer" />
        {s?.applied ? (
          <span className="muted">{t("prv.suggestion.applied")}</span>
        ) : can ? (
          <button type="button" className="btn sm" disabled={!!busy} title={t("prv.suggestion.hint", { branch: d.sourceBranch })} onClick={() => void apply()}>
            {t(busy === "applySuggestion" ? "prv.sending" : "prv.suggestion.apply")}
          </button>
        ) : (
          s && !s.appliable && <span className="muted">{t("prv.suggestion.outdated")}</span>
        )}
      </div>
      <pre>
        {(s?.before ?? []).map((l, i) => (
          <del key={`-${i}`}>
            <span className="sign">-</span>
            {l}
          </del>
        ))}
        {lines.map((l, i) => (
          <ins key={`+${i}`}>
            <span className="sign">+</span>
            {l}
          </ins>
        ))}
        {!lines.length && !s?.before.length && <span className="muted">{t("prv.suggestion.remove")}</span>}
      </pre>
    </div>
  );
}
