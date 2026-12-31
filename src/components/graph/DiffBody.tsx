// Corps d'un diff (partagé par le diff d'un commit et celui de la copie de travail) :
// états de chargement / erreur, hunks en une colonne (inline) ou côte à côte (split),
// actions par bloc et sélection de lignes. Au clavier, une grille à une seule tabulation :
// une ligne active que les flèches déplacent (F7 : bloc suivant).

import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { linePositions, noteKey, type LineAt } from "../../lib/diffPos";
import { errorMessage } from "../../lib/errors";
import { clamp, DIFF_LN_W as LN_W, diffSplitBounds, LAYOUT, useLayoutValue } from "../../lib/layout";
import type { DiffLine, DiffViewSetting, FileDiff, Hunk, LineRef } from "../../lib/types";
import { DIFF_WORD_BUDGET, hunkItems, hunkWordDiffs, type Segment } from "../../lib/wordDiff";
import { useApp } from "../../store/app";
import { type MenuItem, openContextMenu, useContextMenu } from "../ContextMenu";
import { Icon } from "../Icon";
import { Splitter } from "../Splitter";
import { type BlameSource, MARGIN_W, useBlameMargin } from "./BlameMargin";
import { codeText, copyPatch, linesPatch, type PatchFile } from "../../lib/patch";
import { SubmoduleDiff } from "./SubmoduleDiff";
import { BinaryPreview, type BinarySides } from "./BinaryPreview";
import { pressed, useShortcuts } from "../../lib/useShortcut";

/** Clé d'une ligne sélectionnée : `hunk:ligne`. */
export const lineKey = (hunk: number, line: number) => `${hunk}:${line}`;

/** Ordre d'affichage de deux lignes d'un diff (bloc, puis rang dans le bloc). */
export const compareLines = (a: LineRef, b: LineRef) => a.hunk - b.hunk || a.line - b.line;

/** Échap ferme le diff ou la vue (les menus ouverts consomment Échap avant, cf. useDismiss),
 *  sauf pendant une saisie : un commentaire commencé n'est pas perdu. */
export function useEscape(onEscape: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onEscape();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEscape]);
}

/** À la fermeture d'une vue qui avait le focus, le rend à l'élément qui l'avait avant d'y
 *  entrer (la ligne du fichier dans la liste), au lieu de le laisser tomber sur le graphe. */
export function useReturnFocus(ref: RefObject<HTMLElement | null>) {
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const a = document.activeElement;
    if (a instanceof HTMLElement && a !== document.body && !ref.current?.contains(a)) last.current = a;
    const onIn = (e: FocusEvent) => {
      const el = e.target;
      // Une confirmation ou un menu passent : on garde l'élément d'avant.
      if (el instanceof HTMLElement && !ref.current?.contains(el) && !el.closest('[role="dialog"], [role="alertdialog"], [role="menu"]'))
        last.current = el;
    };
    document.addEventListener("focusin", onIn);
    return () => document.removeEventListener("focusin", onIn);
  }, [ref]);
  return useCallback(() => {
    const a = document.activeElement;
    const inside = !a || a === document.body || !!ref.current?.contains(a);
    if (inside && last.current?.isConnected) last.current.focus();
  }, [ref]);
}

let annotateToggles = 0;
function onAnnotateKey(e: KeyboardEvent) {
  if (!pressed(e, "diffBlame")) return;
  e.preventDefault();
  const s = useApp.getState();
  s.updateSettings({ diffBlame: !s.settings.diffBlame });
}

/** Bascule « Annoter » (marge de blame, Ctrl+Alt+B par défaut), mémorisée dans les réglages ; à placer
 *  dans un groupe `.view-toggle`. */
export function AnnotateToggle() {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const annotate = useApp((s) => !!s.settings.diffBlame);
  const update = useApp((s) => s.updateSettings);
  useEffect(() => {
    // Un seul écouteur, même si deux bascules sont montées (sinon Ctrl+Alt+B s'annulerait).
    if (annotateToggles++ === 0) window.addEventListener("keydown", onAnnotateKey);
    return () => {
      if (--annotateToggles === 0) window.removeEventListener("keydown", onAnnotateKey);
    };
  }, []);
  return (
    <button
      className={annotate ? "on" : undefined}
      aria-pressed={annotate}
      aria-label={t("diff.blame")}
      title={`${t("diff.blame")} (${shortcut.label("diffBlame")})`}
      aria-keyshortcuts={shortcut.aria("diffBlame")}
      onClick={() => update({ diffBlame: !annotate })}
    >
      <Icon name="user" size={14} />
    </button>
  );
}

/** Un diff de texte (ou encore en chargement) : les bascules et « Copier le code » ont un sens ;
 *  pas pour un fichier binaire (LFS compris) ni un submodule. */
export const isTextDiff = (data?: FileDiff | null) => !data || (!data.binary && !data.submodule);

/** Bouton d'en-tête : le code de la version montrée (le patch est au clic droit du fichier). */
export function CopyCodeButton({ file, data }: { file: PatchFile; data?: FileDiff | null }) {
  const { t } = useTranslation();
  const usable = !!data && !data.binary && data.hunks.length > 0;
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={t("patch.copyCode")}
      title={usable ? t("patch.copyCodeHint") : t("details.nothing")}
      aria-disabled={!usable}
      onClick={() => usable && void copyPatch(t, codeText(data!), t("patch.codeCopied", { file: file.path }))}
    >
      <Icon name="copy" size={14} />
    </button>
  );
}

/** Bascules du diff, mémorisées dans les réglages : marge de blame (Ctrl+Alt+B), fichier
 *  entier, sans les espaces, et en ligne / côte à côte. */
export function DiffViewToggle() {
  const { t } = useTranslation();
  const view = useApp((s) => s.settings.diffView ?? "inline");
  const ignoreWs = useApp((s) => !!s.settings.diffIgnoreWs);
  const full = useApp((s) => !!s.settings.diffFull);
  const update = useApp((s) => s.updateSettings);
  const options: DiffViewSetting[] = ["inline", "split"];
  return (
    <span className="diff-tools">
      <span className="view-toggle">
        <AnnotateToggle />
        <button className={full ? "on" : undefined} aria-pressed={full} aria-label={t("diff.full")} title={t("diff.full")} onClick={() => update({ diffFull: !full })}>
          <Icon name="file" size={14} />
        </button>
        <button
          className={ignoreWs ? "on" : undefined}
          aria-pressed={ignoreWs}
          aria-label={t("diff.ignoreWs")}
          title={t("diff.ignoreWs")}
          onClick={() => update({ diffIgnoreWs: !ignoreWs })}
        >
          <Icon name="whitespace" size={14} />
        </button>
      </span>
      <div className="view-toggle" role="group" aria-label={t("diff.view")}>
        {options.map((o) => (
          <button
            key={o}
            className={view === o ? "on" : undefined}
            aria-pressed={view === o}
            aria-label={t(`diff.${o}`)}
            title={t(`diff.${o}`)}
            onClick={() => update({ diffView: o })}
          >
            <Icon name={o} size={14} />
          </button>
        ))}
      </div>
    </span>
  );
}

