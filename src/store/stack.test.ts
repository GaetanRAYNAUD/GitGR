import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { PullList, PullSummary, StackExit, StackPush } from "../lib/types";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useGraph } from "./graph";
import { useOps } from "./ops";
import { useProfiles } from "./profiles";
import { usePullList } from "./pullList";
import { leaveStack, pushStack } from "./stack";

const PATH = "C:/depot";
const ACCOUNT = { id: "github|https://github.com|demo", kind: "github", url: "https://github.com", login: "demo", name: null } as const;

const b = (name: string, below: string | null, state: StackPush["state"]): StackPush => ({ name, below, state, remote: "origin", remoteBranch: name, remoteSha: state === "new" || state === "gone" ? null : `sha-${name}` });
const list = (over: Partial<PullList> = {}): PullList => ({ pulls: [], fetchedAt: 0, truncated: false, ...over });

beforeEach(() => {
  vi.restoreAllMocks();
  useDialogs.setState({ current: null, waiting: [], shown: { active: PATH, tabs: [PATH] } });
  useApp.setState({ error: null });
  useProfiles.setState({ profiles: [{ id: "p", name: "Perso", userName: "Demo", userEmail: "demo@exemple.fr", sshKey: null, rules: [], color: 0, accounts: [ACCOUNT] }], repoProfiles: { [PATH]: { active: "p", allowed: ["p"] } as never } });
  useGraph.setState({ graphs: { [PATH]: { refs: { head: null, headBranch: "b", refs: [], remotes: [{ name: "origin", url: "https://github.com/o/d.git", pushUrl: null }] } } } } as never);
  vi.spyOn(useProfiles.getState(), "confirmIdentity").mockResolvedValue(true);
  vi.spyOn(api, "listPulls").mockResolvedValue(list());
  vi.spyOn(api, "repoParent").mockResolvedValue(null);
  vi.spyOn(api, "remoteDefaultBranch").mockResolvedValue("main");
});

/** Demande affichée par `pushStack`. */
async function asked() {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  const request = useDialogs.getState().current!.request;
  if (request.kind !== "input") throw new Error("liste attendue");
  return request;
}

