// Affiche la fenêtre de dialogue demandée par une action (cf. store/dialogs.ts). Comme les
// autres fenêtres : Tab y reste, le focus revient à la fermeture à ce qui l'avait.

import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDialogs, type ChoiceRequest, type InputRequest } from "../store/dialogs";
import { trapTab } from "../lib/focusTrap";
import { onRadioGroupKeyDown, radioTabIndex } from "../lib/radioKeys";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { Icon } from "./Icon";

/** Temps avant la fermeture sans réponse (demande d'un agent) : « 1:45 », relu chaque seconde.
 *  Lu par les lecteurs d'écran à 30 s puis à 10 s, pas à chaque seconde. */
export function Countdown({ at, cancel }: { at: number; cancel: string }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((at - now) / 1000));
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  const soon = left <= 30;
  return (
    <p className={soon ? "dialog-countdown soon" : "dialog-countdown"}>
      {t("dialog.autoRefuse", { button: cancel, time })}
      <span className="visually-hidden" role="status">
        {left <= 10 ? t("dialog.autoRefuseSoon", { button: cancel, secs: 10 }) : soon ? t("dialog.autoRefuseSoon", { button: cancel, secs: 30 }) : ""}
      </span>
    </p>
  );
}

function ChoiceDialog({ request }: { request: ChoiceRequest }) {
  const { t } = useTranslation();
  const answer = useDialogs((s) => s.answer);
  const expiresAt = useDialogs((s) => s.current?.expiresAt);
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  useDismiss(ref, true, () => answer(null));
  useRestoreFocus();
  const radio = request.radio;
  const [picked, setPicked] = useState(radio?.initial ?? "");
  const option = radio?.options.find((o) => o.id === picked);
  const [checks, setChecks] = useState<string[]>(() => (request.checks ?? []).filter((c) => c.checked).map((c) => c.id));
  // Focus sur « Retour » : Entrée par réflexe ne lance rien. Avec un choix exclusif, sur
  // l'option proposée (les flèches changent d'option, rien ne part sans le bouton).
  useEffect(() => {
    if (radio) ref.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus();
    else cancelRef.current?.focus();
  }, [radio]);
  const danger = radio ? !!option?.danger : request.choices.some((c) => c.danger);
  return (
    <div className="overlay">
      <div
        className="dialog confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        ref={ref}
        onKeyDown={(e) => trapTab(e, ref.current)}
      >
        <div className={danger ? "dialog-icon danger" : "dialog-icon"}>
          <Icon name={request.icon ?? "alert"} />
        </div>
        <h2 id={`${id}-title`}>{request.title}</h2>
        <p id={`${id}-body`}>{request.body}</p>
        {request.code && (
          <p className="dialog-code mono">
            <bdi>{request.code}</bdi>
          </p>
        )}
        {/* Sortie d'une commande : atteinte au clavier (elle défile) et lue. */}
        {request.output && (
          <pre className="dialog-output" tabIndex={0} role="region" aria-label={request.outputLabel ?? t("dialog.output")}>
            {request.output}
          </pre>
        )}
        {radio && (
          <fieldset className="dialog-radios">
            <legend className="visually-hidden">{radio.label}</legend>
            {radio.options.map((o) => (
              <label key={o.id} className={o.id === picked ? "dialog-radio on" : "dialog-radio"}>
                <input type="radio" name={`${id}-radio`} value={o.id} checked={o.id === picked} onChange={() => setPicked(o.id)} aria-describedby={`${id}-${o.id}`} />
                <span className="dialog-radio-text">
                  <span className={o.danger ? "dialog-radio-label danger-text" : "dialog-radio-label"}>{o.label}</span>
                  <span id={`${id}-${o.id}`} className="dialog-radio-hint">
                    {o.hint}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {request.checks && request.checks.length > 0 && (
          <div className="dialog-checks">
            {request.checks.map((c) => (
              <label key={c.id} className="dialog-check">
                <input
                  type="checkbox"
                  checked={checks.includes(c.id)}
                  onChange={(e) => setChecks(e.target.checked ? [...checks, c.id] : checks.filter((x) => x !== c.id))}
                  aria-labelledby={`${id}-check-${c.id}`}
                  aria-describedby={`${id}-check-${c.id}-hint`}
                />
                <span className="dialog-radio-text">
                  <span id={`${id}-check-${c.id}`} className="dialog-check-label">
                    {c.label}
                  </span>
                  <span id={`${id}-check-${c.id}-hint`} className="dialog-radio-hint">
                    {c.hint}
                  </span>
                </span>
              </label>
            ))}
          </div>
        )}
        {expiresAt && <Countdown at={expiresAt} cancel={request.cancelLabel ?? t("confirm.cancel")} />}
        <div className="dialog-actions">
          <button className="btn" ref={cancelRef} onClick={() => answer(null)}>
            {request.cancelLabel ?? t("confirm.cancel")}
          </button>
          {option && (
            <button className={option.danger ? "btn danger" : "btn primary"} onClick={() => answer(option.id, checks)}>
              {option.submit}
            </button>
          )}
          {!radio && request.choices.map((c, i) => (
            <button
              key={c.id}
              className={c.danger ? "btn danger" : i === request.choices.length - 1 ? "btn primary" : "btn"}
              onClick={() => answer(c.id, checks)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function InputDialog({ request }: { request: InputRequest }) {
  const { t } = useTranslation();
  const answer = useDialogs((s) => s.answer);
  const ref = useRef<HTMLFormElement>(null);
  const [value, setValue] = useState(request.initial);
  const [checked, setChecked] = useState(request.checkbox?.checked ?? false);
  const [touched, setTouched] = useState(false);
  const id = useId();
  // Un clic à côté ne jette pas une saisie commencée (Échap et « Retour » ferment toujours).
  const [edited, setEdited] = useState(false);
  useDismiss(
    ref,
    true,
    () => answer(null),
    () => !edited && answer(null),
  );
  useRestoreFocus();
  const [second, setSecond] = useState(request.second?.initial ?? "");
  const [checkedIds, setPicked] = useState(() => new Set(request.picks?.checked ?? []));
  // État de chaque élément selon la saisie (élément grisé : ni coché ni rendu).
  const statusOf = (id: string) => request.picks?.status?.(id, value.trim(), checked) ?? {};
  const pickItems = (request.picks?.items ?? []).map((i) => {
    const st = statusOf(i.id);
    return { ...i, hint: st.hint ?? i.hint, ref: st.hint !== undefined ? st.ref : i.ref, disabled: !!st.disabled };
  });
  const enabled = pickItems.filter((i) => !i.disabled);
  const picked = new Set(enabled.filter((i) => checkedIds.has(i.id)).map((i) => i.id));
  const allPicked = enabled.length > 0 && enabled.every((i) => picked.has(i.id));
  const error = request.validate?.(value.trim()) ?? null;
  const secondError = request.second?.validate?.(second.trim(), value.trim()) ?? null;
  const needsValue = !request.optional && !request.noField;
  const empty = (needsValue && value.trim() === "") || (!!request.second && !request.second.optional && second.trim() === "") || (!!request.picks && picked.size === 0);
  const invalid = !!error || !!secondError;
  // Pourquoi « Créer » (…) est grisé : un champ vide, ou rien de coché.
  const why = !empty
    ? null
    : needsValue && value.trim() === ""
      ? t("dialog.fill", { label: request.label })
      : request.picks && picked.size === 0
        ? t(enabled.length === 0 ? "dialog.noneAvailable" : "dialog.pickOne")
        : request.second
          ? t("dialog.fill", { label: request.second.label })
          : null;
  const mono = request.mono ? "mono" : undefined;

  return (
    <div className="overlay">
      <form
        className="dialog input-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={request.subtitle ? `${id}-sub` : undefined}
        ref={ref}
        onKeyDown={(e) => trapTab(e, ref.current)}
        onChange={() => setEdited(true)}
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (invalid || empty) return;
          answer({
            value: value.trim(),
            checked,
            ...(request.second ? { second: second.trim() } : {}),
            ...(request.picks ? { picked: pickItems.filter((i) => picked.has(i.id)).map((i) => i.id) } : {}),
          });
        }}
      >
        <h2 id={`${id}-title`}>{request.title}</h2>
        {request.subtitle && (
          <p id={`${id}-sub`}>{request.subtitle}</p>
        )}
        {!request.noField && (
          <label className="input-field">
            <span>{request.label}</span>
            <input
              autoFocus
              type={request.secret ? "password" : "text"}
              className={mono}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setTouched(true);
              }}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={touched && !!error}
              aria-describedby={touched && error ? `${id}-error` : undefined}
            />
          </label>
        )}
        {touched && error && (
          <p id={`${id}-error`} className="input-error" role="alert">
            {error}
          </p>
        )}
        {request.suggestions && request.suggestions.items.length > 0 && (
          <div className="input-suggest">
            <span className="muted" id={`${id}-suggest`}>
              {request.suggestions.label}
            </span>
            <div className="segmented" role="radiogroup" aria-labelledby={`${id}-suggest`} onKeyDown={onRadioGroupKeyDown}>
              {request.suggestions.items.map((s, i, all) => (
                <button
                  key={s.value}
                  type="button"
                  role="radio"
                  className={value === s.value ? "seg on" : "seg"}
                  aria-checked={value === s.value}
                  tabIndex={radioTabIndex(value === s.value, i === 0, all.some((o) => o.value === value))}
                  title={s.value}
                  onClick={() => {
                    setValue(s.value);
                    setTouched(true);
                    setEdited(true);
                  }}
                >
                  {s.label} <span className="mono">{s.value}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {request.second && (
          <label className="input-field">
            <span>{request.second.label}</span>
            <input
              type="text"
              className={mono}
              value={second}
              placeholder={request.second.placeholder}
              onChange={(e) => {
                setSecond(e.target.value);
                setTouched(true);
              }}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={touched && !!secondError}
              aria-describedby={touched && !error && secondError ? `${id}-error2` : undefined}
            />
          </label>
        )}
        {touched && !error && secondError && (
          <p id={`${id}-error2`} className="input-error" role="alert">
            {secondError}
          </p>
        )}
        {request.picks && (
          <fieldset className="pick-list">
            <legend>
              <label className="menu-check">
                <input
                  type="checkbox"
                  autoFocus={request.noField}
                  checked={allPicked}
                  ref={(el) => {
                    if (el) el.indeterminate = !allPicked && picked.size > 0;
                  }}
                  disabled={enabled.length === 0}
                  onChange={() =>
                    setPicked((prev) => {
                      const next = new Set(prev);
                      for (const i of enabled) {
                        if (allPicked) next.delete(i.id);
                        else next.add(i.id);
                      }
                      return next;
                    })
                  }
                />
                {request.picks.label}
              </label>
            </legend>
            <ul>
              {pickItems.map((i) => (
                <li key={i.id}>
                  <label className={i.disabled ? "menu-check disabled" : "menu-check"}>
                    <input
                      type="checkbox"
                      checked={picked.has(i.id)}
                      disabled={i.disabled}
                      onChange={() =>
                        setPicked((prev) => {
                          const next = new Set(prev);
                          if (!next.delete(i.id)) next.add(i.id);
                          return next;
                        })
                      }
                    />
                    <span className="mono pick-label" title={i.label}>
                      {i.label}
                    </span>
                    {(i.hint || i.ref) && (
                      <span className="muted pick-hint" title={[i.hint, i.ref].filter(Boolean).join(" ")}>
                        {i.hint}
                        {i.ref && <span className="mono"> {i.ref}</span>}
                      </span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        )}
        {request.checkbox && (
          <label className="menu-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {request.checkbox.label}
          </label>
        )}
        <div className="dialog-actions">
          {why && (
            <span id={`${id}-why`} className="dialog-why">
              {why}
            </span>
          )}
          <button type="button" className="btn" onClick={() => answer(null)}>
            {t("confirm.cancel")}
          </button>
          <button type="submit" className={request.danger ? "btn danger" : "btn primary"} disabled={empty || (touched && invalid)} aria-describedby={why ? `${id}-why` : undefined}>
            {request.submitFor ? request.submitFor(picked.size) : request.submit}
          </button>
        </div>
      </form>
    </div>
  );
}

export function DialogHost() {
  const current = useDialogs((s) => s.current);
  if (!current) return null;
  // `key` : une nouvelle demande repart d'un état neuf (valeur saisie, focus).
  return current.request.kind === "choice" ? (
    <ChoiceDialog key={current.id} request={current.request} />
  ) : (
    <InputDialog key={current.id} request={current.request} />
  );
}
