// Aperçu d'un fichier binaire dans le diff : une image avant / après (côte à côte, en fondu, ou
// en rideau qu'on tire sur l'image ; dimensions et poids), ou, pour les autres binaires, leur
// taille. Dans un conflit, les deux côtés portent le nom des branches dans tous les modes. Les
// versions sont lues par `blob_preview` (commit, index ou copie de travail). Un fichier rangé par
// Git LFS est montré comme le fichier qu'il désigne ; pas encore téléchargé, « Télécharger » le
// récupère (`git lfs fetch` des commits montrés, puis `git lfs pull`).

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { onRadioGroupKeyDown, radioTabIndex } from "../../lib/radioKeys";
import type { BlobPreview, BlobSide } from "../../lib/types";
import { useOps } from "../../store/ops";

export interface BinarySides {
  path: string;
  /** Version de gauche (avant) ; `null` : le fichier est ajouté. */
  old: BlobSide | null;
  /** Version de droite (après) ; `null` : le fichier est supprimé. */
  new: BlobSide | null;
}

/** Taille lisible : « 812 o », « 12,4 Ko », « 3,1 Mo » (dans la langue de l'interface). */
export function formatSize(bytes: number, lang: string, units: [string, string, string]): string {
  const [b, k, m] = units;
  if (bytes < 1024) return `${bytes} ${b}`;
  const fmt = (n: number) => n.toLocaleString(lang, { maximumFractionDigits: 1 });
  if (bytes < 1024 * 1024) return `${fmt(bytes / 1024)} ${k}`;
  return `${fmt(bytes / (1024 * 1024))} ${m}`;
}

type Loaded = { old: BlobPreview | null; new: BlobPreview | null };

/** Côté le plus grand (px) jusqu'auquel une image est dite petite, et agrandie vers `ENLARGED`. */
const SMALL_IMAGE = 96;
const ENLARGED = 256;

