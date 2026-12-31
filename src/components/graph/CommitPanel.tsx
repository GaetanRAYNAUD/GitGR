// Panneau de droite : détails du commit sélectionné et liste de ses fichiers.

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openContextMenu } from "../ContextMenu";
import { useLostView, useCiView } from "../../store/range";
import { PROVIDER_NAMES } from "../../lib/providers";
import { AuthorBadge, useAuthorContext } from "./CommitGraph";
import { authorItem, fileMenu } from "./menus";
import { CommitText, jumpBack, jumpTo, panelNav } from "./CommitText";
import { api } from "../../lib/api";
import { useLivePoll } from "../../lib/activity";
import { ciSignature, runTitle } from "../../store/ciRuns";
import { errorMessage } from "../../lib/errors";
import { LAYOUT, useWidthStyle } from "../../lib/layout";
import type { CiRun, CommitDetails, CommitSignature } from "../../lib/types";
import { usePullContexts } from "../../store/pullList";
import { CI_ICONS } from "./CiView";
import { useApp } from "../../store/app";
import { useAuthorAvatars } from "../../store/avatars";
import { detailsKey, useGraph, WIP } from "../../store/graph";
import { Icon } from "../Icon";
import { ResizableBlock } from "../Splitter";
import { ChangeCounts, FileList, FileViewToggle } from "./FileList";
import { PickedPanel } from "./PickedPanel";
import { RewordForm } from "./RewordForm";
import { StagingPanel } from "./StagingPanel";
import { StashPanel } from "./StashPanel";
import { onHead } from "../../lib/multiSelect";
import { startReword, useReword } from "../../store/reword";
import { useWork } from "../../store/worktree";
import { useStashList } from "../../store/stashes";
import { stashLabel } from "../../lib/stashes";
import { pressed } from "../../lib/useShortcut";

/** Longueur d'un SHA abrégé, comme dans le graphe. */
const SHORT = 7;

function CopySha({ sha }: { sha: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const id = setTimeout(() => setState("idle"), 1500);
    return () => clearTimeout(id);
  }, [state]);
  const title = state === "copied" ? t("details.copied") : state === "failed" ? t("details.copyFailed") : t("details.copy");
  return (
    <>
      <button
        type="button"
        className="icon-btn sm"
        aria-label={t("details.copy")}
        title={title}
        onClick={() => {
          const done = navigator.clipboard?.writeText(sha);
          if (!done) return setState("failed");
          done.then(
            () => setState("copied"),
            () => setState("failed"),
          );
        }}
      >
        <Icon name={state === "copied" ? "check" : state === "failed" ? "alert" : "copy"} size={14} />
      </button>
      {/* Résultat de la copie annoncé aux lecteurs d'écran. */}
      <span className="visually-hidden" role="status">
        {state === "idle" ? "" : title}
      </span>
    </>
  );
}

/** Signature du commit (lue à part : la vérification par gpg peut prendre un instant). Rien
 *  pour un commit non signé. */
