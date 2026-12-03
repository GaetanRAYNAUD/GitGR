// Coloration syntaxique légère des blocs de code du Markdown (PR / MR, issues, releases) :
// le texte découpé en morceaux typés (mot-clé, chaîne, commentaire…), que `Markdown.tsx`
// rend en `<span>` colorés par les jetons `--syn-*` de `styles.css`. Pas d'analyseur
// complet : un balayage par langue (commentaires, chaînes, nombres, mots-clés, appels),
// assez juste pour lire un extrait de PR. Langue inconnue : rien (texte brut).

export type SynKind = "kw" | "str" | "com" | "num" | "lit" | "type" | "fn" | "attr" | "meta" | "tag" | "add" | "del" | "hunk";

export type SynToken = { k: SynKind | null; v: string };

/** Au-delà, le bloc reste brut : la coloration ne doit jamais ralentir l'affichage. */
const MAX_LENGTH = 50_000;

type Lang = {
  /** Débuts de commentaire sur une ligne (`#` seulement en début de ligne ou après un blanc). */
  line?: string[];
  block?: [string, string][];
  /** Délimiteurs de chaîne ; les « longs » (``` ` ```, `"""`) peuvent couvrir plusieurs lignes. */
  quotes?: string[];
  long?: string[];
  kw?: Set<string>;
  lit?: Set<string>;
  /** Mots-clés sans casse (SQL, PowerShell). */
  nocase?: boolean;
  /** Mot en majuscule initiale : un type (langages typés). */
  types?: boolean;
  /** Identifiants avec tirets (YAML, CSS, HCL). */
  dash?: boolean;
  /** Clé avant `:` (JSON, YAML, CSS) ou attribut avant `=` (HCL, TOML). */
  key?: ":" | "=";
  /** Préfixes de « méta » : `@Annotation`, `$variable`, `#directive`. */
  meta?: string[];
  /** Chaînes entre apostrophes sans échappement par `\` (shell, PowerShell). */
  rawSingle?: boolean;
  /** `'x'` : un caractère seul (C, Java, Rust…), pas une chaîne ; en Rust `'a` : durée de vie. */
  charQuote?: boolean;
};

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const C_LIT = words("true false null");
const JS: Lang = {
  line: ["//"],
  block: [["/*", "*/"]],
  quotes: ['"', "'"],
  long: ["`"],
  kw: words(
    "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface keyof let namespace new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield",
  ),
  lit: words("true false null undefined NaN Infinity"),
  types: true,
  meta: ["@"],
};
const JAVA: Lang = {
  charQuote: true,
  line: ["//"],
  block: [["/*", "*/"]],
  quotes: ['"', "'"],
  long: ['"""'],
  kw: words(
    "abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public record return sealed permits short static strictfp super switch synchronized this throw throws transient try var void volatile while yield",
  ),
  lit: C_LIT,
  types: true,
  meta: ["@"],
};
const KOTLIN: Lang = {
  ...JAVA,
  kw: words(
    "abstract annotation as break by catch class companion const constructor continue data do else enum external final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package private protected public reified return sealed set super suspend this throw try typealias val var vararg when where while",
  ),
};
const C: Lang = {
  charQuote: true,
  line: ["//"],
  block: [["/*", "*/"]],
  quotes: ['"', "'"],
  kw: words(
    "auto break case char class const constexpr continue default delete do double else enum explicit extern float for friend goto if inline int long mutable namespace new noexcept operator private protected public register return short signed sizeof static struct switch template this throw try typedef typename union unsigned using virtual void volatile while",
  ),
  lit: words("true false NULL nullptr"),
  types: true,
  meta: ["#"],
};
const CS: Lang = {
  ...C,
  kw: words(
    "abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach get goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly record ref return sbyte sealed set short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while yield",
  ),
  lit: C_LIT,
  meta: ["#", "@"],
};
const GO: Lang = {
  charQuote: true,
  line: ["//"],
  block: [["/*", "*/"]],
  quotes: ['"', "'"],
  long: ["`"],
  kw: words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var"),
  lit: words("true false nil iota"),
  types: true,
};
const RUST: Lang = {
  charQuote: true,
  line: ["//"],
  block: [["/*", "*/"]],
  quotes: ['"', "'"],
  kw: words(
    "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
  ),
  lit: words("true false None Some Ok Err"),
  types: true,
  meta: ["#"],
};
const SWIFT: Lang = {
  ...JAVA,
  kw: words(
    "actor associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough fileprivate final for func guard if import in init inout internal is let mutating open operator override private protocol public repeat rethrows return self Self static struct subscript super switch throw throws try typealias var where while",
  ),
  lit: words("true false nil"),
};
const PHP: Lang = {
  line: ["//", "#"],
  block: [["/*", "*/"]],
  quotes: ['"', "'"],
  kw: words(
    "abstract and array as break case catch class clone const continue declare default do echo else elseif empty enum extends final finally fn for foreach function global if implements include instanceof interface isset list match namespace new or print private protected public readonly require return static switch throw trait try unset use var while yield",
  ),
  lit: words("true false null TRUE FALSE NULL"),
  types: true,
  meta: ["$", "@"],
};
const PY: Lang = {
  line: ["#"],
  quotes: ['"', "'"],
  long: ['"""', "'''"],
  kw: words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield self"),
  lit: words("True False None"),
  types: true,
  meta: ["@"],
};
const RUBY: Lang = {
  line: ["#"],
  quotes: ['"', "'"],
  kw: words("alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return self super then unless until when while yield require attr_accessor attr_reader private protected public"),
  lit: words("true false nil"),
  types: true,
  meta: ["@", ":"],
};
const SHELL: Lang = {
  line: ["#"],
  quotes: ['"', "'"],
  kw: words("if then else elif fi for while until do done case esac in function return local export readonly declare unset set source exit break continue shift trap eval exec sudo echo cd"),
  lit: words("true false"),
  meta: ["$"],
  rawSingle: true,
};
const PWSH: Lang = {
  line: ["#"],
  block: [["<#", "#>"]],
  quotes: ['"', "'"],
  kw: words("begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach from function if in param process return switch throw trap try until using while"),
  lit: words("$true $false $null"),
  nocase: true,
  meta: ["$"],
  rawSingle: true,
};
const HCL: Lang = {
  line: ["#", "//"],
  block: [["/*", "*/"]],
  quotes: ['"'],
  kw: words("resource data variable output locals module provider terraform backend required_providers moved import check for_each count depends_on lifecycle dynamic content for in if"),
  lit: words("true false null"),
  dash: true,
  key: "=",
};
const TOML: Lang = { line: ["#"], quotes: ['"', "'"], long: ['"""', "'''"], lit: words("true false"), dash: true, key: "=" };
const YAML: Lang = { line: ["#"], quotes: ['"', "'"], lit: words("true false null yes no on off ~"), dash: true, key: ":", meta: ["&", "*", "!"] };
const JSON_: Lang = { line: ["//"], block: [["/*", "*/"]], quotes: ['"'], lit: C_LIT, key: ":" };
const CSS: Lang = { block: [["/*", "*/"]], line: [], quotes: ['"', "'"], kw: words("important"), dash: true, key: ":", meta: ["@", "#"] };
const SQL: Lang = {
  line: ["--"],
  block: [["/*", "*/"]],
  quotes: ["'", '"'],
  kw: words(
    "add all alter and as asc begin between by case cascade check column commit constraint create cross database default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not offset on or order outer primary references returning right rollback select set table then transaction truncate union unique update using values view when where with",
  ),
  lit: words("true false null"),
  nocase: true,
};
const DOCKER: Lang = {
  line: ["#"],
  quotes: ['"', "'"],
  kw: words("from as run cmd label expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell"),
  nocase: true,
  meta: ["$"],
};

