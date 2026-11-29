import { describe, expect, it } from "vitest";
import type { CiRun } from "../lib/types";
import { ciByCommit, graphCiContext } from "./ciRuns";
import type { PullContext } from "./pullList";

const run = (id: number, sha: string, state: CiRun["state"]): CiRun => ({ id, name: "CI", title: null, state, branch: "main", sha, event: "push", url: null, created: id, updated: id });

describe("CI par commit", () => {
  it("garde l'état le plus important et toutes les exécutions", () => {
    const m = ciByCommit([run(3, "a", "success"), run(2, "a", "failure"), run(1, "b", "running"), run(0, "b", "success")]);
    expect(m.get("a")?.state).toBe("failure");
    expect(m.get("a")?.runs.map((r) => r.id)).toEqual([3, 2]);
    expect(m.get("b")?.state).toBe("running");
    expect(m.has("c")).toBe(false);
  });

  it("le graphe suit origin, sinon le premier remote avec un compte", () => {
    const ctx = (remote: string, account: string | null) => ({ remote, account }) as PullContext;
    expect(graphCiContext([ctx("fork", "a"), ctx("origin", "b")])?.remote).toBe("origin");
    expect(graphCiContext([ctx("origin", null), ctx("fork", "a")])?.remote).toBe("fork");
    expect(graphCiContext([ctx("origin", null)])).toBeNull();
  });
});
