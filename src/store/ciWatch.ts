// Suivi d'une exécution ou d'un job de CI jusqu'à sa fin : « Me prévenir à la fin » (message et
// notification du système) et l'outil `ci_wait` des agents.
//
// Les forges n'envoient rien à une app de bureau (leurs webhooks visent un serveur) : l'état est
// relu toutes les 20 s, une petite requête, même fenêtre cachée ou inactive — contrairement aux
// listes (lib/activity.ts), quelqu'un attend la réponse. Le suivi ne survit pas à la fermeture
// de GitGR.

import { create } from "zustand";
import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import type { CiJob, CiRun, CiStatus } from "../lib/types";
import { folderName, repoName, useApp } from "./app";
import { isLive, runTitle, useCiRuns } from "./ciRuns";
import { pullCtxKey, type PullContext } from "./pullList";
import { useCiView } from "./range";

export const CI_WATCH_MS = 20_000;
/** Lectures ratées de suite avant d'abandonner (réseau coupé un moment : on continue). */
const MAX_ERRORS = 5;

/** Une exécution, ou un job. */
export type CiTarget = { run: number } | { job: number };

interface WaitOptions {
  signal: AbortSignal;
  /** Rend l'état « en cours » passé cette heure (millisecondes). */
  until?: number;
  /** La première lecture ratée est une erreur (numéro inconnu…), sans réessayer. */
  strict?: boolean;
  onTick?: (status: CiStatus) => void;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** Attend la fin ; `null` si arrêté avant. */
export async function waitCi(ctx: PullContext, target: CiTarget, { signal, until = Infinity, strict, onTick }: WaitOptions): Promise<CiStatus | null> {
  let errors = 0;
  let first = true;
  let last: CiStatus | null = null;
  while (!signal.aborted) {
    try {
      const status = await api.ciState(ctx.kind, ctx.url, ctx.account, ctx.repo, target);
      errors = 0;
      if (signal.aborted) return null;
      if (!isLive(status.state)) return status;
      last = status;
      onTick?.(status);
    } catch (e) {
      if ((strict && first) || ++errors >= MAX_ERRORS) throw e;
    }
    first = false;
    const left = until - Date.now();
    if (left <= 0 && last) return last;
    await sleep(Math.max(0, Math.min(CI_WATCH_MS, left)), signal);
  }
  return null;
}

/** Ce qui est suivi : où l'ouvrir, et son nom dans le message. */
export interface CiWatch {
  path: string;
  ctx: PullContext;
  /** L'exécution, ou celle du job. */
  run: number;
  job?: number;
  name: string;
  /** Suite du message : branche, exécution du job. */
  detail: string | null;
}

export const watchKey = (ctx: PullContext, run: number, job?: number) => `${pullCtxKey(ctx)}|${job === undefined ? `run:${run}` : `job:${job}`}`;

interface CiWatchState {
  /** Suivis en cours, et de quoi les arrêter. */
  watches: Record<string, AbortController | undefined>;
  /** Suit, ou ne suit plus. */
  toggle(w: CiWatch): void;
}

export const useCiWatch = create<CiWatchState>((set, get) => ({
  watches: {},
  toggle(w) {
    const key = watchKey(w.ctx, w.run, w.job);
    const running = get().watches[key];
    const drop = () => set((s) => ({ watches: { ...s.watches, [key]: undefined } }));
    if (running) {
      running.abort();
      drop();
      useApp.getState().notify(i18n.t("ci.watch.stopped", { name: w.name }));
      return;
    }
    const ac = new AbortController();
    set((s) => ({ watches: { ...s.watches, [key]: ac } }));
    useApp.getState().notify(i18n.t("ci.watch.started", { name: w.name }));
    waitCi(w.ctx, w.job === undefined ? { run: w.run } : { job: w.job }, { signal: ac.signal }).then(
      (status) => {
        if (!status) return;
        drop();
        finished(w, status);
      },
      (e) => {
        if (ac.signal.aborted) return;
        drop();
        tell(w, i18n.t("ci.watch.failed", { name: w.name }), errorMessage(i18n.t, errorCode(e)), true);
      },
    );
  },
}));

/** Suivi d'une exécution, ou d'un de ses jobs. */
export function watchOf(path: string, ctx: PullContext, run: Pick<CiRun, "id" | "name" | "number" | "branch">, job?: Pick<CiJob, "id" | "name">): CiWatch {
  const name = runTitle(i18n.t, run);
  return job
    ? { path, ctx, run: run.id, job: job.id, name: job.name, detail: [name, run.branch].filter(Boolean).join(" · ") }
    : { path, ctx, run: run.id, name, detail: run.branch };
}

export const isWatched = (watches: CiWatchState["watches"], w: CiWatch) => !!watches[watchKey(w.ctx, w.run, w.job)];

/** Élément de menu « Me prévenir à la fin » (ou « Ne plus me prévenir »). */
export function watchItem(w: CiWatch, state: string) {
  const on = isWatched(useCiWatch.getState().watches, w);
  const over = !on && !isLive(state);
  return {
    label: i18n.t(on ? "ci.watch.stop" : "ci.watch.start"),
    disabled: over,
    title: over ? i18n.t(w.job === undefined ? "ci.cancelWhy" : "ci.watch.jobWhy") : undefined,
    onClick: () => useCiWatch.getState().toggle(w),
  };
}

function finished(w: CiWatch, status: CiStatus) {
  const t = i18n.t.bind(i18n);
  const state = t(`ci.${w.job === undefined ? "state" : "jobState"}.${status.state}`, { defaultValue: status.state });
  const repo = useApp.getState().repos.find((r) => r.path === w.path);
  tell(w, t("ci.job.stateChanged", { name: w.name, state }), [repo ? repoName(repo) : folderName(w.path), w.detail].filter(Boolean).join(" · "), status.state !== "success");
  // La section de la barre latérale et les marques du graphe suivent.
  void useCiRuns.getState().ensure(w.ctx, true);
}

/** Message dans GitGR et notification du système (sauf si désactivée) ; les deux mènent à
 *  l'exécution. `warn` : le message reste jusqu'à ce qu'on le ferme. */
function tell(w: CiWatch, title: string, body: string, warn: boolean) {
  const open = () => void openWatched(w);
  useApp.getState().notify(`${title} — ${body}`, warn, [{ label: i18n.t("ci.watch.show"), onClick: open }]);
  if (!useApp.getState().settings.systemNotificationsOff) void api.systemNotify(title, body, open).catch(() => {});
}

async function openWatched(w: CiWatch) {
  const app = useApp.getState();
  if (app.tabs.includes(w.path)) app.activate(w.path);
  else await app.openPath(w.path);
  useCiView.getState().show(w.path, null, { remote: w.ctx.remote, run: w.run });
}
