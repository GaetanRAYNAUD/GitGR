// Exécutions de CI du dépôt (GitHub Actions, pipelines GitLab), ouvertes à la place du graphe :
// toutes, pas seulement celles des PR / MR. Filtres : branche, workflow (GitHub) ou pipeline
// (GitLab), état. Relues toutes les 20 s tant qu'une exécution tourne et que la fenêtre est
// visible.
//
// Clavier : une seule tabulation pour la liste (↑ / ↓, Début / Fin) ; Entrée = jobs et journal
// sous la liste (le détail suit ensuite la ligne choisie), Maj+Entrée = le commit dans le
// graphe, Maj+F10 / touche Menu = actions. Une tabulation pour le filtre d'état (flèches).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import type { CiRun } from "../../lib/types";
import { PROVIDER_NAMES } from "../../lib/providers";
import { useApp } from "../../store/app";
import { useGraph } from "../../store/graph";
import { accountLogin, type PullContext, usePullContexts } from "../../store/pullList";
import { useProfiles } from "../../store/profiles";
import { onRadioGroupKeyDown, radioTabIndex } from "../../lib/radioKeys";
import { useCiView } from "../../store/range";
import { ciSignature, runTitle, useCiDispatch } from "../../store/ciRuns";
import { isWatched, useCiWatch, watchItem, watchOf } from "../../store/ciWatch";
import { useLivePoll } from "../../lib/activity";
import { type MenuItem, openContextMenu, useContextMenu } from "../ContextMenu";
import { Icon, type IconName } from "../Icon";
import { Picker } from "../Picker";
import { useEscape, useReturnFocus } from "./DiffBody";
import { BackButton } from "./DiffView";
import { listKeys, RetryNotice, scrollRow, useCommitWhen } from "./viewKit";
import { cancelRun, CiRunDetail, isActiveState } from "./CiRunDetail";
import { ResizableBlock } from "../Splitter";
import { useRefreshHint, useViewRefresh } from "../../lib/viewRefresh";
import { copyGitgrLink } from "../../store/links";

type StateFilter = "all" | "failure" | "running";
const REFRESH_MS = 20_000;

export const CI_ICONS: Record<string, IconName> = { success: "check", failure: "alert", running: "clock", pending: "clock", canceled: "close", skipped: "close", manual: "user", neutral: "commit" };

