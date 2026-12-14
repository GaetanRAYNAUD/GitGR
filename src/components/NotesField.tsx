// Champ de notes en Markdown (release) : le texte à écrire, ou son aperçu tel que la forge
// l'affichera. « Aperçu » bascule de l'un à l'autre (bouton à côté du libellé, Alt+P dans le
// champ : Ctrl+Maj+V reste le collage sans mise en forme) ; l'aperçu se fait défiler au clavier et garde la hauteur du champ.

import { useId, useRef, useState, type TextareaHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { Markdown } from "./Markdown";

export function NotesField({
  label,
  value,
  onChange,
  className,
  ...rest
}: { label: string; value: string; onChange: (value: string) => void } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange">) {
  const { t } = useTranslation();
  const id = useId();
  const [preview, setPreview] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const toggle = (on: boolean) => {
    setPreview(on);
    requestAnimationFrame(() => (on ? box.current : area.current)?.focus());
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyP") {
      e.preventDefault();
      toggle(!preview);
    }
  };
  // Hauteur du champ gardée par l'aperçu (lignes × interligne), pour que la fenêtre ne saute pas.
  const rows = rest.rows ?? 12;
  return (
    <div className="input-field notes-field">
      <div className="notes-field-head">
        <label id={`${id}-label`} htmlFor={`${id}-text`}>
          {label}
        </label>
        <button type="button" className="mini" aria-pressed={preview} aria-keyshortcuts="Alt+P" title={`${t("notes.preview")} (Alt+P)`} onClick={() => toggle(!preview)}>
          {t("notes.preview")}
        </button>
      </div>
      {preview ? (
        <div
          ref={box}
          className="notes-preview"
          tabIndex={0}
          role="region"
          aria-label={t("notes.previewOf", { label })}
          style={{ minHeight: `calc(${rows} * 1.5em + 18px)`, maxHeight: `calc(${rows} * 1.5em + 18px)` }}
          onKeyDown={keys}
        >
          <Markdown text={value} className="pull-text" empty={<p className="muted">{t("notes.empty")}</p>} />
        </div>
      ) : (
        <textarea ref={area} id={`${id}-text`} className={className} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={keys} {...rest} />
      )}
    </div>
  );
}
