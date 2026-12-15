// Détail d'une exécution de CI, sous la liste de l'écran CI : ses jobs à gauche, rangés par état
// (`CiGroups`, comme l'onglet Checks d'une PR / MR), le job choisi à droite (`CiJobPane` : étapes
// repliables et journal, aussi dans l'onglet Checks). Le premier job en échec (sinon en cours)
// est choisi d'office, et son étape en échec dépliée. Une exécution en cours est relue toutes les
// 10 s tant que la fenêtre est visible (GitHub : 5 000 requêtes / h ; GitLab.com : 2 000 / min) ;
// GitHub ne donne le journal d'un job qu'une fois le job fini.
//
// Clavier : ↑ / ↓ dans les jobs (← / → replient les groupes), Entrée va au journal ; Ctrl+J
// passe des jobs au journal et retour (F6 reste le raccourci global des messages) ; dans le journal, ↑ / ↓ d'une étape à l'autre, ← / → la
// replient / déplient ; Ctrl+F cherche (le mot trouvé surligné), Entrée / F3 au suivant,
// Maj+Entrée / Maj+F3 au précédent. Échap remonte (cf. CiView). Un changement d'état du job choisi est annoncé (lecteur d'écran).

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PROVIDER_NAMES } from "../../lib/providers";
import type { TFunction } from "i18next";
import { api, errorCode } from "../../lib/api";
import { ansiSegments, findInLog, formatDuration, githubSections, gitlabSections, isErrorLine, type LogSection, plainText, sectionFailed } from "../../lib/ciLog";
import type { CiJob, CiRun } from "../../lib/types";
import { useApp } from "../../store/app";
import { useLivePoll } from "../../lib/activity";
import type { PullContext } from "../../store/pullList";
import { type MenuItem, useContextMenu } from "../ContextMenu";
import { Icon } from "../Icon";
import { CI_ICONS } from "./CiView";
import { confirmAction, RetryNotice } from "./viewKit";
import { CiGroups } from "./CiGroups";
import { runTitle } from "../../store/ciRuns";
import { isWatched, useCiWatch, watchItem, watchOf } from "../../store/ciWatch";

/** Relecture d'une exécution en cours. */
const POLL_MS = 10_000;
/** Lignes affichées d'une étape avant « Afficher les précédentes ». */
const SHOWN_LINES = 2000;

export const isActiveState = (s: string) => s === "running" || s === "pending";

export const duration = (started: number, finished: number, now: number) => (started ? formatDuration(Math.max(0, (finished || now) - started)) : null);

/** Job manuel de GitLab, à lancer : « Lancer ce job » à la place de « Relancer ce job ». */
export const canPlay = (kind: PullContext["kind"], j: Pick<CiJob, "state">) => kind === "gitlab" && j.state === "manual";

/** Relance un job, ou lance un job manuel ; le message à afficher. */
export async function startJob(ctx: PullContext, j: CiJob, t: TFunction): Promise<string> {
  const play = canPlay(ctx.kind, j);
  await (play ? api.ciPlayJob : api.ciRetryJob)(ctx.kind, ctx.url, ctx.account, ctx.repo, j.id);
  return t(play ? "ci.job.played" : "ci.job.retried", { name: j.name });
}

/** Choix d'office : le premier job en échec, sinon le premier en cours, sinon le premier. */
function pickJob(jobs: CiJob[]): number | null {
  return (jobs.find((j) => j.state === "failure") ?? jobs.find((j) => isActiveState(j.state)) ?? jobs[0])?.id ?? null;
}

/** Étapes dépliées d'office : celles en échec (GitLab : qui contiennent une erreur), sinon la
 *  dernière (en cours ou finale). */
function openByDefault(sections: LogSection[]): Set<number> {
  const failed = sections.flatMap((s, i) => (sectionFailed(s) ? [i] : []));
  return new Set(failed.length ? failed : sections.length ? [sections.length - 1] : []);
}

