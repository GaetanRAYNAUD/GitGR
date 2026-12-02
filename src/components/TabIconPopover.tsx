// Icône d'un onglet (dépôt ou groupe) : petite fenêtre sous l'onglet (clic droit → Icône…).
// Une image locale ou, pour un dépôt, l'avatar de son propriétaire sur GitHub / GitLab ; elle est
// réduite puis copiée dans le dossier de GitGR, l'image d'origine n'est plus lue ensuite.

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { shrinkIcon } from "../lib/iconImage";
import { useDismiss } from "../lib/useDismiss";
import { useOwnerAvatar } from "../store/avatars";
import { useGraph } from "../store/graph";
import { rememberIcon } from "../store/icons";
import { useProfiles } from "../store/profiles";
import { remoteMarkOf } from "./RemoteMark";
import { TabMark } from "./TabMark";

const MARGIN = 6;

/** Remote dont l'avatar peut servir d'icône : `origin`, sinon le premier d'un provider connu. */
function useRepoAvatar(path: string | null): { avatar: string | null; known: boolean } {
  const remotes = useGraph((s) => (path ? s.graphs[path]?.refs?.remotes : undefined));
  const profiles = useProfiles((s) => s.profiles);
  const binding = useProfiles((s) => (path ? s.repoProfiles[path] : undefined));
  const mark = useMemo(() => {
    const list = [...(remotes ?? [])].sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
    for (const r of list) {
      const m = remoteMarkOf(profiles, binding, r);
      if (m?.url && m.owner) return m;
    }
    return null;
  }, [remotes, profiles, binding]);
  const avatar = useOwnerAvatar(mark?.provider ?? null, mark?.url ?? null, mark?.owner ?? null, mark?.account ?? null);
  return { avatar, known: !!mark };
}

/** `repo` : chemin du dépôt (l'avatar de son remote est proposé) ; `null` pour un groupe.
 *  `value` / `onChange` : nom de l'icône enregistrée. À la fermeture, le parent rend le focus à
 *  l'onglet. */
export function TabIconPopover({
  anchor,
  repo,
  name,
  color,
  value,
  onChange,
  onClose,
}: {
  anchor: HTMLElement | null;
  repo: string | null;
  name: string;
  /** Couleur de la pastille, montrée quand il n'y a pas d'icône. */
  color: string;
  value: string | undefined;
  onChange: (icon: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: MARGIN, top: 40 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  // Pendant la lecture de l'image, Échap et un clic à côté ne ferment pas (le choix arriverait
  // sur un onglet qu'on ne regarde plus) ; Échap reste pris ici, pas par la vue derrière.
  const close = useCallback(() => !busyRef.current && onClose(), [onClose]);
  useDismiss(ref, true, close);
  const { avatar, known } = useRepoAvatar(repo);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const w = el.getBoundingClientRect().width;
    setPos({ left: Math.max(MARGIN, Math.min(a.left, window.innerWidth - w - MARGIN)), top: a.bottom + 4 });
  }, [anchor]);

  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLElement>(".icon-popover-actions button")?.focus();
  }, []);

  /** Réduit `source` (data URL), l'enregistre dans le dossier de GitGR et la met sur l'onglet. */
  const use = async (source: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    try {
      const src = await source();
      if (!src) return;
      const png = await shrinkIcon(src);
      const saved = await api.saveIcon(png);
      rememberIcon(saved, png);
      onChange(saved);
    } catch (e) {
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };
  const pickFile = () =>
    use(async () => {
      const file = await api.pickImage(t("tabIcon.pickTitle", { name }), t("tabIcon.images"));
      return file ? api.readIconSource(file) : null;
    });
  const avatarHint = !known ? t("tabIcon.avatarNoRemote") : !avatar ? t("tabIcon.avatarNone") : t("tabIcon.avatarHint");

  return (
    <div className="color-popover icon-popover" role="dialog" aria-label={t("tabIcon.of", { name })} aria-busy={busy || undefined} ref={ref} style={pos}>
      <div className="icon-popover-head">
        <TabMark color={color} icon={value} className="lg icon-preview" />
        <span className="icon-popover-name">{name}</span>
        <button
          type="button"
          className="btn sm icon-popover-remove"
          aria-disabled={busy || !value || undefined}
          title={value ? undefined : t("tabIcon.removeNone")}
          onClick={() => {
            if (!value || busy) return;
            onChange(null);
            setError(null);
          }}
        >
          {t("tabIcon.remove")}
        </button>
      </div>
      <div className="icon-popover-actions">
        <button type="button" className="btn sm" aria-disabled={busy || undefined} onClick={() => !busy && void pickFile()}>
          {t("tabIcon.pick")}
        </button>
        {repo !== null && (
          <button
            type="button"
            className="btn sm"
            aria-disabled={busy || !avatar || undefined}
            title={avatarHint}
            onClick={() => avatar && !busy && void use(async () => avatar)}
          >
            {t("tabIcon.avatar")}
          </button>
        )}
      </div>
      {error ? (
        <p className="icon-popover-error" role="alert">
          {errorMessage(t, error)}
        </p>
      ) : (
        <p className="muted icon-popover-hint">{t("tabIcon.hint")}</p>
      )}
    </div>
  );
}
