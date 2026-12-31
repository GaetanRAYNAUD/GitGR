import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { UndoEntry } from "../lib/undo";
import { nextEntry, onReplay, restoreAgentUndo, useUndo } from "./undo";

const state = (head: string) => ({ head, headBranch: "main", branches: { main: head } });
const entry = (label: string, agent?: string): UndoEntry => ({ label, before: state("a"), after: state("b"), soft: true, agent });

afterEach(() => vi.restoreAllMocks());

describe("restoreAgentUndo", () => {
  it("reprend une fois ce que des agents ont fait GitGR fermé", async () => {
    const left = vi.spyOn(api, "agentUndoLeft").mockResolvedValue([entry("branch", "Codex"), entry("commit", "Claude Code")]);
    await Promise.all([restoreAgentUndo("/r1"), restoreAgentUndo("/r1")]);
    expect(nextEntry("/r1", "undo")).toMatchObject({ label: "commit", agent: "Claude Code" });
    // Annulée puis dépôt rouvert : elle ne revient pas.
    useUndo.getState().moved("/r1", "undo");
    await restoreAgentUndo("/r1");
    expect(left).toHaveBeenCalledTimes(1);
    expect(nextEntry("/r1", "undo")).toMatchObject({ label: "branch" });
  });

  it("laisse la pile de la session, et retente après un échec", async () => {
    useUndo.getState().record("/r2", entry("merge"));
    const left = vi.spyOn(api, "agentUndoLeft").mockResolvedValue([entry("commit", "Codex")]);
    await restoreAgentUndo("/r2");
    expect(nextEntry("/r2", "undo")).toMatchObject({ label: "merge" });
    left.mockRejectedValueOnce("illisible");
    await restoreAgentUndo("/r3");
    expect(nextEntry("/r3", "undo")).toBeUndefined();
    await restoreAgentUndo("/r3");
    expect(nextEntry("/r3", "undo")).toMatchObject({ label: "commit" });
  });
});

it("onReplay suit une opération annulée puis rétablie, jusqu'à ce qu'elle soit oubliée", () => {
  const mine = entry("squash");
  const seen: string[] = [];
  const undo = useUndo.getState();
  undo.record("/r4", mine);
  onReplay("/r4", mine, (dir) => seen.push(dir));
  undo.moved("/r4", "undo");
  undo.moved("/r4", "redo");
  undo.moved("/r4", "undo");
  undo.record("/r4", entry("commit"));
  expect(seen).toEqual(["undo", "redo", "undo"]);
});
