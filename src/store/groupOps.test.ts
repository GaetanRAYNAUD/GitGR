import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { WorkStatus } from "../lib/types";
import { REPO_A, REPO_B, REPO_C } from "../test/utils";
import { useApp } from "./app";
import { useDialogs, type InputAnswer, type InputRequest } from "./dialogs";
import { branchGroup, commitGroup, fetchGroup, pullGroup, pushGroup, stageGroup, switchGroup } from "./groupOps";
import { useOps } from "./ops";
import { useProfiles } from "./profiles";

// Groupe de trois dépôts, aucun ouvert en onglet : les commandes partent telles quelles.
const s = () => useApp.getState();
const notice = () => s().notice?.text ?? "";
let id = "";

const done = { stashed: false, stashKept: false, conflicts: false } as never;
const file = (path: string) => ({ path }) as never;
const status = (o: Partial<Record<"staged" | "unstaged" | "conflicted", string[]>> & { operation?: string } = {}) =>
  ({
    staged: (o.staged ?? []).map(file),
    unstaged: (o.unstaged ?? []).map(file),
    conflicted: (o.conflicted ?? []).map(file),
    operation: o.operation ?? null,
  }) as unknown as WorkStatus;

/** Refs d'un dépôt : sa branche courante, ses autres locales, ses distantes (`origin/x`). */
const refs = (head: string, locals: string[] = [], remotes: string[] = []) =>
  ({
    head: "a".repeat(40),
    headBranch: head,
    remotes: [{ name: "origin", url: "x", pushUrl: null }],
    refs: [
      ...[head, ...locals].map((short) => ({ name: `refs/heads/${short}`, short, kind: "local", target: "a".repeat(40) })),
      ...remotes.map((short) => ({ name: `refs/remotes/${short}`, short, kind: "remote", target: "a".repeat(40) })),
    ],
  }) as never;

/** Attend la fenêtre, la rend, puis y répond. */
async function answer(value: InputAnswer | null): Promise<InputRequest> {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  const request = useDialogs.getState().current!.request as InputRequest;
  useDialogs.getState().answer(value);
  return request;
}

beforeEach(() => {
  useApp.setState({ repos: [REPO_A, REPO_B, REPO_C].map((path) => ({ path, name: path.split("/").pop()! })) as never });
  id = s().createGroup("Clients", [REPO_A, REPO_B, REPO_C]);
});
afterEach(() => vi.restoreAllMocks());

describe("actions d'un groupe", () => {
  it("fetch : un dépôt après l'autre ; un échec n'arrête pas les autres et il est nommé", async () => {
    let inFlight = 0;
    const order: string[] = [];
    vi.spyOn(api, "fetch").mockImplementation(async (p) => {
      expect(++inFlight).toBe(1);
      await Promise.resolve();
      inFlight--;
      order.push(p);
      if (p === REPO_B) throw "network_unreachable";
    });
    await fetchGroup(id);
    expect(order).toEqual([REPO_A, REPO_B, REPO_C]);
    expect(notice()).toMatch(/^Fetch de Clients : 1 dépôt non récupéré\. api-backend : /);
    expect(notice()).not.toContain("dotfiles");
  });

  it("un dépôt où une commande tourne est passé ; tout va bien : un seul message", async () => {
    const fetch = vi.spyOn(api, "fetch").mockResolvedValue();
    useOps.setState({ running: { [REPO_A]: "pull" } });
    await fetchGroup(id);
    expect(fetch.mock.calls.map(([p]) => p)).toEqual([REPO_B, REPO_C]);
    expect(notice()).toContain("GitGR : une commande tourne déjà");
    useOps.setState({ running: {} });
    await fetchGroup(id);
    expect(notice()).toBe("Fetch de Clients terminé.");
  });

  it("pas deux actions à la fois sur le même groupe, et la place est libérée après un échec", async () => {
    let release = () => {};
    const fetch = vi.spyOn(api, "fetch").mockImplementationOnce(() => new Promise<void>((_, reject) => (release = () => reject("network_unreachable"))));
    const first = fetchGroup(id);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const push = vi.spyOn(api, "push");
    await pushGroup(id);
    expect(push).not.toHaveBeenCalled();
    expect(notice()).toBe("Une action tourne déjà sur Clients : attendez qu’elle finisse.");
    fetch.mockResolvedValue();
    release();
    await first;
    await fetchGroup(id);
    expect(notice()).toBe("Fetch de Clients terminé.");
  });

  it("pull : avance rapide seulement, avec l'auto-stash propre à chaque dépôt", async () => {
    const pull = vi.spyOn(api, "pull").mockResolvedValue(done);
    useApp.setState((st) => ({ settings: { ...st.settings, autoStash: false }, repoUi: { [REPO_B]: { collapsed: [], hidden: [], autoStash: true } } }));
    await pullGroup(id);
    expect(pull.mock.calls).toEqual([
      [REPO_A, "ff-only", false],
      [REPO_B, "ff-only", true],
      [REPO_C, "ff-only", false],
    ]);
  });

  it("push : jamais forcé ; un dépôt dont l'identité est refusée n'est pas poussé", async () => {
    const push = vi.spyOn(api, "push").mockResolvedValue(undefined as never);
    useProfiles.setState({ confirmIdentity: async (p: string) => p !== REPO_B } as never);
    await pushGroup(id);
    expect(push.mock.calls).toEqual([
      [REPO_A, false, null],
      [REPO_C, false, null],
    ]);
    expect(notice()).toMatch(/^Push de Clients : 1 dépôt non poussé\. api-backend : /);
  });
});

