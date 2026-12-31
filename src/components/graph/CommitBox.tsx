// Zone de commit : résumé (compteur de caractères), description, amend, « pousser après »,
// « ignorer les hooks » (`--no-verify`),
// l'identité du commit (nom et e-mail réels, juste au-dessus du bouton), bouton. Pendant un
// merge / rebase arrêté sur des conflits : bandeau Continuer / Annuler.

import { useEffect, useId, useState } from "react";
import { api } from "../../lib/api";
import { useTranslation } from "react-i18next";
import type { Operation } from "../../lib/types";
import { useApp } from "../../store/app";
import { useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { activeProfile, useProfiles } from "../../store/profiles";
import { useWork } from "../../store/worktree";
import { ShaText } from "../ShaText";
import { Icon } from "../Icon";
import { ProfilePill } from "../ProfilePill";
import { CoAuthors } from "./CoAuthors";
import { DEFAULT_REPO_UI } from "./RefsSidebar";
import { pressed, useShortcuts } from "../../lib/useShortcut";

/** Dernier message de merge proposé, par dépôt. */
const prefilledMerge = new Map<string, string>();

/** Longueur conseillée de la ligne de résumé. */
export const SUMMARY_LIMIT = 72;

/** Opération en cours : un merge se termine par un commit, les autres par « Continuer ». */
function OperationBanner({ path, op, edit }: { path: string; op: Operation; edit: string | null }) {
  const { t } = useTranslation();
  const running = useOps((s) => !!s.running[path]);
  const ops = useOps.getState();
  const busy = running ? t("repo.busy") : undefined;
  // Compact (une ligne) : la place reste aux listes de fichiers ; l'explication en infobulle.
  // Rebase arrêté pour modifier un commit : l'explication est visible (pas de conflit à voir).
  return (
    <div className="op-banner" title={edit ? undefined : t(op === "merge" ? "op.mergeHint" : "op.continueHint")}>
      {/* Seul le texte est annoncé, pas les libellés des boutons. */}
      <div className="op-title" role="status">
        <Icon name={edit ? "commit" : "alert"} size={15} />
        {edit ? <ShaText text={t("op.rebaseEdit", { sha: edit.slice(0, 7) })} /> : t(`op.${op}`)}
      </div>
      {edit && (
        <p className="op-hint" role="status">
          {t("op.editHint")}
        </p>
      )}
      <div className="op-actions">
        {/* Pendant une commande : focalisables, la raison lue ; le focus reste au même bouton. */}
        <button className="mini" aria-disabled={running || undefined} aria-description={busy} onClick={() => !running && ops.abortOperation(path)}>
          {t("op.abort")}
        </button>
        {op !== "merge" && (
          <button className="mini primary" aria-disabled={running || undefined} aria-description={busy} onClick={() => !running && ops.continueOperation(path)}>
            {t("op.continue")}
          </button>
        )}
      </div>
    </div>
  );
}

/** `onStash` : stash partiel (fenêtre des fichiers à mettre de côté) ; absent : bouton désactivé. */
export function CommitBox({ path, onStash }: { path: string; onStash?: () => void }) {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const countId = useId();
  const work = useWork((s) => s.repos[path]);
  const setDraft = useWork((s) => s.setDraft);
  const setAmend = useWork((s) => s.setAmend);
  const commit = useWork((s) => s.commit);
  // Pas de commit à modifier dans un dépôt vide.
  const hasHead = useGraph((s) => !!s.graphs[path]?.refs?.head);
  const detached = useGraph((s) => !!s.graphs[path]?.refs && !s.graphs[path]?.refs?.headBranch);
  const ui = useApp((s) => s.repoUi[path]) ?? DEFAULT_REPO_UI;
  const setUi = useApp((s) => s.setRepoUi);
  const opRunning = useOps((s) => !!s.running[path]);
  const push = useOps((s) => s.push);
  const operation = work?.status?.operation ?? null;
  const mergeMessage = work?.status?.mergeMessage ?? null;
  const rebaseEdit = (operation === "rebase" && work?.status?.rebaseEdit) || null;
  const pushAfter = !!ui.pushAfterCommit && !detached;

  // Identité qu'aurait le commit (profil actif, sinon config git) : relue quand le profil change.
  // Relue une fois le choix de profil enregistré côté Rust (`saved`), pas avant.
  const activeId = useProfiles((s) => activeProfile(path, s)?.id ?? null);
  const profiles = useProfiles((s) => s.profiles);
  const saved = useProfiles((s) => s.saved);
  const [identity, setIdentity] = useState<{ name: string; email: string } | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api.commitIdentity(path).then(
      (id) => live && setIdentity(id),
      () => live && setIdentity(null),
    );
    return () => {
      live = false;
    };
  }, [path, activeId, profiles, saved]);

  // Merge en cours : message préparé par git, proposé une seule fois par dépôt (même si le
  // panneau est recréé : un message effacé exprès ne revient pas).
  useEffect(() => {
    if (operation !== "merge" || !mergeMessage || prefilledMerge.get(path) === mergeMessage) return;
    prefilledMerge.set(path, mergeMessage);
    const d = useWork.getState().repos[path]?.draft;
    if (d && !d.summary && !d.body && !d.amend) {
      const [summary, ...rest] = mergeMessage.split("\n");
      setDraft(path, { summary, body: rest.join("\n").trim() });
    }
  }, [operation, mergeMessage, path, setDraft]);

  const draft = work?.draft ?? { summary: "", body: "", amend: false };
  const staged = new Set(work?.status?.staged.map((f) => f.path) ?? []).size;
  const conflicts = work?.status?.conflicted.length ?? 0;
  const busy = !!work?.busy || opRunning;
  // Un merge se termine par un commit même si la résolution ne laisse rien d'indexé
  // (version locale gardée partout).
  const canCommit =
    !busy && draft.summary.trim() !== "" && (draft.amend || staged > 0 || operation === "merge") && conflicts === 0;
  const length = draft.summary.length;
  // Champ des co-auteurs : ouvert à la demande (pour ce dépôt), et dès que le message en a.
  // `focus` : ouvert par son bouton, le curseur y va.
  const [coOpen, setCoOpen] = useState<{ path: string; focus: boolean } | null>(null);
  // Au retour sur ce dépôt, le champ ne reprend pas le curseur.
  useEffect(() => () => setCoOpen(null), [path]);
  const coAuthors = draft.coAuthors ?? [];
  const coShown = coOpen?.path === path || coAuthors.length > 0;

  const submit = async () => {
    if (!canCommit) return;
    // Garde-fou : profil actif qui ne correspond pas au remote.
    if (!(await useProfiles.getState().confirmIdentity(path))) return;
    if (!(await commit(path))) return;
    setCoOpen(null);
    if (pushAfter) await push(path);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (pressed(e.nativeEvent, "commit")) {
      e.preventDefault();
      submit();
    }
  };

  // Pourquoi le bouton est grisé (affiché, et lu avec le bouton) ; sinon, le raccourci.
  let hint: string | null = null;
  if (conflicts > 0) hint = t("commit.conflicts");
  else if (!draft.amend && staged === 0 && operation !== "merge") hint = t("commit.nothingStaged");
  else if (draft.summary.trim() === "") hint = t("commit.needSummary");
  else if (busy) hint = t("repo.busy");

  // Rebase arrêté pour modifier un commit : la zone de commit reste là (découper le commit,
  // ou « Modifier le dernier commit » pour changer aussi son message).
  if (operation && operation !== "merge" && !rebaseEdit) {
    return (
      <div className="commit-box">
        <OperationBanner path={path} op={operation} edit={null} />
      </div>
    );
  }

  return (
    <form
      className="commit-box"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {operation && <OperationBanner path={path} op={operation} edit={rebaseEdit} />}
      <div className="commit-label">
        <label htmlFor={`summary-${path}`}>{t("commit.message")}</label>
        {!coShown && (
          <button type="button" className="link commit-coauthors-add" disabled={busy} aria-label={t("commit.coAuthorsAdd")} title={t("commit.coAuthorsHint")} onClick={() => setCoOpen({ path, focus: true })}>
            {t("commit.coAuthors")}
          </button>
        )}
        <span id={countId} className={length > SUMMARY_LIMIT ? "commit-count over" : "commit-count"} title={t("commit.countHint", { limit: SUMMARY_LIMIT })}>
          {length} / {SUMMARY_LIMIT}
        </span>
      </div>
      <input
        id={`summary-${path}`}
        aria-describedby={countId}
        className="commit-summary"
        value={draft.summary}
        placeholder={t("commit.summary")}
        onChange={(e) => setDraft(path, { summary: e.target.value })}
        onKeyDown={onKeyDown}
        autoComplete="off"
        spellCheck
      />
      <textarea
        className="commit-body"
        aria-label={t("commit.description")}
        placeholder={t("commit.description")}
        value={draft.body}
        onChange={(e) => setDraft(path, { body: e.target.value })}
        onKeyDown={onKeyDown}
        spellCheck
      />
      {coShown && (
        <CoAuthors
          key={path}
          path={path}
          me={identity?.email ?? null}
          selected={coAuthors}
          focus={coOpen?.path === path && coOpen.focus}
          disabled={busy}
          onChange={(people) => {
            setDraft(path, { coAuthors: people });
            // Le dernier retiré : le champ reste, pour en choisir un autre.
            if (!people.length) setCoOpen((o) => o ?? { path, focus: false });
          }}
          onSubmit={() => void submit()}
        />
      )}
      <div className="commit-options">
        <label title={t("commit.amendHint")}>
          <input type="checkbox" checked={draft.amend} disabled={busy || !hasHead} aria-description={t("commit.amendHint")} onChange={(e) => setAmend(path, e.target.checked)} />
          {t("commit.amend")}
        </label>
        <label title={t("commit.pushAfterHint")}>
          <input
            type="checkbox"
            checked={pushAfter}
            disabled={busy || detached}
            aria-description={t("commit.pushAfterHint")}
            onChange={(e) => setUi(path, { ...ui, pushAfterCommit: e.target.checked })}
          />
          {t("commit.pushAfter")}
        </label>
        <label title={t("commit.skipHooksHint")}>
          <input
            type="checkbox"
            checked={!!ui.skipHooks}
            disabled={busy}
            aria-description={t("commit.skipHooksHint")}
            onChange={(e) => setUi(path, { ...ui, skipHooks: e.target.checked })}
          />
          {t("commit.skipHooks")}
        </label>
      </div>
      {/* L'identité du commit, toujours à la même place : nom et e-mail que git va écrire. */}
      <div className={identity === null ? "commit-as none" : "commit-as"}>
        {identity === undefined ? null : identity ? (
          <span className="commit-as-id" title={`${identity.name} <${identity.email}>`}>
            {t("commit.as")} <strong>{identity.name}</strong> <span className="commit-as-mail">‹{identity.email}›</span>
          </span>
        ) : (
          <span className="commit-as-id">
            <Icon name="alert" size={13} /> {t("commit.noIdentity")}
          </span>
        )}
        <ProfilePill path={path} className="commit-profile" />
      </div>
      <p id={`${countId}-hint`} className="commit-hint">
        {hint ?? t("commit.shortcutHint", { keys: shortcut.label("commit") })}
      </p>
      <div className="commit-actions">
        {/* Grisé mais focalisable : sa raison est lue avec lui. */}
        <button
          type="submit"
          className={rebaseEdit ? "btn commit-btn" : "btn primary commit-btn"}
          aria-disabled={!canCommit || undefined}
          aria-describedby={`${countId}-hint`}
          aria-keyshortcuts={shortcut.aria("commit")}
          title={shortcut.label("commit")}
        >
          {draft.amend ? t("commit.amendButton") : t("commit.button", { count: staged })}
        </button>
        <button type="button" className="btn stash-btn" disabled={!onStash} onClick={onStash} title={t("staging.stashFilesHint")}>
          <Icon name="stash" size={15} />
          <span className="stash-label">{t("staging.stashShort")}</span>
        </button>
      </div>
    </form>
  );
}
