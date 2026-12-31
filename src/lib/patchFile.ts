// Fichiers de patch : reconnus à leur extension, nommés d'après le commit, résumés avant d'être
// appliqués.

import type { PatchInfo } from "./types";

export const PATCH_EXTENSIONS = ["patch", "diff", "mbox", "eml"];

export const isPatchFile = (path: string) => PATCH_EXTENSIONS.includes(/\.([^./\\]+)$/.exec(path)?.[1].toLowerCase() ?? "");

export const fileName = (path: string) => path.replace(/^.*[\\/]/, "");

/** Sujet d'un commit en nom de fichier : sans accents ni signes, 60 caractères au plus. */
export function patchName(subject: string): string {
  const plain = subject
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
  return plain || "commit";
}

/** Lignes montrées au plus pour les commits, et pour les fichiers. */
const SHOWN = 50;

/** Ce que contient un patch : un commit par ligne, puis un fichier par ligne. */
export function patchSummary(info: PatchInfo, more: (count: number) => string): string {
  const cut = (lines: string[], total: number) => (total > lines.length ? [...lines, more(total - lines.length)] : lines);
  const commits = cut(info.commits.slice(0, SHOWN).map((c) => (c.author ? `${c.subject} — ${c.author}` : c.subject)), info.total);
  const files = cut(
    info.files.slice(0, SHOWN).map((f) => (f.additions === null || f.deletions === null ? f.path : `${f.path}  +${f.additions} −${f.deletions}`)),
    info.files.length,
  );
  return [commits, files].filter((l) => l.length).map((l) => l.join("\n")).join("\n\n");
}
