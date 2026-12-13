// « Retirer de la liste » avec « Annuler » : le retrait efface aussi le profil, les réglages et le
// groupe du dépôt, qu'on ne saurait pas remettre. Le dépôt est donc seulement masqué tant que
// le message est affiché ; le retrait a lieu quand le message s'en va (délai, autre message,
// fermeture), « Annuler » le fait réapparaître.

import type { TFunction } from "i18next";
import { create } from "zustand";
import { repoName, useApp } from "./app";

interface ForgetLater {
  /** Dépôts masqués, en attente de retrait. */
  hidden: string[];
}

export const useForgetLater = create<ForgetLater>(() => ({ hidden: [] }));

const show = (path: string) => useForgetLater.setState((s) => ({ hidden: s.hidden.filter((p) => p !== path) }));

/** Masque `path` et propose « Annuler » ; le retire pour de bon quand le message disparaît. */
export function forgetUndoable(t: TFunction, path: string) {
  const app = useApp.getState();
  const r = app.repos.find((x) => x.path === path);
  if (!r || useForgetLater.getState().hidden.includes(path)) return;
  useForgetLater.setState((s) => ({ hidden: [...s.hidden, path] }));
  let undone = false;
  app.notify(t("welcome.forgotten", { name: repoName(r) }), false, [
    {
      label: t("groups.undo"),
      onClick: () => {
        undone = true;
        show(path);
      },
    },
  ]);
  const id = useApp.getState().notice?.id;
  const stop = useApp.subscribe((s) => {
    if (s.notice?.id === id) return;
    stop();
    // Le clic sur « Annuler » ferme le message après son action : `undone` est déjà posé.
    if (undone) return;
    void useApp
      .getState()
      .forget(path)
      .finally(() => show(path));
  });
}
