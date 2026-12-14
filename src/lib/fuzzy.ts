// Recherche floue (sélecteur rapide de dépôts, palette de commandes) : les lettres cherchées
// apparaissent dans l'ordre, pas forcément côte à côte. Score plus haut pour les lettres
// consécutives, les débuts de mot, une requête trouvée d'un bloc au début d'un mot, et un
// texte court.

/** Un caractère comparé : sans casse ni accents, apostrophe typographique comme la droite
 *  (« l’onglet » se trouve en tapant « l'onglet », « theme » pour « Thème »). Un caractère
 *  donne au plus un caractère, pour que les positions trouvées restent celles du texte. */
const foldChar = (c: string) =>
  c
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .charAt(0) || c;

/** Texte comparé, caractère par caractère (même longueur que `Array.from(x)`). */
const foldChars = (x: string) => Array.from(x).map(foldChar);

const isWordStart = (s: string[], i: number) => i === 0 || /[\s/._:-]/.test(s[i - 1]);

/** Lettres de `query` trouvées dans `text`, dans l'ordre : leurs positions (en caractères de
 *  `text`, cf. `Array.from`), `null` si une lettre manque. Une requête trouvée d'un bloc au début
 *  d'un mot est préférée aux lettres éparses (« co » dans « Checkout » : le « co » de « Commit »
 *  plutôt que le « c » de « Checkout » et le « o » suivant). */
export function fuzzyPositions(query: string, text: string): number[] | null {
  const q = foldChars(query.replace(/\s+/g, ""));
  if (!q.length) return [];
  const s = foldChars(text);
  const block = blockAt(q, s);
  if (block >= 0) return q.map((_, k) => block + k);
  const out: number[] = [];
  let from = 0;
  for (const ch of q) {
    const i = s.indexOf(ch, from);
    if (i < 0) return null;
    out.push(i);
    from = i + 1;
  }
  return out;
}

/** Début de `q` trouvé d'un bloc dans `s` : au début d'un mot de préférence, sinon ailleurs ;
 *  -1 s'il n'y est pas d'un bloc. */
function blockAt(q: string[], s: string[]): number {
  const joined = s.join("");
  const needle = q.join("");
  let first = -1;
  for (let i = joined.indexOf(needle); i >= 0; i = joined.indexOf(needle, i + 1)) {
    if (isWordStart(s, i)) return i;
    if (first < 0) first = i;
  }
  return first;
}

/** Score de `query` dans `text` (sans tenir compte de la casse ni des accents), `null` si une
 *  lettre manque. Requête vide : 0 (tout correspond). */
export function fuzzyScore(query: string, text: string): number | null {
  const q = foldChars(query.replace(/\s+/g, ""));
  if (!q.length) return 0;
  const s = foldChars(text);
  const at = fuzzyPositions(query, text);
  if (!at) return null;
  let score = 0;
  let prev = -2;
  for (const i of at) {
    score += 1;
    if (i === prev + 1) score += 3; // consécutive
    if (isWordStart(s, i)) score += 2; // début de mot
    prev = i;
  }
  // Requête d'un bloc au début du texte, ou d'un mot : ce qu'on tape le plus souvent.
  const block = blockAt(q, s);
  if (block === 0) score += 6;
  else if (block > 0 && isWordStart(s, block)) score += 4;
  // À score égal, le texte le plus court (le plus proche de la requête) d'abord.
  return score - s.length / 1000;
}

/** Éléments qui correspondent, du meilleur au moins bon ; le nom compte plus que le chemin.
 *  Alias (mots-clés) : un alias égal à la requête (`co` pour checkout) passe devant tout ; un
 *  alias qui commence par elle trouve l'élément, après les noms. Ordre d'origine gardé à score
 *  égal (et pour une requête vide). */
export function fuzzyFilter<T>(items: T[], query: string, name: (t: T) => string, path: (t: T) => string, aliases?: (t: T) => string[]): T[] {
  const scored: { item: T; score: number; index: number }[] = [];
  const typed = foldChars(query.trim()).join("");
  items.forEach((item, index) => {
    const n = fuzzyScore(query, name(item));
    const p = fuzzyScore(query, path(item));
    const words = typed ? (aliases?.(item) ?? []).map((a) => foldChars(a).join("")) : [];
    const exact = words.includes(typed);
    const prefix = typed.length >= 2 && words.some((w) => w.startsWith(typed));
    if (n === null && p === null && !prefix) return;
    let score = Math.max(n === null ? -Infinity : n + 100, p ?? -Infinity);
    if (prefix) score = Math.max(score, 50 + typed.length);
    scored.push({ item, score: exact ? score + 1000 : score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((x) => x.item);
}

/** `text` découpé en morceaux, ceux aux positions `at` marqués (lettres trouvées, surlignées). */
export function markedParts(text: string, at: number[] | null): { text: string; hit: boolean }[] {
  const chars = Array.from(text);
  if (!at?.length) return [{ text, hit: false }];
  const hits = new Set(at);
  const parts: { text: string; hit: boolean }[] = [];
  chars.forEach((c, i) => {
    const hit = hits.has(i);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += c;
    else parts.push({ text: c, hit });
  });
  return parts;
}
