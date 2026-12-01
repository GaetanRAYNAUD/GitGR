// Versions publiées de CHANGELOG.md (à la racine du dépôt), pour la page Changelog. La section
// « Non publié » est ignorée : elle n'est pas encore dans une release.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface Section {
  /** Titre tel qu'écrit (« Nouveautés et améliorations », « Corrections »). */
  title: string;
  /** Éléments de liste, en Markdown (une ligne chacun). */
  items: string[];
}

export interface Version {
  version: string;
  /** Date ISO (AAAA-MM-JJ). */
  date: string;
  sections: Section[];
}

const HEADING = /^## \[(\d+\.\d+\.\d+)\]\s*[—-]\s*(\d{4}-\d{2}-\d{2})\s*$/;

export function parseChangelog(text: string): Version[] {
  const versions: Version[] = [];
  let version: Version | undefined;
  let section: Section | undefined;
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("## ")) {
      const m = HEADING.exec(line);
      version = m ? { version: m[1], date: m[2], sections: [] } : undefined;
      if (version) versions.push(version);
      section = undefined;
    } else if (!version) {
      continue;
    } else if (line.startsWith("### ")) {
      section = { title: line.slice(4).trim(), items: [] };
      version.sections.push(section);
    } else if (/^[-*] /.test(line)) {
      if (!section) {
        section = { title: "", items: [] };
        version.sections.push(section);
      }
      section.items.push(line.slice(2).trim());
    } else if (/^\s+\S/.test(raw) && section?.items.length) {
      // Suite d'un élément sur la ligne suivante.
      section.items[section.items.length - 1] += ` ${line.trim()}`;
    }
  }
  return versions.filter((v) => v.sections.some((s) => s.items.length));
}

/** CHANGELOG.md du dépôt (le build tourne dans site/ : `npm run build`). */
export function readChangelog(): Version[] {
  return parseChangelog(readFileSync(resolve(process.cwd(), "..", "CHANGELOG.md"), "utf8"));
}