describe("pushStack", () => {
  it("force seulement où il le faut, laisse une branche en retard, crée les PR vers celle du dessous", async () => {
    vi.spyOn(api, "stack").mockResolvedValue([b("a", null, "force"), b("b", "a", "ahead"), b("c", "b", "upToDate"), b("d", "c", "behind")]);
    const push = vi.spyOn(api, "pushBranch").mockResolvedValue();
    const create = vi.spyOn(api, "createPull").mockImplementation(async (_k, _u, _a, r) => ({ number: r.sourceBranch === "a" ? 1 : 2, title: r.title, url: "", existing: false, warnings: [] }));
    const run = pushStack(PATH, "b");
    const request = await asked();
    expect(request.picks!.checked).toEqual(["a", "b", "c"]);
    expect(request.picks!.status!("d", "", true).disabled).toBe(true);
    expect(request.picks!.status!("b", "", true).ref).toBe("a");
    expect(request.picks!.status!("b", "", false).ref).toBeUndefined();
    // Rien n'est créé sur la forge sans l'avoir demandé.
    expect(request.checkbox!.checked).toBe(false);
    useDialogs.getState().answer({ value: "", checked: true, picked: ["a", "b"] });
    expect(await run).toBe(true);
    expect(push.mock.calls).toEqual([
      [PATH, "a", true, null, "sha-a"],
      [PATH, "b", false, null, null],
    ]);
    expect(create.mock.calls.map(([, , , r]) => [r.sourceBranch, r.targetBranch])).toEqual([
      ["a", "main"],
      ["b", "a"],
    ]);
  });

  it("une branche refusée n'arrête pas les autres, et sa PR n'est pas créée", async () => {
    vi.spyOn(api, "stack").mockResolvedValue([b("a", null, "new"), b("b", "a", "new")]);
    vi.spyOn(api, "pushBranch").mockImplementation(async (_p, name) => {
      if (name === "a") throw "push_rejected";
    });
    const create = vi.spyOn(api, "createPull");
    const run = pushStack(PATH, "a");
    await asked();
    useDialogs.getState().answer({ value: "", checked: true, picked: ["a", "b"] });
    expect(await run).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(useApp.getState().error).toMatch(/b .*a : /);
  });

  it("fork, ou liste incomplète : pousse sans proposer de PR", async () => {
    vi.spyOn(api, "stack").mockResolvedValue([b("a", null, "new"), b("b", "a", "new")]);
    vi.spyOn(api, "repoParent").mockResolvedValue({ repo: "autre/d", defaultBranch: "main" });
    let run = pushStack(PATH, "a");
    expect((await asked()).checkbox).toBeUndefined();
    useDialogs.getState().answer(null);
    expect(await run).toBe(false);
    vi.spyOn(api, "repoParent").mockResolvedValue(null);
    vi.spyOn(api, "listPulls").mockResolvedValue(list({ truncated: true }));
    run = pushStack(PATH, "a");
    expect((await asked()).checkbox).toBeUndefined();
    useDialogs.getState().answer(null);
    await run;
  });

  it("ne coche pas d'office ce qui écraserait des commits ou recréerait une branche, refuse celle qui en suit une autre", async () => {
    vi.spyOn(api, "stack").mockResolvedValue([b("a", null, "gone"), { ...b("b", "a", "other"), remoteBranch: "main" }, b("c", "b", "diverged"), b("d", "c", "ahead")]);
    const push = vi.spyOn(api, "pushBranch").mockResolvedValue();
    const run = pushStack(PATH, "a");
    const request = await asked();
    expect(request.picks!.checked).toEqual(["d"]);
    expect(request.picks!.items[1].label).toBe("b → origin/main");
    expect(request.picks!.status!("b", "", true).disabled).toBe(true);
    // Pas de PR vers la branche que b suit : elle contiendrait les commits de b.
    expect(request.picks!.status!("c", "", true).ref).toBeUndefined();
    useDialogs.getState().answer({ value: "", checked: false, picked: ["c"] });
    expect(await run).toBe(true);
    expect(push.mock.calls).toEqual([[PATH, "c", true, null, "sha-c"]]);
  });

  it.each(["network_unreachable", "network_stalled"])("%s : s'arrête, et « Réessayer » rouvre la fenêtre", async (code) => {
    vi.spyOn(api, "stack").mockResolvedValue([b("a", null, "new"), b("b", "a", "new")]);
    const push = vi.spyOn(api, "pushBranch").mockRejectedValue(code);
    const run = pushStack(PATH, "a");
    await asked();
    useDialogs.getState().answer({ value: "", checked: true, picked: ["a", "b"] });
    expect(await run).toBe(false);
    expect(push).toHaveBeenCalledTimes(1);
    useApp.getState().errorActions!.actions[0].onClick();
    expect((await asked()).picks!.items.map((i) => i.id)).toEqual(["a", "b"]);
    useDialogs.getState().answer(null);
  });

  it("n'annule pas une fenêtre ouverte pendant la lecture de la forge, et ne s'ouvre qu'une fois", async () => {
    const read = vi.spyOn(api, "stack").mockResolvedValue([b("a", null, "new"), b("b", "a", "new")]);
    let answerForge = (_: PullList) => {};
    const forge = vi.spyOn(api, "listPulls").mockReturnValue(new Promise((done) => (answerForge = done)));
    const run = pushStack(PATH, "a");
    await vi.waitFor(() => expect(forge).toHaveBeenCalled());
    expect(await pushStack(PATH, "a")).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    const other = useDialogs.getState().input({ repo: PATH, title: "Nouvelle branche", label: "Nom", initial: "", submit: "Créer" });
    answerForge(list());
    await vi.waitFor(() => expect(useDialogs.getState().waiting).toHaveLength(1));
    expect(useDialogs.getState().current!.request.title).toBe("Nouvelle branche");
    useDialogs.getState().answer({ value: "x", checked: false });
    expect((await other)?.value).toBe("x");
    expect((await asked()).picks).toBeDefined();
    useDialogs.getState().answer(null);
    expect(await run).toBe(false);
  });

  it("ferme l'issue de la branche, et ne coche pas la branche par défaut de la forge", async () => {
    vi.spyOn(api, "stack").mockResolvedValue([b("develop", null, "ahead"), b("12-titre", "develop", "upToDate")]);
    vi.spyOn(api, "remoteDefaultBranch").mockResolvedValue("develop");
    vi.spyOn(api, "issueDetail").mockResolvedValue({ number: 12, state: "open" } as never);
    const create = vi.spyOn(api, "createPull").mockResolvedValue({ number: 3, title: "", url: "", existing: false, warnings: [] });
    const run = pushStack(PATH, "12-titre");
    expect((await asked()).picks!.checked).toEqual(["12-titre"]);
    useDialogs.getState().answer({ value: "", checked: true, picked: ["12-titre"] });
    expect(await run).toBe(true);
    expect(create.mock.calls[0][3].targetBranch).toBe("develop");
    expect(create.mock.calls[0][3].body).toMatch(/Closes #12$/);
  });

  it("branche seule : le dit, sans fenêtre", async () => {
    vi.spyOn(api, "stack").mockResolvedValue([b("a", null, "new")]);
    expect(await pushStack(PATH, "a")).toBe(false);
    expect(useDialogs.getState().current).toBeNull();
  });
});

describe("leaveStack", () => {
  const local = (short: string) => ({ kind: "local", short, name: `refs/heads/${short}`, target: "1", upstream: `origin/${short}`, ahead: 0, behind: 0, gone: false });
  const pull = (number: number, sourceBranch: string, targetBranch: string) => ({ number, sourceBranch, targetBranch, fork: false }) as PullSummary;
  const exit = (over: Partial<StackExit> = {}): StackExit => ({
    onto: "refs/remotes/origin/main",
    ontoShort: "origin/main",
    merged: true,
    contained: false,
    above: [
      { name: "b", elsewhere: false, merges: false, direct: true },
      { name: "c", elsewhere: false, merges: false, direct: false },
    ],
    ...over,
  });
  const onto = { onto: "refs/remotes/origin/main" };
  const choice = async () => {
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const request = useDialogs.getState().current!.request;
    if (request.kind !== "choice") throw new Error("choix attendu");
    return request;
  };

  beforeEach(() => {
    useGraph.setState({ graphs: { [PATH]: { refs: { head: null, headBranch: "main", refs: ["a", "b", "c"].map(local), remotes: [{ name: "origin", url: "https://github.com/o/d.git", pushUrl: null }] } } } } as never);
    vi.spyOn(api, "listPulls").mockResolvedValue(list({ pulls: [pull(2, "b", "a"), pull(3, "c", "b"), pull(4, "z", "a")] }));
  });

  it("rejoue les branches du dessus, et change la cible de la seule PR qui visait la branche", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit());
    const act = vi.spyOn(api, "pullAct").mockResolvedValue(undefined as never);
    const unstack = vi.spyOn(useOps.getState(), "unstack").mockResolvedValue([]);
    const run = leaveStack(PATH, "a", onto);
    const request = await choice();
    expect(request.checks).toMatchObject([{ id: "base", checked: true }]);
    expect(request.checks![0].label).toContain("#2");
    expect(request.checks![0].label).not.toMatch(/#3|#4/);
    useDialogs.getState().answer("go", ["base"]);
    expect(await run).toBe(true);
    expect(unstack.mock.calls[0].slice(0, 4)).toEqual([PATH, "a", "refs/remotes/origin/main", "origin/main"]);
    expect(act.mock.calls.map((c) => [c[3], c[5]])).toEqual([[2, { type: "setBase", branch: "main" }]]);
  });

  it("vrai merge : rien à rejouer, seulement la cible", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit({ contained: true }));
    const act = vi.spyOn(api, "pullAct").mockResolvedValue(undefined as never);
    const unstack = vi.spyOn(useOps.getState(), "unstack").mockResolvedValue([]);
    const run = leaveStack(PATH, "a", onto);
    await choice();
    useDialogs.getState().answer("go");
    await run;
    expect(unstack).not.toHaveBeenCalled();
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("une branche en conflit n'empêche pas de changer la cible des autres", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit({ above: ["b", "c"].map((name) => ({ name, elsewhere: false, merges: false, direct: true })) }));
    vi.spyOn(api, "listPulls").mockResolvedValue(list({ pulls: [pull(2, "b", "a"), pull(3, "c", "a")] }));
    const act = vi.spyOn(api, "pullAct").mockResolvedValue(undefined as never);
    vi.spyOn(useOps.getState(), "unstack").mockResolvedValue(["c"]);
    const run = leaveStack(PATH, "a", onto);
    await choice();
    useDialogs.getState().answer("go", ["base"]);
    expect(await run).toBe(false);
    expect(act.mock.calls.map((c) => c[3])).toEqual([2]);
  });

  it("pushe ensuite une branche rejouée, même seule sur la principale", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit({ above: [{ name: "b", elsewhere: false, merges: false, direct: true }] }));
    vi.spyOn(api, "pullAct").mockResolvedValue(undefined as never);
    vi.spyOn(api, "stack").mockResolvedValue([{ name: "b", below: null, remote: "origin", remoteBranch: "b", remoteSha: "1", state: "force" }]);
    const unstack = vi.spyOn(useOps.getState(), "unstack").mockResolvedValue([]);
    const run = leaveStack(PATH, "a", onto);
    await choice();
    useDialogs.getState().answer("go");
    await run;
    unstack.mock.calls[0][4]("b");
    await vi.waitFor(() => expect(useDialogs.getState().current?.request.kind).toBe("input"));
    useDialogs.getState().answer(null);
  });

  it("cible refusée : dite, et réessayée sans refaire la sortie de la pile", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit());
    const act = vi.spyOn(api, "pullAct").mockRejectedValueOnce("network_unreachable").mockResolvedValue(undefined as never);
    const unstack = vi.spyOn(useOps.getState(), "unstack").mockResolvedValue([]);
    const run = leaveStack(PATH, "a", onto);
    await choice();
    useDialogs.getState().answer("go", ["base"]);
    expect(await run).toBe(false);
    expect(useApp.getState().error).toContain("#2");
    useApp.getState().errorActions!.actions[0].onClick();
    await vi.waitFor(() => expect(act).toHaveBeenCalledTimes(2));
    expect(unstack).toHaveBeenCalledTimes(1);
  });

  it("le push proposé pendant le changement de cible attend sa fin ; la PR affichée est relue", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit());
    let release = () => {};
    vi.spyOn(api, "pullAct").mockReturnValue(new Promise<void>((done) => (release = done)));
    const stack = vi.spyOn(api, "stack").mockResolvedValue([]);
    const load = vi.spyOn(usePullList.getState(), "loadDetail").mockResolvedValue();
    const ctx = { remote: "origin", kind: "github", url: "https://github.com", repo: "o/d", account: ACCOUNT.id } as const;
    usePullList.setState({ open: { [PATH]: { ctx, number: 2 } } });
    vi.spyOn(useOps.getState(), "unstack").mockImplementation(async (...args) => {
      args[4]("b");
      return [];
    });
    const run = leaveStack(PATH, "a", onto);
    await choice();
    useDialogs.getState().answer("go", ["base"]);
    await vi.waitFor(() => expect(api.pullAct).toHaveBeenCalled());
    expect(stack).not.toHaveBeenCalled();
    release();
    expect(await run).toBe(true);
    expect(load).toHaveBeenCalledWith(ctx, 2);
    await vi.waitFor(() => expect(stack).toHaveBeenCalledWith(PATH, "b"));
    usePullList.setState({ open: {} });
  });

  it("une branche avec un merge : dite, pas rejouée", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit({ above: [{ name: "b", elsewhere: false, direct: true, merges: true }] }));
    vi.spyOn(api, "listPulls").mockResolvedValue(list({ pulls: [] }));
    expect(await leaveStack(PATH, "a", onto)).toBe(false);
    expect(useApp.getState().notice?.text).toContain("b contient");
  });

  it("proposée après un vrai merge : muette sans PR à changer de cible", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit({ contained: true }));
    vi.spyOn(api, "listPulls").mockResolvedValue(list({ pulls: [] }));
    useApp.setState({ notice: null });
    expect(await leaveStack(PATH, "a", onto)).toBe(false);
    expect(useApp.getState().notice).toBeNull();
  });

  it("proposée après un merge : muette sans branche au-dessus", async () => {
    vi.spyOn(api, "stackExit").mockResolvedValue(exit({ above: [] }));
    expect(await leaveStack(PATH, "a", onto)).toBe(false);
    expect(useDialogs.getState().current).toBeNull();
  });
});