export function BinaryPreview({ sides, labels }: { sides: BinarySides; labels?: [string, string] }) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<{ key: string; data?: Loaded; error?: string } | null>(null);
  const [mode, setMode] = useState<"side" | "fade" | "curtain">("side");
  const [fade, setFade] = useState(50);
  /** Rideau : part de la largeur (en %) où l'on voit encore l'image d'avant, à gauche. */
  const [curtain, setCurtain] = useState(50);
  const [dims, setDims] = useState<{ old?: [number, number]; new?: [number, number] }>({});
  /** Taille réelle (1:1) au lieu de l'ajustement au cadre (et de l'agrandissement des petites). */
  const [actual, setActual] = useState(false);
  // Images que la WebView n'a pas su décoder (fichier abîmé, format non pris en charge).
  const [broken, setBroken] = useState<{ old?: boolean; new?: boolean }>({});
  const [reload, setReload] = useState(0);
  /** Téléchargement LFS en cours, ou son erreur. */
  const [pulling, setPulling] = useState<{ busy: boolean; error?: string } | null>(null);
  /** Téléchargement LFS fini : annoncé, et le focus reste sur la ligne LFS (le bouton disparaît). */
  const [pulled, setPulled] = useState(false);
  const lfsRef = useRef<HTMLDivElement>(null);
  const key = JSON.stringify(sides);

  useEffect(() => {
    let live = true;
    setDims({});
    setBroken({});
    const read = (s: BlobSide | null) => (s ? api.blobPreview(sides.path, s) : Promise.resolve(null));
    Promise.all([read(sides.old), read(sides.new)]).then(
      ([o, n]) => live && setState({ key, data: { old: o, new: n } }),
      (e) => live && setState({ key, error: errorCode(e) }),
    );
    return () => {
      live = false;
    };
    // `key` résume `sides` (nouvel objet à chaque rendu chez l'appelant).
  }, [key, reload]);

  const units: [string, string, string] = [t("binary.bytes"), t("binary.kb"), t("binary.mb")];
  const size = (n: number) => formatSize(n, i18n.language, units);

  if (!state || state.key !== key)
    return (
      <p className="muted" role="status">
        {t("diff.loading")}
      </p>
    );
  if (state.error)
    return (
      <div className="notice error" role="alert">
        <span>{errorMessage(t, state.error)}</span>
        <button type="button" className="link notice-action" onClick={() => setReload((n) => n + 1)}>
          {t("graph.retry")}
        </button>
      </div>
    );
  const { old: before, new: after } = state.data!;
  const image = (before?.mime ?? after?.mime) != null;
  // Noms des deux côtés (branches d'un conflit, sinon avant / après), et textes alternatifs.
  const [l0, l1] = labels ?? [t("binary.before"), t("binary.after")];
  const alt0 = labels ? l0 : t("binary.beforeAlt");
  const alt1 = labels ? l1 : t("binary.afterAlt");
  // Rideau tiré sur l'image : sa position suit le pointeur.
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    else if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = e.currentTarget.getBoundingClientRect();
    setCurtain(Math.round(Math.max(0, Math.min(100, ((e.clientX - box.left) / box.width) * 100))));
  };

  // Ligne des tailles : « 12,4 Ko → 14,1 Ko (+1,7 Ko) ».
  const delta = before && after ? after.size - before.size : null;
  const sizes = (
    <p className="bin-sizes">
      {before ? size(before.size) : t("binary.none")}
      {/* Deux branches d'un conflit : pas un « avant → après ». */}
      {labels ? " · " : " → "}
      {after ? size(after.size) : t("binary.none")}
      {delta !== null && delta !== 0 && (
        <span className="bin-delta"> ({delta > 0 ? "+" : "−"}{size(Math.abs(delta))})</span>
      )}
      {/* Fondu et Rideau superposent les images : leurs dimensions restent dites ici. */}
      {mode !== "side" && dims.old && dims.new && (
        <span className="muted">
          {" · "}
          {t("binary.dims", { w: dims.old[0], h: dims.old[1] })}
          {labels ? " · " : " → "}
          {t("binary.dims", { w: dims.new[0], h: dims.new[1] })}
        </span>
      )}
    </p>
  );

  // Git LFS : d'où vient le fichier, et s'il reste à le télécharger.
  const lfs = !!(before?.lfs || after?.lfs);
  const missing = [before, after].some((b) => b?.lfs && !b.lfs.downloaded);
  const download = async () => {
    const files = [...new Set([sides.old?.file, sides.new?.file].filter((f): f is string => !!f))];
    const revs = [sides.old?.rev, sides.new?.rev].filter((r): r is string => !!r && !r.startsWith(":"));
    setPulling({ busy: true });
    // `git lfs pull` réécrit des fichiers de la copie de travail : dans la file des opérations
    // du dépôt (pas en même temps qu'un commit ou un checkout), état relu après.
    const out = await useOps.getState().quiet(sides.path, "operation", () => api.lfsPull(sides.path, files, [...new Set(revs)]));
    if (out.ok) {
      setPulling(null);
      setPulled(true);
      lfsRef.current?.focus();
      setReload((n) => n + 1);
    } else setPulling({ busy: false, error: out.error });
  };
  // Taille de ce qui reste à télécharger (une ou deux versions), sur le bouton.
  const toFetch = [before, after].filter((b) => b?.lfs && !b.lfs.downloaded).reduce((n, b) => n + (b?.size ?? 0), 0);
  const lfsLine = lfs && (
    <div className="bin-lfs" ref={lfsRef} tabIndex={-1}>
      <span className="kind-tag">LFS</span>
      {/* L'étiquette dit déjà « LFS » : le texte dit seulement l'état. */}
      <span className="muted" role="status">
        {missing ? t("lfs.notDownloadedShort") : pulled ? t("lfs.downloaded") : t("lfs.storedShort")}
      </span>
      {missing && (
        <button type="button" className="btn sm" disabled={pulling?.busy} onClick={() => void download()}>
          {pulling?.busy ? t("lfs.downloading") : toFetch > 0 ? t("lfs.downloadSize", { size: size(toFetch) }) : t("lfs.download")}
        </button>
      )}
      {pulling?.error && (
        <span className="dialog-why" role="alert">
          {errorMessage(t, pulling.error)}
        </span>
      )}
    </div>
  );

  if (!image)
    return (
      <div className="bin-preview">
        {lfsLine}
        <p className="muted">{t("binary.noPreview")}</p>
        {sizes}
      </div>
    );

  const tooBig = (b: BlobPreview | null) => !!b && !b.data;
  // Petites images (icônes…) : agrandies d'un facteur entier, pixels nets, pour qu'on voie la
  // différence (surtout en Fondu et Rideau) ; « Taille réelle » les rend à 1:1.
  const known = [dims.old, dims.new].filter((d): d is [number, number] => !!d);
  const largest = known.length ? Math.max(...known.flat()) : 0;
  const scale = !actual && largest > 0 && largest <= SMALL_IMAGE ? Math.max(2, Math.floor(ENLARGED / largest)) : 1;
  const measure = (which: "old" | "new") => (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    setDims((x) => ({ ...x, [which]: [img.naturalWidth, img.naturalHeight] }));
  };
  // Largeur imposée (agrandie) d'une image, une fois ses dimensions connues.
  const sized = (which: "old" | "new"): React.CSSProperties | undefined => {
    const d = dims[which];
    return scale > 1 && d ? { width: d[0] * scale, maxWidth: "none", imageRendering: "pixelated" } : undefined;
  };
  const side = (which: "old" | "new", b: BlobPreview | null) => {
    const d = dims[which];
    return (
      <figure className="bin-side">
        <figcaption>
          <span className="bin-label">{which === "old" ? l0 : l1}</span>
          {b && (
            <span className="muted">
              {d ? `${t("binary.dims", { w: d[0], h: d[1] })} · ` : ""}
              {size(b.size)}
            </span>
          )}
        </figcaption>
        <div className="bin-frame">
          {!b ? (
            <span className="muted">{t(which === "old" ? "binary.added" : "binary.deleted")}</span>
          ) : b.lfs && !b.lfs.downloaded ? (
            <span className="muted">{t("lfs.notDownloadedShort")}</span>
          ) : tooBig(b) ? (
            <span className="muted">{t("binary.tooBig", { max: size(16 * 1024 * 1024) })}</span>
          ) : broken[which] ? (
            <span className="muted">{t("binary.unreadable")}</span>
          ) : (
            <img
              src={b.data!}
              alt={which === "old" ? alt0 : alt1}
              style={sized(which)}
              onLoad={measure(which)}
              onError={() => setBroken((x) => ({ ...x, [which]: true }))}
            />
          )}
        </div>
      </figure>
    );
  };
  const canFade = !!before?.data && !!after?.data && !broken.old && !broken.new;
  const shown = [before, after].some((b) => !!b?.data);

  return (
    <div className={actual ? "bin-preview bin-actual" : "bin-preview"}>
      {lfsLine}
      <div className="bin-bar">
        {sizes}
        {shown && (
          <span className="bin-zoom">
            {scale > 1 && <span className="muted">{t("binary.enlarged", { scale })}</span>}
            {/* Bascule pressée, dans la forme des autres bascules de l'en-tête. */}
            <span className="view-toggle">
              <button type="button" className={actual ? "on" : undefined} aria-pressed={actual} title={t("binary.actualHint")} onClick={() => setActual((v) => !v)}>
                {t("binary.actual")}
              </button>
            </span>
          </span>
        )}
        {canFade && (
          <div className="view-toggle" role="radiogroup" aria-label={t("binary.mode")} onKeyDown={onRadioGroupKeyDown}>
            {(["side", "fade", "curtain"] as const).map((m) => (
              <button key={m} type="button" className={mode === m ? "on" : undefined} role="radio" aria-checked={mode === m} tabIndex={radioTabIndex(mode === m, false, true)} onClick={() => setMode(m)}>
                {t(`binary.${m}`)}
              </button>
            ))}
          </div>
        )}
      </div>
      {canFade && mode === "fade" ? (
        <figure className="bin-side bin-fade">
          <figcaption>
            <span className="bin-label" aria-hidden="true" title={l0}>
              {l0}
            </span>
            <input aria-label={t("binary.fadeLabel", { a: l0, b: l1 })} type="range" min={0} max={100} value={fade} onChange={(e) => setFade(Number(e.target.value))} aria-valuetext={t("binary.fadeValue", { value: fade, b: l1 })} />
            <span className="bin-label" aria-hidden="true" title={l1}>
              {l1}
            </span>
          </figcaption>
          <div className="bin-frame bin-stack">
            <img src={before!.data!} alt={alt0} style={sized("old")} onLoad={measure("old")} />
            <img src={after!.data!} alt={alt1} style={{ ...sized("new"), opacity: fade / 100 }} onLoad={measure("new")} />
          </div>
        </figure>
      ) : canFade && mode === "curtain" ? (
        <figure className="bin-side bin-fade">
          <figcaption>
            <span className="bin-label" aria-hidden="true" title={l0}>
              {l0}
            </span>
            <input
              aria-label={t("binary.curtainLabel", { a: l0, b: l1 })}
              type="range"
              min={0}
              max={100}
              value={curtain}
              onChange={(e) => setCurtain(Number(e.target.value))}
              aria-valuetext={t("binary.curtainValue", { value: 100 - curtain, b: l1 })}
            />
            <span className="bin-label" aria-hidden="true" title={l1}>
              {l1}
            </span>
          </figcaption>
          {/* Une boîte à la taille de la plus grande image : l'image d'après (dans un calque de
              la taille de la boîte) découpée à gauche du rideau, le trait au même endroit. */}
          <div className="bin-frame">
            <div className="bin-curtain" style={{ "--curtain": `${curtain}%` } as React.CSSProperties} onPointerDown={drag} onPointerMove={drag}>
              <img src={before!.data!} alt={alt0} draggable={false} style={sized("old")} onLoad={measure("old")} />
              <div className="bin-curtain-after">
                <img src={after!.data!} alt={alt1} draggable={false} style={sized("new")} onLoad={measure("new")} />
              </div>
              <span className="bin-curtain-line" aria-hidden="true" />
            </div>
          </div>
        </figure>
      ) : (
        <div className="bin-sides">
          {side("old", before)}
          {side("new", after)}
        </div>
      )}
    </div>
  );
}

interface SideFile {
  status: string;
  path: string;
  oldPath: string | null;
}

/** Versions d'un fichier dans un commit (`base` : début d'une plage ; sinon le premier parent). */
export function commitSides(path: string, file: SideFile, sha: string, base?: string | null): BinarySides {
  return {
    path,
    old: file.status === "A" ? null : { rev: base ?? `${sha}^`, file: file.oldPath ?? file.path },
    new: file.status === "D" ? null : { rev: sha, file: file.path },
  };
}

/** Versions d'un fichier de la copie de travail : indexé (HEAD → index), non indexé (index →
 *  disque), non suivi (rien → disque). `undefined` pour un conflit (vue dédiée). */
export function workSides(path: string, file: SideFile, area: string): BinarySides | undefined {
  const added = file.status === "A" || file.status === "?";
  const deleted = file.status === "D";
  if (area === "staged") return { path, old: added ? null : { rev: "HEAD", file: file.oldPath ?? file.path }, new: deleted ? null : { rev: "", file: file.path } };
  if (area === "unstaged") return { path, old: { rev: "", file: file.path }, new: deleted ? null : { rev: null, file: file.path } };
  if (area === "untracked") return { path, old: null, new: { rev: null, file: file.path } };
  return undefined;
}
