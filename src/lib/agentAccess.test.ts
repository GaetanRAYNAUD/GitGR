import { describe, expect, it } from "vitest";
import { accessOf } from "./agentAccess";
import cases from "./agentAccess.cases.json";
import type { AgentRules } from "./types";

describe("accès des agents à un dépôt", () => {
  it.each(cases)("$name", ({ rules, root, main, direct, via, level, fromMain }) => {
    const all = { enabled: true, repos: [], worktrees: [], repoLevels: {}, ...rules } as AgentRules;
    const access = accessOf(all, root, main);
    expect(access).toMatchObject({ direct, via, level, inherited: { fromMain } });
  });
});
