import { describe, expect, it } from "vitest";
import commandsRs from "../../src-tauri/src/commands.rs?raw";
import libRs from "../../src-tauri/src/lib.rs?raw";
import linksRs from "../../src-tauri/src/links.rs?raw";
import apiTs from "./api.ts?raw";

// L'interface simulée n'appelle jamais le Rust : une commande mal nommée, pas enregistrée ou à qui
// il manque un argument n'y échouerait pas. Les deux côtés sont comparés dans leurs sources.

const lf = (text: string) => text.replace(/\r\n/g, "\n");

/** Texte entre la parenthèse ouverte juste avant `start` et celle qui la ferme. */
function inParens(text: string, start: number): string {
  let depth = 1;
  let i = start;
  for (; depth > 0 && i < text.length; i++) depth += "({[".includes(text[i]) ? 1 : ")}]".includes(text[i]) ? -1 : 0;
  return text.slice(start, i - 1);
}

/** Découpe aux virgules de premier niveau. */
function split(text: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of text) {
    if ("({[<".includes(c)) depth++;
    if (")}]>".includes(c)) depth--;
    if (c === "," && depth === 0) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

const camel = (s: string) => s.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/** Commandes Rust : nom des arguments attendus de l'interface, et s'ils sont facultatifs. */
function rustCommands(): Map<string, Map<string, boolean>> {
  const out = new Map<string, Map<string, boolean>>();
  for (const src of [commandsRs, linksRs].map(lf)) {
    for (const m of src.matchAll(/#\[tauri::command[^\]]*\]\n(?:#\[[^\n]*\n)*pub (?:async )?fn (\w+)\(/g)) {
      const args = new Map<string, boolean>();
      for (const p of split(inParens(src, m.index + m[0].length))) {
        const [name, type] = [p.slice(0, p.indexOf(":")).trim(), p.slice(p.indexOf(":") + 1).trim()];
        // Fournis par Tauri, pas par l'interface.
        if (/\bState<|^StoreState|AppHandle|Window|Channel/.test(type)) continue;
        args.set(camel(name.replace(/^mut /, "")), type.startsWith("Option<"));
      }
      out.set(m[1], args);
    }
  }
  return out;
}

/** Appels de l'interface : commande et noms des arguments passés. */
function calls(): { cmd: string; args: string[] }[] {
  const src = lf(apiTs);
  return [...src.matchAll(/\binvoke(?:<[^(]*>)?\(\s*"(\w+)"/g)].map((m) => {
    const rest = inParens(src, m.index + m[0].length).replace(/^\s*,\s*/, "").trim().replace(/,$/, "");
    const args = rest.startsWith("{") ? split(rest.slice(1, rest.lastIndexOf("}"))).map((a) => /^\w+/.exec(a)?.[0] ?? a) : [];
    return { cmd: m[1], args };
  });
}

describe("commandes Tauri", () => {
  const rust = rustCommands();
  const used = calls();
  const handler = /generate_handler!\[([\s\S]*?)\]/.exec(lf(libRs))![1];
  const registered = new Set(split(handler).map((c) => c.split("::").pop()!));

  it("sont lues des deux côtés", () => {
    expect(rust.size).toBeGreaterThan(200);
    expect(used.length).toBeGreaterThan(200);
  });

  it("chaque commande appelée existe, est enregistrée, et reçoit ses arguments", () => {
    const wrong = used.flatMap(({ cmd, args }) => {
      const want = rust.get(cmd);
      if (!want || !registered.has(cmd)) return [`${cmd} : pas enregistrée`];
      return [
        ...[...want].filter(([name, optional]) => !optional && !args.includes(name)).map(([name]) => `${cmd} : il manque ${name}`),
        ...args.filter((a) => !want.has(a)).map((a) => `${cmd} : ${a} inconnu`),
      ];
    });
    expect(wrong).toEqual([]);
  });

  it("chaque commande enregistrée est appelée", () => {
    const names = new Set(used.map((c) => c.cmd));
    expect([...registered].filter((c) => !names.has(c))).toEqual([]);
  });
});
