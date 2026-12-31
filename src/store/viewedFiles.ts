// Fichiers « vus » d'une PR / MR (onglet Fichiers). GitHub : les cases sont celles du site, lues et
// cochées par son API. GitLab, qui garde les siennes dans le navigateur : gardées ici (stockage
// local), avec l'empreinte du fichier à la version lue. Un fichier changé depuis n'est plus vu.

import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import { api, errorCode } from "../lib/api";
import { useApp } from "./app";
import type { PullContext } from "./pullList";
import { draftsKey } from "./reviewDrafts";

export type ViewedState = "viewed" | "changed";

/** Fichiers d'une PR / MR à une version donnée : vus, ou changés depuis qu'ils l'ont été. */
interface Entry {
  head: string;
  states: Record<string, ViewedState>;
  /** Empreinte des fichiers à cette version (GitLab). */
  prints: Record<string, string>;
}

const STORAGE = "gitgr.viewedFiles";
/** PR / MR gardées : les dernières où l'on a coché quelque chose. */
const KEPT = 200;

interface Saved {
  at: number;
  files: Record<string, string>;
}

/** Relu à chaque fois : une autre fenêtre a pu écrire. Illisible ou d'une autre forme : rien. */
function load(): Record<string, Saved> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(
      Object.entries(v as Record<string, Partial<Saved> | null>).filter((e): e is [string, Saved] => typeof e[1]?.at === "number" && !!e[1].files && typeof e[1].files === "object"),
    );
  } catch {
    return {};
  }
}

function save(key: string, file: string, print: string | null) {
  const all = load();
  const files = { ...all[key]?.files };
  if (print === null) delete files[file];
  else files[file] = print;
  if (Object.keys(files).length) all[key] = { at: Date.now(), files };
  else delete all[key];
  const kept = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, KEPT);
  try {
    localStorage.setItem(STORAGE, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* stockage indisponible : la case ne tient que le temps de la vue */
  }
}

/** Case envoyée à GitHub, à la version `head`. */
interface Sent {
  head: string;
  state: ViewedState | null;
  /** Ce que GitHub a gardé, partagé par les clics qui se suivent : l'état à remettre après un refus. */
  server: { state: ViewedState | null; saved: boolean };
  /** Rang de la réponse (absent : attendue). */
  done?: number;
}

/** Cases dont la réponse est attendue, ou arrivée pendant une lecture, par PR et fichier : cette
 *  lecture peut encore dire l'ancien état. */
const sent = new Map<string, Sent>();
/** Lectures de GitHub en cours. */
let reads = 0;
/** Dernier envoi de chaque fichier : le suivant l'attend. */
const queue = new Map<string, Promise<void>>();
/** Ordre des lectures et des réponses. */
let seq = 0;

export const useViewedStore = create<{ entries: Record<string, Entry> }>(() => ({ entries: {} }));

/** Compte compris : les cases de GitHub sont propres à chacun. */
const entryKey = (ctx: PullContext, number: number) => `${ctx.account ?? ""} ${draftsKey(ctx, number)}`;

function put(key: string, head: string, file: string, state: ViewedState | null) {
  useViewedStore.setState((s) => {
    const e = s.entries[key];
    if (e?.head !== head) return s;
    const { [file]: _was, ...rest } = e.states;
    return { entries: { ...s.entries, [key]: { ...e, states: state ? { ...rest, [file]: state } : rest } } };
  });
}

async function read(path: string, ctx: PullContext, number: number, target: string, head: string): Promise<Omit<Entry, "head">> {
  const states: Record<string, ViewedState> = {};
  if (ctx.kind === "github") {
    const from = ++seq;
    reads++;
    try {
      const r = await api.pullViewed(ctx.url, ctx.repo, number, ctx.account);
      for (const f of r.viewed) states[f] = "viewed";
      for (const f of r.changed) states[f] = "changed";
      const prefix = `${entryKey(ctx, number)} `;
      for (const [k, v] of sent) {
        // Répondu avant cette lecture : elle en tient compte. Cochée sur une autre version : elle
        // ne dit rien de celle-ci.
        if (!k.startsWith(prefix) || (v.done && v.done < from) || (v.state && v.head !== head)) continue;
        const f = k.slice(prefix.length);
        if (v.state) states[f] = v.state;
        else delete states[f];
      }
      return { states, prints: {} };
    } finally {
      if (--reads === 0) for (const [k, v] of sent) if (v.done) sent.delete(k);
    }
  }
  const now = await api.pullPrints(path, target, head);
  // Même tête, mêmes empreintes : un fichier sorti du diff parce que la cible a avancé (MR mergée)
  // garde la sienne, la liste affichée le montre encore.
  const known = useViewedStore.getState().entries[entryKey(ctx, number)];
  const prints = known?.head === head ? { ...known.prints, ...now } : now;
  const mine = load()[draftsKey(ctx, number)]?.files ?? {};
  for (const [f, print] of Object.entries(mine)) if (prints[f]) states[f] = prints[f] === print ? "viewed" : "changed";
  return { states, prints };
}

/** Coche ou décoche un fichier : tout de suite à l'écran, remis comme avant si GitHub refuse. */
export async function setViewed(ctx: PullContext, number: number, head: string, file: string, viewed: boolean) {
  const key = entryKey(ctx, number);
  const entry = useViewedStore.getState().entries[key];
  if (entry?.head !== head) return;
  const before = entry.states[file] ?? null;
  const state = viewed ? "viewed" : null;
  put(key, head, file, state);
  if (ctx.kind !== "github") {
    save(draftsKey(ctx, number), file, viewed ? (entry.prints[file] ?? null) : null);
    return;
  }
  const id = `${key} ${file}`;
  // Deux clics rapides : le deuxième part après la réponse au premier, et seul le dernier compte.
  const waiting = queue.get(id) ?? Promise.resolve();
  const prev = sent.get(id);
  const server = prev && !prev.done && prev.head === head ? prev.server : { state: before, saved: false };
  const mine: Sent = { head, state, server };
  sent.set(id, mine);
  const run = waiting.then(async () => {
    const last = () => sent.get(id) === mine;
    if (!last()) return;
    try {
      await api.setPullViewed(ctx.url, ctx.repo, number, ctx.account, head, file, viewed);
      server.state = state;
      server.saved = true;
    } catch (e) {
      if (last()) put(key, head, file, server.state);
      useApp.setState({ error: errorCode(e) });
    }
    if (!last()) return;
    if (reads && server.saved) {
      mine.state = server.state;
      mine.done = ++seq;
    } else sent.delete(id);
  });
  queue.set(id, run);
  await run;
  if (queue.get(id) === run) queue.delete(id);
}

/** États des fichiers à la version affichée (`null` : pas encore lus), relus à l'ouverture de
 *  l'onglet, quand la PR / MR change de tête et à chaque « Actualiser » (`asked`). */
export function useViewedFiles(path: string, ctx: PullContext, number: number, target: string, head: string | null, ready: boolean, asked: number) {
  const key = entryKey(ctx, number);
  const entry = useViewedStore((s) => s.entries[key]);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!head || !ready) return;
    let live = true;
    setError(null);
    read(path, ctx, number, target, head).then(
      (r) => live && useViewedStore.setState((s) => ({ entries: { ...s.entries, [key]: { head, ...r } } })),
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
    // `ctx` est refait à chaque lecture de la liste : `key` le résume.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key, number, target, head, ready, asked, reload]);
  const retry = useCallback(() => setReload((n) => n + 1), []);
  return { states: entry && entry.head === head ? entry.states : null, error, retry };
}
