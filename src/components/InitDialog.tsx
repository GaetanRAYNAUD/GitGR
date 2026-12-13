// Fenêtre « Initialiser un dépôt » (accueil) : un dossier (créé s'il n'existe pas ; s'il contient
// déjà des fichiers, ils restent non suivis) et la branche initiale (`init.defaultBranch` de
// l'utilisateur, sinon `main`). Le dépôt créé s'ouvre dans un onglet.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { trapTab } from "../lib/focusTrap";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { useApp } from "../store/app";
import { useProfiles } from "../store/profiles";

/** Dossier de départ : celui des clones, sinon le dossier personnel, avec un séparateur final
 *  pour qu'il ne reste qu'à taper le nom du nouveau dossier. */
function startFolder(dir: string | null | undefined): string {
  if (!dir) return "";
  const sep = dir.includes("\\") ? "\\" : "/";
  return /[\\/]$/.test(dir) ? dir : dir + sep;
}

export function InitDialog({ onClose }: { onClose(): void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLFormElement>(null);
  const cloneDir = useApp((s) => s.settings.cloneDir);
  const home = useProfiles((s) => s.home);
  const [path, setPath] = useState(() => startFolder(cloneDir ?? home));
  const [branch, setBranch] = useState("main");
  /** Branche tapée à la main : la valeur lue de la config ne l'écrase pas. */
  const branchTouched = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .defaultBranch()
      .then((b) => live && !branchTouched.current && setBranch(b))
      .catch(() => {});
    return () => {
      live = false;
    };
    // Lu une fois, à l'ouverture.
  }, []);

  const cancel = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  useDismiss(ref, true, cancel);
  useRestoreFocus();

  const folder = path.trim();
  // Un chemin qui finit par un séparateur n'a pas encore de nom de dossier.
  const ready = !busy && !!folder && !/[\\/]$/.test(folder) && !!branch.trim();

  const browse = async () => {
    const picked = await api.pickFolder(t("init.pickTitle")).catch(() => null);
    if (picked) {
      setPath(picked);
      setError(null);
    }
  };

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const top = await api.initRepo(folder, branch.trim());
      onClose();
      await useApp.getState().openPath(top);
    } catch (e) {
      setError(errorCode(e));
      setBusy(false);
    }
  };

  return (
    <div className="overlay">
      <form
        className="dialog input-dialog init-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="init-title"
        ref={ref}
        onKeyDown={(e) => trapTab(e, ref.current)}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="init-title">{t("init.title")}</h2>

        <div className="input-field">
          <span id="init-path-label">{t("init.folder")}</span>
          <div className="pf-row">
            <input
              autoFocus
              type="text"
              className="mono"
              aria-labelledby="init-path-label"
              aria-describedby="init-path-hint"
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                setError(null);
              }}
              disabled={busy}
              spellCheck={false}
              autoComplete="off"
            />
            <button type="button" className="btn" onClick={() => void browse()} disabled={busy}>
              {t("clone.browse")}
            </button>
          </div>
          <p id="init-path-hint" className="account-hint">
            {t("init.folderHint")}
          </p>
        </div>

        <label className="input-field">
          <span>{t("init.branch")}</span>
          <input
            type="text"
            className="mono"
            value={branch}
            // Dès qu'on y entre : la branche lue de la config (qui peut arriver pendant la
            // saisie) n'écrase plus rien.
            onFocus={() => (branchTouched.current = true)}
            onChange={(e) => {
              setBranch(e.target.value);
              branchTouched.current = true;
              setError(null);
            }}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
          />
        </label>

        {error && (
          <p className="input-error" role="alert">
            {errorMessage(t, error)}
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn" onClick={cancel} disabled={busy}>
            {t("confirm.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={!ready}>
            {busy ? t("init.creating") : t("init.submit")}
          </button>
        </div>
      </form>
    </div>
  );
}
