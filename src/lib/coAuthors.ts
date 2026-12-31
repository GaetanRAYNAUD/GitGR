// Co-auteurs d'un commit : lignes `Co-authored-by: Nom <e-mail>` du dernier paragraphe du message
// (trailers de git), que GitHub et GitLab lisent. Un co-auteur est gardé en `Nom <e-mail>`.

import type { Author } from "./types";
import type { PickOption } from "../components/MultiPicker";

const CO_AUTHOR = /^co-authored-by:\s*(.*?)\s*$/i;
const TRAILER = /^[A-Za-z0-9-]+:\s/;

/** Adresse d'un co-auteur, sans casse : ce qui l'identifie. */
const mailOf = (person: string) => (/<([^>]*)>$/.exec(person)?.[1] ?? person).trim().toLowerCase();
const paragraphs = (body: string) => body.trim().split(/\n[ \t]*\n/);
const isTrailers = (paragraph: string) => paragraph.split("\n").every((l) => TRAILER.test(l) || /^\s+\S/.test(l));

/** Sépare une description de ses co-auteurs. Une ligne citée ailleurs qu'à la fin reste du texte. */
export function splitCoAuthors(body: string): { body: string; coAuthors: string[] } {
  const parts = paragraphs(body);
  const last = parts[parts.length - 1];
  if (!isTrailers(last)) return { body: body.trim(), coAuthors: [] };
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
  const text = body.trim();
  const written = splitCoAuthors(text).coAuthors.map(mailOf);
  const lines = coAuthors.filter((c) => !written.includes(mailOf(c))).map((c) => `Co-authored-by: ${c}`);
  if (!lines.length) return text;
  const parts = paragraphs(text);
  // À la suite des autres trailers : git ne lit que le dernier paragraphe.
  const glue = !text ? "" : isTrailers(parts[parts.length - 1]) ? "\n" : "\n\n";
  return text + glue + lines.join("\n");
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
