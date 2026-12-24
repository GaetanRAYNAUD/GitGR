import { describe, expect, it } from "vitest";
import { actionText, AGENT_TOOLS, decide, fail, ok, pageText, safeRelative, summarize, toolKind, toolLabel } from "./agents";

describe("outils des agents", () => {
  it("classe chaque outil, selon ses arguments pour reset et push", () => {
    expect(toolKind("status", {})).toBe("read");
    expect(toolKind("commit", {})).toBe("write");
    expect(toolKind("delete_branch", {})).toBe("destructive");
    expect(toolKind("reset", { mode: "mixed" })).toBe("write");
    expect(toolKind("reset", { mode: "hard" })).toBe("destructive");
    expect(toolKind("push", {})).toBe("write");
    expect(toolKind("push", { force_with_lease: true })).toBe("destructive");
    expect(toolKind("rm", {})).toBeNull();
    expect(AGENT_TOOLS.every((tool) => toolKind(tool, {}) !== null)).toBe(true);
  });

  it("le niveau décide : faire, demander ou refuser", () => {
    expect(decide("read", "read")).toBe("run");
    expect(decide("read", "write")).toBe("deny");
    expect(decide("common", "write")).toBe("run");
    expect(decide("common", "destructive")).toBe("confirm");
    expect(decide("all", "destructive")).toBe("run");
  });

  it("refuse les chemins qui sortent du dépôt", () => {
    expect(safeRelative("src/a.ts")).toBe(true);
    expect(safeRelative("../a")).toBe(false);
    expect(safeRelative("a/../../b")).toBe(false);
    expect(safeRelative("/etc/passwd")).toBe(false);
    expect(safeRelative("C:\\Windows")).toBe(false);
  });

  it("résume un appel sans contenu de fichier", () => {
    expect(summarize("commit", { repo: "/r", message: "Fix: le bug\n\ncorps" })).toBe("commit Fix: le bug");
    expect(summarize("stage", { repo: "/r", paths: ["a", "b", "c", "d", "e"] })).toBe("stage a, b, c (+2)");
    expect(summarize("push", { repo: "/r", force_with_lease: true })).toBe("push --force-with-lease");
    expect(summarize("push", { repo: "/r", tag: "v1", remote: "origin" })).toBe("push v1 origin");
    expect(summarize("fetch", { repo: "/r" })).toBe("fetch");
  });

  it("une entrée du journal en mots : l'outil traduit, ses arguments à part", () => {
    expect(actionText("create_branch", "create_branch agent/x").rest).toBe("agent/x");
    expect(actionText("fetch", "fetch").rest).toBe("");
    expect(actionText("create_branch", "create_branch agent/x").label).not.toBe("create_branch");
    expect(toolLabel("outil_inconnu")).toBe("outil_inconnu");
  });

  it("répond à l'agent en anglais, au format MCP", () => {
    const err = fail("refused_by_user");
    expect(err.isError).toBe(true);
    expect(err.structuredContent).toMatchObject({ error: "refused_by_user", message: "The user refused this action in GitGR." });
    expect(err.content[0].text).toMatch(/^refused_by_user: /);
    expect(fail("auth_failed").structuredContent?.message).not.toMatch(/[éè]/);
    const page = ok({ text: "diff\n", totalLines: 900, truncated: true, nextOffset: 400 });
    expect(page.content[0].text).toContain("offset=400");
    expect(ok({ sha: "abc" }).content[0].text).toContain('"sha": "abc"');
  });

  it("classe les outils de forge, du stage par lignes et de l'affichage", () => {
    expect(toolKind("pulls", {})).toBe("read");
    expect(toolKind("ci_log", {})).toBe("read");
    expect(toolKind("show_in_gitgr", {})).toBe("read");
    expect(toolKind("create_pull", {})).toBe("write");
    expect(toolKind("stage_lines", {})).toBe("write");
    expect(toolKind("activity", {})).toBeNull();
  });

  it("CI : relancer est courant ; lancer et annuler se confirment ; les paramètres restent hors du journal", () => {
    expect(toolKind("ci_retry", {})).toBe("write");
    for (const tool of ["ci_play", "ci_dispatch", "ci_cancel"]) expect(toolKind(tool, {})).toBe("destructive");
    expect(summarize("ci_dispatch", { workflow: "release.yml", branch: "main", inputs: { token: "secret" }, variables: { KEY: "secret" } })).toBe("ci_dispatch release.yml main");
    expect(summarize("ci_play", { run: 299, job: 2992 })).toBe("ci_play #299 job 2992");
  });

  it("le refus de la forge et les précisions sont dans le texte lu par l'agent", () => {
    const r = fail("ci_dispatch_refused:Required input 'level' not provided");
    expect(r.structuredContent?.error).toBe("ci_dispatch_refused");
    expect(r.content[0].text).toContain("Required input 'level' not provided");
    expect(fail("unknown_workflow", { available: ["release.yml"] }).content[0].text).toContain("release.yml");
  });

  it("découpe un long texte par lignes, avec la suite", () => {
    const text = Array.from({ length: 1000 }, (_, i) => `ligne ${i}`).join("\n") + "\n";
    const first = pageText(text, 0, 100);
    expect(first.truncated).toBe(true);
    expect(first.text.length).toBeLessThanOrEqual(100);
    const next = pageText(text, first.nextOffset!, 100);
    expect(next.text.startsWith(`ligne ${first.nextOffset}\n`)).toBe(true);
    expect(pageText("a\nb\n", 0)).toEqual({ text: "a\nb\n", totalLines: 2, truncated: false, nextOffset: null });
  });
});