function SignatureLine({ path, sha }: { path: string; sha: string }) {
  const { t } = useTranslation();
  const [sig, setSig] = useState<{ sha: string; value: CommitSignature } | null>(null);
  useEffect(() => {
    let live = true;
    api.commitSignature(path, sha).then(
      (value) => live && setSig({ sha, value }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path, sha]);
  const s = sig?.sha === sha ? sig.value : null;
  if (!s || s.status === "none") return null;
  const ok = s.status === "good" || s.status === "untrusted";
  const kind = s.kind === "ssh" ? "SSH" : "GPG";
  const detail = [s.signer, s.key].filter(Boolean).join(" · ");
  return (
    <div className={`signature-line sig-${s.status}`} title={[t(`signature.hint.${s.status}`), detail].filter(Boolean).join("\n")}>
      <Icon name={ok ? "check" : s.status === "unknown" ? "lock" : "alert"} size={13} />
      <span>{t(`signature.status.${s.status}`, { kind })}</span>
      {s.signer && <span className="muted signature-signer">{s.signer}</span>}
    </div>
  );
}

/** Exécutions de CI déjà lues, par forge et commit (une minute) : revenir sur un commit ne
 *  redemande rien. */
const ciCache = new Map<string, { at: number; runs: CiRun[] }>();
const CI_TTL = 60_000;
/** Attente avant de demander la CI d'un commit : parcourir le graphe au clavier ne lance pas
 *  une requête par commit. */
const CI_DELAY = 400;
const CI_REFRESH = 30_000;
const isActive = (r: CiRun) => r.state === "running" || r.state === "pending";

/** CI du commit sur la forge du remote (origin d'abord) : une pastille par exécution, qui
 *  ouvre son détail dans le navigateur. Rien sans compte, sans exécution, ou en cas d'erreur
 *  (une forge injoignable ne doit pas encombrer les détails). */
function CiLine({ path, sha }: { path: string; sha: string }) {
  const { t } = useTranslation();
  const contexts = usePullContexts(path);
  const ctx = contexts.find((c) => c.remote === "origin" && c.account) ?? contexts.find((c) => c.account);
  const key = ctx ? `${ctx.kind}|${ctx.url}|${ctx.repo}|${ctx.account}|${sha}` : null;
  const [runs, setRuns] = useState<{ key: string; list: CiRun[] } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!ctx || !key) return;
    const cached = ciCache.get(key);
    if (cached && Date.now() - cached.at < CI_TTL) {
      setRuns({ key, list: cached.runs });
      return;
    }
    let live = true;
    const id = setTimeout(
      () => {
        api.ciRuns(ctx.kind, ctx.url, ctx.account, ctx.repo, null, sha).then(
          (list) => {
            // Une exécution en cours : pas gardée, elle va changer.
            if (!list.some(isActive)) ciCache.set(key, { at: Date.now(), runs: list });
            if (live) setRuns({ key, list });
          },
          () => {},
        );
      },
      tick ? 0 : CI_DELAY,
    );
    return () => {
      live = false;
      clearTimeout(id);
    };
    // `key` résume le contexte et le commit ; `tick` : relecture d'une exécution en cours.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  const list = runs?.key === key ? runs.list : [];
  // Exécution en cours : relue toutes les 30 s tant que la ligne est affichée, de moins en moins
  // souvent si rien ne bouge, jamais fenêtre cachée ou inactive.
  const active = list.some(isActive);
  useLivePoll(active, CI_REFRESH, `${key}|${ciSignature(list)}`, () => setTick((n) => n + 1));
  if (!list.length) return null;
  return (
    <div className="commit-ci-runs" role="group" aria-label={t("ci.commitLabel")}>
      <span className="meta-label">{t("ci.commitTitle")}</span>
      {list.map((r) => {
        const name = runTitle(t, r);
        return (
          <button
            key={r.id}
            type="button"
            className={`pull-state ci-state ci-${r.state} ci-chip`}
            title={t("ci.commitRunHint", { name, state: t(`ci.state.${r.state}`) })}
            aria-label={`${name}, ${t(`ci.state.${r.state}`)}`}
            // Comme la section CI et la pastille du graphe : jobs et journal dans GitGR ; le site
            // de la forge au clic droit.
            onClick={() => useCiView.getState().show(path, null, { remote: ctx!.remote, run: r.id })}
            onContextMenu={(e) =>
              openContextMenu(e, [
                { header: name, plain: true },
                { label: t("ci.jobs"), onClick: () => useCiView.getState().show(path, null, { remote: ctx!.remote, run: r.id }) },
                { label: t("ci.open", { provider: PROVIDER_NAMES[ctx!.kind] }), disabled: !r.url, onClick: () => r.url && void api.openUrl(r.url).catch(() => {}) },
              ])
            }
          >
            <Icon name={CI_ICONS[r.state] ?? "commit"} size={12} />
            {name}
          </button>
        );
      })}
    </div>
  );
}

function Details({ path, d }: { path: string; d: CommitDetails }) {
  const { t, i18n } = useTranslation();
  const openDiff = useGraph((s) => s.openDiff);
  const diff = useGraph((s) => s.diffs[path]);
  const fileView = useApp((s) => s.settings.fileView ?? "list");
  const email = d.email.toLowerCase();
  const avatar = useAuthorAvatars(useAuthorContext(path), email ? [email] : [])[email];
  const subjectRef = useRef<HTMLHeadingElement>(null);
  const editing = useReword((s) => !!s.drafts[detailsKey(path, d.sha)]);
  const refs = useGraph((s) => s.graphs[path]?.refs ?? null);
  const commits = useGraph((s) => s.graphs[path]?.commits);
  const operation = useWork((s) => !!s.repos[path]?.status?.operation);
  const canReword = useMemo(() => !!refs?.headBranch && !operation && onHead(commits ?? [], refs.head, d.sha), [refs, operation, commits, d.sha]);
  const date = (s: number) => new Date(s * 1000).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const otherCommitter = d.committer !== d.author || d.committerEmail !== d.email;
  // Rebase, amend, cherry-pick : même personne, autre date (à la minute près, comme affichée).
  const otherDate = date(d.commitTime) !== date(d.time);

  // Arrivé ici depuis un parent, un SHA cité ou Alt+← : le focus va au titre du commit (lu
  // par les lecteurs d'écran), d'où l'on continue au clavier.
  useEffect(() => {
    if (panelNav.focus !== d.sha) return;
    panelNav.focus = null;
    subjectRef.current?.focus();
  }, [d.sha, editing]);

  return (
    <>
      <ResizableBlock layoutKey={LAYOUT.details} label={t("layout.details")} className="details-top">
        {editing ? (
          <RewordForm path={path} sha={d.sha} onClose={() => (panelNav.focus = d.sha)} />
        ) : (
          <div className="details-head">
            <div className="details-title">
              <h2 className="details-subject" tabIndex={-1} ref={subjectRef}>
                <CommitText path={path} sha={d.sha} text={d.subject} />
              </h2>
              {canReword && (
                <button type="button" className="icon-btn sm" aria-label={t("reword.menu")} title={t("reword.hint")} onClick={() => void startReword(path, d.sha)}>
                  <Icon name="edit" size={14} />
                </button>
              )}
            </div>
            {d.body && (
              <p className="details-body">
                <CommitText path={path} sha={d.sha} text={d.body} />
              </p>
            )}
          </div>
        )}

        <div className="details-meta">
          <div className="person">
            <AuthorBadge name={d.author} avatar={avatar} className="author-avatar details-avatar" />
            <div className="person-text">
              <div className="person-id" title={`${d.author} <${d.email}>`} onContextMenu={(e) => openContextMenu(e, [authorItem(t, path, d.author, d.email)])}>
                <span className="person-name">{d.author}</span> <span className="person-email">{d.email}</span>
              </div>
              <time className="person-date" dateTime={new Date(d.time * 1000).toISOString()}>
                {date(d.time)}
              </time>
              {(otherCommitter || otherDate) && (
                <div className="person-committer">
                  {otherCommitter
                    ? t("details.committedBy", { name: `${d.committer} <${d.committerEmail}>`, date: date(d.commitTime) })
                    : t("details.committedOn", { date: date(d.commitTime) })}
                </div>
              )}
            </div>
          </div>
          {/* CI avant la signature : son état se voit sans faire défiler les détails. */}
          <CiLine path={path} sha={d.sha} />
          <SignatureLine path={path} sha={d.sha} />
          <div className="meta-line">
            <span className="sha-line">
              <span className="mono" title={d.sha}>
                {d.sha}
              </span>
              <CopySha sha={d.sha} />
            </span>
            {d.parents.length > 0 && (
              <span className="parents">
                <span className="meta-label">{t("details.parents", { count: d.parents.length })}</span>
                {d.parents.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="link mono"
                    title={t("details.selectCommit")}
                    aria-label={t("details.parentLabel", { sha: p.slice(0, SHORT) })}
                    onClick={() => void jumpTo(path, d.sha, p)}
                  >
                    {p.slice(0, SHORT)}
                  </button>
                ))}
              </span>
            )}
          </div>
        </div>
      </ResizableBlock>

      <div className="section-h">
        <span className="section-h-label">{t("details.files", { count: d.files.length })}</span>
        <ChangeCounts files={d.files} />
        {d.files.length > 0 && <FileViewToggle />}
      </div>
      {d.parents.length > 1 && <p className="details-note muted">{t("details.merge", { sha: d.parents[0].slice(0, SHORT) })}</p>}
      {d.files.length === 0 ? (
        <p className="details-note muted">{t("details.noFiles")}</p>
      ) : (
        <FileList
          repo={path}
          files={d.files}
          view={fileView}
          label={t("details.files", { count: d.files.length })}
          isActive={(f) => diff?.sha === d.sha && diff.file.path === f.path}
          onOpen={(f) => openDiff(path, d.sha, f)}
          onContextMenu={(e, f) => openContextMenu(e, fileMenu(t, path, f.path, { rev: d.sha, deleted: f.status === "D", change: f }))}
        />
      )}
    </>
  );
}

