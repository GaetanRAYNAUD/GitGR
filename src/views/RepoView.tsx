import { restoreAgentUndo, useUndo } from "../store/undo";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommitGraph } from "../components/graph/CommitGraph";
import { CommitPanel } from "../components/graph/CommitPanel";
import { DiffView } from "../components/graph/DiffView";
import { WorkDiffView } from "../components/graph/WorkDiffView";
import { RefsSidebar } from "../components/graph/RefsSidebar";
import { type MenuItem, openMenuBelow, useContextMenu } from "../components/ContextMenu";
import { AppVersion } from "../components/AppVersion";
import { Icon, type IconName } from "../components/Icon";
import { ShaText } from "../components/ShaText";
import { ProfilePill } from "../components/ProfilePill";
import { Splitter } from "../components/Splitter";
import { errorMessage } from "../lib/errors";
import { api, errorCode } from "../lib/api";
import { relativeTime, remoteHost, remoteWebUrl } from "../lib/format";
import { clamp, LAYOUT, LIMITS } from "../lib/layout";
import { repoName, useApp } from "../store/app";
import { useGraph, WIP } from "../store/graph";
import { isNetworkOp, undoLabel, useOps, type OpName } from "../store/ops";
import { levelOf, openAgentSettings, useAgents } from "../store/agents";
import { toolLabel } from "../lib/agents";
import { RECENT_BRANCHES_EVENT } from "../components/CommandPalette";
import { ariaKeys, keyLabel, keyParts, matches, shortcutKeys } from "../lib/shortcuts";
import { useRefreshHint } from "../lib/viewRefresh";
import { useBisect, type BisectRun } from "../store/bisect";
import { bisectAmbiguous, bisectFound, bisectRunHint, markLabel, needText, verdictHint, verdictLabel } from "../lib/bisectWords";
import { changedCount, useWork } from "../store/worktree";
import type { BisectState, PullStrategy, ReflogEntry } from "../lib/types";
import { recentBranches, sameCommitBranch } from "../lib/refs";
import { remoteMarkOf } from "../components/RemoteMark";
import { useProfiles } from "../store/profiles";
import { usePublishDialog } from "../store/publish";
import { usePullDialog } from "../store/pulls";
import { pullRef, pullSource } from "../lib/pulls";
import { PROVIDER_NAMES } from "../lib/providers";
import { pullTermOf } from "../components/graph/menus";
import { usePullOptions, type OptionsContext } from "../store/pullOptions";
import { pullCtxKey, usePullContexts, usePullList } from "../store/pullList";
import { PullView } from "../components/graph/PullView";
import { RangeView } from "../components/graph/RangeView";
import { closeCenterViews, useAgentReview, useCiView, useRebaseView, useConflictView, useBlameView, useFileHistoryView, useLostView, useRangeView, useReflogView, useSearchView } from "../store/range";
import { AgentReviewView } from "../components/graph/AgentReviewView";
import { LostView } from "../components/graph/LostView";
import { ReflogView } from "../components/graph/ReflogView";
import { RebaseView } from "../components/graph/RebaseView";
import { CiView } from "../components/graph/CiView";
import { IssueView } from "../components/graph/IssueView";
import { ReleaseView } from "../components/graph/ReleaseView";
import { useReleases } from "../store/releases";
import { useIssues } from "../store/issues";
import { SearchView } from "../components/graph/SearchView";
import { FileHistoryView } from "../components/graph/FileHistoryView";
import { BlameView } from "../components/graph/BlameView";
import { ConflictView } from "../components/graph/ConflictView";
import { PULLS_SECTION } from "../components/graph/PullsSection";
import { pressed, useShortcuts } from "../lib/useShortcut";
import { useLfs } from "../store/lfs";
import { ancestors, baseName, outdated, relativeTo, useSubmodules } from "../store/submodules";

const STRATEGIES: PullStrategy[] = ["ff-only", "merge", "rebase"];

/** Bisect en cours : commit à tester, étapes restantes, et les verdicts ; trouvé : le premier
 *  mauvais commit, et « Terminer ». */
function BisectBanner({ path }: { path: string }) {
  const { t } = useTranslation();
  const keys = useShortcuts();
  const state = useBisect((s) => s.states[path]);
  const run = useBisect((s) => s.runs[path]);
  const running = useOps((s) => !!s.running[path]);
  if (run) return <BisectRunBanner path={path} run={run} />;
  if (!state) return null;
  const ops = useOps.getState();
  const busy = running ? t("repo.busy") : undefined;
  const short = (sha: string | null) => sha?.slice(0, 7) ?? "";
  // Fini : un premier mauvais commit, ou seulement des commits passés pour candidats.
  const done = !!state.firstBad || state.possible.length > 0;
  const terms = state.terms;
  const text = state.firstBad
    ? bisectFound(t, terms, state.firstBad)
    : state.possible.length
      ? bisectAmbiguous(t, terms, state.possible)
      : state.remaining === null
        ? needText(t, terms, !!state.bad)
        : t("bisect.testing", { sha: short(state.current), count: Math.max(1, state.steps ?? 1) });
  return (
    <div className="autostash-banner bisect-banner">
      <Icon name="bisect" size={16} />
      {/* Seul le texte est annoncé (pas les libellés des boutons à chaque étape). */}
      <span role="status">
        <ShaText text={text} />
      </span>
      <BisectMarks path={path} state={state} />
      {state.firstBad ? (
        <button className="mini" onClick={() => void useGraph.getState().reveal(path, state.firstBad!)}>
          {t("bisect.show")}
        </button>
      ) : (
        state.remaining !== null &&
        !done && (
          <>
            {/* Pendant une commande : focalisables, la raison lue ; le focus reste au même bouton. */}
            <button className="mini banner-long" aria-disabled={running || undefined} aria-description={busy} title={busy ?? `${verdictHint(t, terms, "good", short(state.current))} (${keys.label("bisectGood")})`} aria-keyshortcuts={keys.aria("bisectGood")} onClick={() => !running && void ops.bisect(path, "good", null)}>
              {capitalize(verdictLabel(t, terms, "good"))}
            </button>
            <button className="mini banner-long" aria-disabled={running || undefined} aria-description={busy} title={busy ?? `${verdictHint(t, terms, "bad", short(state.current))} (${keys.label("bisectBad")})`} aria-keyshortcuts={keys.aria("bisectBad")} onClick={() => !running && void ops.bisect(path, "bad", null)}>
              {capitalize(verdictLabel(t, terms, "bad"))}
            </button>
            <button className="mini" aria-disabled={running || undefined} aria-description={busy} title={busy ?? `${t("bisect.skipHint")} (${keys.label("bisectSkip")})`} aria-keyshortcuts={keys.aria("bisectSkip")} onClick={() => !running && void ops.bisect(path, "skip", null)}>
              {t("bisect.skip")}
            </button>
            <button
              ref={(el) => {
                // Retour d'un bisect automatique interrompu : le focus revient ici.
                if (el && focusRunButton) {
                  focusRunButton = false;
                  el.focus();
                }
              }}
              className="mini"
              aria-disabled={running || undefined}
              aria-description={busy}
              title={busy ?? bisectRunHint(t, terms)}
              onClick={() => !running && void ops.bisectRun(path)}
            >
              {t("bisect.run")}
            </button>
          </>
        )
      )}
      <button
        className={done ? "mini primary" : "mini"}
        aria-disabled={running || undefined}
        aria-description={busy}
        title={busy ?? t("bisect.stopHint")}
        onClick={() => {
          if (running) return;
          // Le bandeau s'en va : le focus revient au graphe, pas au corps de la page.
          void ops.bisectReset(path).then(() => document.querySelector<HTMLElement>(".graph-scroll")?.focus());
        }}
      >
        {t(done ? "bisect.finish" : "bisect.stop")}
      </button>
    </div>
  );
}

/** Terme d'un verdict en tête de bouton (« Ancien », comme « Bon »). */
const capitalize = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/** Commits marqués au-delà desquels la liste du bandeau se résume (« +N »). */
const BISECT_MARKS_SHOWN = 4;

/** Commits marqués pendant un bisect (mauvais, bons, passés), dans le bandeau : un clic charge
 *  l'historique jusqu'au commit et le sélectionne, même s'il est loin sous les pages chargées. */
