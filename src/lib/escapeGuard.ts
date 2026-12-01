// Échap sous macOS : une touche que la page ne « consomme » pas (`preventDefault`) remonte à la
// fenêtre native, qui sort alors du plein écran. Quand une fenêtre, un menu, une infobulle ou
// une liste déroulante est ouvert, Échap est pour lui : on marque la touche comme consommée
// dès la phase de capture, avant les gestionnaires de l'app (qui la reçoivent quand même, et
// pour qui `defaultPrevented` veut déjà dire « quelqu'un d'autre s'en occupe »).

/** Ce qui flotte au-dessus de l'app et se ferme avec Échap. */
export const ESCAPE_LAYERS = ['[role="dialog"]', '[role="alertdialog"]', '[aria-modal="true"]', '[role="menu"]', '[role="tooltip"]', '[role="combobox"][aria-expanded="true"]'].join(",");

/** Installe la garde sur `win` ; rend de quoi la retirer. */
export function installEscapeGuard(win: Window = window): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && win.document.querySelector(ESCAPE_LAYERS)) e.preventDefault();
  };
  win.addEventListener("keydown", onKey, true);
  return () => win.removeEventListener("keydown", onKey, true);
}