/** Vrai seulement si `on` dure plus de `ms` : pas de « Chargement… » qui clignote en
 *  parcourant le graphe. */
function useLate(on: boolean, ms = 150): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return setLate(false);
    const id = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(id);
  }, [on, ms]);
  return on && late;
}

export function CommitPanel({ path }: { path: string }) {
  const { t } = useTranslation();
  const selected = useGraph((s) => s.graphs[path]?.selected ?? null);
  const entry = useGraph((s) => (selected && selected !== WIP ? s.details[detailsKey(path, selected)] : undefined));
  const loadDetails = useGraph((s) => s.loadDetails);
  const multi = useGraph((s) => (s.graphs[path]?.picked.length ?? 0) > 1);
  const widthStyle = useWidthStyle(LAYOUT.panel);
  const { list: stashes, ready: stashesReady } = useStashList(path);
  const picked = useLostView((s) => s.stash[path]);
  const inStack = selected ? stashes.find((s) => s.sha === selected) : undefined;
  // Stash supprimé, choisi dans « Travail perdu ».
  const lost = !inStack && !!picked && picked.sha === selected;
  const stash = inStack ?? (lost ? picked : undefined);
  // Stash sélectionné puis retiré de la pile (pop, suppression) : plus rien à montrer.
  const shownStash = useRef<string | null>(null);
  useEffect(() => {
    if (stash) shownStash.current = stash.sha;
    else if (stashesReady && selected && selected === shownStash.current) {
      shownStash.current = null;
      useGraph.getState().select(path, null);
    }
  }, [path, stash, stashesReady, selected]);
  const showLoading = useLate(!!selected && selected !== WIP && !stash && !entry?.data && !entry?.error);
  // Sélection changée ailleurs (graphe, barre latérale) : Alt+← ne remonte plus ce chemin.
  useEffect(() => {
    if (selected !== panelNav.target) {
      panelNav.back.delete(path);
      panelNav.focus = null;
      panelNav.seq++;
    }
    panelNav.target = null;
  }, [path, selected]);
  if (multi) return <PickedPanel path={path} />;
  if (selected === WIP) return <StagingPanel path={path} />;

  let content;
  if (stash) {
    content = <StashPanel key={stash.sha} path={path} entry={stash} lost={lost} />;
  } else if (!selected) {
    content = (
      <div className="panel-empty">
        <p className="muted">{t("details.none")}</p>
        <p className="faint">{t("details.noneHint")}</p>
      </div>
    );
  } else if (entry?.error) {
    content = (
      <div className="details-error" role="alert">
        <p>
          <Icon name="alert" size={14} />
          {errorMessage(t, entry.error)}
        </p>
        <button type="button" className="btn sm" onClick={() => void loadDetails(path, selected)}>
          {t("details.retry")}
        </button>
      </div>
    );
  } else if (!entry?.data) {
    content = showLoading ? (
      <p className="panel-empty muted" role="status">
        {t("details.loading")}
      </p>
    ) : null;
  } else {
    content = <Details path={path} d={entry.data} />;
  }

  return (
    <aside
      className="commit-panel"
      aria-label={stash ? t("stashes.viewLabel", { name: stashLabel(stash.message).text }) : t("details.label")}
      style={widthStyle}
      onKeyDown={(e) => {
        if (pressed(e.nativeEvent, "back") && jumpBack(path)) e.preventDefault();
      }}
    >
      {content}
    </aside>
  );
}