function BisectMarks({ path, state }: { path: string; state: BisectState }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const group = useRef<HTMLSpanElement>(null);
  // « +N » s'en va : le focus passe au premier commit qu'il montrait.
  const showAll = () => {
    setAll(true);
    requestAnimationFrame(() => group.current?.querySelectorAll<HTMLButtonElement>(".bisect-mark")[BISECT_MARKS_SHOWN]?.focus());
  };
  if (state.firstBad) return null;
  const marks: [string, "bad" | "good" | "skipped"][] = [
    ...(state.bad ? [[state.bad, "bad"] as [string, "bad"]] : []),
    ...state.good.map((s) => [s, "good"] as [string, "good"]),
    ...state.skipped.map((s) => [s, "skipped"] as [string, "skipped"]),
  ];
  if (!marks.length) return null;
  const shown = all ? marks : marks.slice(0, BISECT_MARKS_SHOWN);
  const show = (sha: string) =>
    void useGraph
      .getState()
      .reveal(path, sha)
      .then((ok) => !ok && useApp.getState().notify(t("bisect.notInGraph")));
  return (
    <span className="bisect-marks" role="group" aria-label={t("bisect.marksLabel")} ref={group}>
      <span className="bisect-marks-label" aria-hidden="true">
        {t("bisect.marked")}
      </span>
      {shown.map(([sha, mark]) => {
        const label = markLabel(t, state.terms, mark);
        return (
          <button key={sha} type="button" className={`bisect-mark ${mark}${state.terms ? " terms" : ""}`} title={t("bisect.showMark", { sha: sha.slice(0, 7), mark: label })} onClick={() => show(sha)}>
            {label} <span className="mono">{sha.slice(0, 7)}</span>
          </button>
        );
      })}
      {marks.length > shown.length && (
        <button type="button" className="bisect-more" aria-label={t("bisect.moreMarks", { count: marks.length - shown.length })} title={t("bisect.moreMarks", { count: marks.length - shown.length })} onClick={showAll}>
          +{marks.length - shown.length}
        </button>
      )}
    </span>
  );
}

/** « Interrompre » a été pressé : le bouton « Automatique… » du bandeau revenu reprend le focus. */
let focusRunButton = false;

/** Sortie du bisect automatique dépliée (gardé d'un lancement à l'autre). */
let bisectOutputOpen = false;

/** Bisect automatique en cours : la commande, sa dernière ligne, la sortie en direct (dépliable)
 *  et « Interrompre ». */