/** Ne montre son contenu qu'après un court délai : un chargement rapide ne clignote pas. */
function Delayed({ ms, children }: { ms: number; children: ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setOn(true), ms);
    return () => clearTimeout(id);
  }, [ms]);
  return on ? <>{children}</> : null;
}

interface Selection {
  selected: Set<string>;
  /** Clic ou Espace : une ligne ; Maj+clic : la plage depuis la dernière ligne cliquée. */
  toggle: (hunk: number, line: number, range: boolean) => void;
  /** Maj+flèches : les lignes modifiées de `from` à `to`, à la place de la sélection. */
  extend: (from: LineRef, to: LineRef) => void;
  /** Ctrl+A : toutes les lignes modifiées. */
  all: () => void;
}

interface Props {
  data?: FileDiff;
  error?: string;
  /** Boutons affichés dans l'en-tête de chaque bloc. */
  hunkActions?: (hunk: number) => ReactNode;
  /** Sélection de lignes modifiées (copie de travail). */
  selection?: Selection;
  /** Entrée (`apply`) ou Suppr (`discard`) dans la grille, sur la ligne active. */
  onKeyAction?: (action: "apply" | "discard", at: LineRef) => void;
  /** Bouton « Réessayer » sous une erreur. */
  onRetry?: () => void;
  /** Change avec le fichier affiché : la ligne active repart du début. */
  resetKey?: string;
  /** Fichier et version de droite, pour la marge de blame (« Annoter »). */
  blame?: BlameSource;
  /** Texte cherché, surligné dans les lignes (recherche dans les modifications). */
  mark?: RegExp | null;
  /** Fichier du diff : active la copie au format patch (bouton de bloc, Ctrl+C). */
  copyAs?: PatchFile;
  /** Contenu affiché sous une ligne (fils de relecture d'une PR / MR), par `noteKey` : côté
   *  nouvelle version (`new:12`), ou ancienne pour une ligne supprimée (`old:7`). */
  notes?: Map<string, ReactNode>;
  /** Versions à montrer pour un fichier binaire (aperçu des images, tailles). */
  binarySides?: BinarySides;
  /** Éléments en tête du menu d'une ligne (clic droit sur son numéro ou son code, Maj+F10 sur la
   *  ligne active), pour la ligne `at` (ses numéros et positions dans les deux versions), `ref`
   *  (bloc et rang), et `inText` : les lignes que couvre le texte sélectionné à la souris, si le
   *  clic droit est dans cette sélection. */
  lineMenu?: (at: LineAt | undefined, ref: LineRef, inText: LineRef[]) => MenuItem[];
  /** Commenter une ligne (relecture d'une PR / MR) : « + » au survol de son numéro, touche C sur
   *  la ligne active. */
  onComment?: (at: LineAt) => void;
  /** Ouvrir le fichier dans l'éditeur (bouton sous un diff tronqué, trop long). */
  onOpenEditor?: () => void;
}

/** Une ligne repérée par sa position dans le hunk (pour la sélection). */
interface Indexed {
  l: DiffLine;
  i: number;
}

/** Lignes côte à côte : contexte des deux côtés, et dans chaque groupe de changements les
 *  suppressions (à gauche) appariées aux ajouts (à droite) dans l'ordre — les mêmes paires
 *  que la comparaison mot à mot (`hunkItems`). */
export function splitRows(h: Hunk): { left?: Indexed; right?: Indexed }[] {
  const at = (i: number | undefined): Indexed | undefined => (i === undefined ? undefined : { l: h.lines[i], i });
  return hunkItems(h).flatMap((item) => {
    if ("context" in item) return [{ left: at(item.context), right: at(item.context) }];
    return Array.from({ length: Math.max(item.dels.length, item.adds.length) }, (_, k) => ({
      left: at(item.dels[k]),
      right: at(item.adds[k]),
    }));
  });
}

/** Toutes les lignes, dans l'ordre d'affichage en ligne (celui de la navigation au clavier). */
export function lineOrder(data: FileDiff | undefined): LineRef[] {
  const out: LineRef[] = [];
  data?.hunks.forEach((h, hunk) => h.lines.forEach((_, line) => out.push({ hunk, line })));
  return out;
}

/** Ligne visée par F7 (bloc suivant) ou Maj+F7 (précédent) : la première ligne modifiée du
 *  bloc, `-1` s'il n'y en a pas. Maj+F7 au milieu d'un bloc revient d'abord à son début. */
export function hunkJump(data: FileDiff, order: LineRef[], cur: number, back: boolean): number {
  const firstChange = (hunk: number) => {
    const h = data.hunks[hunk];
    const line = Math.max(0, h.lines.findIndex((l) => l.kind !== " "));
    return order.findIndex((r) => r.hunk === hunk && r.line === line);
  };
  const at = order[cur];
  if (!at) return order.length ? firstChange(0) : -1;
  if (!back) return at.hunk + 1 < data.hunks.length ? firstChange(at.hunk + 1) : -1;
  const start = firstChange(at.hunk);
  if (cur > start) return start;
  return at.hunk > 0 ? firstChange(at.hunk - 1) : -1;
}

