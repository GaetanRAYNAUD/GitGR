import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { Worktree } from "../lib/types";
import { REPO_A } from "../test/utils";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useWorktrees } from "./worktrees";

const DIR = "C:/Users/demo/Projects/GitGR-essai";
const w = { path: DIR, branch: "essai", head: "a".repeat(40), locked: null } as Worktree;

async function choose(value: string | null) {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  useDialogs.getState().answer(value);
}

afterEach(() => vi.restoreAllMocks());

describe("supprimer un worktree", () => {
  it("avec des modifications : jamais forcé sans une seconde confirmation", async () => {
    const remove = vi.spyOn(api, "removeWorktree").mockImplementation(async (_p, _d, force) => {
      if (!force) throw "worktree_dirty";
    });
    useApp.setState({ tabs: [REPO_A, DIR], active: REPO_A });
    let run = useWorktrees.getState().remove(REPO_A, w);
    await choose("remove");
    await choose(null);
    expect(await run).toBe(false);
    expect(remove.mock.calls).toEqual([[REPO_A, DIR, false]]);
    expect(useApp.getState().tabs).toContain(DIR);

    run = useWorktrees.getState().remove(REPO_A, w);
    await choose("remove");
    await choose("force");
    expect(await run).toBe(true);
    expect(remove).toHaveBeenLastCalledWith(REPO_A, DIR, true);
    // Son dossier n'existe plus : son onglet se ferme.
    expect(useApp.getState().tabs).toEqual([REPO_A]);
  });

  it("autre refus de git : l'erreur, sans proposer de forcer", async () => {
    vi.spyOn(api, "removeWorktree").mockRejectedValue("worktree_locked");
    useApp.setState({ tabs: [REPO_A, DIR], active: REPO_A });
    const run = useWorktrees.getState().remove(REPO_A, w);
    await choose("remove");
    expect(await run).toBe(false);
    expect(useDialogs.getState().current).toBeNull();
    expect(useApp.getState().error).toBe("worktree_locked");
    expect(useApp.getState().tabs).toContain(DIR);
  });
});

describe("créer un worktree", () => {
  it("nouvelle branche depuis un commit ; un refus garde l'erreur et n'ouvre rien", async () => {
    vi.spyOn(api, "suggestWorktreeDir").mockResolvedValue(DIR);
    const add = vi.spyOn(api, "addWorktree").mockRejectedValue("worktree_exists");
    const open = vi.spyOn(useApp.getState(), "openPath");
    const run = useWorktrees.getState().create(REPO_A, { start: "origin/main", startLabel: "origin/main" });
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer({ value: "essai", second: ` ${DIR} `, checked: true });
    expect(await run).toBe(false);
    expect(add).toHaveBeenCalledWith(REPO_A, DIR, { newBranch: "essai", start: "origin/main" });
    expect(useApp.getState().error).toBe("worktree_exists");
    expect(open).not.toHaveBeenCalled();
  });
});