const LANGS: Record<string, Lang | "diff" | "xml"> = {};
const alias = (lang: Lang | "diff" | "xml", names: string) => {
  for (const n of names.split(" ")) LANGS[n] = lang;
};
alias(JS, "js javascript jsx mjs cjs ts typescript tsx mts cts");
alias(JAVA, "java groovy gradle scala dart");
alias(KOTLIN, "kotlin kt kts");
alias(C, "c h cpp c++ cc cxx hpp objc objective-c");
alias(CS, "cs csharp c#");
alias(GO, "go golang");
alias(RUST, "rust rs");
alias(SWIFT, "swift");
alias(PHP, "php");
alias(PY, "python py python3");
alias(RUBY, "ruby rb");
alias(SHELL, "sh bash shell zsh console shellsession fish");
alias(PWSH, "powershell ps1 pwsh ps");
alias(HCL, "terraform tf hcl tfvars");
alias(TOML, "toml ini cfg properties");
alias(YAML, "yaml yml");
alias(JSON_, "json jsonc json5");
alias(CSS, "css scss sass less");
alias(SQL, "sql psql mysql plsql postgres postgresql");
alias(DOCKER, "dockerfile docker");
alias("diff", "diff patch");
alias("xml", "xml html htm svg xhtml vue");


const langKey = (lang: string) => lang.trim().toLowerCase().replace(/^\{?\.?/, "").replace(/[{},].*$/, "");

/** Morceaux colorés du code `v` dans la langue `lang` ; `null` si elle n'est pas connue (ou
 *  le bloc trop long) : le bloc reste en texte brut. */
export function highlight(v: string, lang: string): SynToken[] | null {
  const l = LANGS[langKey(lang)];
  if (!l || v.length > MAX_LENGTH) return null;
  if (l === "diff") return diff(v);
  if (l === "xml") return xml(v);
  return scan(v, l);
}

/** Ajoute un morceau en fusionnant avec le précédent de même sorte. */
function emit(out: SynToken[], k: SynKind | null, v: string) {
  if (!v) return;
  const last = out[out.length - 1];
  if (last && last.k === k) last.v += v;
  else out.push({ k, v });
}

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_$]/u.test(c);
const CHAR = /'(?:\\[^'\n]{1,10}|[^\\'\n])'/uy;
const LIFETIME = /'[\p{L}_][\p{L}\p{N}_]*/uy;
const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z]*/y;

