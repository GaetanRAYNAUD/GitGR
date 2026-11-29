// Activité de la fenêtre (visible, au premier plan, utilisée récemment) et relectures « en
// direct » qui en dépendent : rien n'est demandé aux providers quand personne ne regarde, et une
// relecture qui ne change rien s'espace.

import { useEffect, useRef } from "react";

/** Sans clavier ni souris depuis ce délai : pause. */
export const IDLE_SECONDS = 15 * 60;

/** État de la fenêtre pour le rythme des lectures. */
export type Activity = "active" | "background" | "paused";

let lastInput = Date.now();
let tracking = false;
const wakers = new Set<() => void>();

function input() {
  const wasPaused = activity() === "paused";
  lastInput = Date.now();
  if (wasPaused) for (const wake of wakers) wake();
}

/** Suit le clavier et la souris (une fois). */
function track() {
  if (tracking || typeof window === "undefined") return;
  tracking = true;
  for (const e of ["keydown", "pointerdown", "pointermove", "wheel"]) window.addEventListener(e, input, { passive: true });
}

export function activity(now = Date.now()): Activity {
  track();
  if (typeof document === "undefined" || document.hidden || now - lastInput > IDLE_SECONDS * 1000) return "paused";
  return document.hasFocus() ? "active" : "background";
}

/** Appelé quand l'utilisateur revient après une pause (clavier, souris). Renvoie de quoi se
 *  désabonner. */
export function onWake(wake: () => void): () => void {
  track();
  wakers.add(wake);
  return () => wakers.delete(wake);
}

export function setLastInputForTests(ms: number) {
  lastInput = ms;
}

/** Au plus, délai entre deux relectures en direct (une exécution bloquée « en attente » des
 *  heures n'est plus relue que toutes les 5 min). */
export const LIVE_MAX_MS = 5 * 60_000;

/** Délai avant la relecture suivante : `baseMs`, doublé à chaque relecture qui n'a rien changé
 *  (`unchanged`), doublé encore fenêtre au second plan, plafonné à `LIVE_MAX_MS` ; `null` en
 *  pause (fenêtre cachée, inactive). */
export function livePollDelay(baseMs: number, unchanged: number, state: Activity): number | null {
  if (state === "paused") return null;
  const factor = 2 ** Math.min(unchanged, 10) * (state === "background" ? 2 : 1);
  return Math.min(baseMs * factor, LIVE_MAX_MS);
}

/** Relit (`onTick`) tant que `active`, au rythme de [`livePollDelay`] : `signature` résume ce
 *  qui a été lu (états des exécutions…) ; tant qu'elle ne change pas, les relectures
 *  s'espacent ; quand elle change, le rythme repart de `baseMs`. Rien en pause. */
export function useLivePoll(active: boolean, baseMs: number, signature: string, onTick: () => void) {
  const tick = useRef(onTick);
  tick.current = onTick;
  const unchanged = useRef(0);
  const seen = useRef(signature);
  useEffect(() => {
    if (signature !== seen.current) {
      seen.current = signature;
      unchanged.current = 0;
    }
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const delay = livePollDelay(baseMs, unchanged.current, activity());
      timer = setTimeout(() => {
        // En pause : rien de demandé, nouvelle vérification au rythme de base.
        if (activity() !== "paused") {
          unchanged.current += 1;
          tick.current();
        }
        schedule();
      }, delay ?? baseMs);
    };
    schedule();
    // Retour après une pause : relu tout de suite, sans attendre la fin du délai.
    const off = onWake(() => {
      clearTimeout(timer);
      tick.current();
      schedule();
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [active, baseMs, signature]);
}