/** Journal copié en texte brut : sans couleurs, heures GitHub ni marqueurs de section GitLab. */
export function plainLog(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) =>
      plainText(l)
        .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, "")
        .replace(/section_(start|end):\d+:[^\r\n]*?\r/g, ""),
    )
    .join("\n");
}

export function CiRunDetail({
  path,
  ctx,
  run,
  focusLog,
  focusJobs = 0,
  onChanged,
  onClose,
}: {
  path: string;
  ctx: PullContext;
  run: CiRun;
  focusLog: number;
  /** Change quand la liste des jobs doit prendre le focus (ouverture depuis la barre latérale). */
  focusJobs?: number;
  onChanged: () => void;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const watches = useCiWatch((s) => s.watches);
  const [jobs, setJobs] = useState<CiJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  /** Entrée dans la liste des jobs : le journal prend le focus. */
  const [toLog, setToLog] = useState(0);
  /** Demande de focus du journal déjà servie : un autre job choisi ensuite ne le reprend pas. */
  const served = useRef(0);
  const wantLog = focusLog + toLog;
  /** Taille du journal du job choisi (GitLab, en cours) : la relecture ralentit s'il ne bouge plus. */
  const [logSize, setLogSize] = useState(-1);
  const jobState = (s: string) => t(`ci.jobState.${s}`, { defaultValue: s });

  // Jobs : à l'ouverture, puis à chaque relecture.
  useEffect(() => {
    let live = true;
    api.ciJobs(ctx.kind, ctx.url, ctx.account, ctx.repo, run.id).then(
      (list) => {
        if (!live) return;
        setJobs(list);
        setError(null);
        setNow(Math.floor(Date.now() / 1000));
        setJobId((cur) => (cur !== null && list.some((j) => j.id === cur) ? cur : pickJob(list)));
      },
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [ctx.kind, ctx.url, ctx.account, ctx.repo, run.id, tick]);

  // La liste suit le détail : un job qui change d'état (ou une exécution vue « en cours » dont
  // tous les jobs sont finis) fait relire la liste, pour que sa ligne change aussi.
  const jobsSeen = useRef<string | null>(null);
  useEffect(() => {
    if (!jobs) return;
    const sig = jobs.map((j) => `${j.id}:${j.state}`).join(",");
    const prev = jobsSeen.current;
    jobsSeen.current = sig;
    const finished = isActiveState(run.state) && jobs.length > 0 && !jobs.some((j) => isActiveState(j.state));
    if ((prev !== null && prev !== sig) || (prev === null && finished)) onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);
  // Tous les jobs finis mais la liste dit encore « en cours » (l'API de la liste peut être en
  // retard sur celle des jobs) : relue encore, toutes les 5 s, jusqu'à ce qu'elle suive.
  const lagging = isActiveState(run.state) && !!jobs?.length && !jobs.some((j) => isActiveState(j.state));
  useEffect(() => {
    if (!lagging) return;
    const id = setTimeout(onChanged, 5000);
    return () => clearTimeout(id);
    // `run` change à chaque relecture de la liste : un nouvel essai par relecture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lagging, run]);

  // Liste des jobs au focus quand on le demande, dès qu'elle est là.
  const jobsFocused = useRef(0);
  const hasJobs = !!jobs?.length;
  useEffect(() => {
    if (!focusJobs || jobsFocused.current === focusJobs || !hasJobs) return;
    jobsFocused.current = focusJobs;
    document.getElementById(`ci-job-${run.id}-tree`)?.focus();
  }, [focusJobs, hasJobs, run.id]);
  /** Ctrl+J : des jobs au journal, et retour. */
  const switchPane = (e: React.KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "j") return;
    e.preventDefault();
    e.stopPropagation();
    const tree = document.getElementById(`ci-job-${run.id}-tree`);
    if (tree && document.activeElement === tree) setToLog((n) => n + 1);
    else tree?.focus();
  };

  const job = jobs?.find((j) => j.id === jobId) ?? null;
  const jobActive = !!job && isActiveState(job.state);
  const active = isActiveState(run.state) || !!jobs?.some((j) => isActiveState(j.state));

  // Relecture toutes les 10 s tant que ça tourne, de moins en moins souvent si rien ne bouge
  // (états des jobs, et journal en cours chez GitLab), jamais fenêtre cachée ou inactive.
  const pollSignature = `${run.state}|${(jobs ?? []).map((j) => `${j.id}:${j.state}`).join(",")}|${ctx.kind === "gitlab" && jobActive ? logSize : ""}`;
  useLivePoll(active, POLL_MS, pollSignature, () => setTick((n) => n + 1));

  const act = async (what: () => Promise<string>) => {
    try {
      useApp.getState().notify(await what());
      onChanged();
      setTick((n) => n + 1);
    } catch (e) {
      useApp.setState({ error: errorCode(e) });
    }
  };
  const retryJob = (j: CiJob) => {
    if (isActiveState(j.state)) return;
    void act(async () => {
      const done = await startJob(ctx, j, t);
      // En attente d'office, sans attendre la relecture.
      setJobs((list) => list && list.map((x) => (x.id === j.id ? { ...x, state: "pending", started: 0, finished: 0 } : x)));
      return done;
    });
  };
  const failed = (jobs ?? []).filter((j) => j.state === "failure");
  const retryFailed = () =>
    void act(async () => {
      await api.ciRetry(ctx.kind, ctx.url, ctx.account, ctx.repo, run.id);
      setJobs((list) => list && list.map((x) => (x.state === "failure" ? { ...x, state: "pending", started: 0, finished: 0 } : x)));
      return t("ci.retried", { name: runTitle(t, run) });
    });
  const jobMenu = (j: CiJob): MenuItem[] => [
    { header: j.name },
    { label: t(canPlay(ctx.kind, j) ? "ci.job.play" : "ci.job.retry"), disabled: isActiveState(j.state), title: isActiveState(j.state) ? t("ci.job.retryRunning") : undefined, onClick: () => retryJob(j) },
    { label: t("ci.open", { provider: PROVIDER_NAMES[ctx.kind] }), disabled: !j.url, onClick: () => j.url && void api.openUrl(j.url) },
    watchItem(watchOf(path, ctx, run, j), j.state),
  ];
  const watch = watchOf(path, ctx, run);
  const watched = isWatched(watches, watch);

  if (error && !jobs) return <RetryNotice error={error} onRetry={() => setTick((n) => n + 1)} />;
  if (!jobs) return <p className="muted pull-pad">{t("details.loading")}</p>;
  if (!jobs.length) return <p className="muted pull-pad">{t("ci.job.none")}</p>;

  return (
    <div className="ci-detail" onKeyDown={switchPane}>
      <div className="ci-detail-side">
        <div className="ci-detail-head">
          <span className="ci-detail-title" title={run.sha ? `${runTitle(t, run)} · ${run.sha.slice(0, 7)}` : runTitle(t, run)}>
            {runTitle(t, run)}
            {run.sha && <span className="mono muted"> · {run.sha.slice(0, 7)}</span>}
          </span>
          {(watched || isActiveState(run.state)) && (
            <button
              className={watched ? "icon-btn sm on" : "icon-btn sm"}
              aria-label={t("ci.watch.start")}
              aria-pressed={watched}
              title={t(watched ? "ci.watch.stop" : "ci.watch.startHint")}
              onClick={() => useCiWatch.getState().toggle(watch)}
            >
              <Icon name="bell" size={13} />
            </button>
          )}
          {onClose && (
            <button className="icon-btn sm" aria-label={t("ci.closeDetail")} title={`${t("ci.closeDetail")} (${t("keys.escape")})`} onClick={onClose}>
              <Icon name="close" size={13} />
            </button>
          )}
        </div>
        <CiGroups
          idPrefix={`ci-job-${run.id}`}
          label={t("ci.job.list")}
          items={jobs.map((j) => ({ key: String(j.id), name: j.name, state: j.state, prefix: j.stage, meta: duration(j.started, j.finished, now), watched: isWatched(watches, watchOf(path, ctx, run, j)) ? t("ci.watch.on") : null }))}
          selected={jobId === null ? null : String(jobId)}
          onSelect={(k) => setJobId(Number(k))}
          onEnter={() => setToLog((n) => n + 1)}
          onMenu={(k, at) => {
            const j = jobs.find((x) => String(x.id) === k);
            if (j) useContextMenu.getState().open(at.x, at.y, jobMenu(j));
          }}
          stateLabel={jobState}
          action={
            failed.length > 0 && (
              // Focalisable pendant l'exécution, la raison lue (comme « Relancer ce job »).
              <button
                className="mini checks-retry"
                aria-disabled={active || undefined}
                aria-description={active ? t("ci.retryWhyRunning") : undefined}
                title={active ? t("ci.retryWhyRunning") : undefined}
                onClick={() => !active && retryFailed()}
              >
                <Icon name="fetch" size={13} />
                {t("ci.retryFailed", { count: failed.length })}
              </button>
            )
          }
        />
      </div>
      {job && (
        <CiJobPane
          key={job.id}
          ctx={ctx}
          job={job}
          now={now}
          tick={tick}
          focusLog={wantLog > served.current ? wantLog : 0}
          onLogFocused={() => (served.current = wantLog)}
          onEscape={() => document.getElementById(`ci-job-${run.id}-tree`)?.focus()}
          onRetry={retryJob}
          onLogSize={setLogSize}
        />
      )}
    </div>
  );
}

/** Un job : son état, ses étapes repliables et son journal (couleurs ANSI, recherche), avec
 *  « Relancer ce job » (« Lancer ce job » pour un job manuel de GitLab), copier le journal et l'ouvrir sur la forge. Dans le détail d'une
 *  exécution (écran CI) et dans l'onglet Checks d'une PR / MR. `tick` : relecture (le journal
 *  d'un job GitLab en cours est relu à chaque fois). `focusLog` : le journal prend le focus
 *  quand il change. */
export function CiJobPane({
  ctx,
  job,
  now,
  tick,
  focusLog,
  onRetry,
  onLogSize,
  onLogFocused,
  onEscape,
}: {
  ctx: PullContext;
  job: CiJob;
  now: number;
  tick: number;
  focusLog: number;
  onRetry: (j: CiJob) => void;
  onLogSize?: (size: number) => void;
  /** Le journal a pris le focus demandé (`focusLog`) : la demande est servie. */
  onLogFocused?: () => void;
  /** Échap dans le journal : retour à la liste (jobs, checks), au lieu de fermer le détail. */
  onEscape?: () => void;
}) {
  const { t } = useTranslation();
  const [log, setLog] = useState<{ job: number; text: string; truncated: boolean; cut?: boolean } | { job: number; error: string } | null>(null);
  /** Étapes dépliées du job ; `touched` : choisies par l'utilisateur (sinon recalculées à
   *  chaque relecture, pour suivre la section en cours). */
  const [open, setOpen] = useState<{ job: number; set: Set<number>; touched: boolean } | null>(null);
  const [more, setMore] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [hit, setHit] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const logRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Annonce d'un changement d'état du job (région live). */
  const [said, setSaid] = useState("");
  const seen = useRef<{ id: number; state: string } | null>(null);
  const jobState = (s: string) => t(`ci.jobState.${s}`, { defaultValue: s });
  const jobActive = isActiveState(job.state);
  useEffect(() => {
    const prev = seen.current;
    seen.current = { id: job.id, state: job.state };
    if (prev && prev.id === job.id && prev.state !== job.state) setSaid(t("ci.job.stateChanged", { name: job.name, state: jobState(job.state) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, job.state]);

  // Journal : GitHub une fois le job fini ; GitLab aussi en cours (relu à chaque relecture).
  const logKey = `${job.id}|${job.state}|${ctx.kind === "gitlab" && jobActive ? tick : 0}|${retryTick}`;
  useEffect(() => {
    if (ctx.kind === "github" && jobActive) {
      setLog({ job: job.id, error: "ci_log_pending" });
      return;
    }
    if (job.state === "skipped" || job.state === "manual") {
      setLog({ job: job.id, error: `ci_log_${job.state}` });
      return;
    }
    let live = true;
    api.ciJobLog(ctx.kind, ctx.url, ctx.account, ctx.repo, job.id).then(
      (l) => live && setLog({ job: job.id, text: l.text, truncated: l.truncated, cut: l.cut }),
      // Relecture en échec (réseau un instant coupé) : le journal déjà affiché reste.
      (e) => live && setLog((cur) => (cur && cur.job === job.id && "text" in cur ? cur : { job: job.id, error: errorCode(e) })),
    );
    return () => {
      live = false;
    };
    // `logKey` résume le job, son état et la relecture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logKey]);
  const size = log && "text" in log ? log.text.length : -1;
  useEffect(() => onLogSize?.(size), [size, onLogSize]);

  const sections = useMemo(() => {
    if (!log || log.job !== job.id || !("text" in log)) return null;
    return ctx.kind === "github" ? githubSections(log.text, job.steps, t("ci.log.whole")) : gitlabSections(log.text, t("ci.log.whole"), t("ci.log.start"), t("ci.log.end"));
  }, [job, log, ctx.kind, t]);

  // Étapes dépliées : choisies d'office à l'arrivée du journal d'un job, puis celles de l'utilisateur.
  useEffect(() => {
    if (!sections || (open?.job === job.id && open.touched)) return;
    const set = openByDefault(sections);
    if (open?.job === job.id && [...set].every((i) => open.set.has(i)) && set.size === open.set.size) return;
    setOpen({ job: job.id, set, touched: false });
    // `open` relu ici sans en dépendre : seule l'arrivée d'un journal recalcule.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, job]);
  const opened = open && open.job === job.id ? open.set : new Set<number>();
  const toggle = (i: number) => setOpen({ job: job.id, set: new Set(opened.has(i) ? [...opened].filter((x) => x !== i) : [...opened, i]), touched: true });

  // Suivi : en bas du journal avant une relecture, on y reste après.
  const atBottom = useRef(true);
  useEffect(() => {
    const el = logRef.current;
    if (el && atBottom.current && jobActive) el.scrollTop = el.scrollHeight;
  }, [sections, jobActive]);

  // Le journal prend le focus quand on le demande (Entrée dans une liste), dès qu'il est là.
  const focusDone = useRef(0);
  useEffect(() => {
    if (!focusLog || focusDone.current === focusLog || !logRef.current) return;
    focusDone.current = focusLog;
    logRef.current.focus();
    onLogFocused?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLog, job]);

  const hits = useMemo(() => (sections ? findInLog(sections, query) : []), [sections, query]);
  const hitSet = useMemo(() => new Set(hits.map(([a, b]) => `${a}:${b}`)), [hits]);
  const current = hits.length ? hits[Math.min(hit, hits.length - 1)] : null;
  const goHit = (dir: 1 | -1) => {
    if (!hits.length) return;
    const next = (Math.min(hit, hits.length - 1) + dir + hits.length) % hits.length;
    setHit(next);
    const [si, li] = hits[next];
    if (!opened.has(si)) setOpen({ job: job.id, set: new Set([...opened, si]), touched: true });
    // La ligne cherchée peut être avant celles affichées d'office : toutes affichées.
    if (sections && sections[si].lines.length - li > SHOWN_LINES) setMore((m) => new Set([...m, si]));
    requestAnimationFrame(() => document.getElementById(`ci-line-${si}-${li}`)?.scrollIntoView({ block: "center" }));
  };

  const copyText = (text: string, done: string) =>
    void navigator.clipboard?.writeText(text).then(() => useApp.getState().notify(done), () => useApp.getState().notify(t("ci.log.copyFailed"), true));
  const copyLog = () => {
    if (!log || !("text" in log)) return;
    copyText(plainLog(log.text), t("ci.log.copied"));
  };
  /** Une étape en texte brut (ses lignes, sans couleurs). */
  const copyStep = (s: LogSection) => copyText(s.lines.map((l) => plainText(l.text)).join("\n"), t("ci.log.stepCopied", { name: s.name }));
  /** Clavier sur l'en-tête d'une étape : ↑ / ↓ d'une étape à l'autre, ← / → la replient / déplient. */
  const stepKey = (e: React.KeyboardEvent, si: number) => {
    const go = (to: number) => {
      e.preventDefault();
      e.stopPropagation();
      document.getElementById(`ci-step-${job.id}-${to}`)?.focus();
    };
    const count = sections?.length ?? 0;
    if (e.key === "ArrowDown" && si + 1 < count) go(si + 1);
    else if (e.key === "ArrowUp" && si > 0) go(si - 1);
    else if ((e.key === "ArrowRight" && !opened.has(si)) || (e.key === "ArrowLeft" && opened.has(si))) {
      e.preventDefault();
      e.stopPropagation();
      toggle(si);
    }
  };
  const needle = query.trim().toLowerCase();

  const searchKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === "F3") {
      e.preventDefault();
      goHit(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
      logRef.current?.focus();
    }
  };
  const logKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && onEscape) {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      e.stopPropagation();
      searchRef.current?.focus();
      searchRef.current?.select();
    } else if (e.key === "F3") {
      e.preventDefault();
      goHit(e.shiftKey ? -1 : 1);
    }
  };

  return (
    <section className="ci-job-view" aria-label={t("ci.job.label", { name: job.name })}>
      <div className="ci-job-head">
        <span className={`pull-state ci-state ci-${job.state}`}>
          <Icon name={CI_ICONS[job.state] ?? "commit"} size={12} />
          {jobState(job.state)}
        </span>
        <span className="ci-job-title" title={job.name}>
          {job.name}
        </span>
        {duration(job.started, job.finished, now) && <span className="muted ci-job-time">{duration(job.started, job.finished, now)}</span>}
        <label className="search ci-log-search">
          <Icon name="search" size={13} />
          <input
            ref={searchRef}
            value={query}
            placeholder={t("ci.log.searchHint")}
            aria-label={t("ci.log.search")}
            aria-keyshortcuts="Control+F"
            disabled={!sections}
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value);
              setHit(0);
            }}
            onKeyDown={searchKey}
          />
        </label>
        {/* Toujours là (vide sans recherche) : la première annonce n'est pas perdue. */}
        <span className="muted ci-log-count" role="status">
          {query.trim() ? (hits.length ? t("ci.log.hits", { at: Math.min(hit, hits.length - 1) + 1, count: hits.length }) : t("ci.log.noHit")) : ""}
        </span>
        {log && "truncated" in log && log.truncated && (
          <span className="ci-trunc" title={t(log.cut ? "ci.log.cut" : "ci.log.truncated", { provider: PROVIDER_NAMES[ctx.kind] })} aria-label={t(log.cut ? "ci.log.cut" : "ci.log.truncated", { provider: PROVIDER_NAMES[ctx.kind] })} role="img">
            <Icon name="alert" size={13} />
          </span>
        )}
        {/* Les actions restent ensemble : elles ne passent pas à la ligne une à une. */}
        <span className="ci-job-actions">
        <button
          className="mini"
          aria-disabled={jobActive || undefined}
          aria-description={jobActive ? t("ci.job.retryRunning") : undefined}
          title={jobActive ? t("ci.job.retryRunning") : undefined}
          onClick={() => onRetry(job)}
        >
          <Icon name={canPlay(ctx.kind, job) ? "ci" : "fetch"} size={13} />
          {t(canPlay(ctx.kind, job) ? "ci.job.play" : "ci.job.retry")}
        </button>
        <button className="icon-btn" aria-label={t("ci.log.copy")} title={t("ci.log.copy")} disabled={!log || !("text" in log)} onClick={copyLog}>
          <Icon name="copy" size={14} />
        </button>
        <button className="icon-btn" aria-label={t("ci.open", { provider: PROVIDER_NAMES[ctx.kind] })} title={t("ci.open", { provider: PROVIDER_NAMES[ctx.kind] })} disabled={!job.url} onClick={() => job.url && void api.openUrl(job.url)}>
          <Icon name="external" size={14} />
        </button>
        </span>
      </div>
      <div
        ref={logRef}
        className="ci-log"
        tabIndex={0}
        role="region"
        aria-label={t("ci.log.label", { name: job.name })}
        onKeyDown={logKeyDown}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {log && log.job === job.id && "error" in log ? (
          log.error === "ci_log_pending" ? (
            <p className="muted pull-pad">
              {t("ci.log.pending")}{" "}
              {job.url && (
                <button className="link" onClick={() => void api.openUrl(job.url!)}>
                  {t("ci.open", { provider: PROVIDER_NAMES[ctx.kind] })}
                </button>
              )}
            </p>
          ) : log.error === "ci_log_skipped" || log.error === "ci_log_manual" ? (
            <p className="muted pull-pad">{t(`ci.log.${log.error === "ci_log_skipped" ? "skipped" : "manual"}`)}</p>
          ) : (
            <RetryNotice error={log.error} onRetry={() => setRetryTick((n) => n + 1)} />
          )
        ) : !sections ? (
          <p className="muted pull-pad">{t("ci.log.loading")}</p>
        ) : (
          <>
            {log && "truncated" in log && log.truncated && <p className="muted ci-log-note">{t(log.cut ? "ci.log.cut" : "ci.log.truncated", { provider: PROVIDER_NAMES[ctx.kind] })}</p>}
            {sections.map((s, si) => {
              const isOpen = opened.has(si);
              const lines = more.has(si) ? s.lines : s.lines.slice(-SHOWN_LINES);
              const hidden = s.lines.length - lines.length;
              return (
                <div key={si} className="ci-step">
                  <div className="ci-step-row">
                  <button id={`ci-step-${job.id}-${si}`} className="ci-step-head" aria-expanded={isOpen} onClick={() => toggle(si)} onKeyDown={(e) => stepKey(e, si)}>
                    <Icon name="chevron" size={12} className={isOpen ? "chev" : "chev closed"} />
                    {s.state ? (
                      <span className={`ci-dot ci-${s.state}`} title={jobState(s.state)}>
                        <Icon name={CI_ICONS[s.state] ?? "commit"} size={11} />
                      </span>
                    ) : (
                      sectionFailed(s) && (
                        <span className="ci-dot ci-failure" title={t("ci.log.hasError")}>
                          <Icon name="alert" size={11} />
                        </span>
                      )
                    )}
                    <span className="ci-step-name">{s.name}</span>
                    <span className="visually-hidden">{s.state ? `, ${jobState(s.state)}` : sectionFailed(s) ? `, ${t("ci.log.hasError")}` : ""}</span>
                    {s.duration !== undefined && <span className="muted ci-job-time">{formatDuration(s.duration)}</span>}
                  </button>
                  <button className="icon-btn sm ci-step-copy" aria-label={t("ci.log.copyStep", { name: s.name })} title={t("ci.log.copyStep", { name: s.name })} disabled={!s.lines.length} onClick={() => copyStep(s)}>
                    <Icon name="copy" size={12} />
                  </button>
                  </div>
                  {isOpen && (
                    <ol className="ci-lines mono">
                      {hidden > 0 && (
                        <li className="ci-more">
                          <button className="link" onClick={() => setMore((m) => new Set([...m, si]))}>
                            {t("ci.log.showEarlier", { count: hidden })}
                          </button>
                        </li>
                      )}
                      {lines.map((l, k) => {
                        const li = k + hidden;
                        const isHit = hitSet.has(`${si}:${li}`);
                        const isError = l.kind === "error" || (!l.kind && isErrorLine(l));
                        const isCurrent = !!current && current[0] === si && current[1] === li;
                        return (
                          <li
                            key={l.n}
                            id={`ci-line-${si}-${li}`}
                            className={["ci-line", l.kind && `ci-line-${l.kind}`, isHit && "hit", isCurrent && "current"].filter(Boolean).join(" ")}
                            aria-current={isCurrent || undefined}
                          >
                            <span className="ci-ln" aria-hidden="true">
                              {l.n}
                            </span>
                            <span className="ci-text">
                              {(isError || l.kind === "warning") && (
                                <span className={isError ? "ci-mark error" : "ci-mark warning"}>
                                  <Icon name="alert" size={10} />
                                  <span className="visually-hidden">{t(isError ? "ci.log.error" : "ci.log.warning")}</span>
                                </span>
                              )}
                              {markHits(ansiSegments(l.text), isHit ? needle : "").map((seg, j) => (
                                <span key={j} className={[seg.fg !== undefined && `ansi-${seg.fg}`, seg.bold && "ansi-bold"].filter(Boolean).join(" ") || undefined}>
                                  {seg.parts.map((p, k) => (p.hit ? <mark key={k} className="ci-hit">{p.text}</mark> : p.text))}
                                </span>
                              ))}
                            </span>
                          </li>
                        );
                      })}
                      {s.lines.length === 0 && <li className="ci-line muted">{t("ci.log.emptyStep")}</li>}
                    </ol>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
      <div role="status" className="visually-hidden">
        {said}
      </div>
    </section>
  );
}

/** Segments d'une ligne découpés autour du mot cherché (`needle`, en minuscules), pour le
 *  surligner ; le mot peut chevaucher deux segments de couleur. */
export function markHits<S extends { text: string }>(segs: S[], needle: string): (S & { parts: { text: string; hit: boolean }[] })[] {
  if (!needle) return segs.map((s) => ({ ...s, parts: [{ text: s.text, hit: false }] }));
  const whole = segs.map((s) => s.text).join("").toLowerCase();
  const hit = new Uint8Array(whole.length);
  for (let i = whole.indexOf(needle); i >= 0; i = whole.indexOf(needle, i + needle.length)) hit.fill(1, i, i + needle.length);
  let at = 0;
  return segs.map((s) => {
    const parts: { text: string; hit: boolean }[] = [];
    for (let i = 0; i < s.text.length; i++) {
      const h = hit[at + i] === 1;
      const last = parts[parts.length - 1];
      if (last && last.hit === h) last.text += s.text[i];
      else parts.push({ text: s.text[i], hit: h });
    }
    at += s.text.length;
    return { ...s, parts: parts.length ? parts : [{ text: "", hit: false }] };
  });
}

/** Confirmation puis annulation d'une exécution en cours. Le focus revient où il était, ou à
 *  `back` (lancée d'un menu, refermé depuis). */
export async function cancelRun(ctx: PullContext, run: CiRun, name: string, t: TFunction, done: () => void, back?: () => void) {
  const ok = await confirmAction(t("ci.cancelTitle", { name }), t("ci.cancelBody"), t("ci.cancelConfirm"), true);
  if (document.activeElement === document.body) back?.();
  if (!ok) return;
  try {
    await api.ciCancel(ctx.kind, ctx.url, ctx.account, ctx.repo, run.id);
    useApp.getState().notify(t("ci.canceled", { name }));
    done();
  } catch (e) {
    useApp.setState({ error: errorCode(e) });
  }
}