function scan(s: string, l: Lang): SynToken[] {
  const out: SynToken[] = [];
  const ident = l.dash ? /[\p{L}_][\p{L}\p{N}_-]*/uy : /[\p{L}_$][\p{L}\p{N}_$]*/uy;
  const has = (set: Set<string> | undefined, w: string) => !!set && (set.has(w) || (!!l.nocase && set.has(w.toLowerCase())));
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const prev = s[i - 1];
    const lineStart = i === 0 || prev === "\n" || /\s/.test(prev);
    // Commentaire sur une ligne (`#` seulement après un blanc : `$#`, `a#b` n'en sont pas).
    const lc = l.line?.find((p) => s.startsWith(p, i) && (p !== "#" || lineStart));
    if (lc) {
      const end = s.indexOf("\n", i);
      const stop = end < 0 ? s.length : end;
      emit(out, "com", s.slice(i, stop));
      i = stop;
      continue;
    }
    const bc = l.block?.find(([a]) => s.startsWith(a, i));
    if (bc) {
      const end = s.indexOf(bc[1], i + bc[0].length);
      const stop = end < 0 ? s.length : end + bc[1].length;
      emit(out, "com", s.slice(i, stop));
      i = stop;
      continue;
    }
    if (c === "'" && l.charQuote) {
      CHAR.lastIndex = i;
      LIFETIME.lastIndex = i;
      const m = CHAR.exec(s) ?? LIFETIME.exec(s);
      if (m) emit(out, m[0].endsWith("'") ? "str" : "meta", m[0]);
      else emit(out, null, c);
      i += m ? m[0].length : 1;
      continue;
    }
    const lq = l.long?.find((q) => s.startsWith(q, i));
    const q = lq ?? l.quotes?.find((d) => d === c);
    if (q) {
      let k = i + q.length;
      let closed = false;
      while (k < s.length) {
        if (s[k] === "\\" && !(q === "'" && l.rawSingle)) k += 2;
        else if (s.startsWith(q, k)) {
          k += q.length;
          closed = true;
          break;
        } else if (s[k] === "\n" && !lq) break;
        else k++;
      }
      // Guillemet seul sur sa ligne (apostrophe, durée de vie Rust `'a`) : pas une chaîne.
      if (!closed && !lq) {
        emit(out, null, c);
        i++;
        continue;
      }
      const str = s.slice(i, Math.min(k, s.length));
      emit(out, l.key === ":" && /^\s*:(?!:)/.test(s.slice(k, k + 8)) ? "attr" : "str", str);
      i += str.length;
      continue;
    }
    if (/\d/.test(c) && !isWord(prev) && !(l.dash && prev === "-" && isWord(s[i - 2]))) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(s)!;
      emit(out, "num", m[0]);
      i += m[0].length;
      continue;
    }
    const meta = l.meta?.find((p) => s.startsWith(p, i) && !isWord(prev));
    if (meta) {
      let v = "";
      if (meta === "$" && s[i + 1] === "{") {
        // `${NOM}` du shell, sur une ligne.
        const end = s.indexOf("}", i);
        if (end > 0 && !s.slice(i, end).includes("\n")) v = s.slice(i, end + 1);
      } else {
        ident.lastIndex = i + meta.length;
        const m = ident.exec(s);
        if (m) v = meta + m[0];
      }
      if (v) {
        emit(out, has(l.lit, v) ? "lit" : "meta", v);
        i += v.length;
        continue;
      }
    }
    if (!isWord(prev) || (l.dash && prev === "-")) {
      ident.lastIndex = i;
      const m = ident.exec(s);
      if (m) {
        const w = m[0];
        const after = s.slice(i + w.length, i + w.length + 64);
        let k: SynKind | null = null;
        if (l.key === ":" && /^\s*:(?!:)(?=\s|$)/.test(after) && !has(l.kw, w)) k = "attr";
        else if (l.key === "=" && /^\s*=(?!=)/.test(after) && !has(l.kw, w)) k = "attr";
        else if (has(l.kw, w)) k = "kw";
        else if (has(l.lit, w)) k = "lit";
        else if (/^\s*\(/.test(after)) k = "fn";
        else if (l.types && /^\p{Lu}/u.test(w) && /\p{Ll}/u.test(w)) k = "type";
        emit(out, k, w);
        i += w.length;
        continue;
      }
    }
    emit(out, null, c);
    i++;
  }
  return out;
}

