// Message d'un commit en cours de modification, dans le panneau de détails : résumé et
// description, à la place du titre. Ctrl+Entrée (raccourci « Commiter ») enregistre, Échap
// annule.

import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShortcuts, pressed } from "../../lib/useShortcut";
import { detailsKey } from "../../store/graph";
import { useOps } from "../../store/ops";
import { useReword } from "../../store/reword";
import { SUMMARY_LIMIT } from "./CommitBox";
import { jumpTo } from "./CommitText";

/** `onClose` : juste avant de refermer (le titre du commit reprend le focus). */
export function RewordForm({ path, sha, onClose }: { path: string; sha: string; onClose: () => void }) {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const id = useId();
  const draft = useReword((s) => s.drafts[detailsKey(path, sha)]);
  const set = useReword((s) => s.set);
  const running = useOps((s) => !!s.running[path]);
  const [saving, setSaving] = useState(false);
  const summaryRef = useRef<HTMLInputElement>(null);
  useEffect(() => summaryRef.current?.focus(), []);
  if (!draft) return null;

  const empty = !draft.summary.trim();
  const why = empty ? t("errors.empty_message") : running || saving ? t("repo.busy") : undefined;
  const close = () => {
    onClose();
    set(path, sha, undefined);
  };
  const save = async () => {
    if (why) return;
    setSaving(true);
    const message = [draft.summary.trim(), draft.body.trim()].filter(Boolean).join("\n\n");
    // Réussi : le commit recréé est sélectionné, et son titre prend le focus.
    const next = await useOps.getState().reword(path, sha, message);
    setSaving(false);
    if (!next) return;
    set(path, sha, undefined);
    await jumpTo(path, null, next);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (pressed(e.nativeEvent, "commit")) {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <form
      className="reword-form"
      aria-label={t("reword.title")}
      onKeyDown={onKeyDown}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="commit-label">
        <label htmlFor={`${id}-summary`}>{t("commit.message")}</label>
        <span id={`${id}-count`} className={draft.summary.length > SUMMARY_LIMIT ? "commit-count over" : "commit-count"} title={t("commit.countHint", { limit: SUMMARY_LIMIT })}>
          {draft.summary.length} / {SUMMARY_LIMIT}
        </span>
      </div>
      <input
        ref={summaryRef}
        id={`${id}-summary`}
        aria-describedby={`${id}-count`}
        className="commit-summary"
        value={draft.summary}
        placeholder={t("commit.summary")}
        onChange={(e) => set(path, sha, { ...draft, summary: e.target.value })}
        autoComplete="off"
        spellCheck
      />
      <textarea
        className="commit-body"
        aria-label={t("commit.description")}
        placeholder={t("commit.description")}
        value={draft.body}
        onChange={(e) => set(path, sha, { ...draft, body: e.target.value })}
        spellCheck
      />
      <div className="reword-actions">
        <button type="button" className="btn sm" onClick={close}>
          {t("reword.cancel")}
        </button>
        <button type="submit" className="btn sm primary" aria-disabled={!!why || undefined} aria-description={why} aria-keyshortcuts={shortcut.aria("commit")} title={why ?? shortcut.label("commit")}>
          {t("reword.save")}
        </button>
      </div>
    </form>
  );
}
