// Liste des raccourcis clavier (Réglages → Raccourcis clavier, F1) : groupés par zone, avec une
// recherche sur le libellé ou les touches. Des touches seules qui font la même chose (↑ ↓ Début
// Fin) sont posées côte à côte ; des combinaisons, séparées par « ou ». Les raccourcis de
// `EDITABLE` se changent : « Modifier », puis la combinaison voulue (Échap annule) ; une
// combinaison déjà prise, réservée ou sans Ctrl / Alt est refusée avec sa raison.

import { useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { comboOf, EDITABLE, filterShortcuts, keyLabel, keyParts, SHORTCUTS, shortcutConflict, shortcutKeys, ZONES, type Shortcut } from "../lib/shortcuts";
import { useApp } from "../store/app";
import { useDialogs } from "../store/dialogs";
import { Icon } from "./Icon";

export function Keys({ combo }: { combo: string }) {
  const { t } = useTranslation();
  const names = t("shortcuts.keyNames", { returnObjects: true }) as Record<string, string>;
  const parts = keyParts(combo);
  return (
    <span className="kbd-combo">
      {parts.map((k, i) => (
        <kbd key={i}>{keyLabel(k, names)}</kbd>
      ))}
    </span>
  );
}

export function ShortcutsList() {
  const { t } = useTranslation();
  const id = useId();
  const [query, setQuery] = useState("");
  const overrides = useApp((s) => s.settings.shortcuts);
  const update = useApp((s) => s.updateSettings);
  /** Raccourci dont on attend la nouvelle combinaison, et ce qui a été refusé. */
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Combinaison refusée car prise par un autre raccourci modifiable : Entrée les échange. */
  const [swap, setSwap] = useState<{ combo: string; taken: string } | null>(null);
  /** Annonce après un changement (lecteurs d'écran). */
  const [said, setSaid] = useState("");
  const rowRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const search = useRef<HTMLInputElement>(null);
  const names = t("shortcuts.keyNames", { returnObjects: true }) as Record<string, string>;
  const label = (s: Shortcut) => t(`shortcuts.items.${s.id}`);
  const combo = (k: string) => keyParts(k).map((p) => keyLabel(p, names)).join("+");
  /** Toutes les touches de ce raccourci sont seules (pas de combinaison) : côte à côte. */
  const singles = (s: Shortcut) => s.keys.length > 1 && s.keys.every((k) => keyParts(k).length === 1);
  // Les combinaisons choisies remplacent celles d'origine (affichage et recherche).
  const list = useMemo(() => SHORTCUTS.map((s) => ({ ...s, keys: shortcutKeys(s.id, overrides) })), [overrides]);
  const shown = useMemo(() => filterShortcuts(list, query, label, combo), [list, query, t]);
  const changed = (id: string) => !!overrides?.[id]?.length;
  const anyChanged = !!overrides && Object.values(overrides).some((v) => v.length);
  const nameOf = (id: string) => t(`shortcuts.items.${id}`);

  /** Fin de la saisie : le focus revient au bouton « Modifier » de la ligne. */
  const stop = (id: string) => {
    setEditing(null);
    setProblem(null);
    setSwap(null);
    requestAnimationFrame(() => rowRefs.current.get(id)?.focus());
  };
  const save = (id: string, keys: string[] | null) => {
    const next = { ...(overrides ?? {}) };
    if (keys) next[id] = keys;
    else delete next[id];
    update({ shortcuts: next });
  };
  const capture = (id: string) => (e: React.KeyboardEvent) => {
    // Tab sort de la saisie (sans rien changer) ; Échap l'annule.
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      setEditing(null);
      setProblem(null);
      return;
    }
    e.preventDefault();
    // Entrée après un refus : la combinaison passe ici, l'autre raccourci prend l'ancienne.
    if (swap && e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      const mine = shortcutKeys(id, overrides)[0];
      const next = { ...(overrides ?? {}), [id]: [swap.combo], [swap.taken]: mine ? [mine] : [] };
      update({ shortcuts: next });
      setSaid(t("shortcuts.swapped", { action: nameOf(id), combo: combo(swap.combo), other: nameOf(swap.taken), otherCombo: mine ? combo(mine) : "" }));
      stop(id);
      return;
    }
    e.stopPropagation();
    if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return stop(id);
    const c = comboOf(e.nativeEvent);
    if (!c) return;
    const why = shortcutConflict(id, c, overrides);
    if (why) {
      const canSwap = "taken" in why && EDITABLE.has(why.taken) && !!shortcutKeys(id, overrides)[0];
      setSwap(canSwap ? { combo: c, taken: why.taken } : null);
      setProblem(
        "taken" in why
          ? t(canSwap ? "shortcuts.takenSwap" : "shortcuts.taken", { combo: combo(c), action: nameOf(why.taken) })
          : t(`shortcuts.${why.why}`, { combo: combo(c) }),
      );
      return;
    }
    save(id, [c]);
    setSaid(t("shortcuts.changed", { action: nameOf(id), combo: combo(c) }));
    stop(id);
  };

  return (
    <div className="shortcuts">
      <label className="search shortcuts-search">
        <Icon name="search" size={14} />
        <input
          ref={search}
          type="search"
          value={query}
          placeholder={t("shortcuts.search")}
          aria-label={t("shortcuts.search")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Échap vide la recherche avant de fermer la page.
            if (e.key === "Escape" && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
      </label>
      <div className="shortcuts-intro">
        <p className="muted">{t("shortcuts.editableHint")}</p>
        {anyChanged && (
          <button
            className="btn sm"
            onClick={async () => {
              const count = Object.values(overrides ?? {}).filter((v) => v.length).length;
              const ok = await useDialogs.getState().choose({
                title: t("shortcuts.resetAllTitle", { count }),
                body: t("shortcuts.resetAllBody"),
                choices: [{ id: "reset", label: t("shortcuts.resetAllConfirm"), danger: true }],
              });
              if (ok !== "reset") return;
              update({ shortcuts: {} });
              setSaid(t("shortcuts.allReset"));
              // Le bouton s'en va : le focus revient à la recherche, pas au corps de la page.
              search.current?.focus();
            }}
          >
            {t("shortcuts.resetAll")}
          </button>
        )}
      </div>
      <div role="status" className="visually-hidden">
        {said || (query ? t("shortcuts.count", { count: shown.length }) : "")}
      </div>
      {shown.length === 0 && <p className="muted">{t("shortcuts.none")}</p>}
      {ZONES.map((zone) => {
        const rows = shown.filter((s) => s.zone === zone);
        if (!rows.length) return null;
        return (
          <section key={zone} className="shortcuts-zone" aria-labelledby={`${id}-${zone}`}>
            <h3 id={`${id}-${zone}`} className="eyebrow">
              {t(`shortcuts.zones.${zone}`)}
            </h3>
            <table className="shortcuts-table" aria-labelledby={`${id}-${zone}`}>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} className={editing === s.id ? "editing" : undefined}>
                    <td>
                      {label(s)}
                      {changed(s.id) && <span className="shortcut-changed">{t("shortcuts.changedMark")}</span>}
                    </td>
                    <td className={singles(s) ? "shortcuts-keys singles" : "shortcuts-keys"}>
                      {editing === s.id ? (
                        <span className="shortcut-capture-wrap">
                          <button
                            type="button"
                            className="shortcut-capture"
                            autoFocus
                            aria-describedby={problem ? `${id}-problem` : undefined}
                            onKeyDown={capture(s.id)}
                            onBlur={() => {
                              setEditing(null);
                              setProblem(null);
                              setSwap(null);
                            }}
                          >
                            {t("shortcuts.press")}
                          </button>
                          <span className="shortcut-was">
                            {/* La combinaison actuelle reste lisible pendant la saisie. */}
                            {s.keys[0] && (
                              <span className="muted">
                                {t("shortcuts.was")} <Keys combo={s.keys[0]} />
                              </span>
                            )}
                            {/* Pour la souris : Échap fait de même au clavier. */}
                            <button type="button" className="icon-btn sm" aria-label={t("shortcuts.cancelCapture")} title={t("shortcuts.cancelCapture")} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => stop(s.id)}>
                              <Icon name="close" size={12} />
                            </button>
                          </span>
                          {problem && (
                            <span id={`${id}-problem`} className="shortcut-problem" role="alert">
                              {problem}
                            </span>
                          )}
                        </span>
                      ) : (
                        s.keys.map((k, i) => (
                          <span key={k}>
                            {i > 0 &&
                              (singles(s) ? (
                                <span className="visually-hidden"> {t("shortcuts.or")} </span>
                              ) : (
                                <span className="muted"> {t("shortcuts.or")} </span>
                              ))}
                            <Keys combo={k} />
                          </span>
                        ))
                      )}
                    </td>
                    <td className="shortcuts-edit">
                      {EDITABLE.has(s.id) && editing !== s.id && (
                        <>
                          <button
                            ref={(el) => {
                              rowRefs.current.set(s.id, el);
                            }}
                            className="link"
                            aria-label={t("shortcuts.changeLabel", { action: label(s) })}
                            onClick={() => {
                              setProblem(null);
                              setEditing(s.id);
                            }}
                          >
                            {t("shortcuts.change")}
                          </button>
                          {changed(s.id) && (
                            <button
                              className="link"
                              aria-label={t("shortcuts.resetLabel", { action: label(s) })}
                              onClick={() => {
                                save(s.id, null);
                                setSaid(t("shortcuts.reset1", { action: label(s) }));
                                requestAnimationFrame(() => rowRefs.current.get(s.id)?.focus());
                              }}
                            >
                              {t("shortcuts.reset")}
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