/** Diff unifié : lignes ajoutées, retirées, en-têtes de bloc et de fichier. */
function diff(s: string): SynToken[] {
  const out: SynToken[] = [];
  const lines = s.split("\n");
  lines.forEach((line, n) => {
    const k: SynKind | null = /^(\+\+\+|---|diff |index )/.test(line) ? "meta" : line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : null;
    emit(out, k, line);
    if (n < lines.length - 1) emit(out, null, "\n");
  });
  return out;
}

/** XML / HTML : commentaires, balises, attributs et leurs valeurs. */
function xml(s: string): SynToken[] {
  const out: SynToken[] = [];
  let i = 0;
  while (i < s.length) {
    if (s.startsWith("<!--", i)) {
      const end = s.indexOf("-->", i + 4);
      const stop = end < 0 ? s.length : end + 3;
      emit(out, "com", s.slice(i, stop));
      i = stop;
      continue;
    }
    const tag = /<\/?[\w:.-]+|<[!?][\w-]*/y;
    tag.lastIndex = i;
    const m = s[i] === "<" ? tag.exec(s) : null;
    if (!m) {
      const next = s.indexOf("<", i + 1);
      const stop = next < 0 ? s.length : next;
      emit(out, null, s.slice(i, stop));
      i = stop;
      continue;
    }
    emit(out, "tag", m[0]);
    i += m[0].length;
    // Attributs jusqu'à la fin de la balise.
    while (i < s.length && s[i] !== ">" && s[i] !== "<") {
      const attr = /[\w:@.#-]+/y;
      attr.lastIndex = i;
      const a = attr.exec(s);
      if (a) {
        emit(out, "attr", a[0]);
        i += a[0].length;
        continue;
      }
      if (s[i] === '"' || s[i] === "'") {
        const end = s.indexOf(s[i], i + 1);
        const stop = end < 0 ? s.length : end + 1;
        emit(out, "str", s.slice(i, stop));
        i = stop;
        continue;
      }
      emit(out, null, s[i]);
      i++;
    }
    if (s[i] === ">") {
      emit(out, "tag", ">");
      i++;
    }
  }
  return out;
}
