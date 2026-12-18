import { describe, expect, it } from "vitest";
import { createStep, missingRepo, repoBranches, type RepoBranches, suggestedSwitch, switchStep } from "./groupBranch";
import type { GitRef, RefsInfo } from "./types";

const ref = (short: string, kind: GitRef["kind"]): GitRef => ({
  name: kind === "local" ? `refs/heads/${short}` : `refs/remotes/${short}`,
  short,
  kind,
  target: "abc",
  upstream: null,
} as GitRef);

const repo = (path: string, head: string | null, locals: string[], remotes: string[] = [], remoteNames = ["origin"]): RepoBranches => ({
  path,
  head,
  locals: new Set(locals),
  remotes: new Set(remotes),
  remoteNames,
});

describe("repoBranches", () => {
  it("sépare locales et distantes, origin d'abord", () => {
    const refs = {
      head: "abc",
      headBranch: "main",
      refs: [ref("main", "local"), ref("upstream/x", "remote"), ref("origin/main", "remote")],
      stashes: 0,
      autostash: null,
      remotes: [{ name: "upstream" }, { name: "origin" }],
    } as unknown as RefsInfo;
    const r = repoBranches("/a", refs);
    expect(r.head).toBe("main");
    expect([...r.locals]).toEqual(["main"]);
    expect(r.remotes.has("origin/main")).toBe(true);
    expect(r.remoteNames).toEqual(["origin", "upstream"]);
  });
});

describe("createStep", () => {
  const r = repo("/a", "main", ["main", "feat/x"]);
  it("crée depuis la branche courante", () => {
    expect(createStep(r, "feat/y", true, false)).toEqual({ kind: "create" });
  });
  it("branche existante : bascule si la case est cochée, sinon laissé", () => {
    expect(createStep(r, "feat/x", true, false)).toEqual({ kind: "switch" });
    expect(createStep(r, "feat/x", false, false)).toEqual({ kind: "skip", why: "exists" });
  });
  it("déjà dessus, introuvable, occupé : laissé", () => {
    expect(createStep(r, "main", true, false)).toEqual({ kind: "skip", why: "current" });
    expect(createStep(missingRepo("/b"), "feat/y", true, false)).toEqual({ kind: "skip", why: "missing" });
    expect(createStep(r, "feat/y", true, true)).toEqual({ kind: "skip", why: "busy" });
  });
});

describe("switchStep", () => {
  it("la locale, sinon la distante d'origin d'abord", () => {
    expect(switchStep(repo("/a", "main", ["main", "feat"]), "feat", false)).toEqual({ kind: "switch" });
    const both = repo("/a", "main", ["main"], ["upstream/feat", "origin/feat"], ["origin", "upstream"]);
    expect(switchStep(both, "feat", false)).toEqual({ kind: "track", remote: "origin" });
    const other = repo("/a", "main", ["main"], ["upstream/feat"], ["origin", "upstream"]);
    expect(switchStep(other, "feat", false)).toEqual({ kind: "track", remote: "upstream" });
  });
  it("absente, déjà dessus, nom vide : laissé", () => {
    const r = repo("/a", "feat", ["feat"]);
    expect(switchStep(r, "nope", false)).toEqual({ kind: "skip", why: "absent" });
    expect(switchStep(r, "feat", false)).toEqual({ kind: "skip", why: "current" });
    expect(switchStep(r, "", false)).toEqual({ kind: "skip", why: "absent" });
  });
});

describe("suggestedSwitch", () => {
  it("la branche du dépôt affiché quand les autres n'y sont pas", () => {
    const repos = [repo("/a", "feat", ["main", "feat"]), repo("/b", "main", ["main"], ["origin/feat"])];
    expect(suggestedSwitch(repos, "/a")).toBe("feat");
  });
  it("sinon la plus répandue qui n'est pas courante partout", () => {
    const repos = [repo("/a", "main", ["main", "dev"]), repo("/b", "main", ["main"], ["origin/dev"]), repo("/c", "main", ["main"])];
    expect(suggestedSwitch(repos, "/a")).toBe("dev");
  });
  it("rien à proposer : vide", () => {
    expect(suggestedSwitch([repo("/a", "main", ["main"]), repo("/b", "main", ["main"])], "/a")).toBe("");
  });
});
