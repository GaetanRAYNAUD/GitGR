// « Travail des agents à relire », ouverte à la place du graphe (palette, message d'un agent) :
// les commits qu'un agent a faits sur une branche et que personne n'a encore relus, en un seul
// diff, comme ce qui part au push (RangePanes).
//
// Trois issues, sur le lot choisi : les garder (relus), les réunir en un commit, les annuler.
// Commits d'un autre au milieu : deux lots, sinon le diff cumulé montrerait aussi les siens.
// Clavier : la liste des lots a une seule tabulation (↑ / ↓), puis celle des commits.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import type { AgentBatch, FileChange } from "../../lib/types";
import { useApp } from "../../store/app";
import { fingerprint, useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { useAgentReview } from "../../store/range";
import { nextEntry, onReplay } from "../../store/undo";
import { useWork } from "../../store/worktree";
import { Icon } from "../Icon";
import { useEscape, useReturnFocus } from "./DiffBody";
import { BackButton } from "./DiffView";
import { RangePanes } from "./RangeView";
import { listKeys, RetryNotice, scrollRow, useCommitWhen } from "./viewKit";

const idOf = (b: AgentBatch) => `${b.branch}|${b.tip}`;

export function AgentReviewView({ path }: { path: string }) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const returnFocus = useReturnFocus(sectionRef);
  const close = useAgentReview((s) => s.close);
  const back = useCallback(() => {
    returnFocus();
    close(path);
  }, [close, path, returnFocus]);
  useEscape(back);
  const refs = useGraph((s) => s.graphs[path]?.refs ?? null);
  // Les refs sont relues à chaque fichier modifié ; les lots, seulement quand elles bougent.
  const version = useMemo(() => refs && fingerprint(refs), [refs]);
  const noted = useAgentReview((s) => s.noted);
  const running = useOps((s) => !!s.running[path]);
  const { when, full } = useCommitWhen();
  const [batches, setBatches] = useState<AgentBatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  const [files, setFiles] = useState<{ range: string; list?: FileChange[]; error?: string } | null>(null);

  useEffect(() => {
    let live = true;
    api.agentReview(path).then(
      (list) => {
        if (!live) return;
        setBatches(list);
        setError(null);
      },
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [path, version, noted, reload]);

  const list = batches ?? [];
  const found = list.findIndex((b) => idOf(b) === chosen);
  // Lot traité : celui qui prend sa place.
  const last = useRef(0);
  const at = found >= 0 ? found : Math.max(0, Math.min(last.current, list.length - 1));
  useEffect(() => {
    last.current = at;
  }, [at]);
  const batch = list[at] as AgentBatch | undefined;
  const id = batch ? idOf(batch) : null;
  // Le lot affiché d'office est retenu comme un lot choisi : un commit d'un autre agent, placé
  // avant lui dans la liste, ne prend pas sa place sous les boutons.
  useEffect(() => {
    if (id) setChosen(id);
  }, [id]);

  const base = batch?.base;
  const tip = batch?.tip;
  const range = batch ? `${batch.base}..${batch.tip}` : null;
  useEffect(() => {
    if (!base || !tip || !range) return;
    let live = true;
    api.compareFiles(path, base, tip).then(
      (l) => live && setFiles({ range, list: l }),
      (e) => live && setFiles({ range, error: errorCode(e) }),
    );
    return () => {
      live = false;
    };
  }, [path, base, tip, range, reload]);
  const shown = files?.range === range ? files : null;
  // Fichiers illisibles : les listes restent, pour passer à un autre lot. Refait seulement quand la
  // plage ou ses fichiers changent (elle dit ses commits) : les lots relus à chaque commit d'agent
  // feraient recharger le diff qu'on lit.
  const ready = useMemo(() => (batch && shown ? { base: batch.base, tip: batch.tip, commits: batch.commits, files: shown.list ?? [] } : null), [range, shown]);
  // Le lot d'avant reste affiché le temps de lire le suivant : les volets ne sont pas remontés,
  // la liste des lots garde le focus sous ↑ / ↓.
  const kept = useRef(ready);
  if (ready) kept.current = ready;
  const data = batch ? (ready ?? kept.current) : null;
  // Focus pris à l'ouverture seulement, pas quand un agent commite pendant qu'on est ailleurs.
  const taken = useRef(false);
  const emptied = !!batches && list.length === 0;
  const visible = !!data;
  useEffect(() => {
    // Plus rien à relire : le focus ne se perd pas avec le bouton qui l'avait.
    const lost = !document.activeElement || document.activeElement === document.body;
    if (emptied && (!taken.current || lost)) sectionRef.current?.querySelector("button")?.focus({ preventScroll: true });
    if (emptied || visible) taken.current = true;
  }, [emptied, visible]);
  // Lot traité : le focus passe à la liste, sinon un deuxième Entrée garderait le suivant sans qu'il
  // soit lu.
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (id && handled.current && handled.current !== id) {
      handled.current = null;
      sectionRef.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus({ preventScroll: true });
    }
  }, [id]);

  const mark = async (b: AgentBatch, reviewed: boolean) => {
    try {
      await api.agentReviewed(path, b.commits.map((c) => c.sha), reviewed);
      // Par le store : « Remettre à relire » peut venir après la fermeture de cette vue.
      useAgentReview.setState((s) => ({ noted: s.noted + 1 }));
      return true;
    } catch (e) {
      useApp.setState({ error: errorCode(e) });
      return false;
    }
  };
  const keep = async (b: AgentBatch) => {
    if (!(await mark(b, true))) return;
    const count = b.commits.length;
    useApp.getState().notify(t("agentReview.kept", { count, agent: b.agent, branch: b.branch }), false, [
      { label: t("agentReview.unkeep"), onClick: () => void mark(b, false) },
    ]);
  };
  /** Commits réécrits ou annulés : plus à relire, sauf si l'opération s'est arrêtée en route.
   *  Ctrl+Z les ramène dans la liste. */
  const settle = async (b: AgentBatch, done: boolean) => {
    if (!done || useWork.getState().repos[path]?.status?.operation) return;
    const entry = nextEntry(path, "undo");
    if (entry) onReplay(path, entry, (dir) => void mark(b, dir === "redo"));
    await mark(b, true);
  };
  const squash = async (b: AgentBatch) => settle(b, await useOps.getState().squash(path, b.commits));
  // Bout de la branche, pas encore poussé : la branche recule. Sinon, des commits inverses.
  const rewinds = !!batch && batch.last && !batch.pushed && batch.commits[batch.commits.length - 1].parents.length > 0;
  const undo = async (b: AgentBatch) => {
    const ops = useOps.getState();
    if (rewinds) await ops.dropCommits(path, b.branch, b.tip, b.base, b.commits.length);
    else await settle(b, await ops.revert(path, b.commits.map((c) => c.sha)));
  };

  const busy = running ? t("repo.busy") : null;
  // Rien ne se fait sur un lot qui n'est pas à l'écran.
  const unseen = !ready ? t("prv.loading") : shown?.error ? t("agentReview.unread") : null;
  // Réécrire une autre branche que la courante : elle peut être extraite dans un worktree.
  // HEAD détachée : « HEAD », comme le lot de ses commits.
  const elsewhere = batch && refs && batch.branch !== (refs.headBranch ?? "HEAD") ? t("agentReview.elsewhere", { branch: batch.branch }) : null;
  const button = (label: string, hint: string, why: string | null, run: (b: AgentBatch) => Promise<unknown>, primary = false) => (
    <button
      type="button"
      className={primary ? "btn sm primary" : "btn sm"}
      aria-disabled={!!why || undefined}
      aria-description={why ?? hint}
      title={why ?? hint}
      onClick={() => {
        if (!batch || why) return;
        handled.current = id;
        void run(batch);
      }}
    >
      {label}
    </button>
  );
  const count = batch?.commits.length ?? 0;
  const title = batch ? t("agentReview.head", { count, agent: batch.agent, branch: batch.branch }) : t("agentReview.title");
  const go = (i: number) => {
    if (!list[i]) return;
    setChosen(idOf(list[i]));
    scrollRow(`ar-${i}`);
  };

  return (
    <section ref={sectionRef} className="pull-view range-view" aria-busy={!!batch && !ready} aria-label={t("agentReview.title")}>
      <header className="diff-head">
        <BackButton onClick={back} />
        <Icon name="agent" size={15} />
        <span className="pull-view-title" title={title}>
          {title}
        </span>
        {batch && (
          <span className="review-actions">
            {button(t(rewinds ? "agentReview.rewind" : "agentReview.revert", { count }), t(rewinds ? "agentReview.rewindHint" : "agentReview.revertHint", { count, branch: batch.branch }), unseen ?? busy ?? elsewhere, undo)}
            {button(t("agentReview.squash"), t("agentReview.squashHint", { count }), unseen ?? busy ?? (count < 2 ? t("agentReview.single") : elsewhere), squash)}
            {button(t("agentReview.keep"), t("agentReview.keepHint"), unseen, keep, true)}
          </span>
        )}
      </header>
      {elsewhere && batch && (
        <p className="details-note muted lost-note">
          {elsewhere}{" "}
          <button type="button" className="link" disabled={running} onClick={() => void useOps.getState().checkout(path, batch.branch)}>
            {t("agentReview.switch")}
          </button>
        </p>
      )}
      {error && <RetryNotice error={error} onRetry={() => setReload((n) => n + 1)} />}
      {shown?.error && <RetryNotice error={shown.error} onRetry={() => setReload((n) => n + 1)} />}
      {emptied ? (
        <p className="muted pull-pad" role="status">
          {t("agentReview.empty")}
        </p>
      ) : data ? (
        <RangePanes
          takeFocus={!taken.current}
          path={path}
          data={data}
          onClose={() => close(path)}
          top={
            list.length > 1 && (
              <>
                <div className="section-h">
                  <span>{t("agentReview.batches", { count: list.length })}</span>
                </div>
                <ul
                  className="range-commits review-batches"
                  role="listbox"
                  tabIndex={0}
                  aria-label={t("agentReview.batches", { count: list.length })}
                  aria-activedescendant={`ar-${at}`}
                  onKeyDown={listKeys(list.length, at, { go, enter: () => go(at) })}
                >
                  {list.map((b, i) => (
                    <li
                      key={idOf(b)}
                      id={`ar-${i}`}
                      role="option"
                      aria-selected={i === at}
                      aria-label={b.branch}
                      aria-description={[b.agent, t("range.commits", { count: b.commits.length }), when(b.commits[0].time), b.commits[0].subject].join(", ")}
                      title={`${b.branch}\n${b.commits[0].subject}`}
                      className={i === at ? "range-commit on active" : "range-commit"}
                      onClick={() => go(i)}
                    >
                      <span className="range-subject">{b.branch}</span>
                      <span className="range-meta muted">
                        <span>{b.agent}</span>
                        <span>{t("range.commits", { count: b.commits.length })}</span>
                        <span title={full(b.commits[0].time)}>{when(b.commits[0].time)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )
          }
        />
      ) : (
        !error && <p className="muted pull-pad">{t("prv.loading")}</p>
      )}
    </section>
  );
}
