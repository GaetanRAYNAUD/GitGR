import { describe, expect, it } from "vitest";
import type { PlanRow } from "../../lib/rebasePlan";
import { squashTarget } from "./RebaseView";

const row = (sha: string, action: PlanRow["action"]): PlanRow => ({ sha, subject: sha, original: sha, action, message: sha, pushed: false, time: 0 });

describe("squashTarget", () => {
  it("le précédent qui n'est pas retiré", () => {
    const rows = [row("a", "pick"), row("b", "drop"), row("c", "squash")];
    expect(squashTarget(rows, 2)?.sha).toBe("a");
    expect(squashTarget(rows, 0)).toBeNull();
  });
});
