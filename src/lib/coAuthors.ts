// Co-auteurs d'un commit : lignes `Co-authored-by: Nom <e-mail>` du dernier paragraphe du message
// (trailers de git), que GitHub et GitLab lisent. Un co-auteur est gardé en `Nom <e-mail>`.

import type { Author } from "./types";
import type { PickOption } from "../components/MultiPicker";

const CO_AUTHOR = /^co-authored-by:\s*(.*?)\s*$/i;
/** Trailer, ou ligne de `git cherry-pick -x`, que git accepte parmi eux. */
const TRAILER = /^([A-Za-z0-9-]+:\s|\(cherry picked from commit )/;

/** Adresse d'un co-auteur, sans casse : ce qui l'identifie. */
const mailOf = (person: string) => (/<([^>]*)>$/.exec(person)?.[1] ?? person).trim().toLowerCase();
/** Fins de ligne Windows (commit fait ailleurs) : ramenées à celles de git, qui les retire en commitant. */
const clean = (body: string) => body.replace(/\r\n?/g, "\n").trim();
const paragraphs = (text: string) => text.split(/\n(?:[ \t]*\n)+/);
/** Lignes que git écrit lui-même : avec l'une d'elles, il admet du texte parmi les trailers. */
const BY_GIT = /^(Signed-off-by: |\(cherry picked from commit )/;

/** Git lirait-il des trailers dans ce dernier paragraphe ? Que des trailers, ou au moins un quart
 *  avec une ligne écrite par git. Une ligne en retrait suit le sort de celle d'avant. */
function isTrailers(paragraph: string): boolean {
  let [trailers, text, inTrailer] = [0, 0, false];
  const lines = paragraph.split("\n");
  for (const l of lines) {
    if (TRAILER.test(l)) {
      trailers++;
      inTrailer = true;
    } else if (!inTrailer || !/^\s+\S/.test(l)) {
      text++;
      inTrailer = false;
    }
  }
  return trailers > 0 && (!text || (trailers * 3 >= text && lines.some((l) => BY_GIT.test(l))));
}

/** Sépare une description de ses co-auteurs. Une ligne citée ailleurs qu'à la fin reste du texte. */
export function splitCoAuthors(body: string): { body: string; coAuthors: string[] } {
  const all = clean(body);
  const parts = paragraphs(all);
  const last = parts[parts.length - 1];
  if (!isTrailers(last)) return { body: all, coAuthors: [] };
  const coAuthors: string[] = [];
  const rest = last.split("\n").filter((l) => {
    const who = CO_AUTHOR.exec(l)?.[1];
    if (!who) return true;
    if (!coAuthors.some((c) => mailOf(c) === mailOf(who))) coAuthors.push(who);
    return false;
  });
  return { body: [...parts.slice(0, -1), rest.join("\n")].join("\n\n").trim(), coAuthors };
}

/** Description avec ses co-auteurs, sans répéter ceux que le texte cite déjà. */
export function withCoAuthors(body: string, coAuthors: string[] = []): string {
  const text = clean(body);
  const written = splitCoAuthors(text).coAuthors.map(mailOf);
  const lines = coAuthors.filter((c) => !written.includes(mailOf(c))).map((c) => `Co-authored-by: ${c}`);
  if (!lines.length) return text;
  const parts = paragraphs(text);
  const added = lines.join("\n");
  // À la suite des autres trailers : git ne lit que le dernier paragraphe.
  const glue = !text ? "" : isTrailers(`${parts[parts.length - 1]}\n${added}`) ? "\n" : "\n\n";
  return text + glue + added;
}

/** Auteurs du dépôt à proposer (sans soi, ni ceux sans e-mail), et ceux déjà choisis. */
export function coAuthorOptions(authors: Author[], me: string | null, selected: string[]): PickOption[] {
  const taken = new Set(selected.map(mailOf));
  const option = (id: string): PickOption => ({ id, label: id.replace(/\s*<[^>]*>$/, "") || id, detail: mailOf(id) });
  return [
    ...selected.map(option),
    ...authors.filter((a) => a.email.trim() && a.email.toLowerCase() !== me?.toLowerCase() && !taken.has(a.email.toLowerCase())).map((a) => option(`${a.name || a.email} <${a.email}>`)),
  ];
}