export function CiView({ path, branch: initialBranch, remote: initialRemote, run: initialRun }: { path: string; branch: string | null; remote?: string; run?: number }) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const returnFocus = useReturnFocus(sectionRef);
  const close = useCiView((s) => s.close);
  /** Exécution ouverte sous la liste (ses jobs, le journal du job choisi). */
  const [opened, setOpened] = useState<number | null>(initialRun ?? null);
  /** Change à chaque ouverture au clavier : le journal prend le focus. */
  const [focusLog, setFocusLog] = useState(0);
  /** Ouverte sur une exécution (barre latérale) : la liste de ses jobs prend le focus. */
  const [focusJobs, setFocusJobs] = useState(0);
  const back = useCallback(() => {
    returnFocus();
    close(path);
  }, [close, path, returnFocus]);
  // Échap remonte d'un niveau : le détail d'une exécution, puis l'écran.
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const escape = useCallback(() => {
    if (openedRef.current !== null) {
      setOpened(null);
      listRef.current?.focus();
    } else back();
  }, [back]);
  useEscape(escape);
  const contexts = usePullContexts(path);
  const [remote, setRemote] = useState<string | null>(initialRemote ?? null);
  const ctx: PullContext | undefined = contexts.find((c) => c.remote === remote) ?? contexts.find((c) => c.remote === "origin") ?? contexts[0];
  // L'exécution montrée est marquée dans la barre latérale, même choisie ici.
  const ctxRemote = ctx?.remote ?? null;
  useEffect(() => {
    useCiView.getState().setCurrent(path, opened !== null && ctxRemote ? { remote: ctxRemote, run: opened } : null);
  }, [path, opened, ctxRemote]);
  useEffect(() => () => useCiView.getState().setCurrent(path, null), [path]);
  const allRefs = useGraph((s) => s.graphs[path]?.refs?.refs);
  const locals = useMemo(() => (allRefs ?? []).filter((r) => r.kind === "local").map((r) => r.short), [allRefs]);
  const head = useGraph((s) => s.graphs[path]?.refs?.headBranch ?? null);
  const [branch, setBranch] = useState<string | null>(initialBranch);
  const [filter, setFilter] = useState<StateFilter>("all");
  // Workflow (GitHub) : filtre sur les exécutions lues, proposé dès qu'il y en a deux.
  const [workflow, setWorkflow] = useState<string | null>(null);
  const [runs, setRuns] = useState<{ key: string; list: CiRun[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useViewRefresh(() => setReload((n) => n + 1));
  const refreshHint = useRefreshHint(t("ci.refresh"));
  /** Change à chaque lancement à la main : la liste est relue. */
  const launched = useCiDispatch((s) => s.stamps[path] ?? 0);
  const [loading, setLoading] = useState(false);
  const [row, setRow] = useState(0);
  const { when, full } = useCommitWhen();
  const key = `${ctx?.remote}|${branch}`;

  useEffect(() => {
    if (!ctx?.account) return;
    let live = true;
    setLoading(true);
    api
      .ciRuns(ctx.kind, ctx.url, ctx.account, ctx.repo, branch)
      .then(
        (list) => {
          if (!live) return;
          setRuns({ key, list });
          setError(null);
        },
        (e) => live && setError(errorCode(e)),
      )
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // `key` résume le contexte et la branche.
  }, [key, reload, ctx?.account, launched]);

  // Une exécution tourne : relue régulièrement, de moins en moins souvent si rien ne bouge.
  const active = !!runs?.list.some((r) => r.state === "running" || r.state === "pending");
  useLivePoll(active, REFRESH_MS, `${runs?.key}|${ciSignature(runs?.list ?? [])}`, () => setReload((n) => n + 1));

  const workflows = useMemo(() => [...new Set((runs?.key === key ? runs.list : []).map((r) => r.name).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [runs, key]);
  const list = useMemo(() => {
    const all = (runs?.key === key ? runs.list : []).filter((r) => workflow === null || r.name === workflow);
    // L'exécution ouverte reste dans la liste même si elle ne passe plus le filtre d'état (finie
    // pendant qu'on lit son journal) : son détail ne se ferme pas tout seul.
    return filter === "all" ? all : all.filter((r) => r.id === opened || (filter === "failure" ? r.state === "failure" : r.state === "running" || r.state === "pending"));
  }, [runs, key, filter, workflow, opened]);
  const at = Math.min(row, Math.max(0, list.length - 1));
  const openedRun = opened === null ? null : (list.find((r) => r.id === opened) ?? null);

  // Focus sur la liste dès qu'elle a des lignes (une fois) ; ouverte sur une exécution (barre
  // latérale) : sa ligne choisie, et la liste de ses jobs prend le focus.
  const focused = useRef(false);
  useEffect(() => {
    if (list.length && !focused.current) {
      focused.current = true;
      const i = initialRun === undefined ? -1 : list.findIndex((r) => r.id === initialRun);
      if (i >= 0) {
        setRow(i);
        scrollRow(`ci-${i}`);
        setFocusJobs((n) => n + 1);
      } else {
        if (initialRun !== undefined) setOpened(null);
        listRef.current?.focus({ preventScroll: true });
      }
    }
  }, [list.length]);

  /** Nom qui distingue deux exécutions du même workflow : « Nouvelle version #8 ». */
  const name = (r: CiRun) => runTitle(t, r);
  const longName = name;
  const runState = (s: string) => t(`ci.state.${s}`, { defaultValue: s });
  const gitlab = ctx?.kind === "gitlab";
  const me = accountLogin(ctx?.account ?? null);
  const open = (r: CiRun) => r.url && void api.openUrl(r.url);
  const reveal = (r: CiRun) => void useGraph.getState().reveal(path, r.sha).then((ok) => (ok ? close(path) : useApp.getState().notify(t("ci.notInGraph"))));
  const retry = async (r: CiRun) => {
    if (!ctx) return;
    try {
      await api.ciRetry(ctx.kind, ctx.url, ctx.account, ctx.repo, r.id);
      useApp.getState().notify(t("ci.retried", { name: name(r) }));
      setReload((n) => n + 1);
    } catch (e) {
      useApp.setState({ error: errorCode(e) });
    }
  };
  const showJobs = (r: CiRun, keyboard = false) => {
    setOpened(r.id);
    if (keyboard) setFocusLog((n) => n + 1);
  };
  const items = (r: CiRun): MenuItem[] => [
    { header: longName(r) },
    { label: t("ci.jobs"), onClick: () => showJobs(r) },
    { label: t("ci.open", { provider: ctx ? PROVIDER_NAMES[ctx.kind] : "" }), disabled: !r.url, onClick: () => open(r) },
    ...(ctx ? [{ label: t("links.copy"), title: t("links.copyHint"), onClick: () => copyGitgrLink(ctx, "run", r.id) }] : []),
    { label: t("ci.showCommit"), onClick: () => reveal(r) },
    ...(ctx ? [watchItem(watchOf(path, ctx, r), r.state)] : []),
    {
      label: t("ci.retry"),
      disabled: r.state !== "failure" && r.state !== "canceled",
      title: r.state === "failure" || r.state === "canceled" ? undefined : t("ci.retryWhy"),
      onClick: () => void retry(r),
    },
    {
      label: t("ci.cancel"),
      disabled: !isActiveState(r.state),
      title: isActiveState(r.state) ? undefined : t("ci.cancelWhy"),
      onClick: () => ctx && void cancelRun(ctx, r, longName(r), t, () => setReload((n) => n + 1), () => listRef.current?.focus()),
    },
  ];
  const onKeyDown = listKeys(list.length, at, {
    go: (i) => {
      setRow(i);
      scrollRow(`ci-${i}`);
      // Détail ouvert : il suit la ligne choisie (le focus reste dans la liste).
      if (opened !== null) {
        setOpened(list[i].id);
        // Sans reprendre le focus dans le journal (seulement à l'ouverture par Entrée).
        setFocusLog(0);
      }
    },
    enter: (shift) => (shift ? reveal(list[at]) : showJobs(list[at], true)),
    menu: () => {
      const box = document.getElementById(`ci-${at}`)?.getBoundingClientRect();
      if (box) useContextMenu.getState().open(box.left + 12, box.bottom, items(list[at]));
    },
  });

  const watches = useCiWatch((s) => s.watches);
  const watched = (r: CiRun) => !!ctx && isWatched(watches, watchOf(path, ctx, r));
  const branchLabel = branch ?? t("ci.allBranches");
  return (
    <section ref={sectionRef} className="pull-view ci-view" aria-label={t("ci.label")}>
      <header className="diff-head">
        <BackButton onClick={back} />
        <span className="pull-view-title">{t("ci.title")}</span>
        {contexts.length > 1 && ctx && (
          <Picker label={t("ci.forge")} items={() => contexts.map((c) => ({ label: `${c.remote} · ${c.repo}`, checked: c.remote === ctx.remote, onClick: () => setRemote(c.remote) }))}>
            <Icon name={ctx.kind} size={14} />
            <span className="picker-text">{ctx.remote}</span>
          </Picker>
        )}
        <Picker
          label={t("ci.branch")}
          mono
          items={() => [
            { label: t("ci.allBranches"), checked: branch === null, onClick: () => setBranch(null) },
            "sep",
            ...[...new Set([head, ...locals].filter((b): b is string => !!b))].map((b) => ({ label: b, checked: b === branch, onClick: () => setBranch(b) })),
          ]}
        >
          <Icon name="branch" size={14} />
          <span className="picker-text">{branchLabel}</span>
        </Picker>
        {(workflows.length > 1 || workflow !== null) && (
          <Picker
            label={t(gitlab ? "ci.pipelineFilter" : "ci.workflow")}
            items={() => [
              { label: t(gitlab ? "ci.allPipelines" : "ci.allWorkflows"), checked: workflow === null, onClick: () => setWorkflow(null) },
              "sep",
              ...[...new Set([...workflows, ...(workflow ? [workflow] : [])])].map((w) => ({ label: w, checked: w === workflow, onClick: () => setWorkflow(w) })),
            ]}
          >
            <Icon name="list" size={14} />
            <span className="picker-text">{workflow ?? t(gitlab ? "ci.allPipelines" : "ci.allWorkflows")}</span>
          </Picker>
        )}
        <div className="view-toggle ci-filter" role="radiogroup" aria-label={t("ci.stateFilter")} onKeyDown={onRadioGroupKeyDown}>
          {(["all", "failure", "running"] as const).map((f) => (
            <button key={f} className={filter === f ? "on" : undefined} role="radio" aria-checked={filter === f} tabIndex={radioTabIndex(filter === f, false, true)} onClick={() => setFilter(f)}>
              {t(`ci.filter.${f}`)}
            </button>
          ))}
        </div>
        <button className="btn sm ci-launch" disabled={!ctx?.account} title={t(gitlab ? "ci.dispatch.openPipelineHint" : "ci.dispatch.openHint")} onClick={() => ctx && useCiDispatch.getState().show(path, ctx.remote, branch)}>
          <Icon name="ci" size={14} />
          {t(gitlab ? "ci.dispatch.openPipeline" : "ci.dispatch.open")}
        </button>
        <button className={loading ? "icon-btn running" : "icon-btn"} aria-label={t("ci.refresh")} {...refreshHint} onClick={() => setReload((n) => n + 1)}>
          <Icon name="fetch" size={14} />
        </button>
        {me && (
          <span className="muted ci-as" title={t("ci.asHint")}>
            {t("prv.as", { login: me })}
          </span>
        )}
      </header>
      <p className="muted reflog-hint" title={t(openedRun ? "ci.keysDetail" : "ci.keys")}>
        {t(openedRun ? "ci.keysDetail" : "ci.keys")}
      </p>
      {!ctx ? (
        <p className="muted pull-pad">{t("ci.noForge")}</p>
      ) : !ctx.account ? (
        <p className="muted pull-pad">
          {t("ci.noAccount", { remote: ctx.remote })}{" "}
          <button className="link" onClick={() => useProfiles.getState().openPage()}>
            {t("pr.manageAccounts")}
          </button>
        </p>
      ) : (
        <>
          {error && <RetryNotice error={error} onRetry={() => setReload((n) => n + 1)} />}
          {runs?.key !== key ? (
            !error && <p className="muted pull-pad">{t("details.loading")}</p>
          ) : list.length === 0 ? (
            <p className="muted pull-pad">{t(filter === "all" && workflow === null ? "ci.empty" : "ci.emptyFilter")}</p>
          ) : (
            <>
              <ResizableBlock layoutKey="h:ci-runs" label={t("ci.runsHeight")} className={openedRun ? "ci-runs open" : "ci-runs"}>
              {/* Noms des colonnes (les lecteurs d'écran ont déjà chaque ligne en entier). */}
              <div className="ci-row ci-head" aria-hidden="true">
                <span>{t("ci.col.state")}</span>
                <span>{t(gitlab ? "ci.col.pipeline" : "ci.col.workflow")}</span>
                <span>{t("ci.col.title")}</span>
                <span>{t("ci.col.branch")}</span>
                <span>{t("ci.col.commit")}</span>
                <span>{t("ci.col.event")}</span>
                <span className="ci-col-time">{t("ci.col.started")}</span>
              </div>
              <ul ref={listRef} className="reflog-list ci-list" role="listbox" tabIndex={0} aria-label={t("ci.list")} aria-activedescendant={`ci-${at}`} onKeyDown={onKeyDown}>
                {list.map((r, i) => (
                  <li
                    key={r.id}
                    id={`ci-${i}`}
                    role="option"
                    aria-selected={i === at}
                    aria-label={`${name(r)}, ${runState(r.state)}`}
                    aria-description={[watched(r) && t("ci.watch.on"), r.title, r.branch, r.sha.slice(0, 7), r.event && t(`ci.events.${r.event}`, { defaultValue: r.event }), when(r.created)].filter(Boolean).join(", ")}
                    aria-current={r.id === opened || undefined}
                    className={["reflog-row ci-row", i === at && "on active", r.id === opened && "opened"].filter(Boolean).join(" ")}
                    onClick={() => {
                      setRow(i);
                      showJobs(r);
                    }}
                    onContextMenu={(ev) => {
                      setRow(i);
                      openContextMenu(ev, items(r));
                    }}
                  >
                    <span className={`pull-state ci-state ci-${r.state}`}>
                      <Icon name={CI_ICONS[r.state] ?? "commit"} size={12} />
                      {runState(r.state)}
                    </span>
                    <span className="ci-name" title={name(r)}>
                      {name(r)}
                      {watched(r) && (
                        <span className="ci-watched" title={t("ci.watch.on")}>
                          <Icon name="bell" size={12} />
                        </span>
                      )}
                    </span>
                    <span className={r.title ? "reflog-message" : "reflog-message faint"} title={r.title ?? ""}>
                      {r.title || "—"}
                    </span>
                    <span className="mono muted ci-branch" title={r.branch ?? ""}>
                      {r.branch}
                    </span>
                    <span className="mono muted reflog-sha">{r.sha.slice(0, 7)}</span>
                    <span className="muted ci-event">{r.event && t(`ci.events.${r.event}`, { defaultValue: r.event })}</span>
                    <span className="muted reflog-time" title={full(r.created)}>
                      {when(r.created)}
                    </span>
                  </li>
                ))}
              </ul>
              </ResizableBlock>
              {openedRun && ctx && (
                <CiRunDetail
                  key={openedRun.id}
                  path={path}
                  ctx={ctx}
                  run={openedRun}
                  focusLog={focusLog}
                  focusJobs={focusJobs}
                  onChanged={() => setReload((n) => n + 1)}
                  onClose={() => {
                    setOpened(null);
                    listRef.current?.focus();
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
