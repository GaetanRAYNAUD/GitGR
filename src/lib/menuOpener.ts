// Ce qui avait le focus avant le dernier menu contextuel ouvert (la ligne du graphe, le bouton…) :
// une fenêtre ouverte depuis ce menu y rend le focus à sa fermeture, l'entrée du menu ayant
// quitté la page.

let opener: HTMLElement | null = null;

export function setMenuOpener(el: HTMLElement | null) {
  opener = el;
}

export function menuOpener(): HTMLElement | null {
  return opener;
}
