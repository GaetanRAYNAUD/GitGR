// Glisser un dossier sur la fenêtre : un voile pendant le survol, puis chaque dossier déposé
// s'ouvre comme par « Ouvrir » (un dépôt dans un onglet ; un dossier de dépôts les propose
// tous ; sinon le message « pas un dépôt Git »).

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api";
import { useApp } from "../store/app";
import { Icon } from "./Icon";

export function FileDrop() {
  const { t } = useTranslation();
  const [over, setOver] = useState(false);

  useEffect(() => {
    let stop: (() => void) | null = null;
    let live = true;
    void api
      .onFileDrop(async (e) => {
        if (e.type === "over") return setOver(true);
        setOver(false);
        if (e.type !== "drop") return;
        // L'un après l'autre : chaque ouverture peut poser une question (dossier de dépôts).
        for (const p of e.paths) await useApp.getState().openPath(p);
      })
      .then((un) => {
        if (live) stop = un;
        else un();
      })
      .catch(() => {});
    return () => {
      live = false;
      stop?.();
    };
  }, []);

  if (!over) return null;
  return (
    <div className="file-drop" aria-hidden="true">
      <div className="file-drop-box">
        <Icon name="folder" size={22} />
        <span className="file-drop-title">{t("drop.over")}</span>
        <span className="file-drop-hint">{t("drop.hint")}</span>
      </div>
    </div>
  );
}