function HunkHeader({
  h,
  hi,
  cols,
  id,
  item,
  hunkActions,
  onCopy,
}: {
  h: Hunk;
  hi: number;
  cols: number;
  id: string;
  /** Clé de la rangée (mesure des hauteurs du diff virtualisé). */
  item: string;
  hunkActions?: (hunk: number) => ReactNode;
  onCopy?: (hunk: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <tr className="diff-hunk" id={id} role="row" data-item={item}>
      <td colSpan={cols} role="gridcell">
        <div className="hunk-head">
          <span className="hunk-title">{h.header}</span>
          {(hunkActions || onCopy) && (
            <span className="hunk-actions">
              {/* Hors tabulation, comme les autres boutons du bloc : Ctrl+C dans la grille. */}
              {onCopy && (
                <button className="mini" tabIndex={-1} title={`${t("patch.copyHunkCode")} (Ctrl+C)`} onClick={() => onCopy(hi)}>
                  {t("patch.copy")}
                </button>
              )}
              {hunkActions?.(hi)}
            </span>
          )}
        </div>
      </td>
    </tr>
  );
}

/** Le code d'une sélection de texte dans la grille du diff : une ligne par rangée, sans numéros,
 *  signes, textes pour lecteur d'écran, en-têtes de blocs ni notes. Côte à côte : le côté où
 *  commence la sélection. */
export function selectedCode(range: Range, split: boolean): string {
  const frag = range.cloneContents();
  frag.querySelectorAll(".visually-hidden, .sign, .no-eol, .ln, .ann, button").forEach((n) => n.remove());
  const rows = [...frag.querySelectorAll("tr")];
  if (!rows.length) return frag.textContent ?? "";
  let col = 0;
  if (split) {
    const start = range.startContainer;
    const td = (start instanceof Element ? start : start.parentElement)?.closest("td");
    const cells = [...(td?.closest("tr")?.querySelectorAll("td.code") ?? [])];
    const k = td ? cells.findIndex((c) => c === td || !!(td.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING)) : -1;
    // Après la dernière cellule de code : le côté droit. Rangée sans code (en-tête de bloc,
    // note) : le côté gauche.
    col = k < 0 ? Math.max(cells.length - 1, 0) : k;
  }
  const lines: string[] = [];
  rows.forEach((r, i) => {
    if (r.classList.contains("diff-hunk") || r.classList.contains("diff-note")) return;
    const cells = [...r.querySelectorAll("td.code")];
    if (!cells.length) return;
    // Côte à côte, la première rangée (coupée) commence au côté choisi ; la dernière s'arrête
    // où finit la sélection : sans sa cellule de droite, rien de ce côté.
    let c = cells[0];
    if (split && i > 0) {
      if (cells.length > col) c = cells[col];
      else return;
    }
    if (!c || c.classList.contains("empty")) return;
    lines.push(c.textContent ?? "");
  });
  return lines.join("\n");
}

/** Positions `[début, fin)` des correspondances de `mark` (expression globale) dans `text`. */
export function markRanges(text: string, mark: RegExp | null | undefined): [number, number][] {
  if (!mark || !text) return [];
  const out: [number, number][] = [];
  mark.lastIndex = 0;
  for (let m = mark.exec(text); m; m = mark.exec(text)) {
    // Une correspondance vide n'avance pas : on saute d'un caractère.
    if (!m[0]) mark.lastIndex++;
    else out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** Texte d'une ligne, avec les parties modifiées surlignées quand on les connaît, et le texte
 *  cherché marqué — sur la ligne entière, même à cheval sur un mot modifié. */
function LineText({ segments, text, mark }: { segments?: Segment[]; text: string; mark?: RegExp | null }) {
  const ranges = markRanges(text, mark);
  if (!segments && !ranges.length) return <>{text}</>;
  const segs = segments ?? [{ text, changed: false }];
  // Coupures : bords des segments et des correspondances.
  const out: ReactNode[] = [];
  let at = 0;
  segs.forEach((seg, k) => {
    const end = at + seg.text.length;
    const cuts = new Set([at, end]);
    for (const [s, e] of ranges) {
      if (s > at && s < end) cuts.add(s);
      if (e > at && e < end) cuts.add(e);
    }
    const points = [...cuts].sort((a, b) => a - b);
    const parts: ReactNode[] = [];
    for (let p = 0; p < points.length - 1; p++) {
      const [s, e] = [points[p], points[p + 1]];
      const piece = text.slice(s, e);
      const hit = ranges.some(([rs, re]) => s >= rs && e <= re);
      parts.push(
        hit ? (
          <mark key={s} className="diff-find">
            {piece}
          </mark>
        ) : (
          <Fragment key={s}>{piece}</Fragment>
        ),
      );
    }
    out.push(
      seg.changed ? (
        <span key={k} className="hl">
          {parts}
        </span>
      ) : (
        <Fragment key={k}>{parts}</Fragment>
      ),
    );
    at = end;
  });
  return <>{out}</>;
}

const PAGE = 20;

/** Au-delà de ce nombre de lignes, seules les rangées proches de la vue sont rendues (des
 *  milliers de rangées figent la fenêtre) ; en dessous, tout est rendu. */
export const VIRTUAL_FROM = 1500;
/** Marge rendue au-dessus et au-dessous de la vue (px), pour un défilement sans trou. */
const OVERSCAN = 800;
/** Hauteur supposée d'une rangée pas encore mesurée (px). */
const ROW_GUESS = 20;

/** Une rangée du diff : l'en-tête d'un bloc, une ligne (en ligne : `line`, son rang dans le
 *  bloc) ou une rangée côte à côte (`row`, son rang dans `splitRows`). Ses notes la suivent. */
export interface DiffItem {
  hunk: number;
  line?: number;
  row?: number;
}

/** Rangées dans l'ordre d'affichage, et le rang de chaque ligne (`hunk:line`) et en-tête
 *  (`h<hunk>`) parmi elles. */
export function diffItems(
  data: FileDiff | undefined,
  split: { left?: Indexed; right?: Indexed }[][] | null,
): { items: DiffItem[]; index: Map<string, number> } {
  const items: DiffItem[] = [];
  const index = new Map<string, number>();
  data?.hunks.forEach((h, hunk) => {
    index.set(`h${hunk}`, items.length);
    items.push({ hunk });
    if (split)
      split[hunk].forEach((r, row) => {
        for (const x of [r.left, r.right]) if (x && !index.has(lineKey(hunk, x.i))) index.set(lineKey(hunk, x.i), items.length);
        items.push({ hunk, row });
      });
    else
      h.lines.forEach((_, line) => {
        index.set(lineKey(hunk, line), items.length);
        items.push({ hunk, line });
      });
  });
  return { items, index };
}

/** Rang de la première rangée dont le bas dépasse `y` (la dernière au-delà) ; `tops` : haut de
 *  chaque rangée, puis le bas de la dernière. */
export function rowAt(tops: ArrayLike<number>, y: number): number {
  let [lo, hi] = [0, Math.max(0, tops.length - 2)];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid + 1] <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function DiffBody({ data, error, hunkActions, selection, onKeyAction, onRetry, resetKey, blame, mark, copyAs, binarySides, notes, lineMenu, onComment, onOpenEditor }: Props) {
  const { t } = useTranslation();
  const shortcut = useShortcuts();
  const uid = useId();
  const mode = useApp((s) => s.settings.diffView ?? "inline");
  const ignoreWs = useApp((s) => !!s.settings.diffIgnoreWs);
  const annotate = useApp((s) => !!s.settings.diffBlame);
  const update = useApp((s) => s.updateSettings);
  const margin = useBlameMargin(blame);
  // Côte à côte : part de la largeur donnée au texte de gauche (absente = moitié-moitié).
  const saved = useLayoutValue(LAYOUT.diffSplit);
  const setLayout = useApp((s) => s.setLayout);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  // Largeur de la table côte à côte : la part enregistrée est rebornée si la fenêtre rétrécit.
  const [wrapW, setWrapW] = useState(0);
  const hasWrap = mode === "split" && !!data && !error && !data.binary && data.hunks.length > 0;
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!hasWrap || !el) return;
    const ro = new ResizeObserver(() => setWrapW(el.clientWidth));
    ro.observe(el);
    setWrapW(el.clientWidth);
    return () => ro.disconnect();
  }, [hasWrap]);
  // Largeur de la marge de blame, retirée de la place des deux versions.
  const annW = margin ? MARGIN_W : 0;
  const ratio = saved === undefined ? undefined : clamp(saved, diffSplitBounds(Math.max(0, wrapW - annW)));
  // Mots réellement modifiés dans chaque ligne changée (suppression ↔ ajout appariés).
  const words = useMemo(() => {
    const budget = { left: DIFF_WORD_BUDGET };
    return data?.hunks.map((h) => hunkWordDiffs(h, budget)) ?? [];
  }, [data]);

  const order = useMemo(() => lineOrder(data), [data]);
  // Numéros et positions de chaque ligne (menu des numéros, commentaires de relecture).
  const positions = useMemo(() => data?.hunks.map(linePositions) ?? [], [data]);
  const splitMode = mode === "split";
  const splitList = useMemo(() => (splitMode ? (data?.hunks.map(splitRows) ?? []) : null), [data, splitMode]);
  const { items, index: itemIndex } = useMemo(() => diffItems(data, splitList), [data, splitList]);
  const total = useMemo(() => data?.hunks.reduce((n, h) => n + h.lines.length, 0) ?? 0, [data]);
  const virtual = !!data && !data.binary && total > VIRTUAL_FROM;
  // Hauteur mesurée de chaque rangée rendue (avec ses notes), par clé ; `measured` relance le
  // calcul des positions quand elle change. Une rangée jamais rendue vaut la moyenne mesurée.
  const heights = useRef(new Map<string, number>());
  const guess = useRef(ROW_GUESS);
  const [measured, setMeasured] = useState(0);
  const itemKey = (it: DiffItem) => `${splitMode ? "s" : "i"}${it.hunk}:${it.line ?? it.row ?? "h"}`;
  /** Diff et mode des hauteurs mesurées : un autre fichier ou mode les oublie. */
  const heightsOf = useRef<{ data?: FileDiff; split: boolean }>({ split: false });
  const tops = useMemo(() => {
    if (heightsOf.current.data !== data || heightsOf.current.split !== splitMode) {
      heightsOf.current = { data, split: splitMode };
      heights.current = new Map();
      guess.current = ROW_GUESS;
    }
    const out = new Float64Array(items.length + 1);
    if (!virtual) return out;
    items.forEach((it, k) => (out[k + 1] = out[k] + (heights.current.get(itemKey(it)) ?? guess.current)));
    return out;
    // `measured` : nouvelles hauteurs dans `heights`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, virtual, measured, data, splitMode]);
  // Partie visible du diff, en px depuis le haut de la table.
  const [view, setView] = useState({ top: 0, height: 1000 });
  // Ligne active (rang dans `order`), -1 tant que la grille n'a pas eu le focus. Gardée,
  // rebornée, quand le diff change après une indexation : on continue au même endroit.
  const [active, setActive] = useState(-1);
  const anchor = useRef(-1);
  // Anneau de la ligne active : au clavier seulement, pas après un clic.
  const [kbd, setKbd] = useState(false);
  /** Rangée à faire voir après le rendu : l'élément `id`, ou, pas encore rendu (diff
   *  virtualisé), la rangée `item`. */
  const scrollTo = useRef<{ id: string; item: number; head?: boolean; tries?: number } | null>(null);
  // Focus donné par un clic sur une ligne : elle est déjà active, onFocus n'en choisit pas d'autre.
  const pointerFocus = useRef(false);
  /** Ligne prise par le dernier simple clic dans le texte (un double-clic la rend). */
  const textPick = useRef<string | null>(null);
  // Ctrl+A (sans sélection de lignes) : tout le code est sélectionné, Ctrl+C le copie seul. Un
  // diff virtualisé n'a pas toutes ses rangées dans la page : la sélection du navigateur n'irait pas.
  const [allCode, setAllCode] = useState(false);
  useEffect(() => {
    setActive(-1);
    anchor.current = -1;
    setAllCode(false);
  }, [resetKey]);
  useEffect(() => setAllCode(false), [data]);
  const cur = order.length ? Math.min(active, order.length - 1) : -1;

  // Largeur des numéros de ligne (chiffres du plus grand), pour les figer à gauche.
  const lnDigits = useMemo(() => {
    let max = 0;
    for (const h of data?.hunks ?? []) for (const l of h.lines) max = Math.max(max, l.old ?? 0, l.new ?? 0);
    return Math.max(3, String(max).length);
  }, [data]);

  useLayoutEffect(() => {
    const want = scrollTo.current;
    scrollTo.current = null;
    const table = tableRef.current;
    const box = table?.closest<HTMLElement>(".diff-body");
    if (!box || !table || !want) return;
    const el = document.getElementById(want.id);
    const b = box.getBoundingClientRect();
    if (el) {
      const r = (el.closest("tr") ?? el).getBoundingClientRect();
      // En-tête de bloc (F7) : en haut de la vue s'il est dans son dernier tiers, pour voir ses lignes.
      if (r.top < b.top || (want.head && r.bottom > b.bottom - b.height / 3)) box.scrollTop -= b.top - r.top;
      else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
      return;
    }
    // Rangée hors de la partie rendue : sa position estimée ; le défilement la fait rendre, et
    // le rendu suivant la cale exactement (la demande est gardée quelques rendus).
    if (!virtual || want.item < 0 || want.item >= items.length || (want.tries ?? 0) >= 5) return;
    scrollTo.current = { ...want, tries: (want.tries ?? 0) + 1 };
    const at = table.getBoundingClientRect().top - b.top + box.scrollTop;
    const [top, bottom] = [at + tops[want.item], at + tops[want.item + 1]];
    if (top < box.scrollTop || want.head) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  });

  // Diff virtualisé : suit le défilement et la taille de la zone du diff.
  useEffect(() => {
    const table = tableRef.current;
    const box = table?.closest<HTMLElement>(".diff-body");
    if (!virtual || !table) return;
    // Hors d'une zone de diff qui défile : tout est rendu.
    if (!box) return setView({ top: 0, height: Infinity });
    let frame = 0;
    const read = () => {
      frame = 0;
      const at = table.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      const next = { top: box.scrollTop - at, height: box.clientHeight };
      setView((v) => (v.top === next.top && v.height === next.height ? v : next));
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    box.addEventListener("scroll", later, { passive: true });
    const ro = new ResizeObserver(later);
    ro.observe(box);
    return () => {
      box.removeEventListener("scroll", later);
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
    // La table change d'élément avec le mode (en ligne / côte à côte) ; un autre fichier peut
    // arriver à une autre position sans événement de défilement.
  }, [virtual, splitMode, data]);

  // Hauteurs des rangées rendues (une rangée et ses notes) : les positions se corrigent.
  useLayoutEffect(() => {
    const body = tableRef.current?.tBodies[0];
    if (!virtual || !body) return;
    const seen = new Map<string, number>();
    for (const tr of body.querySelectorAll<HTMLElement>("tr[data-item]")) {
      const k = tr.dataset.item!;
      seen.set(k, (seen.get(k) ?? 0) + tr.getBoundingClientRect().height);
    }
    let changed = false;
    let [sum, n] = [0, 0];
    for (const [k, h] of seen) {
      // Hauteur nulle : diff caché (onglet en arrière-plan), rien à apprendre.
      if (h <= 0) continue;
      if (!k.endsWith(":h")) [sum, n] = [sum + h, n + 1];
      if (Math.abs((heights.current.get(k) ?? -1) - h) > 0.5) {
        heights.current.set(k, h);
        changed = true;
      }
    }
    if (n && Math.abs(sum / n - guess.current) > 0.5 && heights.current.size < items.length) {
      guess.current = sum / n;
      changed = true;
    }
    if (changed) setMeasured((m) => m + 1);
  });

  // Texte cherché (recherche dans les modifications) : le diff s'ouvre sur la première ligne
  // ajoutée ou retirée qui le contient, active.
  const markKey = mark ? `${mark.source}/${mark.flags}` : "";
  useEffect(() => {
    if (!mark || !data) return;
    const k = order.findIndex((r) => {
      const l = data.hunks[r.hunk].lines[r.line];
      return l.kind !== " " && markRanges(l.text, mark).length > 0;
    });
    if (k < 0) return;
    setActive(k);
    anchor.current = k;
    scrollTo.current = { id: `${uid}-l${order[k].hunk}-${order[k].line}`, item: itemIndex.get(lineKey(order[k].hunk, order[k].line)) ?? -1 };
    // `mark` est rendu par `markKey` (nouvelle expression à chaque recherche).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, order, markKey, uid, itemIndex]);

  if (error) {
    return (
      <div className="notice error" role="alert">
        <Icon name="alert" />
        <span>{errorMessage(t, error)}</span>
        {onRetry && (
          <button className="btn sm notice-action" onClick={onRetry}>
            {t("graph.retry")}
          </button>
        )}
      </div>
    );
  }
  if (!data)
    return (
      <Delayed ms={200}>
        <p className="muted">{t("diff.loading")}</p>
      </Delayed>
    );
  if (data.submodule) {
    const sub = binarySides?.new?.file ?? binarySides?.old?.file;
    if (binarySides && sub) return <SubmoduleDiff path={binarySides.path} sub={sub} change={data.submodule} />;
    return (
      <p className="muted mono">
        {(data.submodule.from ?? "").slice(0, 7)} → {(data.submodule.to ?? "").slice(0, 7)}
      </p>
    );
  }
  if (data.binary) return binarySides ? <BinaryPreview sides={binarySides} /> : <p className="muted">{t(data.lfs ? "lfs.binary" : "diff.binary")}</p>;
  if (data.hunks.length === 0) {
    if (data.truncated) return <p className="muted">{t("diff.tooBig")}</p>;
    if (ignoreWs)
      return (
        <p className="muted diff-empty">
          {t("diff.onlyWs")}{" "}
          <button className="link" onClick={() => update({ diffIgnoreWs: false })}>
            {t("diff.showWs")}
          </button>
        </p>
      );
    return <p className="muted">{t("diff.empty")}</p>;
  }

  const copyHunk = (hi: number) => {
    if (copyAs) void copyPatch(t, codeText(data, [hi]), t("patch.hunkCodeCopied"));
  };
  const cellId = (hi: number, li: number) => `${uid}-l${hi}-${li}`;
  const hunkId = (hi: number) => `${uid}-h${hi}`;
  const rank = (hi: number, li: number) => order.findIndex((r) => r.hunk === hi && r.line === li);
  const activeRef = cur >= 0 ? order[cur] : undefined;
  const isActive = (hi: number, li: number) => !!activeRef && activeRef.hunk === hi && activeRef.line === li;
  const lineAt = (r: LineRef) => data.hunks[r.hunk]?.lines[r.line];

  const go = (j: number, extend: boolean, hunkHead?: boolean) => {
    if (!order.length) return;
    const k = Math.max(0, Math.min(order.length - 1, j));
    const from = cur < 0 ? k : cur;
    if (extend && selection) {
      if (anchor.current < 0) anchor.current = from;
      selection.extend(order[anchor.current], order[k]);
    } else {
      anchor.current = k;
    }
    setActive(k);
    const { hunk, line } = order[k];
    scrollTo.current = hunkHead
      ? { id: hunkId(hunk), item: itemIndex.get(`h${hunk}`) ?? -1, head: true }
      : { id: cellId(hunk, line), item: itemIndex.get(lineKey(hunk, line)) ?? -1 };
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTableElement>) => {
    if (e.target !== e.currentTarget || e.altKey || e.metaKey) return;
    setKbd(true);
    if (allCode && !["Control", "Shift"].includes(e.key)) {
      if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        void copyPatch(t, codeText(data), t("patch.codeCopied", { file: copyAs?.path ?? "" }));
        return;
      }
      setAllCode(false);
      if (e.key === "Escape") {
        // Échap défait la sélection sans fermer le diff.
        e.stopPropagation();
        return;
      }
    }
    const at = cur < 0 ? 0 : cur;
    const plain = !e.ctrlKey;
    const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
    const moves: Record<string, number> = {
      ArrowDown: cur < 0 ? 0 : at + 1,
      ArrowUp: cur < 0 ? 0 : at - 1,
      PageDown: at + PAGE,
      PageUp: at - PAGE,
      Home: 0,
      End: order.length - 1,
    };
    if (e.key in moves && (plain || e.key === "Home" || e.key === "End")) {
      e.preventDefault();
      return go(moves[e.key], e.shiftKey && vertical);
    }
    const hunk = pressed(e.nativeEvent, "diffHunkNext") ? 1 : pressed(e.nativeEvent, "diffHunkPrev") ? -1 : 0;
    if (hunk) {
      e.preventDefault();
      const k = hunkJump(data, order, cur, hunk < 0);
      // L'en-tête du bloc reste en vue avec sa première ligne.
      if (k >= 0) go(k, false, true);
      return;
    }
    if (!activeRef) return;
    // B : détails du commit de la ligne (marge de blame) ; Maj+B : ses actions.
    if (margin && plain && e.key.toLowerCase() === "b") {
      const c = margin.at(lineAt(activeRef)?.new);
      if (!c) return;
      e.preventDefault();
      if (!e.shiftKey) margin.pick(c);
      else {
        const box = document.getElementById(cellId(activeRef.hunk, activeRef.line))?.getBoundingClientRect();
        const items = margin.menu(c);
        if (box && items.length) useContextMenu.getState().open(box.left, box.bottom, items);
      }
      return;
    }
    // C : commenter la ligne active (relecture d'une PR / MR).
    if (onComment && plain && !e.altKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === "c") {
      const at = positions[activeRef.hunk]?.[activeRef.line];
      if (at) {
        e.preventDefault();
        onComment(at);
      }
      return;
    }
    // Maj+F10 / touche Menu : le menu des numéros de la ligne active, sous elle.
    if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && plain) {
      e.preventDefault();
      const box = document.getElementById(cellId(activeRef.hunk, activeRef.line))?.getBoundingClientRect();
      if (box) useContextMenu.getState().open(box.left, box.bottom, lnItems(activeRef));
      return;
    }
    if (e.key === " " && plain && selection) {
      e.preventDefault();
      if (lineAt(activeRef)?.kind !== " ") selection.toggle(activeRef.hunk, activeRef.line, false);
      anchor.current = cur;
      return;
    }
    // Ctrl+C : lignes cochées, sinon le bloc de la ligne active (un texte sélectionné à la
    // souris garde la copie du navigateur).
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "c" && copyAs && !window.getSelection()?.toString()) {
      e.preventDefault();
      const picked = selection ? order.filter((r) => selection.selected.has(lineKey(r.hunk, r.line))) : [];
      if (picked.length) void copyPatch(t, linesPatch(data, picked), t("patch.linesCopied", { count: picked.length }));
      else copyHunk(activeRef.hunk);
      return;
    }
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      if (selection) selection.all();
      else {
        window.getSelection()?.removeAllRanges();
        setAllCode(true);
      }
      return;
    }
    // Entrée sur une ligne qui porte des fils de relecture : le focus entre dans le premier
    // (Échap y ramène à la ligne).
    if (e.key === "Enter" && plain && notes?.size) {
      const row = document.getElementById(cellId(activeRef.hunk, activeRef.line))?.closest("tr");
      const note = row?.nextElementSibling?.classList.contains("diff-note") ? row.nextElementSibling : null;
      // Pas sur « Appliquer » d'une suggestion : une seconde Entrée ajouterait un commit sur le serveur.
      const target = [...(note?.querySelectorAll<HTMLElement>("button, textarea, a[href]") ?? [])].find((x) => !x.closest(".suggestion"));
      if (target) {
        e.preventDefault();
        target.focus();
        return;
      }
    }
    if (e.key === "Enter" && plain && onKeyAction) {
      e.preventDefault();
      onKeyAction("apply", activeRef);
      return;
    }
    if (e.key === "Delete" && plain && onKeyAction) {
      e.preventDefault();
      onKeyAction("discard", activeRef);
    }
  };

  /** Clic sur une ligne : elle devient active ; si la sélection est active et la ligne
   *  modifiée, elle est cochée (Maj+clic : plage). */
  const picker = (hi: number, x: Indexed | undefined) =>
    x
      ? (e: React.MouseEvent) => {
          setKbd(false);
          const k = rank(hi, x.i);
          if (k >= 0) {
            setActive(k);
            if (!e.shiftKey) anchor.current = k;
          }
          // Clic droit : le menu de la ligne, sans cocher ni défaire la sélection de texte.
          if (e.button !== 0 || !selection || x.l.kind === " ") return;
          const pick = () => {
            pointerFocus.current = true;
            tableRef.current?.focus({ preventScroll: true });
            pointerFocus.current = false;
            selection.toggle(hi, x.i, e.shiftKey);
          };
          // Dans le texte (sans Maj) : glisser sélectionne du texte, à copier ; un simple clic
          // (sans texte sélectionné au relâchement) sélectionne la ligne. Marge des numéros, Maj
          // ou Espace : toujours des lignes.
          if (e.button === 0 && !e.shiftKey && (e.target as HTMLElement).closest("td.code")) {
            // Double-clic (sélection d'un mot) : la ligne prise au premier clic est rendue.
            const key = lineKey(hi, x.i);
            if (e.detail >= 2) {
              if (textPick.current === key) selection.toggle(hi, x.i, false);
              textPick.current = null;
              return;
            }
            textPick.current = null;
            const [x0, y0] = [e.clientX, e.clientY];
            const done = () => {
              window.removeEventListener("mouseup", up, true);
              window.removeEventListener("blur", done);
            };
            const up = (u: MouseEvent) => {
              done();
              const moved = Math.abs(u.clientX - x0) > 3 || Math.abs(u.clientY - y0) > 3;
              if (!moved && !window.getSelection()?.toString()) {
                pick();
                textPick.current = key;
              }
            };
            window.addEventListener("mouseup", up, true);
            window.addEventListener("blur", done);
            return;
          }
          // Pas de sélection de texte ; le focus reste sur la grille.
          e.preventDefault();
          pick();
        }
      : undefined;

  const isSel = (hi: number, li: number) => !!selection?.selected.has(lineKey(hi, li));
  const kindCls = (l: DiffLine) => (l.kind === "+" ? "add" : l.kind === "-" ? "del" : "");
  /** Ce qu'entend un lecteur d'écran avant le texte : ajout, suppression, numéro. */
  const srPrefix = (l: DiffLine) =>
    l.kind === "+" ? t("diff.srAdd", { n: l.new }) : l.kind === "-" ? t("diff.srDel", { n: l.old }) : t("diff.srContext", { n: l.new });
  const code = (hi: number, x: Indexed) => (
    <>
      <span className="visually-hidden">{srPrefix(x.l)}</span>
      <span className="sign" aria-hidden="true">
        {x.l.kind === "-" ? "−" : x.l.kind}
      </span>
      <LineText segments={words[hi]?.get(x.i)} text={x.l.text} mark={mark} />
      {x.l.noEol && (
        <span className="no-eol" title={t("diff.noEol")}>
          {t("diff.noEolShort")}
        </span>
      )}
    </>
  );

  // Marge de blame : le commit de chaque ligne de la nouvelle version ; son nom et sa date sur
  // la première ligne d'un bloc du même commit (`prev` : commit de la ligne affichée au-dessus).
  let prev: string | null = null;
  const annCell = (n: number | null | undefined, key: string) => {
    if (!margin) return null;
    const c = margin.at(n);
    const start = !!c && c.sha !== prev;
    prev = c?.sha ?? null;
    return (
      <td
        key={key}
        className={c ? (start ? "ann start" : "ann") : "ann empty"}
        role="gridcell"
        aria-hidden="true"
        style={c ? ({ "--age": margin.age(c).toFixed(2) } as React.CSSProperties) : undefined}
        title={c ? margin.title(c) : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => c && margin.pick(c)}
        onDoubleClick={() => c && margin.reveal(c)}
        onContextMenu={(e) => c && openContextMenu(e, margin.menu(c))}
      >
        {start && c ? margin.label(c) : null}
      </td>
    );
  };
  /** Menu des numéros de la ligne `at` : ce que la vue ajoute, puis afficher ou masquer la
   *  marge. */
  const lnItems = (ref: LineRef, inText: LineRef[] = []): MenuItem[] => {
    const own = lineMenu ? lineMenu(positions[ref.hunk]?.[ref.line], ref, inText) : [];
    return [...own, ...(own.length ? ["sep" as const] : []), { label: t(annotate ? "diff.blameHide" : "diff.blameShow"), onClick: () => update({ diffBlame: !annotate }) }];
  };
  /** « + » au survol d'un numéro de ligne : commenter cette ligne (souris ; au clavier : C). */
  const addButton = (at: LineAt | undefined) =>
    onComment && at ? (
      <button
        type="button"
        className="ln-add"
        tabIndex={-1}
        title={t("diff.commentLine")}
        aria-hidden="true"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onComment(at);
        }}
      >
        <Icon name="plus" size={11} />
      </button>
    ) : null;
  /** Lignes que couvre le texte sélectionné dans la grille, si `target` est dedans (sinon,
   *  le clic droit porte sur sa seule ligne). */
  const textLines = (target: Node): LineRef[] => {
    const sel = window.getSelection();
    const table = tableRef.current;
    if (!sel || sel.isCollapsed || !sel.rangeCount || !table) return [];
    const range = sel.getRangeAt(0);
    // Recouvrement réel du contenu : une sélection qui s'arrête au début de la rangée suivante
    // (triple-clic) ne la prend pas.
    const overlaps = (n: Node) => {
      const r = document.createRange();
      r.selectNodeContents(n);
      // END_TO_START : début de `range` contre fin de `r` ; START_TO_END : fin de `range` contre début de `r`.
      return range.compareBoundaryPoints(Range.END_TO_START, r) < 0 && range.compareBoundaryPoints(Range.START_TO_END, r) > 0;
    };
    if (!overlaps(target)) return [];
    // Côte à côte : seulement la colonne où commence la sélection (comme `selectedCode`).
    const start = range.startContainer;
    const startTd = (start instanceof Element ? start : start.parentElement)?.closest("td");
    const col = splitMode && startTd ? (startTd.classList.contains("code") ? startTd.cellIndex : startTd.cellIndex + 1) : null;
    const seen = new Set<string>();
    const out: LineRef[] = [];
    for (const td of table.querySelectorAll<HTMLTableCellElement>("td.code[data-pos]")) {
      const pos = td.dataset.pos!;
      if (seen.has(pos) || (col !== null && td.cellIndex !== col) || !overlaps(td)) continue;
      seen.add(pos);
      const [hunk, line] = pos.split(":").map(Number);
      out.push({ hunk, line });
    }
    return out.sort(compareLines);
  };
  /** Clic droit sur un numéro ou le code d'une ligne : la ligne (bloc et rang) est dans `data-pos`. */
  const lnMenu = (e: React.MouseEvent<HTMLElement>) => {
    const [hunk, line] = (e.currentTarget.dataset.pos ?? "").split(":").map(Number);
    openContextMenu(e, lnItems({ hunk, line }, textLines(e.currentTarget)));
  };
  const extra = margin ? 1 : 0;

  /** Notes (fils de relecture) sous une ligne : côté nouvelle version, et côté ancienne pour une
   *  ligne supprimée ou de contexte. */
  const notesOf = (l: DiffLine | undefined): ReactNode[] => {
    if (!l || !notes?.size) return [];
    const keys = [l.new != null ? noteKey("new", l.new) : null, l.old != null && l.kind !== "+" ? noteKey("old", l.old) : null];
    return keys.flatMap((k) => (k && notes.has(k) ? [<Fragment key={k}>{notes.get(k)}</Fragment>] : []));
  };
  const noteRow = (key: string, nodes: ReactNode[], cols: number, item: string) =>
    nodes.length ? (
      <tr key={`note-${key}`} role="row" className="diff-note" data-item={item}>
        <td
          colSpan={cols}
          role="gridcell"
          onKeyDown={(e) => {
            // Échap dans un fil (hors saisie, qui le gère elle-même) : retour à la ligne du diff.
            if (e.key === "Escape" && !e.defaultPrevented) {
              e.preventDefault();
              e.stopPropagation();
              tableRef.current?.focus({ preventScroll: true });
            }
          }}
        >
          {nodes}
        </td>
      </tr>
    ) : null;

  const inlineRow = (hi: number, li: number, item: string) => {
    const l = data.hunks[hi].lines[li];
    const changed = l.kind !== " ";
    const cls = [kindCls(l), isSel(hi, li) ? "picked" : "", isActive(hi, li) ? "active" : ""].filter(Boolean).join(" ");
    return [
      <tr key={`${hi}-${li}`} role="row" data-item={item} className={cls || undefined} onMouseDown={picker(hi, { l, i: li })}>
        {annCell(l.kind === "-" ? null : l.new, "ann")}
        <td className="ln" role="gridcell" aria-hidden="true" data-pos={`${hi}:${li}`} onContextMenu={lnMenu}>
          {l.old ?? ""}
        </td>
        <td className="ln ln2" role="gridcell" aria-hidden="true" data-pos={`${hi}:${li}`} onContextMenu={lnMenu}>
          {addButton(positions[hi]?.[li])}
          {l.new ?? ""}
        </td>
        <td className="code" role="gridcell" id={cellId(hi, li)} data-pos={`${hi}:${li}`} onContextMenu={lnMenu} aria-selected={selection && changed ? isSel(hi, li) : undefined}>
          {code(hi, { l, i: li })}
        </td>
      </tr>,
      noteRow(`${hi}-${li}`, notesOf(l), 3 + extra, item),
    ];
  };

  const side = (hi: number, x: Indexed | undefined, which: "old" | "new") => {
    if (!x)
      return [
        <td key={`${which}-ln`} className="ln empty" role="gridcell" aria-hidden="true" />,
        <td key={`${which}-code`} className="code empty" role="gridcell" aria-hidden="true" />,
      ];
    const changed = x.l.kind !== " ";
    // Le contexte paraît des deux côtés : la cellule de droite est celle de la grille.
    const owner = changed || which === "new";
    const cls = [kindCls(x.l), isSel(hi, x.i) ? "picked" : "", owner && isActive(hi, x.i) ? "active" : ""].filter(Boolean).join(" ");
    return [
      <td key={`${which}-ln`} className={`ln ${cls}`} role="gridcell" aria-hidden="true" onMouseDown={picker(hi, x)} data-pos={`${hi}:${x.i}`} onContextMenu={lnMenu}>
        {owner && addButton(positions[hi]?.[x.i])}
        {x.l[which] ?? ""}
      </td>,
      <td
        key={`${which}-code`}
        className={`code ${cls}`}
        role="gridcell"
        id={owner ? cellId(hi, x.i) : undefined}
        aria-hidden={owner ? undefined : true}
        onMouseDown={picker(hi, x)}
        data-pos={`${hi}:${x.i}`}
        onContextMenu={lnMenu}
        aria-selected={selection && changed ? isSel(hi, x.i) : undefined}
      >
        {code(hi, x)}
      </td>,
    ];
  };

  const splitRow = (hi: number, k: number, item: string) => {
    const r = splitList![hi][k];
    return [
      <tr key={`${hi}-${k}`} role="row" data-item={item}>
        {annCell(r.right?.l.new, "ann")}
        {side(hi, r.left, "old")}
        {side(hi, r.right, "new")}
      </tr>,
      // Sous la rangée : les notes de la ligne de gauche (supprimée), puis de droite.
      noteRow(`${hi}-${k}`, [...(r.left && r.left.l.kind === "-" ? notesOf(r.left.l) : []), ...notesOf(r.right?.l)], 4 + extra, item),
    ];
  };

  // Rangées rendues : toutes, ou (diff virtualisé) celles proches de la vue, entre deux cales
  // de la hauteur de ce qui n'est pas rendu.
  const cols = (splitMode ? 4 : 3) + extra;
  const first = virtual ? Math.max(0, Math.min(items.length - 1, rowAt(tops, view.top - OVERSCAN))) : 0;
  const end = virtual ? Math.min(items.length, rowAt(tops, view.top + view.height + OVERSCAN) + 1) : items.length;
  const spacer = (key: string, height: number) =>
    height > 0 ? (
      <tr key={key} className="diff-spacer" aria-hidden="true" style={{ height }}>
        <td colSpan={cols} />
      </tr>
    ) : null;
  // Marge de blame : le nom du commit sur la première ligne rendue de chaque bloc.
  const rows = items.slice(first, end).flatMap((it) => {
    const key = itemKey(it);
    if (it.line === undefined && it.row === undefined) {
      prev = null;
      return [
        <HunkHeader
          key={`h${it.hunk}`}
          h={data.hunks[it.hunk]}
          hi={it.hunk}
          cols={cols}
          id={hunkId(it.hunk)}
          item={key}
          hunkActions={hunkActions}
          onCopy={copyAs ? copyHunk : undefined}
        />,
      ];
    }
    return it.row !== undefined ? splitRow(it.hunk, it.row, key) : inlineRow(it.hunk, it.line!, key);
  });
  const body = [spacer("top", virtual ? tops[first] : 0), ...rows, spacer("bottom", virtual ? tops[items.length] - tops[end] : 0)];
  /** La ligne active est-elle rendue (sinon pas de descendant actif à annoncer) ? */
  const activeItem = activeRef ? (itemIndex.get(lineKey(activeRef.hunk, activeRef.line)) ?? -1) : -1;
  const activeShown = activeItem >= first && activeItem < end;

  const cls = ["diff-table", mode === "split" ? "split" : "", selection ? "selectable" : "", kbd ? "kbd" : "", margin ? "annotated" : "", allCode ? "all-code" : ""].filter(Boolean).join(" ");
  const grid = {
    ref: tableRef,
    className: cls,
    role: "grid",
    tabIndex: 0,
    "aria-label": t("diff.lines"),
    "aria-description": [t(selection ? "diff.keysSelect" : "diff.keys", { next: shortcut.label("diffHunkNext"), prev: shortcut.label("diffHunkPrev") }), margin ? t("diff.keysBlame") : null, onComment ? t("diff.keysComment") : null].filter(Boolean).join(" "),
    "aria-multiselectable": selection ? true : undefined,
    "aria-activedescendant": activeRef && activeShown ? cellId(activeRef.hunk, activeRef.line) : undefined,
    style: { "--ln-ch": lnDigits } as React.CSSProperties,
    onKeyDown,
    onMouseDown: () => setAllCode(false),
    onBlur: () => setAllCode(false),
    // Texte sélectionné à la souris : le code seul, sans numéros, signes ni textes pour lecteur
    // d'écran (« Ajout, ligne 18 : »).
    onCopy: (e: React.ClipboardEvent<HTMLTableElement>) => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", selectedCode(sel.getRangeAt(0), splitMode));
    },
    onFocus: (e: React.FocusEvent<HTMLTableElement>) => {
      if (e.target !== e.currentTarget) return;
      // Arrivée par Tab : l'anneau de la ligne active tout de suite ; par un clic, non.
      setKbd(e.currentTarget.matches(":focus-visible"));
      if (cur >= 0 || pointerFocus.current) return;
      // Premier passage : la première ligne modifiée.
      const k = order.findIndex((r) => lineAt(r)?.kind !== " ");
      setActive(Math.max(0, k));
      anchor.current = Math.max(0, k);
    },
  };
  const table =
    mode === "split" ? (
      <div className="diff-split-wrap" ref={wrapRef}>
        <table {...grid}>
          <colgroup>
            {margin && <col className="col-ann" />}
            <col className="col-ln" />
            <col className="col-code" style={ratio !== undefined ? { width: `${ratio * 100}%` } : undefined} />
            <col className="col-ln" />
            <col className="col-code" />
          </colgroup>
          <tbody>{body}</tbody>
        </table>
        {/* Séparateur entre les deux versions : sa position est la limite gauche des numéros de droite. */}
        <Splitter
          dir="x"
          label={t("layout.diffSplit")}
          className="diff-splitter"
          style={{
            left: ratio !== undefined ? `calc(${LN_W + annW}px + ${ratio * 100}%)` : annW ? `calc(${annW}px + (100% - ${annW}px) / 2)` : "50%",
          }}
          measure={(el) => el.offsetLeft}
          onChange={(x, final) => {
            const w = wrapRef.current?.clientWidth ?? 0;
            if (w > 0) setLayout({ [LAYOUT.diffSplit]: clamp((x - LN_W - annW) / w, diffSplitBounds(w - annW)) }, final);
          }}
          onReset={() => setLayout({ [LAYOUT.diffSplit]: null })}
        />
      </div>
    ) : (
      <table {...grid}>
        <tbody>{body}</tbody>
      </table>
    );
  return (
    <>
      {annotate && blame?.unavailable && <p className="muted diff-blame-note">{blame.unavailable}</p>}
      {table}
      {data.truncated && (
        <p className="notice diff-truncated">
          <span>{t("diff.truncated")}</span>
          {onOpenEditor && (
            <button type="button" className="btn sm notice-action" onClick={onOpenEditor}>
              {t("menu.openInEditor")}
            </button>
          )}
        </p>
      )}
    </>
  );
}
