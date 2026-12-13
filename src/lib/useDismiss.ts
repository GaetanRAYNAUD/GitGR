import { useEffect, type RefObject } from "react";

/** Ferme un menu ouvert au clic à l'extérieur de `ref` ou avec Échap.
 *  Échap est consommé : il ne ferme pas aussi ce qui se trouve derrière (diff ouvert…).
 *  Un menu contextuel ouvert par-dessus (choix dans une fenêtre) passe d'abord : tant qu'il est
 *  là, clic et Échap ne ferment que lui. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void, outside: () => void = close) {
  useEffect(() => {
    if (!open) return;
    /** Un menu contextuel est ouvert, et ce n'est pas `ref` (ni ce qu'il contient). */
    const menuAbove = () => {
      const menu = document.querySelector(".context-menu");
      return !!menu && !!ref.current && !menu.contains(ref.current) && !ref.current.contains(menu);
    };
    /** Une autre fenêtre est ouverte par-dessus (confirmation de `useDialogs`…) : à elle de
     *  répondre à Échap et aux clics, pas à celle de dessous. */
    const overlayAbove = () => {
      // Seulement pour une fenêtre : un menu (hors de toute `.overlay`) passe toujours.
      if (!ref.current?.closest(".overlay")) return false;
      const overlays = document.querySelectorAll(".overlay");
      const top = overlays[overlays.length - 1];
      return !!top && !top.contains(ref.current);
    };
    const onDown = (e: MouseEvent) => {
      if (menuAbove() || overlayAbove()) return;
      if (ref.current && !ref.current.contains(e.target as Node)) outside();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || menuAbove() || overlayAbove()) return;
      // Les écouteurs de `document` passent avant ceux de `window` (DiffView).
      e.stopPropagation();
      close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, close, outside]);
}