function BisectRunBanner({ path, run }: { path: string; run: BisectRun }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(bisectOutputOpen);
  const outputId = useId();
  const out = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  const last = run.lines[run.lines.length - 1] ?? "";
  // Suit la fin de la sortie, sauf si l'utilisateur est remonté la lire.
  useEffect(() => {
    const el = out.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [run.lines, open]);
  const toggle = () => {
    bisectOutputOpen = !open;
    setOpen(!open);
  };
  return (
    <>
      <div className="autostash-banner bisect-banner bisect-run">
        <Icon name="bisect" size={16} />
        <span role="status">{t(run.stopping ? "bisect.runStopping" : "bisect.runRunning", { command: run.command })}</span>
        {!open && last && (
          <code className="bisect-last" title={last}>
            {last}
          </code>
        )}
        <button className="mini" aria-expanded={open} aria-controls={outputId} onClick={toggle}>
          <Icon name="chevron" size={11} className={open ? "chev" : "chev closed"} />
          {t("bisect.output")}
        </button>
        <button
          className="mini"
          aria-disabled={run.stopping || undefined}
          aria-description={run.stopping ? t("bisect.runStopping", { command: run.command }) : undefined}
          title={t("bisect.interruptHint")}
          onClick={() => {
            if (run.stopping) return;
            focusRunButton = true;
            void useBisect.getState().stopRun(path);
          }}
        >
          {t(run.stopping ? "bisect.interrupting" : "bisect.interrupt")}
        </button>
      </div>
      {open && (
        <pre
          ref={out}
          id={outputId}
          className="dialog-output bisect-output"
          role="log"
          tabIndex={0}
          aria-label={t("bisect.outputLabel", { command: run.command })}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {run.lines.length ? run.lines.join("\n") : t("bisect.outputEmpty")}
        </pre>
      )}
    </>
  );
}

/** Stash d'auto-stash « masqués pour l'instant », par SHA (le temps de la session). */
const laterAutostash = new Set<string>();

/** Des modifications mises de côté par l'auto-stash n'ont pas été réappliquées (conflits, ou
 *  app interrompue entre le stash et la réapplication) : on propose de le faire. */
function AutostashBanner({ path }: { path: string }) {
  const { t } = useTranslation();
  const autostash = useGraph((s) => s.graphs[path]?.refs?.autostash ?? null);
  const running = useOps((s) => !!s.running[path]);
  const [, rerender] = useState(0);
  if (!autostash || laterAutostash.has(autostash.sha)) return null;
  return (
    <div className="autostash-banner" role="status">
      <Icon name="stash" size={16} />
      <span>{t("autostash.pending", { message: autostash.message })}</span>
      <button
        className="mini"
        onClick={() => {
          laterAutostash.add(autostash.sha);
          rerender((n) => n + 1);
        }}
      >
        {t("autostash.later")}
      </button>
      <button className="mini primary" disabled={running} title={running ? t("repo.busy") : undefined} onClick={() => useOps.getState().pop(path)}>
        {t("autostash.apply")}
      </button>
    </div>
  );
}

/** Clones légers dont le bandeau est masqué (le temps de la session). */
const laterShallow = new Set<string>();

/** Clone léger (« Historique récent seulement ») : les commits n'ont pas leurs parents et le
 *  graphe n'a pas de lignes. On le dit, et on propose de récupérer la suite. */
function ShallowBanner({ path }: { path: string }) {
  const { t } = useTranslation();
  const shallow = useGraph((s) => !!s.graphs[path]?.refs?.shallow && s.graphs[path]!.refs!.remotes.length > 0);
  const running = useOps((s) => !!s.running[path]);
  const [, rerender] = useState(0);
  if (!shallow || laterShallow.has(path)) return null;
  return (
    <div className="autostash-banner">
      <Icon name="clock" size={16} />
      <span role="status">{t("shallow.banner")}</span>
      <button
        className="mini"
        onClick={() => {
          laterShallow.add(path);
          rerender((n) => n + 1);
        }}
      >
        {t("autostash.later")}
      </button>
      <button className="mini primary banner-long" disabled={running} title={running ? t("repo.busy") : t("shallow.fetchHint")} onClick={() => void useOps.getState().unshallow(path)}>
        {t("shallow.fetch")}
      </button>
    </div>
  );
}

/** Submodules pas initialisés, ou laissés en retard par une opération du dépôt (pull,
 *  checkout…) : « Mettre à jour ». Charge aussi la liste des submodules et le dépôt parent. */
function SubmoduleBanner({ path }: { path: string }) {
  const { t } = useTranslation();
  const refs = useGraph((s) => s.graphs[path]?.refs ?? null);
  const status = useWork((s) => s.repos[path]?.status ?? null);
  const list = useSubmodules((s) => s.lists[path]);
  const stale = useSubmodules((s) => s.stale[path]);
  const dismissed = useSubmodules((s) => !!s.dismissed[path]);
  const running = useOps((s) => !!s.running[path]);
  useEffect(() => {
    void useSubmodules.getState().load(path);
  }, [path, refs, status]);
  useEffect(() => useSubmodules.getState().loadParent(path), [path]);
  const late = outdated(list ?? [], stale ?? []);
  if (!late.length || dismissed) return null;
  const names = late.slice(0, 3).map((s) => s.path).join(", ") + (late.length > 3 ? "…" : "");
  // Le texte et le bouton disent ce qui arrive : initialiser (jamais fait) ou mettre à jour
  // (resté sur l'ancien commit après une opération), comme la barre latérale.
  const uninit = late.every((s) => s.state === "uninit");
  return (
    <div className="autostash-banner">
      <Icon name="submodule" size={16} />
      <span role="status">{t(uninit ? "submodules.bannerUninit" : "submodules.banner", { count: late.length, names })}</span>
      <button className="mini" onClick={() => useSubmodules.getState().dismiss(path)}>
        {t("autostash.later")}
      </button>
      <button
        className="mini primary"
        disabled={running}
        title={running ? t("repo.busy") : undefined}
        onClick={() => void useSubmodules.getState().update(path, late.map((s) => s.path), { confirm: true })}
      >
        {t(uninit ? "submodules.initShort" : "submodules.update")}
      </button>
    </div>
  );
}

/** Un agent agit dans ce dépôt (serveur MCP) : de quoi voir ce qu'il fait et lui couper l'accès. */
function AgentBanner({ path }: { path: string }) {
  const { t } = useTranslation();
  const active = useAgents((s) => s.active[path]);
  const hidden = useAgents((s) => !!s.hidden[path]);
  // Relu quand les réglages changent (niveau d'accès).
  useApp((s) => s.settings);
  // Le bandeau reste quelques minutes après la dernière action : il dit quand elle a eu lieu.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [active]);
  if (!active || hidden) return null;
  const rel = relativeTime(active.at);
  const level = levelOf(path);
  return (
    <div className="autostash-banner agent-banner">
      <Icon name="agent" size={16} />
      <span role="status">
        {t("agents.working", { agent: active.agent, when: t(`time.${rel.key}`, { count: rel.count }) })}
        <span className="agent-banner-level"> · {t(`agents.levels.${level}`)}</span>
      </span>
      <button className="mini" onClick={openAgentSettings}>
        {t("agents.activity")}
      </button>
      <button className="mini" aria-label={t("agents.revokeHere")} onClick={() => useAgents.getState().revoke(path)}>
        {t("agents.cutAccess")}
      </button>
      <button className="icon-btn sm" aria-label={t("agents.hideBanner")} title={t("agents.hideBanner")} onClick={() => useAgents.getState().hide(path)}>
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}

/** HEAD détachée (cas normal d'un submodule) sur un commit où pointe une branche : on propose
 *  de passer sur elle (même commit, rien ne bouge dans les fichiers) plutôt que d'avertir.
 *  Pas pendant un merge, un rebase ou un bisect (HEAD y est détachée exprès). */
function DetachedBanner({ path }: { path: string }) {
  const { t } = useTranslation();
  const refs = useGraph((s) => s.graphs[path]?.refs ?? null);
  const operation = useWork((s) => s.repos[path]?.status?.operation ?? null);
  const bisecting = useBisect((s) => !!s.states[path]);
  const running = useOps((s) => !!s.running[path]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!refs || refs.headBranch || !refs.head || operation || bisecting || dismissed === refs.head) return null;
  const pick = sameCommitBranch(refs.refs, refs.remotes.map((r) => r.name), refs.head);
  if (!pick) return null;
  const head = refs.head;
  const go = () => void (pick.remote ? useOps.getState().checkoutRemote(path, pick.branch) : useOps.getState().checkout(path, pick.branch));
  return (
    <div className="autostash-banner">
      <Icon name="branch" size={16} />
      <span role="status">
        {t("repo.detachedOnBefore")}
        <span className="mono">{head.slice(0, 7)}</span>
        {t("repo.detachedOnAfter", { branch: pick.branch })}
      </span>
      <button className="mini" onClick={() => setDismissed(head)}>
        {t("autostash.later")}
      </button>
      <button
        className="mini primary banner-long"
        disabled={running}
        title={running ? t("repo.busy") : t("repo.detachedSwitch", { branch: pick.local })}
        onClick={go}
      >
        {t("repo.detachedSwitch", { branch: pick.local })}
      </button>
    </div>
  );
}

/** Le dépôt range des fichiers avec Git LFS mais `git-lfs` n'est pas installé : ces fichiers
 *  restent des pointeurs de trois lignes. Lien vers l'installation, « Vérifier à nouveau ». */
function LfsBanner({ path }: { path: string }) {
  const { t } = useTranslation();
  const info = useLfs((s) => s.info[path]);
  const dismissed = useLfs((s) => !!s.dismissed[path]);
  useEffect(() => {
    void useLfs.getState().load(path);
  }, [path]);
  if (!info?.used || info.installed || dismissed) return null;
  return (
    <div className="autostash-banner" role="status">
      <Icon name="alert" size={16} />
      <span>{t("lfs.missing", { patterns: info.patterns.slice(0, 3).join(", ") })}</span>
      <button className="mini" onClick={() => useLfs.getState().dismiss(path)}>
        {t("autostash.later")}
      </button>
      <button className="mini" onClick={() => void useLfs.getState().load(path)}>
        {t("lfs.recheck")}
      </button>
      <button className="mini primary" onClick={() => void api.openUrl("https://git-lfs.com").catch(() => {})}>
        {t("lfs.install")}
      </button>
    </div>
  );
}

/** Outils qui ont un raccourci (Ctrl+Maj+lettre d'origine, modifiable), annoncé dans leur infobulle. */
const TOOL_IDS = ["pull", "push", "fetch", "branch", "stash", "pop"];

interface ToolOpts {
  /** Raison pour laquelle l'action est impossible : bouton grisé, raison en infobulle et
   *  annoncée (le bouton reste focalisable, `aria-disabled`). */
  why?: string | null;
  title?: string;
  badge?: number;
  label?: string;
  /** Nom complet pour les lecteurs d'écran (avec le compteur : « Pop, 1 stash »). */
  name?: string;
  /** Montre ce que compte le badge (bulle sous le bouton). */
  onBadge?: () => void;
  badgeTitle?: string;
}

/** Outil avec un compteur : cliquer dessus, badge compris, lance l'outil. Le badge survolé (ou le
 *  bouton atteint au clavier) montre dessous « Voir les commits… » ; la bulle reste tant que la
 *  souris est sur l'outil ou sur elle. */
function BadgedTool({ off, count, label, onShow, onRun, children }: { off: boolean; count?: number; label?: string; onShow: () => void; onRun: () => void; children: (tipOpen: boolean) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={off ? "tool-badged off" : "tool-badged"} onMouseLeave={() => setOpen(false)}>
      {children(open && !!count)}
      {!!count && (
        <>
          <span className="badge badge-hit" aria-hidden="true" onMouseEnter={() => setOpen(true)} onClick={onRun}>
            {count}
          </span>
          <button
            type="button"
            className={open ? "tool-tip open" : "tool-tip"}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onClick={() => {
              setOpen(false);
              onShow();
            }}
          >
            {label}
          </button>
        </>
      )}
    </span>
  );
}

/** Barre d'outils du dépôt : annuler / rétablir, pull / push / fetch, branche / stash / pop,
 *  reflog / recherche, actualiser. Une seule tabulation (`role="toolbar"`), ← / → / Début / Fin
 *  d'un bouton à l'autre ; une action impossible reste focalisable et dit pourquoi. */
function Tools({ path, changes }: { path: string; changes: number }) {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const data = useApp((s) => s.summaries[path]?.data);
  const strategy = useApp((s) => s.settings.pullStrategy) ?? "ff-only";
  const update = useApp((s) => s.updateSettings);
  const refresh = useApp((s) => s.refreshRepo);
  const refreshHint = useRefreshHint(t("repo.refreshHint"));
  const stashes = useGraph((s) => s.graphs[path]?.refs?.stashes ?? 0);
  const operation = useWork((s) => s.repos[path]?.status?.operation ?? null);
  const running = useOps((s) => s.running[path]);
  const undoNext = useUndo((s) => s.stacks[path]?.undo.slice(-1)[0]);
  const redoNext = useUndo((s) => s.stacks[path]?.redo.slice(-1)[0]);
  const ops = useOps.getState();
  const showRange = (p: string, d: "push" | "pull") => {
    usePullList.getState().close(p);
    useGraph.getState().closeDiff(p);
    useRangeView.getState().show(p, d);
  };
  const chevron = useRef<HTMLButtonElement>(null);
  const pushChevron = useRef<HTMLButtonElement>(null);
  // Menu ouvert depuis un chevron : `aria-expanded` tant que ce menu-là est affiché (son id,
  // pas un autre menu ouvert ensuite).
  const [menuFrom, setMenuFrom] = useState<{ from: "pull" | "push"; id: number } | null>(null);
  const menuId = useContextMenu((s) => s.menu?.id);
  const expanded = (from: "pull" | "push") => menuFrom?.from === from && menuFrom.id === menuId;
  const openedFrom = (from: "pull" | "push") => {
    const id = useContextMenu.getState().menu?.id;
    if (id !== undefined) setMenuFrom({ from, id });
  };
  const detached = !!data && !data.branch;
  // Plusieurs remotes : « Tirer depuis… », « Pousser vers… » et « Pousser vers tous ».
  const remotes = useGraph((s) => s.graphs[path]?.refs?.remotes) ?? [];
  const several = remotes.length > 1;
  const blocked = !!running || !!operation || detached;
  const overrides = useApp((s) => s.settings.shortcuts);
  const keyNames = t("shortcuts.keyNames", { returnObjects: true }) as Record<string, string>;
  /** Première combinaison du raccourci de l'outil (`null` : sans raccourci). */
  const comboOfTool = (key: string) => (TOOL_IDS.includes(key) ? (shortcutKeys(key, overrides)[0] ?? null) : null);
  const keyOf = (key: string) => {
    const combo = comboOfTool(key);
    return combo ? keyParts(combo).map((k) => keyLabel(k, keyNames)).join("+") : null;
  };
  /** Raisons communes : une commande tourne, ou une opération (merge, rebase…) est en cours. */
  const busyWhy = running ? t("repo.busy") : null;
  const opWhy = operation ? t("repo.blockedBy", { op: t(`op.${operation}`) }) : null;

  const tool = (key: OpName | "branch", icon: IconName, onClick: () => void, opts: ToolOpts = {}) => {
    const why = busyWhy ?? opts.why ?? null;
    const keys = keyOf(key);
    const hint = running === key ? t("repo.running") : (why ?? [opts.title, keys && `(${keys})`].filter(Boolean).join(" "));
    const run = () => {
      if (!why) onClick();
    };
    const button = (tipOpen: boolean) => (
      <button
        className={running === key ? "tbtn running" : "tbtn"}
        aria-disabled={!!why || undefined}
        aria-label={opts.name}
        aria-description={why ?? undefined}
        aria-keyshortcuts={comboOfTool(key) ? ariaKeys(comboOfTool(key)!) : undefined}
        title={(!tipOpen && hint) || undefined}
        aria-busy={running === key}
        data-tool={key}
        onClick={run}
      >
        <Icon name={icon} />
        <span className="tbtn-label">{opts.label ?? t(`repo.${key}`)}</span>
        {!!opts.badge && !opts.onBadge && (
          <span className="badge" aria-hidden="true">
            {opts.badge}
          </span>
        )}
      </button>
    );
    if (!opts.onBadge) return button(false);
    return (
      <BadgedTool off={!!why} count={opts.badge} label={opts.badgeTitle} onShow={opts.onBadge} onRun={run}>
        {button}
      </BadgedTool>
    );
  };

  const strategyMenu = () => {
    if (!chevron.current) return;
    const items: MenuItem[] = STRATEGIES.map((s) => ({
      label: t(`pull.${s}`),
      title: t(s === "ff-only" ? "pull.ffOnlyHint" : `pull.${s}Hint`),
      checked: s === strategy,
      onClick: () => update({ pullStrategy: s }),
    }));
    if (several) {
      items.push("sep");
      for (const r of remotes) items.push({ label: t("repo.pullFrom", { remote: r.name }), disabled: blocked, title: busyWhy ?? opWhy ?? undefined, onClick: () => ops.pullFrom(path, r.name) });
    }
    openMenuBelow(chevron.current, items);
    openedFrom("pull");
  };

  const pushMenu = () => {
    if (!pushChevron.current) return;
    openMenuBelow(pushChevron.current, [
      ...remotes.map((r): MenuItem => ({ label: t("repo.pushTo", { remote: r.name }), disabled: blocked, onClick: () => ops.push(path, false, r.name) })),
      "sep",
      { label: t("repo.pushAll"), disabled: blocked, onClick: () => ops.pushAll(path) },
    ]);
    openedFrom("push");
  };

  // Sans remote, rien où pousser : « Publier » crée le dépôt distant (et y pousse la branche).
  // Seulement une fois les remotes lus, pour ne pas faire clignoter le bouton à l'ouverture.
  const noRemote = useGraph((s) => s.graphs[path]?.refs?.remotes.length === 0);
  const pushWhy = detached ? t("errors.detached_head") : opWhy;
  const pullWhy = opWhy ?? (data && !data.upstream ? t("errors.no_upstream") : null);
  const stashWhy = opWhy ?? (changes === 0 ? t("repo.stashNothing") : null);
  const popWhy = opWhy ?? (stashes === 0 ? t("repo.popEmpty") : null);
  const branchWhy = opWhy;
  // Forge du remote de la branche courante (sinon du premier) : « PR » ou « MR ».
  const refsInfo = useGraph((s) => s.graphs[path]?.refs ?? null);
  useProfiles((s) => s.repoProfiles[path]);
  const pullRemote = refsInfo?.headBranch ? (pullSource(refsInfo, refsInfo.headBranch)?.remote ?? refsInfo.remotes[0]?.name ?? null) : (refsInfo?.remotes[0]?.name ?? null);
  const pullTerm = refsInfo ? pullTermOf(path, refsInfo, pullRemote) : null;
  const pullCtx = usePullContexts(path).find((c) => c.remote === pullRemote) ?? null;
  // PR / MR déjà ouverte depuis la branche courante : le bouton y mène au lieu d'en créer une.
  const openPull = usePullList((s) =>
    pullCtx && refsInfo?.headBranch ? (s.lists[pullCtxKey(pullCtx)]?.list?.pulls.find((p) => !p.fork && p.sourceBranch === refsInfo.headBranch) ?? null) : null,
  );
  const pullWhy2 =
    busyWhy ??
    (detached
      ? t("errors.detached_head")
      : (opWhy ?? (pullCtx && !pullCtx.account && !openPull ? t("pr.noAccount", { provider: PROVIDER_NAMES[pullCtx.kind], remote: pullCtx.remote }) : null)));
  const pullLabel = openPull && pullTerm ? t(`pr.viewOpen_${pullTerm}`, { ref: pullRef(pullCtx?.kind ?? null, openPull.number) }) : t(`pr.menuCreate_${pullTerm ?? "pr"}`);
  const pullAction = () => {
    if (openPull && pullCtx) usePullList.getState().show(path, pullCtx, openPull.number);
    else usePullDialog.getState().show(path);
  };

  const actions: Record<string, { run: () => void; why: string | null }> = {
    pull: { run: () => ops.pull(path), why: pullWhy },
    push: { run: () => (noRemote ? usePublishDialog.getState().show(path) : ops.push(path)), why: noRemote ? null : pushWhy },
    fetch: { run: () => ops.fetch(path), why: null },
    branch: { run: () => ops.newBranch(path, null, data?.branch ?? "HEAD"), why: branchWhy },
    stash: { run: () => ops.stash(path), why: stashWhy },
    pop: { run: () => ops.pop(path), why: popWhy },
    createPull: { run: pullAction, why: pullTerm ? pullWhy2 : t("pr.unknownProviderShort") },
  };
  // Raccourci d'un outil (Ctrl+Maj+lettre d'origine) : la même action que le bouton, si elle est
  // possible (pas sous une fenêtre).
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e) => {
    const key = [...TOOL_IDS, "createPull"].find((k) => matches(e, k, useApp.getState().settings.shortcuts));
    if (!key) return;
    // Toujours retenu, même sous une fenêtre : Ctrl+Maj+R rechargerait sinon la page (WebView2).
    e.preventDefault();
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    const a = actions[key];
    if (running || a.why) {
      useApp.getState().notify(running ? t("repo.busy") : a.why!);
      return;
    }
    a.run();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pushButton = noRemote
    ? tool("push", "cloud", actions.push.run, { title: t("publish.buttonHint"), label: t("publish.button") })
    : tool("push", "push", actions.push.run, {
        why: pushWhy,
        title: data?.upstream
          ? t("repo.pushHint", { upstream: data.upstream })
          : data?.pushBase
            ? t("repo.pushHintNewBase", { base: data.pushBase, count: data.ahead })
            : t("repo.pushHintNew"),
        name: data?.ahead ? t("repo.pushName", { count: data.ahead }) : undefined,
        badge: data?.ahead,
        onBadge: () => showRange(path, "push"),
        badgeTitle: t("range.pushBadge", { count: data?.ahead ?? 0 }),
      });

  /** Toute la pile (clic droit, Maj+F10, touche Menu) : de la plus récente à la plus ancienne ;
   *  une entrée annule (ou rétablit) jusqu'à elle, une opération après l'autre. */
  const undoMenu = (dir: "undo" | "redo", el: HTMLElement) => {
    const stack = [...(useUndo.getState().stacks[path]?.[dir] ?? [])].reverse();
    if (!stack.length || busyWhy) return;
    openMenuBelow(el, [
      { header: t(`undo.${dir}Stack`), plain: true },
      ...stack.map(
        (entry, i): MenuItem => ({
          label: undoLabel(entry),
          title: i ? t(`undo.${dir}Until`, { count: i + 1 }) : undefined,
          onClick: async () => {
            for (let k = 0; k <= i; k++) if (!(await ops.replay(path, dir))) break;
          },
        }),
      ),
    ]);
  };
  const undoTool = (dir: "undo" | "redo") => {
    const entry = dir === "undo" ? undoNext : redoNext;
    const keys = shortcut.label(dir);
    const why = busyWhy ?? (entry ? null : t(`undo.${dir}None`));
    return (
      <button
        className="tbtn"
        aria-haspopup={why ? undefined : "menu"}
        onContextMenu={(e) => {
          e.preventDefault();
          undoMenu(dir, e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            undoMenu(dir, e.currentTarget);
          }
        }}
        aria-disabled={!!why || undefined}
        aria-description={why ?? undefined}
        aria-keyshortcuts={shortcut.aria(dir)}
        title={why ?? (entry ? `${t(`undo.${dir}Hint`, { label: undoLabel(entry), keys })}\n${t("undo.stackHint")}` : undefined)}
        onClick={() => {
          if (!why) void ops.replay(path, dir);
        }}
      >
        <Icon name={dir} />
        <span className="tbtn-label">{t(`undo.${dir}`)}</span>
      </button>
    );
  };

  // Une seule tabulation pour toute la barre : la flèche déplace le focus d'un bouton à l'autre,
  // et le dernier bouton focalisé garde l'arrêt de tabulation.
  const bar = useRef<HTMLDivElement>(null);
  // L'arrêt est gardé par bouton (pas par rang) : un bouton qui apparaît (PR / MR) ne le décale pas.
  const stop = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const all = [...(bar.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const keep = stop.current && all.includes(stop.current) ? stop.current : all[0];
    all.forEach((b) => (b.tabIndex = b === keep ? 0 : -1));
  });
  const buttons = () => [...(bar.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  const onBarFocus = (e: React.FocusEvent) => {
    const all = buttons();
    const i = all.indexOf(e.target as HTMLButtonElement);
    if (i < 0) return;
    stop.current = all[i];
    all.forEach((b, j) => (b.tabIndex = j === i ? 0 : -1));
  };
  const onBarKey = (e: React.KeyboardEvent) => {
    const moves: Record<string, (i: number, n: number) => number> = {
      ArrowRight: (i, n) => (i + 1) % n,
      ArrowLeft: (i, n) => (i - 1 + n) % n,
      Home: () => 0,
      End: (_, n) => n - 1,
    };
    const move = moves[e.key];
    if (!move) return;
    const all = buttons();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    all[move(i, all.length)]?.focus();
  };

  return (
    <div className="tools" role="toolbar" aria-label={t("repo.toolbar")} ref={bar} onFocus={onBarFocus} onKeyDown={onBarKey}>
      {/* Commande en cours : annoncée (le titre du bouton ne l'est pas). */}
      <span className="visually-hidden" role="status">
        {running ? t("repo.runningOp", { op: t(`repo.${running}`, { defaultValue: running }) }) : ""}
      </span>
      {undoTool("undo")}
      {undoTool("redo")}
      <span className="tool-sep" />
      <span className="tool-wrap tool-split">
        {tool("pull", "pull", actions.pull.run, {
          why: pullWhy,
          title: t("repo.pullHint", { mode: t(`pull.${strategy}`) }),
          name: data?.behind ? t("repo.pullName", { count: data.behind }) : undefined,
          badge: data?.behind,
          onBadge: () => showRange(path, "pull"),
          badgeTitle: t("range.pullBadge", { count: data?.behind ?? 0 }),
        })}
        {/* Le mode du pull se change même pendant une opération (c'est un réglage). */}
        <button
          ref={chevron}
          className="tbtn tool-chevron"
          aria-label={t("repo.pullStrategy")}
          title={t("repo.pullStrategy")}
          aria-haspopup="menu"
          aria-expanded={expanded("pull")}
          onClick={strategyMenu}
        >
          <Icon name="chevron" size={12} />
        </button>
      </span>
      {several ? (
        <span className="tool-wrap tool-split">
          {pushButton}
          <button
            ref={pushChevron}
            className="tbtn tool-chevron"
            aria-label={t("repo.pushMenu")}
            title={blocked ? (busyWhy ?? pushWhy ?? t("repo.pushMenu")) : t("repo.pushMenu")}
            aria-haspopup="menu"
            aria-expanded={expanded("push")}
            // Comme le bouton Push : pas pendant une commande (le menu ne proposerait rien).
            aria-disabled={blocked || undefined}
            onClick={() => {
              if (!blocked) pushMenu();
            }}
          >
            <Icon name="chevron" size={12} />
          </button>
        </span>
      ) : (
        pushButton
      )}
      {tool("fetch", "cloudDown", actions.fetch.run, { title: t("repo.fetchHint") })}
      {/* PR / MR de la branche courante : seulement vers GitHub / GitLab. */}
      {pullTerm && (
        <button
          className="tbtn"
          aria-disabled={!!pullWhy2 || undefined}
          aria-description={pullWhy2 ?? undefined}
          title={pullWhy2 ?? `${pullLabel} (${shortcut.label("createPull")})`}
          aria-label={pullLabel}
          aria-keyshortcuts={shortcut.aria("createPull")}
          data-tool="createPull"
          onClick={() => {
            if (!pullWhy2) pullAction();
          }}
        >
          <Icon name="pr" />
          <span className="tbtn-label">{openPull ? pullRef(pullCtx?.kind ?? null, openPull.number) : t(`pr.toolbar_${pullTerm}`)}</span>
        </button>
      )}
      <span className="tool-sep" />
      {tool("branch", "branch", actions.branch.run, { why: branchWhy, title: t("repo.branchHint") })}
      {tool("stash", "stash", actions.stash.run, { why: stashWhy, title: t("repo.stashHint") })}
      {tool("pop", "pop", actions.pop.run, {
        why: popWhy,
        title: stashes ? t("repo.popHint", { count: stashes }) : undefined,
        name: stashes ? t("repo.popName", { count: stashes }) : undefined,
        badge: stashes,
      })}
      <span className="tool-sep" />
      <button
        className="tbtn"
        title={t("reflog.toolbarHint")}
        onClick={() => {
          usePullList.getState().close(path);
          useGraph.getState().closeDiff(path);
          useReflogView.getState().show(path, "HEAD");
        }}
      >
        <Icon name="clock" />
        <span className="tbtn-label">{t("reflog.toolbar")}</span>
      </button>
      <button
        className="tbtn"
        title={t("contentSearch.toolbarHint")}
        onClick={() => {
          usePullList.getState().close(path);
          useGraph.getState().closeDiff(path);
          useSearchView.getState().show(path);
        }}
      >
        <Icon name="search" />
        <span className="tbtn-label">{t("contentSearch.toolbar")}</span>
      </button>
      <span className="tool-sep" />
      <button className="tbtn" onClick={() => refresh(path)} {...refreshHint}>
        <Icon name="fetch" />
        <span className="tbtn-label">{t("repo.refresh")}</span>
      </button>
    </div>
  );
}

/** Date du dernier fetch (barre d'état), remise à jour chaque minute. */
function LastFetch({ seconds }: { seconds: number | null }) {
  const { t, i18n } = useTranslation();
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  if (!seconds) return <span className="status-item muted">{t("repo.neverFetched")}</span>;
  const r = relativeTime(seconds * 1000);
  return (
    <span className="status-item" title={new Date(seconds * 1000).toLocaleString(i18n.language)}>
      {t("repo.lastFetch", { when: t(`time.${r.key}`, { count: r.count }) })}
    </span>
  );
}

/** Fetch, pull ou push qui dure : depuis combien de temps, et de quoi l'arrêter (réseau
 *  bloqué, serveur muet). Montrée après 2 s, pour ne pas clignoter à chaque commande rapide. */
function NetworkPill({ path }: { path: string }) {
  const { t } = useTranslation();
  const running = useOps((s) => s.running[path]);
  const agent = useOps((s) => s.agentOps[path]);
  const net = running && isNetworkOp(running) ? running : null;
  const [since, setSince] = useState<{ op: string; start: number; now: number } | null>(null);
  const [stopping, setStopping] = useState(false);
  // « Arrêter » avait le focus quand la pastille s'en va : il passe au bouton de la commande.
  const cancelFocused = useRef<string | null>(null);
  useEffect(() => {
    if (!net && cancelFocused.current && (document.activeElement === document.body || !document.activeElement)) {
      document.querySelector<HTMLElement>(`[data-tool="${cancelFocused.current}"]`)?.focus();
      cancelFocused.current = null;
    }
    setStopping(false);
    if (!net) return setSince(null);
    const start = Date.now();
    setSince({ op: net, start, now: start });
    const id = setInterval(() => setSince((s) => s && { ...s, now: Date.now() }), 1000);
    return () => clearInterval(id);
  }, [net]);
  const secs = since && since.op === net ? Math.floor((since.now - since.start) / 1000) : 0;
  // Action d'un agent : montrée tout de suite, à son nom (« Claude Code : push »).
  if (agent && (!net || secs < 2)) {
    return (
      <span className="net-pill agent-pill" role="status" title={t("agents.pill", { agent: agent.agent, tool: toolLabel(agent.tool) })}>
        <Icon name="agent" size={14} />
        <span className="pill-label">{t("agents.pill", { agent: agent.agent, tool: toolLabel(agent.tool) })}</span>
      </span>
    );
  }
  if (!net || secs < 2) return null;
  const op = t(`repo.${net}`);
  const elapsed = secs < 60 ? t("repo.netSecs", { secs }) : t("repo.netMins", { mins: Math.floor(secs / 60), secs: secs % 60 });
  const label = agent ? t("agents.pillNet", { agent: agent.agent, tool: toolLabel(agent.tool), elapsed }) : t("repo.netRunning", { op, elapsed });
  return (
    <span className="net-pill" title={label}>
      <span className="check-spinner" aria-hidden="true" />
      <span className="pill-label">{label}</span>
      {/* Pendant l'arrêt : reste focalisable (le focus ne tombe pas), la raison lue. */}
      <button
        className="link net-pill-cancel"
        aria-disabled={stopping || undefined}
        aria-description={stopping ? t("repo.netStopping") : undefined}
        title={t("repo.netCancelHint")}
        aria-label={t("repo.netCancelOp", { op: op.toLowerCase() })}
        onFocus={() => (cancelFocused.current = net)}
        onBlur={(e) => e.relatedTarget && (cancelFocused.current = null)}
        onClick={() => {
          if (stopping) return;
          setStopping(true);
          // Rien à arrêter à cet instant (entre deux étapes d'un pull, git pas encore lancé) :
          // le bouton reste utilisable.
          void api.cancelNetwork(path).then(
            (stopped) => !stopped && setStopping(false),
            () => setStopping(false),
          );
        }}
      >
        {t("repo.netCancel")}
      </button>
    </span>
  );
}

/** Vue d'un dépôt ouvert : barre d'outils, branches, graphe (ou diff) et détails du commit. */
export function RepoView({ path }: { path: string }) {
  const shortcut = useShortcuts();
  const { t } = useTranslation();
  const repo = useApp((s) => s.repos.find((r) => r.path === path));
  const summary = useApp((s) => s.summaries[path]);
  const refresh = useApp((s) => s.refreshRepo);
  const graphError = useGraph((s) => s.graphs[path]?.error);
  const count = useGraph((s) => s.graphs[path]?.commits.length ?? 0);
  const done = useGraph((s) => s.graphs[path]?.done ?? false);
  const diff = useGraph((s) => s.diffs[path]);
  const loadGraph = useGraph((s) => s.refresh);
  const data = summary?.data;
  // Page web de origin (barre du bas) ; aucune pour un remote local.
  const webUrl = data?.remoteUrl ? remoteWebUrl(data.remoteUrl) : null;
  const work = useWork((s) => s.repos[path]);
  const parentRepo = useSubmodules((s) => s.parents[path] ?? null);
  // Fil d'Ariane des submodules imbriqués : chaque dépôt parent, du plus haut au plus proche.
  const crumbKey = useSubmodules((s) => ancestors(s.parents, path).join("\n"));
  const crumbs = useMemo(() => (crumbKey ? crumbKey.split("\n") : []), [crumbKey]);
  useEffect(() => {
    for (const p of crumbs) useSubmodules.getState().loadParent(p);
  }, [crumbs]);
  // Alt+↑ (modifiable) : retour au dépôt parent depuis l'onglet d'un submodule, avant les
  // listes qui prendraient la flèche (capture) ; laissé aux champs de saisie et aux zones où
  // Alt+↑ a déjà un sens : résolution de conflits et rebase interactif (déplacer une ligne),
  // arbre de la barre latérale et en-têtes des listes de modifications (hauteur).
  useEffect(() => {
    if (!parentRepo) return;
    const onKey = (e: KeyboardEvent) => {
      if (!pressed(e, "parentRepo") || useApp.getState().active !== path) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, [contenteditable], .conflict-view, .rebase-view, [role="tree"], .stage-toggle') || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      useSubmodules.getState().openParent(path);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [path, parentRepo]);
  const loadWork = useWork((s) => s.refresh);
  const closeWorkDiff = useWork((s) => s.closeDiff);
  const selected = useGraph((s) => s.graphs[path]?.selected ?? null);
  const head = useGraph((s) => s.graphs[path]?.refs?.head ?? null);
  const select = useGraph((s) => s.select);
  const operation = useWork((s) => s.repos[path]?.status?.operation ?? null);
  const setLayout = useApp((s) => s.setLayout);
  // L'état détaillé de la copie de travail fait foi ; le résumé sert en attendant.
  const changes = work?.status ? changedCount(work.status) : (data?.changes ?? 0);
  const workDiff = selected === WIP ? work?.diff : undefined;

  useEffect(() => {
    loadGraph(path);
    loadWork(path);
  }, [loadGraph, loadWork, path]);

  // Bisect : relu quand les refs changent (marque faite dans un terminal, reset…).
  const bisectRefs = useGraph((s) => s.graphs[path]?.refs);
  useEffect(() => {
    void useBisect.getState().load(path);
  }, [path, bisectRefs]);

  // Section PR / MR décochée dans la barre latérale : l'utilisateur ne s'en sert pas, rien n'est
  // lu d'office (ni la liste, ni le préchargement). Ce qui est déjà là reste utilisé (étiquettes
  // des branches) ; la fenêtre de création et la vue d'une PR / MR lisent ce qu'il leur faut.
  const pullsShown = useApp((s) => !s.repoUi[path]?.hidden.includes(PULLS_SECTION));

  // Personnes et étiquettes des remotes (pour les PR / MR) préchargées dès l'ouverture du dépôt,
  // en arrière-plan : la fenêtre de création n'aura rien à attendre. Relu au plus toutes les
  // six heures (cf. store/pullOptions).
  const remotes = useGraph((s) => s.graphs[path]?.refs?.remotes);
  const profiles = useProfiles((s) => s.profiles);
  const binding = useProfiles((s) => s.repoProfiles[path]);
  const ensureOptions = usePullOptions((s) => s.ensure);
  // Clé texte : un rafraîchissement des refs (même contenu) ne relance rien.
  const prefetchKey = JSON.stringify(
    (remotes ?? [])
      .map((r) => remoteMarkOf(profiles, binding, r))
      .flatMap((m): OptionsContext[] => (m?.url && m.account ? [{ kind: m.provider, url: m.url, repo: m.repo, account: m.account }] : [])),
  );
  useEffect(() => {
    if (!pullsShown) return;
    for (const ctx of JSON.parse(prefetchKey) as OptionsContext[]) void ensureOptions(ctx);
  }, [prefetchKey, ensureOptions, pullsShown]);

  // PR / MR ouvertes : lues à l'ouverture, relues quand les refs changent (fetch, fetch
  // automatique) au plus toutes les deux minutes (cf. store/pullList).
  const pullContexts = usePullContexts(path);
  const ensurePulls = usePullList((s) => s.ensure);
  const refsVersion = useGraph((s) => s.graphs[path]?.refs);
  const openPull = usePullList((s) => s.open[path]);
  const openRange = useRangeView((s) => s.open[path]);
  const openRebase = useRebaseView((s) => s.open[path]);
  const openCi = useCiView((s) => s.open[path]);
  const openIssue = useIssues((s) => s.open[path]);
  const openRelease = useReleases((s) => s.open[path]);
  const openReflog = useReflogView((s) => s.open[path]);
  const openLost = useLostView((s) => s.open[path]);
  const openAgentReview = useAgentReview((s) => s.open[path]);
  const openSearch = useSearchView((s) => s.open[path]);
  const openFileHistory = useFileHistoryView((s) => s.open[path]);
  const openBlame = useBlameView((s) => s.open[path]);
  const openConflict = useConflictView((s) => s.open[path]);
  // Ce que des agents ont fait ici GitGR fermé s'annule comme le reste.
  useEffect(() => void restoreAgentUndo(path), [path]);
  // Vue d'une PR / MR au centre : le panneau des détails, sans rapport, lui laisse la place ;
  // il revient dès qu'un commit est choisi depuis la PR (SHA cité, lien d'un commit).
  const pullShown = !!openPull && !openConflict && !diff && !workDiff && !openBlame && !openFileHistory && !openSearch && !openReflog && !openLost && !openAgentReview && !openRange;
  const pullKey = openPull ? `${openPull.ctx.remote}#${openPull.number}` : null;
  const [pullSel, setPullSel] = useState<{ key: string | null; sel: string | null }>({ key: pullKey, sel: selected });
  if (pullSel.key !== pullKey) setPullSel({ key: pullKey, sel: selected });
  // (La ligne « Modifications en cours » choisie d'office quand des fichiers changent ne compte pas.)
  // Plage ↑ / ↓ et contenu d'un stash : leurs commits et fichiers sont dans la vue, le
  // panneau des détails (un autre commit) n'a rien à y ajouter.
  // Recherche dans les modifications : chaque résultat a son diff dans la vue.
  const above = !!openConflict || !!diff || !!workDiff || !!openBlame || !!openFileHistory;
  const ownPanel = !above && (!!openSearch || !!openRebase || !!openCi || !!openIssue || !!openRelease || !!openAgentReview || (!openReflog && !!openRange));
  const hidePanel = ownPanel || (pullShown && pullSel.key === pullKey && (pullSel.sel === selected || selected === WIP));
  useEffect(() => {
    if (!pullsShown) return;
    for (const ctx of pullContexts) void ensurePulls(ctx);
  }, [pullContexts, ensurePulls, refsVersion, pullsShown]);

  // Copie de travail sale et rien de sélectionné : on montre les modifications en cours.
  // Plus rien à commiter (après un commit, un abandon…) : on passe au commit courant, sauf
  // pendant une opération (rebase arrêté pour modifier un commit : Continuer est dans le panneau).
  useEffect(() => {
    if (changes > 0 && selected === null) select(path, WIP);
    else if (changes === 0 && selected === WIP && work?.status && !operation) select(path, head);
  }, [changes, selected, head, work?.status, select, path, operation]);

  // Le diff de travail n'a de sens que tant que la ligne « en cours » est sélectionnée.
  useEffect(() => {
    if (selected !== WIP && work?.diff) closeWorkDiff(path);
  }, [selected, work?.diff, closeWorkDiff, path]);

  const headSha = useGraph((s) => s.graphs[path]?.refs?.head ?? null);
  const branchLabel = data ? (data.branch ?? (headSha ? t("repo.detachedAt", { sha: headSha.slice(0, 7) }) : t("repo.detached"))) : "…";
  const tracking = data?.upstream
    ? [
        data.upstream,
        data.ahead === 0 && data.behind === 0
          ? t("repo.upToDate")
          : [data.ahead ? t("repo.ahead", { count: data.ahead }) : null, data.behind ? t("repo.behind", { count: data.behind }) : null]
              .filter(Boolean)
              .join(" · "),
      ].join(" — ")
    : t("repo.noUpstream");
  const error = summary?.error ?? graphError;
  /** Revient au graphe (ou au panneau des modifications) depuis une vue du centre ; pas depuis
   *  une résolution de conflit, qui a sa propre confirmation (Retour / Échap). */
  const toGraph = () => {
    if (useConflictView.getState().open[path]) return false;
    if (diff) useGraph.getState().closeDiff(path);
    if (openPull) usePullList.getState().close(path);
    closeCenterViews(path);
    return true;
  };

  // Branches récentes (reflog de HEAD) : menu sous le chevron de la pastille, clic droit sur
  // elle, ou Ctrl+Maj+O ; un clic fait le checkout (auto-stash comme ailleurs).
  const recentRef = useRef<HTMLButtonElement>(null);
  const [recentId, setRecentId] = useState<number | null>(null);
  const menuShown = useContextMenu((s) => s.menu?.id);
  const recentOpen = recentId !== null && recentId === menuShown;
  const recentMenu = async () => {
    const el = recentRef.current;
    if (!el) return;
    // Reflog et refs lus ensemble : le menu peut s'ouvrir avant que le graphe ait ses refs.
    const [log, refs] = await Promise.all([
      // Pas de reflog lisible : le menu le dit (aucune branche récente).
      api.reflog(path, "HEAD").catch((): ReflogEntry[] => []),
      useGraph.getState().graphs[path]?.refs ?? api.repoRefs(path).catch(() => null),
    ]);
    // Onglet changé ou vue fermée pendant la lecture : plus de menu à ouvrir.
    if (!el.isConnected || useApp.getState().active !== path) return;
    const locals = (refs?.refs ?? []).filter((r) => r.kind === "local").map((r) => r.short);
    const names = recentBranches(log, locals, refs?.headBranch ?? null);
    const why = useOps.getState().running[path] ? t("repo.busy") : operation ? t("repo.blockedBy", { op: t(`op.${operation}`) }) : undefined;
    const items: MenuItem[] = [{ header: t("repo.recentBranches"), plain: true }];
    // Aucun checkout dans le reflog : les branches locales, plutôt qu'un menu vide.
    const fallback = names.length ? [] : locals.filter((n) => n !== refs?.headBranch).sort((a, b) => a.localeCompare(b));
    if (fallback.length) items[0] = { header: t("repo.localBranches"), plain: true };
    if (!names.length && !fallback.length) items.push({ label: t("repo.noRecentBranches"), disabled: true, onClick: () => {} });
    for (const name of [...names, ...fallback])
      items.push({ label: name, disabled: !!why, title: why ?? t("repo.recentCheckout", { name }), onClick: () => void useOps.getState().checkout(path, name) });
    openMenuBelow(el, items);
    setRecentId(useContextMenu.getState().menu?.id ?? null);
  };
  // Bisect en cours : bon / mauvais / passer sur le commit à tester, au clavier (comme dans la
  // palette), hors d'une fenêtre et d'une opération en cours.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const settings = useApp.getState().settings.shortcuts;
      const verdict = matches(e, "bisectGood", settings) ? "good" : matches(e, "bisectBad", settings) ? "bad" : matches(e, "bisectSkip", settings) ? "skip" : null;
      if (!verdict || e.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const b = useBisect.getState();
      const bs = b.states[path];
      if (!bs || b.runs[path] || bs.firstBad || bs.possible.length || bs.remaining === null || !bs.current) return;
      e.preventDefault();
      if (useOps.getState().running[path]) return;
      void useOps.getState().bisect(path, verdict, null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [path]);
  const recentKey = useRef(recentMenu);
  recentKey.current = recentMenu;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matches(e, "recentBranches", useApp.getState().settings.shortcuts)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      void recentKey.current();
    };
    // Palette de commandes : « Branches récentes » de ce dépôt.
    const onCommand = (e: Event) => {
      if ((e as CustomEvent<string>).detail === path) void recentKey.current();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(RECENT_BRANCHES_EVENT, onCommand);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(RECENT_BRANCHES_EVENT, onCommand);
    };
  }, [path]);

  return (
    <div className="repo-view">
      <div className="toolbar">
        {/* L'état à gauche prend la place qui reste et s'y resserre : une pastille qui apparaît ne
            décale jamais les outils. */}
        <div className="toolbar-state">
        {/* Dépôt et branche courante ; un clic (ou Entrée) amène le graphe sur le commit courant. */}
        <span className="branch-chip-group" onContextMenu={(e) => {
          e.preventDefault();
          void recentMenu();
        }}>
        <button
          type="button"
          className={data && !data.branch ? "branch-chip detached" : "branch-chip"}
          title={`${path}\n${tracking}\n${t("repo.chipHint")}`}
          aria-label={[repo && repoName(repo), branchLabel, tracking].filter(Boolean).join(" — ")}
          onClick={() => {
            const head = useGraph.getState().graphs[path]?.refs?.head;
            if (head && toGraph()) void useGraph.getState().reveal(path, head);
          }}
        >
          <span className="branch-chip-repo">{repo && repoName(repo)}</span>
          <span className="branch-chip-name">
            <Icon name={data && !data.branch ? "commit" : "branch"} size={13} />
            <span className="branch-chip-label">{branchLabel}</span>
            {!!data?.ahead && <span className="branch-chip-sync mono">↑{data.ahead}</span>}
            {!!data?.behind && <span className="branch-chip-sync mono">↓{data.behind}</span>}
          </span>
        </button>
        <button
          ref={recentRef}
          type="button"
          className="branch-chip-more"
          aria-label={t("repo.recentBranches")}
          title={`${t("repo.recentBranches")} (${shortcut.label("recentBranches")})`}
          aria-keyshortcuts={shortcut.aria("recentBranches")}
          aria-haspopup="menu"
          aria-expanded={recentOpen}
          onClick={() => void recentMenu()}
        >
          <Icon name="chevron" size={12} />
        </button>
        </span>
        {changes > 0 && (
          <button
            className={selected === WIP && !diff && !openPull ? "changes-pill on" : "changes-pill"}
            title={t("repo.changesHint")}
            onClick={() => {
              if (toGraph()) select(path, WIP);
            }}
          >
            <span className="changes-dot" />
            <span className="pill-label">{t("repo.changes", { count: changes })}</span>
            <span className="pill-count" aria-hidden="true">
              {changes}
            </span>
          </button>
        )}
        <NetworkPill path={path} />
        {/* Merge, rebase… en cours : dit pourquoi pull, push, branche et stash sont grisés, et
            mène au panneau des modifications (conflits, Continuer, Annuler l'opération). */}
        {operation && (
          <button
            className="op-pill"
            title={t("repo.opHint")}
            onClick={() => {
              if (toGraph()) select(path, WIP);
            }}
          >
            <Icon name="alert" size={13} />
            <span className="pill-label">{t(`op.${operation}`)}</span>
          </button>
        )}
        </div>

        <Tools path={path} changes={changes} />
      </div>

      <AgentBanner path={path} />
      <AutostashBanner path={path} />
      <ShallowBanner path={path} />
      <LfsBanner path={path} />
      <SubmoduleBanner path={path} />
      <DetachedBanner path={path} />
      {/* En dernier : la sortie du bisect automatique se déplie sous tous les bandeaux. */}
      <BisectBanner path={path} />
      <div className="repo-body">
        <RefsSidebar path={path} />
        <Splitter
          dir="x"
          label={t("layout.sidebar")}
          measure="prev"
          onChange={(v, final) => setLayout({ [LAYOUT.sidebar]: clamp(v, LIMITS.sidebar) }, final)}
          onReset={() => setLayout({ [LAYOUT.sidebar]: null })}
        />
        <div className="repo-center">
          {error ? (
            <div className="notice error repo-error" role="alert">
              <Icon name="alert" />
              <span>{errorMessage(t, error)}</span>
              <button type="button" className="link notice-action" onClick={() => refresh(path)}>
                {t("graph.retry")}
              </button>
            </div>
          ) : openConflict ? (
            <ConflictView key={openConflict} path={path} file={openConflict} />
          ) : diff ? (
            <DiffView path={path} diff={diff} />
          ) : workDiff ? (
            <WorkDiffView path={path} diff={workDiff} />
          ) : openBlame ? (
            <BlameView key={`${openBlame.file}@${openBlame.rev}`} path={path} target={openBlame} />
          ) : openFileHistory ? (
            <FileHistoryView key={openFileHistory} path={path} file={openFileHistory} />
          ) : openSearch ? (
            <SearchView path={path} />
          ) : openReflog ? (
            <ReflogView key={openReflog} path={path} refname={openReflog} />
          ) : openLost ? (
            <LostView path={path} />
          ) : openAgentReview ? (
            <AgentReviewView path={path} />
          ) : openIssue ? (
            <IssueView key={`${openIssue.ctx.remote}#${openIssue.number}`} path={path} ctx={openIssue.ctx} number={openIssue.number} />
          ) : openRelease ? (
            <ReleaseView key={`${openRelease.ctx.remote}|${openRelease.id}`} path={path} open={openRelease} />
          ) : openCi ? (
            <CiView key={openCi.n} path={path} branch={openCi.branch} remote={openCi.remote} run={openCi.run} />
          ) : openRebase ? (
            <RebaseView key={`${openRebase.base}|${openRebase.onto}`} path={path} base={openRebase.base} label={openRebase.label} onto={openRebase.onto} />
          ) : openRange ? (
            <RangeView key={openRange} path={path} direction={openRange} />
          ) : openPull ? (
            <PullView key={`${openPull.ctx.remote}#${openPull.number}`} path={path} ctx={openPull.ctx} number={openPull.number} />
          ) : (
            <CommitGraph path={path} changes={changes} />
          )}
        </div>
        {!hidePanel && (
          <Splitter
            dir="x"
            label={t("layout.panel")}
            measure="next"
            sign={-1}
            onChange={(v, final) => setLayout({ [LAYOUT.panel]: clamp(v, LIMITS.panel) }, final)}
            onReset={() => setLayout({ [LAYOUT.panel]: null })}
          />
        )}
        {!hidePanel && <CommitPanel path={path} />}
      </div>

      <footer className="statusbar" role="region" aria-label={t("repo.statusbar")}>
        {crumbs.length > 0 && (
          <nav className="status-crumb" aria-label={t("submodules.crumb")}>
            {crumbs.map((p, i) => (
              <span key={p} className="status-crumb-item">
                <button
                  type="button"
                  className="status-link"
                  title={
                    p === parentRepo
                      ? `${p}\n${t("submodules.backToParent", { keys: shortcut.label("parentRepo") })}`
                      : p
                  }
                  aria-keyshortcuts={p === parentRepo ? shortcut.aria("parentRepo") : undefined}
                  onClick={() => useSubmodules.getState().show(p)}
                >
                  {i === 0 ? baseName(p) : relativeTo(crumbs[i - 1], p)}
                </button>
                <span aria-hidden="true">›</span>
              </span>
            ))}
          </nav>
        )}
        <button
          type="button"
          className="status-link status-path mono"
          title={`${path}
${t("repo.openFolder")}`}
          onClick={() => void api.openRepoFile(path, "", "open").catch((e) => useApp.setState({ error: errorCode(e) }))}
        >
          {/* Submodule : son chemin dans le parent, après le fil d'Ariane (le chemin complet en infobulle). */}
          {crumbs.length > 0 ? relativeTo(crumbs[crumbs.length - 1], path) : path}
        </button>
        {data?.remoteUrl &&
          (webUrl ? (
            <button
              type="button"
              className="status-link status-item"
              title={t("repo.openRemote", { url: webUrl })}
              onClick={() => void api.openUrl(webUrl).catch((e) => useApp.setState({ error: errorCode(e) }))}
            >
              <Icon name="cloud" size={14} />
              origin · {remoteHost(data.remoteUrl)}
            </button>
          ) : (
            <span className="status-item" title={data.remoteUrl}>
              <Icon name="cloud" size={14} />
              origin · {remoteHost(data.remoteUrl)}
            </span>
          ))}
        <span className="status-spacer" />
        <ProfilePill path={path} className="status-profile" />
        {count > 0 && <span>{done ? t("graph.count", { count }) : t("graph.countMore", { count })}</span>}
        {data &&
          (data.upstream ? (
            // ↑ / ↓ : ce qui part au push, ce qui arrive au pull (comme les badges de la barre d'outils).
            <span className="status-item status-sync" title={tracking}>
              {(["push", "pull"] as const).map((d) => {
                const n = d === "push" ? data.ahead : data.behind;
                return (
                  <button
                    key={d}
                    type="button"
                    className="status-link mono"
                    aria-label={t(d === "push" ? "sidebar.ahead" : "sidebar.behind", { count: n })}
                    title={`${t(d === "push" ? "sidebar.ahead" : "sidebar.behind", { count: n })} — ${t(`repo.${d}Show`)}`}
                    onClick={() => {
                      usePullList.getState().close(path);
                      useGraph.getState().closeDiff(path);
                      useRangeView.getState().show(path, d);
                    }}
                  >
                    {d === "push" ? "↑" : "↓"}
                    {n}
                  </button>
                );
              })}
            </span>
          ) : (
            <span className="status-faint">{t("repo.noUpstreamShort")}</span>
          ))}
        {data && <LastFetch seconds={data.lastFetch} />}
        {/* Version de GitGR tout à droite, comme à l'accueil (et une mise à jour en attente). */}
        <AppVersion />
      </footer>
    </div>
  );
}
