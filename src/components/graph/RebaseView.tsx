// Rebase interactif, ouvert à la place du graphe : les commits de la branche courante depuis
// une base, du plus ancien au plus récent. On les réordonne (glisser à la souris, Alt+↑ / Alt+↓),
// on choisit leur sort (garder, renommer, réunir au précédent, réunir sans son message,
// retirer : touches P, R, S, F, D comme dans `git rebase -i`), puis on lance le rebase.
//
// Sélection multiple : Maj+↑ / ↓ (Maj+clic) étend, Ctrl+clic ajoute ou retire, Ctrl+A prend
// tout ; les touches d'action valent pour toute la sélection, Alt+↑ / ↓ déplace un bloc suivi.
//
// Clavier : une seule tabulation pour la liste (↑ / ↓, Début / Fin), Entrée sur un commit à
// renommer amène dans son message, Échap revient à la liste puis ferme la vue, Ctrl+Entrée
// lance le rebase. Un commit réuni dit dans quel commit il se fond.
//
// Plage avec des merges (`--rebase-merges`) : les commits d'une branche fusionnée sont en
// retrait, juste avant le merge qui la ramène ; un commit ne se déplace que dans sa branche (ou
// son tronçon de la ligne principale), un merge se garde ou se renomme.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { ACTION_KEYS, actionsFor, canMove, followers, mergeOf, moveRow, planProblem, type PlanRow, proposedMessage, type RebaseAction, rewritesPushed, stepMessage, summary } from "../../lib/rebasePlan";
import { useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { useRebaseView } from "../../store/range";
import { type MenuItem, openMenuBelow } from "../ContextMenu";
import { useEscape, useReturnFocus } from "./DiffBody";
import { BackButton } from "./DiffView";
import { Icon } from "../Icon";
import { confirmAction, RetryNotice, scrollRow, useCommitWhen } from "./viewKit";

/** Commit dans lequel la ligne `i` (réunie) se fond : le précédent de son segment qui n'est
 *  pas retiré. */
export function squashTarget(rows: PlanRow[], i: number): PlanRow | null {
  for (let k = i - 1; k >= 0 && (rows[k].segment ?? 0) === (rows[i].segment ?? 0); k--) if (rows[k].action !== "drop") return rows[k];
  return null;
}

export function RebaseView({ path, base, label, onto = false }: { path: string; base: string | null; label: string; onto?: boolean }) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const returnFocus = useReturnFocus(sectionRef);
  const close = useRebaseView((s) => s.close);
  const leave = useCallback(() => {
    returnFocus();
    close(path);
  }, [close, path, returnFocus]);
  // Plan modifié : on demande avant de le jeter (Échap, Retour, Annuler).
  const dirty = useRef(false);
  const back = useCallback(async () => {
    if (dirty.current) {
      // Le focus revient où il était si on reste (confirmAction), sinon à la liste.
      const ok = await confirmAction(t("rebase.leaveTitle"), t("rebase.leaveBody"), t("rebase.leave"), true);
      if (!ok) {
        if (document.activeElement === document.body) listRef.current?.focus();
        return;
      }
    }
    leave();
  }, [leave, t]);
  useEscape(() => void back());
  const branch = useGraph((s) => s.graphs[path]?.refs?.headBranch ?? "HEAD");
  const running = useOps((s) => !!s.running[path]);
  const [rows, setRows] = useState<PlanRow[] | null>(null);
  const [original, setOriginal] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [at, setAt] = useState(0);
  const [dragging, setDragging] = useState<number | null>(null);
  /** Commits choisis en plus de la ligne active (par sha : un déplacement les garde). Vide :
   *  la ligne active seule. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** Point de départ d'une sélection étendue (Maj). */
  const anchor = useRef(0);
  /** Pourquoi la dernière touche n'a rien fait (merge, déplacement hors de la branche). */
  const [notice, setNotice] = useState<string | null>(null);
  const [merges, setMerges] = useState(false);
  /** Identité et signature avec lesquelles les commits seront recréés (dites avant de lancer). */
  const [identity, setIdentity] = useState<{ name: string; email: string; sign?: string } | null>(null);
  useEffect(() => {
    let live = true;
    api.commitIdentity(path).then(
      (id) => live && setIdentity(id),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path]);
  const { when, full } = useCommitWhen();

  useEffect(() => {
    let live = true;
    api.rebasePlan(path, base, onto).then(
      (p) => {
        if (!live) return;
        setRows(p.commits.map((c) => ({ sha: c.sha, subject: c.subject, original: c.message, action: "pick", message: c.message, pushed: c.pushed, time: c.time, segment: c.segment, merge: c.merge, side: c.side })));
        setMerges(p.merges);
        setOriginal(p.commits.map((c) => c.sha));
        setError(null);
      },
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [path, base, onto, reload]);

  // Focus sur la liste dès qu'elle est là (une fois). Le menu contextuel qui a ouvert la vue,
  // en se refermant, ou le graphe qui s'en va peuvent le reprendre juste après : on le remet
  // tant qu'il n'est pas allé ailleurs dans la vue.
  const focused = useRef(false);
  useEffect(() => {
    if (!rows?.length || focused.current) return;
    focused.current = true;
    const put = () => {
      const now = document.activeElement;
      if (!now || now === document.body || !sectionRef.current?.contains(now)) listRef.current?.focus({ preventScroll: true });
    };
    put();
    const timers = [requestAnimationFrame(put), window.setTimeout(put, 50), window.setTimeout(put, 200)];
    return () => {
      cancelAnimationFrame(timers[0]);
      window.clearTimeout(timers[1]);
      window.clearTimeout(timers[2]);
    };
  }, [rows]);

  const list = rows ?? [];
  // Lignes à jour pour le glisser (ses écouteurs vivent le temps du geste).
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const cur = Math.min(at, Math.max(0, list.length - 1));
  const problem = rows ? planProblem(rows, original, onto) : null;
  dirty.current = !!rows && rows.some((r, i) => r.sha !== original[i] || r.action !== "pick");
  const sum = useMemo(() => summary(list, original), [list, original]);
  const pushed = rows ? rewritesPushed(rows, original, onto) : false;

  /** Lignes visées : la sélection, sinon la ligne active. */
  const targets = (): number[] => {
    const all = list.flatMap((r, k) => (picked.has(r.sha) ? [k] : []));
    return all.length ? all : [cur];
  };
  /** Une action sur plusieurs lignes : celles qui ne l'acceptent pas (merge) restent, et c'est dit. */
  const setActions = (idx: number[], action: RebaseAction) => {
    const ok = idx.filter((k) => list[k] && actionsFor(list[k]).includes(action));
    setNotice(ok.length < idx.length ? t("rebase.mergeOnly") : null);
    if (!ok.length) return;
    setRows((rs) => rs && rs.map((r, k) => (ok.includes(k) ? { ...r, action } : r)));
  };
  /** Sélection de `from` à `to` (Maj). */
  const pickRange = (from: number, to: number) => {
    const [a, b] = from < to ? [from, to] : [to, from];
    setPicked(new Set(list.slice(a, b + 1).map((r) => r.sha)));
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= list.length) return;
    if (!canMove(list, from, to)) return setNotice(t("rebase.segmentLimit"));
    setNotice(null);
    moveTo(from, to);
    scrollRow(`rb-${to}`);
  };
  /** Déplace une ligne sans faire défiler (glisser à la souris). */
  const moveTo = (from: number, to: number) => {
    setRows((rs) => rs && to >= 0 && to < rs.length ? moveRow(rs, from, to) : rs);
    setAt(to);
    // La ligne déplacée devient le départ d'une sélection étendue (Maj).
    anchor.current = to;
  };
  /** Glisser une ligne pour la déplacer (événements pointer : le glisser-déposer HTML5 est pris
   *  par Tauri sous Windows). Pas depuis un bouton ni le message ; Échap rend l'ordre d'avant. */
  const startRowDrag = (e: React.PointerEvent<HTMLElement>, i: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, textarea, input, select, a")) return;
    const before = rows;
    const [x0, y0] = [e.clientX, e.clientY];
    let from: number | null = null;
    const move = (m: PointerEvent) => {
      if (from === null && Math.abs(m.clientX - x0) < 4 && Math.abs(m.clientY - y0) < 4) return;
      if (from === null) {
        from = i;
        setDragging(i);
        document.body.classList.add("row-dragging");
      }
      const over = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>(".rebase-row");
      const to = over ? Number(over.id.replace("rb-", "")) : NaN;
      // Un commit reste dans sa branche (plage avec des merges).
      if (Number.isNaN(to) || to === from || !canMove(rowsRef.current ?? [], from, to)) return;
      moveTo(from, to);
      from = to;
      setDragging(to);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key, true);
      document.body.classList.remove("row-dragging");
      setDragging(null);
    };
    const key = (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      k.preventDefault();
      k.stopPropagation();
      if (from !== null) setRows(before);
      end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key, true);
  };
  const actionMenu = (i: number, el: HTMLElement) =>
    openMenuBelow(
      el,
      actionsFor(list[i]).map(
        (a): MenuItem => ({
          label: t(`rebase.actions.${a}`),
          checked: list[i]?.action === a,
          keys: { label: Object.keys(ACTION_KEYS).find((k) => ACTION_KEYS[k] === a)!.toUpperCase(), aria: Object.keys(ACTION_KEYS).find((k) => ACTION_KEYS[k] === a)!.toUpperCase() },
          onClick: () => {
            setActions(picked.has(list[i]?.sha) ? list.flatMap((r, k) => (picked.has(r.sha) ? [k] : [])) : [i], a);
            // Renommer : dans le message ; sinon le focus revient à la liste (ses touches).
            requestAnimationFrame(() => (a === "reword" ? document.getElementById(`rb-msg-${i}`) : listRef.current)?.focus());
          },
        }),
      ),
    );

  const onKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void start();
      return;
    }
    if (!list.length || e.target !== e.currentTarget) return;
    /** Va à la ligne `i` ; avec Maj, la sélection va de l'ancre jusqu'à elle, sinon elle se vide. */
    const go = (i: number) => {
      const k = Math.max(0, Math.min(list.length - 1, i));
      if (e.shiftKey) pickRange(anchor.current, k);
      else {
        anchor.current = k;
        setPicked(new Set());
      }
      setAt(k);
      scrollRow(`rb-${k}`);
    };
    const idx = targets();
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const up = e.key === "ArrowUp";
      const [a, b] = [idx[0], idx[idx.length - 1]];
      // Un bloc suivi se déplace d'un cran : la ligne voisine passe de l'autre côté.
      if (idx.length > 1 && b - a + 1 === idx.length) {
        const [from, to] = up ? [a - 1, b] : [b + 1, a];
        if (from < 0 || from >= list.length) return e.preventDefault();
        if (!canMove(list, from, to) || idx.some((k) => !canMove(list, k, k + (up ? -1 : 1)))) setNotice(t("rebase.segmentLimit"));
        else {
          setNotice(null);
          setRows((rs) => rs && moveRow(rs, from, to));
          setAt(cur + (up ? -1 : 1));
          anchor.current += up ? -1 : 1;
          scrollRow(`rb-${up ? a - 1 : b + 1}`);
        }
      } else if (idx.length > 1) setNotice(t("rebase.blockOnly"));
      else move(cur, cur + (up ? -1 : 1));
    } else if (e.key === "ArrowDown" && !e.altKey) go(cur + 1);
    else if (e.key === "ArrowUp" && !e.altKey) go(cur - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") setPicked(new Set(list.map((r) => r.sha)));
    else if (!e.ctrlKey && !e.altKey && !e.metaKey && ACTION_KEYS[e.key.toLowerCase()]) setActions(idx, ACTION_KEYS[e.key.toLowerCase()]);
    else if (e.key === "Delete") setActions(idx, idx.every((k) => list[k].action === "drop") ? "pick" : "drop");
    else if (e.key === "Enter") document.getElementById(`rb-msg-${cur}`)?.focus();
    else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      const el = document.getElementById(`rb-act-${cur}`);
      if (el) actionMenu(cur, el);
    } else return;
    e.preventDefault();
  };

  const start = async () => {
    if (!rows || problem || running) return;
    const steps = rows.map((r, i) => ({ sha: r.sha, action: r.action, message: stepMessage(rows, i) }));
    const ok = await useOps.getState().interactiveRebase(path, base, onto, steps, pushed);
    if (ok) close(path);
  };

  return (
    <section ref={sectionRef} className="pull-view rebase-view" aria-label={t("rebase.label")}>
      <header className="diff-head">
        <BackButton onClick={() => void back()} />
        <span className="pull-view-title">{t(onto ? "rebase.titleOnto" : "rebase.title", { branch, base: label })}</span>
      </header>
      {rows && rows.length > 0 && <p className="muted reflog-hint rebase-hint">{t("rebase.keys")}</p>}
      {rows && rows.length > 0 && merges && <p className="muted reflog-hint rebase-hint">{t("rebase.mergesKeys")}</p>}
      {error && <RetryNotice error={error} onRetry={() => setReload((n) => n + 1)} />}
      {!rows ? (
        !error && <p className="muted pull-pad">{t("details.loading")}</p>
      ) : rows.length === 0 ? (
        <p className="muted pull-pad">{t("rebase.empty")}</p>
      ) : (
        <>
          <ul
            ref={listRef}
            className="rebase-list"
            role="listbox"
            tabIndex={0}
            aria-label={t("rebase.list")}
            aria-multiselectable="true"
            aria-activedescendant={`rb-${cur}`}
            onKeyDown={onKeyDown}
          >
            {rows.map((r, i) => {
              const into = r.action === "squash" || r.action === "fixup" ? squashTarget(rows, i) : null;
              const mergedBy = mergeOf(rows, i);
              // Commits qui s'y fondent : le message du commit réuni se voit et se modifie ici.
              const group = followers(rows, i);
              const text = r.action === "reword" || group.length > 0;
              const chosen = picked.size ? picked.has(r.sha) : i === cur;
              return (
              <li
                key={r.sha}
                id={`rb-${i}`}
                role="option"
                aria-selected={chosen}
                aria-label={`${r.subject}, ${t(`rebase.actions.${r.action}`)}`}
                aria-description={[r.merge && t("rebase.mergeRow"), mergedBy && t("rebase.side", { sha: mergedBy.sha.slice(0, 7) }), into && t("rebase.into", { sha: into.sha.slice(0, 7) }), r.pushed && t("rebase.pushed"), r.sha.slice(0, 7), when(r.time)].filter(Boolean).join(", ")}
                className={["rebase-row", `act-${r.action}`, r.side && "side", r.merge && "merge", chosen && "on", i === cur && "active", dragging === i && "dragging"].filter(Boolean).join(" ")}
                onPointerDown={(e) => startRowDrag(e, i)}
                onClick={(e) => {
                  // Maj+clic : de l'ancre à cette ligne ; Ctrl+clic : ajoutée ou retirée.
                  if (e.shiftKey) pickRange(anchor.current, i);
                  else if (e.ctrlKey || e.metaKey) {
                    const next = new Set(picked.size ? picked : [list[cur].sha]);
                    if (next.has(r.sha)) next.delete(r.sha);
                    else next.add(r.sha);
                    setPicked(next);
                    anchor.current = i;
                  } else {
                    setPicked(new Set());
                    anchor.current = i;
                  }
                  setAt(i);
                }}
              >
                <span className="rebase-grip" aria-hidden="true">
                  ⋮⋮
                </span>
                <button
                  type="button"
                  id={`rb-act-${i}`}
                  tabIndex={-1}
                  className={`rebase-action act-${r.action}`}
                  aria-haspopup="menu"
                  title={r.merge ? t("rebase.mergeOnly") : t("rebase.actionHint")}
                  // Le focus reste sur la liste : ses touches (P, R, S, F, D…) marchent encore.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    // Sur une ligne de la sélection : l'action vaut pour toute la sélection.
                    if (!picked.has(r.sha)) setPicked(new Set());
                    setAt(i);
                    actionMenu(i, e.currentTarget);
                  }}
                >
                  <span className="rebase-action-label">{t(`rebase.actions.${r.action}`)}</span>
                  <Icon name="chevron" size={10} />
                </button>
                {/* « Modifier » : le rebase s'arrêtera sur ce commit (dit en clair, pas seulement par la couleur). */}
                {r.action === "edit" && (
                  <span className="rebase-stop" aria-hidden="true">
                    {t("rebase.stopsHere")}
                  </span>
                )}
                <span className="rebase-main">
                  {text ? (
                    <>
                    <textarea
                      id={`rb-msg-${i}`}
                      className="pf-input rebase-message"
                      tabIndex={-1}
                      rows={Math.min(6, Math.max(1, (group.length ? (r.groupMessage ?? proposedMessage(rows, i)) : r.message).split("\n").length))}
                      value={group.length ? (r.groupMessage ?? proposedMessage(rows, i)) : r.message}
                      aria-label={group.length ? t("rebase.groupMessage", { subject: r.subject, count: group.length }) : t("rebase.newMessage", { subject: r.subject })}
                      onChange={(e) => {
                        const v = e.target.value;
                        setRows((rs) => rs && rs.map((x, k) => (k === i ? (group.length ? { ...x, groupMessage: v } : { ...x, message: v }) : x)));
                      }}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          void start();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          listRef.current?.focus();
                        }
                      }}
                    />
                    {group.length > 0 && (
                      <span className="muted rebase-into">
                        {t("rebase.groupHint", { count: group.length })}
                        {r.groupMessage != null && r.groupMessage !== proposedMessage(rows, i) && (
                          <>
                            {" · "}
                            <button
                              type="button"
                              className="link"
                              tabIndex={-1}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setRows((rs) => rs && rs.map((x, k) => (k === i ? { ...x, groupMessage: null } : x)))}
                            >
                              {t("rebase.groupReset")}
                            </button>
                          </>
                        )}
                      </span>
                    )}
                    </>
                  ) : (
                    <span className="rebase-subject" title={r.original}>
                      {r.merge && (
                        <span className="rebase-merge-mark" aria-hidden="true">
                          <Icon name="merge" size={12} />
                        </span>
                      )}
                      {r.subject}
                    </span>
                  )}
                  {into && <span className="muted rebase-into">{t("rebase.into", { sha: into.sha.slice(0, 7) })}</span>}
                </span>
                {r.pushed && <span className="rebase-pushed" title={t("rebase.pushedHint")}>{t("rebase.pushed")}</span>}
                <span className="mono muted reflog-sha">{r.sha.slice(0, 7)}</span>
                <span className="muted reflog-time" title={full(r.time)}>
                  {when(r.time)}
                </span>
              </li>
              );
            })}
          </ul>
          <footer className="conflict-foot rebase-foot">
            {notice && (
              <span className="rebase-notice" role="status">
                {notice}
              </span>
            )}
            <span className="muted rebase-summary" role="status">
              {[
                t("rebase.count", { count: rows.length }),
                sum.moved ? t("rebase.moved", { count: sum.moved }) : null,
                sum.reword ? t("rebase.reworded", { count: sum.reword }) : null,
                sum.edit ? t("rebase.edited", { count: sum.edit }) : null,
                sum.squash ? t("rebase.squashed", { count: sum.squash }) : null,
                sum.drop ? t("rebase.dropped", { count: sum.drop }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {identity && (
              <span className="muted rebase-as" title={t("rebase.asHint")}>
                {t(identity.sign ? "rebase.asSigned" : "rebase.as", { name: identity.name, email: identity.email, sign: (identity.sign ?? "").toUpperCase() })}
              </span>
            )}
            {pushed && !problem && <span className="rebase-warn">{t("rebase.pushedWarn")}</span>}
            {problem && (
              <span id="rebase-why" className="dialog-why">
                {t(problem)}
              </span>
            )}
            <button className="btn sm" onClick={() => void back()}>
              {t("conflict.cancel")}
            </button>
            <button className="btn sm primary" disabled={!!problem || running} aria-describedby={problem ? "rebase-why" : undefined} aria-keyshortcuts="Control+Enter" title={t("rebase.startHint")} onClick={() => void start()}>
              {t("rebase.start")}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
