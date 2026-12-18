// Version de GitGR en bas à droite (accueil, dépôt, Réglages, Profils) : un clic ouvre « À
// propos ». Une nouvelle version en attente ajoute un indicateur à côté, qui fait la mise à jour
// d'un clic : beaucoup ne ferment jamais l'app, l'installation à la fermeture ne vient donc pas.

import { useTranslation } from "react-i18next";
import { api } from "../lib/api";
import { releaseUrl, updateMode } from "../lib/updates";
import { useApp } from "../store/app";
import { useUpdates } from "../store/updates";
import { Icon } from "./Icon";

/** Ouvre les Réglages sur « À propos » (version, mises à jour). */
export function openAbout() {
  useApp.setState({ settingsSection: "about" });
  useApp.getState().openSettings();
}

/** Indicateur d'une nouvelle version : rien tant qu'il n'y en a pas. */
function UpdateBadge() {
  const { t, i18n } = useTranslation();
  const { kind, status, update, percent, install } = useUpdates();
  if (!update || !kind) return null;
  const mode = updateMode(kind);
  const version = update.version;
  if (mode === "manual") {
    // deb / rpm : le gestionnaire de paquets fait la mise à jour ; le clic ouvre ses nouveautés.
    if (status !== "available") return null;
    return (
      <button type="button" className="update-badge" title={t("updates.availableManual", { version })} onClick={() => void api.openUrl(releaseUrl(version, i18n.language)).catch(() => {})}>
        <Icon name="pull" size={12} />
        {t("updates.badge", { version })}
      </button>
    );
  }
  if (mode !== "auto") return null;
  if (status === "downloading" || status === "installing") {
    const label = status === "installing" ? t("updates.badgeInstalling") : percent === null ? t("updates.badgeDownloadingUnknown") : t("updates.badgeDownloading", { percent });
    return (
      <span className="update-badge busy" role="status" title={t("updates.downloadingBackground", { version, percent: percent ?? 0 })}>
        <Icon name="pull" size={12} />
        {label}
      </span>
    );
  }
  if (status !== "available" && status !== "ready") return null;
  const title = status === "ready" ? t("updates.badgeReadyHint", { version }) : t("updates.badgeAvailableHint", { version });
  return (
    <button type="button" className="update-badge" title={title} aria-label={title} onClick={() => void install()}>
      <Icon name="pull" size={12} />
      {t(status === "ready" ? "updates.badgeReady" : "updates.badge", { version })}
    </button>
  );
}

export function AppVersion() {
  const { t } = useTranslation();
  return (
    <span className="app-version">
      <UpdateBadge />
      <button type="button" className="welcome-version" title={t("welcome.aboutHint")} onClick={openAbout}>
        {t("welcome.version", { version: __APP_VERSION__ })}
      </button>
    </span>
  );
}

/** Pied de l'accueil, des Réglages et des Profils : Git détecté à gauche, version à droite. */
export function AppFooter() {
  const { t } = useTranslation();
  const git = useApp((s) => s.git);
  return (
    <div className="statusbar welcome-foot">
      {git?.found && (
        <span className="status-item git-ok">
          <Icon name="check" size={13} />
          {t("welcome.gitDetected", { version: git.version })}
        </span>
      )}
      <AppVersion />
    </div>
  );
}
