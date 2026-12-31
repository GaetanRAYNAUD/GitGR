// « Travail perdu », ouvert à la place du graphe (palette, en-tête du reflog, section Stashes) :
// les stashes retirés de la pile et les commits qu'aucune branche ne tient plus.
//
// Souris : clic = détails et fichiers à droite ; double-clic = récupérer ; clic droit = actions.
// Clavier : une seule tabulation, ↑ / ↓ (les détails suivent), Maj+Entrée = récupérer, Maj+F10 /
// touche Menu = actions. Un commit se récupère par une branche ; un stash revient dans la pile.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { stashLabel } from "../../lib/stashes";
import type { LostEntry } from "../../lib/types";
import { fingerprint, useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { useLostView } from "../../store/range";
import { type MenuItem, openContextMenu, useContextMenu } from "../ContextMenu";
import { useEscape, useReturnFocus } from "./DiffBody";
import { BackButton } from "./DiffView";
import { commitMenu } from "./menus";
import { listKeys, RetryNotice, scrollRow, useCommitWhen } from "./viewKit";

/** Lignes renvoyées au plus (`MAX`, src-tauri/src/lost.rs). */
const MAX = 500;

export function LostView({ path }: { path: string }) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const returnFocus = useReturnFocus(sectionRef);
  const close = useLostView((s) => s.close);
  const back = useCallback(() => {
    returnFocus();
    close(path);
  }, [close, path, returnFocus]);
  useEscape(back);
  const refs = useGraph((s) => s.graphs[path]?.refs ?? null);
  // Les refs sont relues à chaque fichier modifié ; la base d'objets, seulement quand elles bougent.
  const version = useMemo(() => refs && `${fingerprint(refs)}|${refs.stashes}`, [refs]);
  const running = useOps((s) => !!s.running[path]);
  const [entries, setEntries] = useState<LostEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  /** Commits réécrits par un amend ou un rebase : montrés à la demande. */
  const [rewritten, setRewritten] = useState(false);
  /** Au retour d'un diff, la vue est remontée : la ligne dont le contenu est à droite reste active. */
  const [active, setActive] = useState<string | null>(() => useGraph.getState().graphs[path]?.selected ?? null);
  const opened = useRef(false);
  const { when, full } = useCommitWhen();

  // Relu quand les refs ou la pile changent : ce qui est récupéré quitte la liste.
  useEffect(() => {
    let live = true;
    api.lostWork(path).then(
      (list) => {
        if (!live) return;
        const selected = useGraph.getState().graphs[path]?.selected;
        if (!opened.current && list.some((e) => e.rewritten && e.sha === selected)) setRewritten(true);
        opened.current = true;
        setEntries(list);
        setError(null);
      },
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [path, version, reload]);

  const hidden = (entries ?? []).reduce((n, e) => n + (e.rewritten ? e.commits : 0), 0);
  const list = (entries ?? []).filter((e) => rewritten || !e.rewritten);
  const found = list.findIndex((e) => e.sha === active);
  // Ligne récupérée : celle qui prend sa place.
  const last = useRef(0);
  const at = found >= 0 ? found : Math.max(0, Math.min(last.current, list.length - 1));
  useEffect(() => {
    last.current = at;
  }, [at]);
  const current = list[at];

  const focused = useRef(false);
  useEffect(() => {
    if (list.length && !focused.current) {
      focused.current = true;
      listRef.current?.focus({ preventScroll: true });
      if (found > 0) scrollRow(`lost-${found}`);
    }
  }, [list.length, found]);

  const name = (e: LostEntry) => (e.stash ? stashLabel(e.message).text : e.message);
  const pick = (e: LostEntry) => {
    setActive(e.sha);
    useLostView.getState().pick(path, e.stash ? { sha: e.sha, base: e.base, message: e.message, time: e.time } : null);
    useGraph.getState().select(path, e.sha);
  };
  // Le bouton, la ligne active et le panneau de droite parlent du même travail : à l'ouverture, et
  // quand la ligne active quitte la liste (récupérée, masquée).
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const currentRef = useRef(current);
  currentRef.current = current;
  useEffect(() => {
    const e = currentRef.current;
    if (e && useGraph.getState().graphs[path]?.selected !== e.sha) pickRef.current(e);
  }, [path, current?.sha]);
  // Plus rien dans la liste : le focus ne se perd pas.
  const emptied = !!entries && list.length === 0;
  useEffect(() => {
    if (emptied && focused.current) sectionRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [emptied]);
  const go = (i: number) => {
    if (!list[i]) return;
    pick(list[i]);
    scrollRow(`lost-${i}`);
  };
  const recover = (e: LostEntry) => {
    if (running) return;
    const ops = useOps.getState();
    if (e.stash) void ops.recoverStash(path, e.sha, name(e));
    else void ops.newBranch(path, e.sha, e.sha.slice(0, 7), t("lost.branchName", { sha: e.sha.slice(0, 7) }), false);
  };
  const items = (e: LostEntry): MenuItem[] =>
    e.stash
      ? [
          { label: t("lost.toStashes"), disabled: running, onClick: () => recover(e) },
          { label: t("stashes.branch"), disabled: running, onClick: () => void useOps.getState().stashBranch(path, e.sha, name(e), true) },
        ]
      : [{ label: t("lost.recover"), disabled: running, onClick: () => recover(e) }, "sep", ...commitMenu(t, path, e.sha, refs)];
  const onKeyDown = listKeys(list.length, at, {
    go,
    enter: (shift) => (shift ? recover(current) : go(at)),
    menu: () => {
      pick(current);
      const box = document.getElementById(`lost-${at}`)?.getBoundingClientRect();
      if (box) useContextMenu.getState().open(box.left + 12, box.bottom, items(current));
    },
  });
  const busy = running ? t("repo.busy") : undefined;

  return (
    <section ref={sectionRef} className="pull-view reflog-view lost-view" aria-label={t("lost.title")}>
      <header className="diff-head">
        <BackButton onClick={back} />
        <span className="pull-view-title">{t("lost.title")}</span>
        {current && (
          <button type="button" className="btn sm primary lost-recover" aria-disabled={running || undefined} aria-description={busy ?? name(current)} title={busy ?? name(current)} onClick={() => recover(current)}>
            {t(current.stash ? "lost.toStashes" : "lost.recover")}
          </button>
        )}
      </header>
      <p className="muted reflog-hint" title={t("lost.keys")}>
        {t("lost.keys")}
      </p>
      <p className="details-note muted lost-note">
        {t("lost.about")}
        {(entries?.length ?? 0) >= MAX && ` ${t("lost.capped", { count: MAX })}`}
      </p>
      {hidden > 0 && (
        <p className="details-note muted lost-note">
          {t(rewritten ? "lost.rewrittenShown" : "lost.rewrittenNote", { count: hidden })}{" "}
          <button type="button" className="link" onClick={() => setRewritten(!rewritten)}>
            {t(rewritten ? "lost.hide" : "lost.show")}
          </button>
        </p>
      )}
      {error && <RetryNotice error={error} onRetry={() => setReload((n) => n + 1)} />}
      {!entries ? (
        !error && (
          <p className="muted pull-pad" role="status">
            {t("lost.loading")}
          </p>
        )
      ) : list.length === 0 ? (
        <p className="muted pull-pad" role="status">
          {t(hidden > 0 ? "lost.onlyRewritten" : "lost.empty")}
        </p>
      ) : (
        <ul ref={listRef} className="reflog-list lost-list" role="listbox" tabIndex={0} aria-label={t("lost.title")} aria-activedescendant={`lost-${at}`} onKeyDown={onKeyDown}>
          {list.map((e, i) => {
            const kind = t(e.stash ? "lost.stash" : "lost.commit");
            const count = e.commits > 1 ? t("lost.count", { count: e.commits - 1 }) : null;
            const { branch } = stashLabel(e.stash ? e.message : "");
            const tags = [count, e.rewritten ? t("lost.rewritten") : null, branch ? t("stashes.onBranch", { branch }) : null].filter((x): x is string => !!x);
            return (
              <li
                key={e.sha}
                id={`lost-${i}`}
                role="option"
                aria-selected={i === at}
                aria-label={name(e)}
                aria-description={[kind, ...tags, e.author, e.sha.slice(0, 7), when(e.time)].join(", ")}
                className={i === at ? "reflog-row on active" : "reflog-row"}
                onClick={() => pick(e)}
                onDoubleClick={() => recover(e)}
                onContextMenu={(ev) => {
                  pick(e);
                  openContextMenu(ev, items(e));
                }}
              >
                <span className="reflog-action">{kind}</span>
                <span className="lost-name">
                  <span className="lost-subject" title={e.message}>
                    {name(e)}
                  </span>
                  {tags.map((tag) => (
                    <span key={tag} className="muted lost-tag" title={tag === count ? t("lost.countHint", { count: e.commits }) : tag}>
                      {tag}
                    </span>
                  ))}
                </span>
                <span className="muted lost-author" title={e.author}>
                  {e.author}
                </span>
                <span className="mono muted reflog-sha">{e.sha.slice(0, 7)}</span>
                <span className="muted reflog-time" title={full(e.time)}>
                  {when(e.time)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