describe("branche d'un groupe", () => {
  it("créer : la branche est créée où elle manque, on y bascule où elle existe, le reste est laissé", async () => {
    vi.spyOn(api, "repoRefs").mockImplementation(async (p) => (p === REPO_A ? refs("main") : p === REPO_B ? refs("main", ["lot-1"]) : refs("lot-1")));
    const create = vi.spyOn(api, "createBranch").mockResolvedValue(done);
    const checkout = vi.spyOn(api, "checkout").mockResolvedValue(done);
    const run = branchGroup(id);
    const request = await answer({ value: "lot-1", checked: true, picked: [REPO_A, REPO_B, REPO_C] });
    await run;
    // La fenêtre dit d'avance ce qui sera fait, et n'offre pas de cocher un dépôt déjà dessus.
    expect(request.picks!.status!(REPO_A, "lot-1", true)).toMatchObject({ ref: "main", disabled: false });
    expect(request.picks!.status!(REPO_C, "lot-1", true)).toMatchObject({ disabled: true });
    expect(create.mock.calls).toEqual([[REPO_A, "lot-1", null, true, true]]);
    expect(checkout.mock.calls).toEqual([[REPO_B, "lot-1", true]]);
    expect(notice()).toBe("lot-1 créée dans Clients (3 dépôts).");
  });

  it("créer sans basculer : une branche apparue entre-temps est nommée, pas comptée comme créée", async () => {
    const read = vi.spyOn(api, "repoRefs").mockResolvedValue(refs("main"));
    const create = vi.spyOn(api, "createBranch").mockResolvedValue(done);
    const run = branchGroup(id);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    read.mockImplementation(async (p) => (p === REPO_B ? refs("main", ["lot-1"]) : refs("main")));
    await answer({ value: "lot-1", checked: false, picked: [REPO_A, REPO_B] });
    await run;
    expect(create.mock.calls).toEqual([[REPO_A, "lot-1", null, false, true]]);
    expect(notice()).toMatch(/1 dépôt en échec\. api-backend : /);
  });

  it("basculer : la locale, sinon la distante suivie ; absente partout : rien n'est touché", async () => {
    vi.spyOn(api, "repoRefs").mockImplementation(async (p) => {
      if (p === REPO_C) throw "path_not_found";
      return p === REPO_A ? refs("main", ["lot-1"]) : refs("main", [], ["origin/lot-1"]);
    });
    const checkout = vi.spyOn(api, "checkout").mockResolvedValue(done);
    const track = vi.spyOn(api, "checkoutRemote").mockResolvedValue([done, "lot-1"] as never);
    const run = switchGroup(id);
    const request = await answer({ value: "lot-1", checked: false, picked: [REPO_A, REPO_B, REPO_C] });
    await run;
    expect(request.picks!.status!(REPO_B, "lot-1", false)).toMatchObject({ ref: "origin/lot-1", disabled: false });
    expect(request.picks!.status!(REPO_C, "lot-1", false)).toMatchObject({ disabled: true });
    expect(checkout.mock.calls).toEqual([[REPO_A, "lot-1", true]]);
    expect(track.mock.calls).toEqual([[REPO_B, "origin/lot-1", true]]);
    expect(notice()).toMatch(/1 dépôt en échec\. dotfiles : /);
  });

  it("fenêtre annulée, ou aucun dépôt coché : rien n'est lancé", async () => {
    vi.spyOn(api, "repoRefs").mockResolvedValue(refs("main", ["lot-1"]));
    const checkout = vi.spyOn(api, "checkout");
    const create = vi.spyOn(api, "createBranch");
    for (const reply of [null, { value: "lot-1", checked: true, picked: [] }]) {
      for (const action of [branchGroup, switchGroup]) {
        const run = action(id);
        await answer(reply);
        await run;
      }
    }
    expect(checkout).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe("commit d'un groupe", () => {
  it("tout indexer : jamais dans un dépôt en conflit ou au milieu d'une opération", async () => {
    vi.spyOn(api, "workStatus").mockImplementation(async (p) =>
      p === REPO_A ? status({ unstaged: ["a"] }) : p === REPO_B ? status({ unstaged: ["b"], conflicted: ["c"] }) : status({ unstaged: ["d"], operation: "rebase" }),
    );
    const stage = vi.spyOn(api, "stageAll").mockResolvedValue();
    await stageGroup(id);
    expect(stage.mock.calls).toEqual([[REPO_A]]);
    expect(notice()).toMatch(/2 dépôts laissés\. api-backend : .* · dotfiles : /);
  });

  it("commiter : résumé et description, tout indexé d'abord si demandé, hooks selon le dépôt", async () => {
    vi.spyOn(api, "workStatus").mockImplementation(async (p) => (p === REPO_A ? status({ unstaged: ["a"] }) : p === REPO_B ? status({ staged: ["b"], unstaged: ["b"] }) : status()));
    const calls: string[] = [];
    vi.spyOn(api, "stageAll").mockImplementation(async (p) => void calls.push(`stage ${p}`));
    const commit = vi.spyOn(api, "commit").mockImplementation(async (p) => {
      calls.push(`commit ${p}`);
      return undefined as never;
    });
    useApp.setState({ repoUi: { [REPO_B]: { collapsed: [], hidden: [], skipHooks: true } } });
    const run = commitGroup(id);
    const request = await answer({ value: "Lot 1", second: " détail ", checked: true, picked: [REPO_A, REPO_B] });
    await run;
    // Un dépôt a déjà des fichiers indexés : on ne propose pas d'office de tout indexer.
    expect(request.checkbox?.checked).toBe(false);
    // Le même fichier indexé et modifié ne compte qu'une fois ; rien à commiter : pas cochable.
    expect(request.picks!.status!(REPO_B, "", true).hint).toContain("1");
    expect(request.picks!.status!(REPO_A, "", false).disabled).toBe(true);
    expect(request.picks!.status!(REPO_C, "", true).disabled).toBe(true);
    expect(calls).toEqual([`stage ${REPO_A}`, `commit ${REPO_A}`, `stage ${REPO_B}`, `commit ${REPO_B}`]);
    expect(commit.mock.calls).toEqual([
      [REPO_A, "Lot 1\n\ndétail", false, false],
      [REPO_B, "Lot 1\n\ndétail", false, true],
    ]);
    expect(notice()).toBe("« Lot 1 » commité dans Clients (2 dépôts).");
  });

  it("commiter : conflit apparu, plus rien d'indexé ou identité refusée — pas de commit, dit à la fin", async () => {
    const read = vi.spyOn(api, "workStatus").mockResolvedValue(status({ staged: ["a"] }));
    const stage = vi.spyOn(api, "stageAll").mockResolvedValue();
    const commit = vi.spyOn(api, "commit").mockResolvedValue(undefined as never);
    useProfiles.setState({ confirmIdentity: async () => false } as never);
    const run = commitGroup(id);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    read.mockImplementation(async (p) => (p === REPO_A ? status({ staged: ["a"], conflicted: ["c"] }) : p === REPO_B ? status({ unstaged: ["b"] }) : status({ staged: ["d"] })));
    await answer({ value: "Lot 1", checked: false, picked: [REPO_A, REPO_B, REPO_C] });
    await run;
    expect(stage).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(notice()).toMatch(/^Commit dans Clients : 3 dépôts en échec\./);
  });
});
