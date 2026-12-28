// Infobulle du message d'un commit dans le graphe : le titre en entier quand il est coupé, et
// ses liens (adresses, SHA, #N / !N) cliquables, comme dans les détails du commit. Une vraie
// infobulle (pas un `title` natif) : on peut y amener la souris pour cliquer un lien.
//
// Souris seulement : au clavier, les mêmes liens sont dans le panneau des détails du commit.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { commitSegments } from "../../lib/commitLinks";
import { CommitText } from "./CommitText";

/** Attente avant d'ouvrir (comme une infobulle native), puis avant de fermer (le temps d'y aller). */
const OPEN_MS = 500;
const CLOSE_MS = 200;

interface Tip {
  sha: string;
  text: string;
  left: number;
  /** Sous le titre (`top`), ou au-dessus quand la place manque en bas (`bottom`). */
  top?: number;
  bottom?: number;
}

/** Place à garder sous le titre pour y ouvrir l'infobulle (sinon : au-dessus). */
const ROOM_BELOW = 120;

const hasLink = (text: string) => commitSegments(text).some((s) => s.t !== "text");

/** Le titre mérite une infobulle : coupé, ou avec un lien. */
export function needsTip(el: HTMLElement, text: string): boolean {
  return el.scrollWidth > el.clientWidth || hasLink(text);
}

export function useMessageTip(path: string) {
  const [tip, setTip] = useState<Tip | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  /** Gauche réelle : la largeur de l'infobulle mesurée, pour ne la décaler que si elle déborde. */
  const [left, setLeft] = useState(0);
  useLayoutEffect(() => {
    if (!tip || !boxRef.current) return;
    const w = boxRef.current.getBoundingClientRect().width;
    setLeft(Math.max(8, Math.min(tip.left, window.innerWidth - w - 8)));
  }, [tip]);
  const timer = useRef<number | undefined>(undefined);
  const clear = () => window.clearTimeout(timer.current);
  useEffect(() => clear, []);

  const enter = useCallback((e: React.MouseEvent<HTMLElement>, sha: string, text: string) => {
    clear();
    const el = e.currentTarget;
    if (!needsTip(el, text)) {
      timer.current = window.setTimeout(() => setTip(null), CLOSE_MS);
      return;
    }
    timer.current = window.setTimeout(() => {
      // Mesuré à l'ouverture : la liste a pu défiler pendant l'attente.
      if (!el.isConnected) return setTip(null);
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom >= ROOM_BELOW;
      const place = below ? { top: r.bottom + 2 } : { bottom: window.innerHeight - r.top + 2 };
      setTip({ sha, text, left: r.left, ...place });
    }, OPEN_MS);
  }, []);
  const leave = useCallback(() => {
    clear();
    timer.current = window.setTimeout(() => setTip(null), CLOSE_MS);
  }, []);
  const hide = useCallback(() => {
    clear();
    setTip(null);
  }, []);

  // Défilement, Échap : l'infobulle n'a plus sa place. Un défilement n'annule pas celle qui
  // attend : la ligne arrivée sous la souris est survolée juste avant l'événement `scroll`.
  useEffect(() => {
    if (!tip) return;
    const onScroll = () => setTip(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [tip, hide]);

  const node = tip
    ? createPortal(
        <div
          ref={boxRef}
          // Sans lien à cliquer, elle laisse passer la souris : elle couvre la ligne du dessous.
          className={hasLink(tip.text) ? "message-tip" : "message-tip passive"}
          role="tooltip"
          style={{ left: left || tip.left, top: tip.top, bottom: tip.bottom }}
          onMouseEnter={clear}
          onMouseLeave={leave}
          onClick={(e) => {
            // Un lien suivi : l'infobulle se ferme.
            if ((e.target as HTMLElement).closest(".commit-link")) hide();
          }}
        >
          <CommitText path={path} text={tip.text} sha={tip.sha} />
        </div>,
        document.body,
      )
    : null;

  return { enter, leave, hide, node };
}
