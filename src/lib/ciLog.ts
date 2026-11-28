// Journal d'un job de CI mis en forme (fonctions pures, testées dans ciLog.test.ts) : couleurs
// ANSI en segments, découpage par étape — GitHub par l'horodatage de chaque ligne (les étapes
// viennent de l'API avec leurs heures), GitLab par ses sections `section_start` / `section_end`.

import type { CiStep } from "./types";

/** Morceau d'une ligne avec sa mise en forme ANSI (couleur 0–15, gras). */
export interface AnsiSegment {
  text: string;
  /** Couleur de premier plan : 0–7 normales, 8–15 vives ; absente : celle du texte. */
  fg?: number;
  bold?: boolean;
}

/** Ligne du journal, sans horodatage ni codes de contrôle. */
export interface LogLine {
  /** Numéro dans le journal entier (1 = la première). */
  n: number;
  text: string;
  /** `##[error]`, `##[warning]` (GitHub), ou ligne ouvrant un groupe `##[group]`. */
  kind?: "error" | "warning" | "group";
}

/** Une étape du job et ses lignes. */
export interface LogSection {
  name: string;
  /** État de l'étape (GitHub) ; absent pour GitLab (le journal ne le dit pas). */
  state?: string;
  /** Durée en secondes, si connue. */
  duration?: number;
  lines: LogLine[];
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[([0-9;]*)m/g;
// Effacements de ligne et autres séquences sans couleur.
// eslint-disable-next-line no-control-regex
const CONTROL = /\x1b\[[0-9;]*[A-HJKSTf]/g;

/** Texte d'une ligne en segments colorés (codes SGR 0, 1, 22, 30–37, 39, 90–97 ; le reste ignoré). */
export function ansiSegments(line: string): AnsiSegment[] {
  const out: AnsiSegment[] = [];
  let fg: number | undefined;
  let bold = false;
  let last = 0;
  const push = (text: string) => {
    if (!text) return;
    const seg: AnsiSegment = { text };
    if (fg !== undefined) seg.fg = fg;
    if (bold) seg.bold = true;
    out.push(seg);
  };
  const clean = line.replace(CONTROL, "");
  for (const m of clean.matchAll(ANSI)) {
    push(clean.slice(last, m.index));
    last = (m.index ?? 0) + m[0].length;
    const codes = m[1] === "" ? [0] : m[1].split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) {
        fg = undefined;
        bold = false;
      } else if (c === 1) bold = true;
      else if (c === 22) bold = false;
      else if (c >= 30 && c <= 37) fg = c - 30;
      else if (c >= 90 && c <= 97) fg = c - 90 + 8;
      else if (c === 39) fg = undefined;
      // 38;5;n / 38;2;r;g;b : couleurs étendues, ramenées à rien (on saute leurs paramètres).
      else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : 4;
    }
  }
  push(clean.slice(last));
  return out;
}

/** Texte sans aucune séquence ANSI (recherche, copie). */
export const plainText = (line: string) => line.replace(ANSI, "").replace(CONTROL, "");

/** Lignes d'un texte brut : `\r\n` et `\n` ; un `\r` seul réécrit la ligne (barre de
 *  progression), on garde ce qui reste après le dernier. */
function rawLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// Horodatage GitHub en tête de ligne : `2026-11-28T08:00:00.1234567Z `.
const GH_TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z ?/;

function githubLine(n: number, raw: string): { line: LogLine; time: number | null } {
  const m = GH_TIME.exec(raw);
  const time = m ? Math.floor(Date.parse(`${m[1]}Z`) / 1000) : null;
  let text = m ? raw.slice(m[0].length) : raw;
  // `\r` : la ligne réécrite, on garde la dernière version.
  if (text.includes("\r")) text = text.slice(text.lastIndexOf("\r") + 1);
  let kind: LogLine["kind"];
  for (const [prefix, k] of [
    ["##[error]", "error"],
    ["##[warning]", "warning"],
    ["##[group]", "group"],
  ] as const) {
    if (text.startsWith(prefix)) {
      text = text.slice(prefix.length);
      kind = k;
    }
  }
  if (text.startsWith("##[endgroup]")) text = "";
  return { line: kind ? { n, text, kind } : { n, text }, time };
}

/** Journal GitHub rangé par étape : chaque ligne va à l'étape en cours à son heure (ou à la
 *  précédente, l'heure de fin d'une étape étant arrondie à la seconde). Sans étape connue :
 *  une seule section. */
export function githubSections(text: string, steps: CiStep[], whole: string): LogSection[] {
  const sections: LogSection[] = steps.map((s) => ({
    name: s.name,
    state: s.state,
    duration: s.started && s.finished ? Math.max(0, s.finished - s.started) : undefined,
    lines: [],
  }));
  const rest: LogLine[] = [];
  let cur = 0;
  rawLines(text).forEach((raw, i) => {
    const { line, time } = githubLine(i + 1, raw);
    if (line.text === "" && !line.kind && raw.includes("##[endgroup]")) return;
    if (!steps.length) return rest.push(line);
    if (time !== null) {
      // Avance tant que l'étape suivante a commencé avant (ou à) cette heure.
      while (cur + 1 < steps.length && steps[cur + 1].started && steps[cur + 1].started <= time) cur++;
    }
    sections[cur].lines.push(line);
  });
  if (!steps.length) return [{ name: whole, lines: rest }];
  return sections;
}

// `section_start:1732780800:build_script[collapsed=true]\r\x1b[0K` puis l'en-tête.
// eslint-disable-next-line no-control-regex
const GL_SECTION = /section_(start|end):(\d+):([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\r?(?:\x1b\[0K)?/g;

/** Journal GitLab rangé par section (`section_start` / `section_end`). Ce qui est hors de toute
 *  section va dans une section nommée `start` avant la première, `end` après (`whole` s'il n'y
 *  a aucune section). L'en-tête d'une section (texte qui suit son marqueur) lui sert de nom. */
export function gitlabSections(text: string, whole: string, start = whole, end = whole): LogSection[] {
  const out: LogSection[] = [];
  let open: { section: LogSection; start: number } | null = null;
  let loose: LogSection | null = null;
  let named = false;
  const target = () => {
    if (open) return open.section;
    if (!loose) {
      loose = { name: named ? end : start, lines: [] };
      out.push(loose);
    }
    return loose;
  };
  rawLines(text).forEach((raw, i) => {
    let rest = raw;
    let header: string | null = null;
    for (const m of raw.matchAll(GL_SECTION)) {
      const [whole_, kind, ts] = m;
      const after = raw.slice((m.index ?? 0) + whole_.length);
      if (kind === "start") {
        const section: LogSection = { name: "", lines: [] };
        named = true;
        out.push(section);
        open = { section, start: Number(ts) };
        loose = null;
        header = after;
      } else if (open) {
        open.section.duration = Math.max(0, Number(ts) - open.start);
        open = null;
      }
      rest = after;
    }
    // Ligne d'ouverture : son en-tête nomme la section (il n'est pas répété dans ses lignes).
    if (header !== null && open) {
      const o: { section: LogSection } = open;
      o.section.name = plainText(header).trim() || o.section.name;
      return;
    }
    if (rest.includes("\r")) rest = rest.slice(rest.lastIndexOf("\r") + 1);
    if (rest === "" && raw !== "") return;
    target().lines.push({ n: i + 1, text: rest });
  });
  if (!named && out.length === 1) out[0].name = whole;
  return out;
}

/** Ligne d'erreur : `##[error]` (GitHub), ou texte en rouge ANSI, ou `ERROR:` (GitLab). */
export function isErrorLine(l: LogLine): boolean {
  if (l.kind === "error") return true;
  if (l.kind) return false;
  return ansiSegments(l.text).some((s) => s.fg === 1 || s.fg === 9) || /\bERROR\b/.test(plainText(l.text));
}

/** Étape en échec : son état (GitHub), sinon une ligne d'erreur (GitLab, qui ne dit pas l'état). */
export const sectionFailed = (s: LogSection) => (s.state ? s.state === "failure" : s.lines.some(isErrorLine));

/** Lignes qui contiennent `query` (sans casse), dans l'ordre : `[section, ligne]`. */
export function findInLog(sections: LogSection[], query: string): [number, number][] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: [number, number][] = [];
  sections.forEach((s, si) =>
    s.lines.forEach((l, li) => {
      if (plainText(l.text).toLowerCase().includes(q)) out.push([si, li]);
    }),
  );
  return out;
}

/** Durée lisible : `45 s`, `3 min 05 s`, `1 h 02 min`. */
export function formatDuration(secs: number): string {
  if (secs < 60) return `${secs} s`;
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m} min ${String(secs % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
