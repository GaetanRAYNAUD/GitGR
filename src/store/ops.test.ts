import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { validBranchName } from "../lib/branchName";
import { mockHistory } from "../lib/mockHistory";
import { REPO_A, REPO_B, REPO_C } from "../test/utils";
import { useApp } from "./app";
import { useDialogs, type InputAnswer } from "./dialogs";
import { useGraph, WIP } from "./graph";
import { useOps } from "./ops";
import { useProfiles } from "./profiles";
import { useWork } from "./worktree";

// REPO_A (GitGR) est propre ; REPO_B (api-backend) a des modifications en cours.
// Branches simulées : main (1 commit à pousser), feature/graph-rendering (non fusionnée),
// feature/profils, fix/ssh-agent (1 commit à tirer). Voir lib/mockHistory.ts.

const ops = () => useOps.getState();
const refs = (path: string) => mockHistory(path).refs;
const local = (path: string, name: string) => refs(path).refs.find((r) => r.kind === "local" && r.short === name);

/** Attend la fenêtre de dialogue demandée, puis y répond. */
async function answer(value: string | InputAnswer | null) {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  const title = useDialogs.getState().current!.request.title;
  useDialogs.getState().answer(value);
  return title;
}

async function open(path: string) {
  await useGraph.getState().refresh(path);
  await useWork.getState().refresh(path);
}

afterEach(() => vi.restoreAllMocks());

describe("noms de branche", () => {
  it("refuse ce que git refuse", () => {
    for (const ok of ["main", "feature/x", "fix-1.2", "été"]) expect(validBranchName(ok)).toBe(true);
    for (const bad of ["", " x", "a b", "-x", "a..b", "a/", "/a", "x.lock", "a~1", "a^", "a:b", "a?", "a*", "a[", "a\\b", "a@{1}", "a."])
      expect(validBranchName(bad), bad).toBe(false);
  });
});

describe("ajouter l'indexé à un commit", () => {
  it("recrée le commit, vide l'index et montre le nouveau commit", async () => {
    await open(REPO_B);
    expect(useWork.getState().repos[REPO_B].status!.staged.length).toBeGreaterThan(0);
    const head = refs(REPO_B).head!;
    expect(await ops().fixup(REPO_B, head)).toBe(true);
    expect(refs(REPO_B).head).not.toBe(head);
    expect(useWork.getState().repos[REPO_B].status!.staged).toEqual([]);
    expect(useGraph.getState().graphs[REPO_B].selected).toBe(refs(REPO_B).head);
  });

  it("commit déjà poussé : demande l'accord, rien sans lui", async () => {
    await open(REPO_B);
    const spy = vi.spyOn(api, "fixup").mockRejectedValue("fixup_pushed");
    const refused = ops().fixup(REPO_B, "abc");
    await answer(null);
    expect(await refused).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    const accepted = ops().fixup(REPO_B, "abc");
    await answer("go");
    await accepted;
    expect(spy).toHaveBeenLastCalledWith(REPO_B, "abc", true);
  });

  it("conflit : nomme le commit et ses fichiers, et ne lance le rebase qu'avec l'accord", async () => {
    await open(REPO_B);
    vi.spyOn(api, "fixup").mockResolvedValue({ sha: null, conflict: { sha: "1234567890", subject: "suite", files: ["a.txt"] } });
    const rebase = vi.spyOn(api, "fixupRebase");
    const refused = ops().fixup(REPO_B, "abc");
    await vi.waitFor(() => expect(JSON.stringify(useDialogs.getState())).toMatch(/1234567.*suite.*a\.txt/));
    await answer(null);
    expect(await refused).toBe(false);
    expect(rebase).not.toHaveBeenCalled();

    const accepted = ops().fixup(REPO_B, "abc");
    await answer("go");
    expect(await accepted).toBe(true);
    expect(rebase).toHaveBeenCalledWith(REPO_B, "abc", false, expect.any(Boolean));
    expect(useApp.getState().notice?.text).toContain("arrêtée sur des conflits");
    expect(useGraph.getState().graphs[REPO_B].selected).toBe(WIP);
  });
});

describe("trouver le commit où ajouter l'indexé", () => {
  const target = (sha: string, pushed = false) => ({ sha, subject: `sujet ${sha}`, lines: 2, files: ["a.txt"], pushed });

  it("le plus concerné est choisi d'avance, un autre se choisit, rien sans accord", async () => {
    await open(REPO_B);
    vi.spyOn(api, "fixupTargets").mockResolvedValue([target("aaa"), target("bbb", true)]);
    const add = vi.spyOn(api, "fixup").mockResolvedValue({ sha: refs(REPO_B).head!, conflict: null });
    const refused = ops().findFixup(REPO_B);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const request = useDialogs.getState().current!.request;
    expect(request.kind === "choice" && request.radio).toMatchObject({ initial: "aaa", options: [{ hint: "aaa · 2 lignes touchées ou voisines (a.txt)" }, { hint: expect.stringContaining("déjà") }] });
    await answer(null);
    expect(await refused).toBe(false);
    expect(add).not.toHaveBeenCalled();
    const accepted = ops().findFixup(REPO_B);
    await answer("bbb");
    expect(await accepted).toBe(true);
    expect(add).toHaveBeenCalledWith(REPO_B, "bbb", false);
  });

  it("dépôt occupé pendant la recherche, qui attend l'opération en cours", async () => {
    await open(REPO_B);
    let fetched = () => {};
    vi.spyOn(api, "fetch").mockReturnValue(new Promise<void>((done) => (fetched = done)));
    let found = (_: ReturnType<typeof target>[]) => {};
    const search = vi.spyOn(api, "fixupTargets").mockReturnValue(new Promise((done) => (found = done)));
    void ops().fetch(REPO_B);
    const asked = ops().findFixup(REPO_B);
    await vi.waitFor(() => expect(api.fetch).toHaveBeenCalled());
    expect(search).not.toHaveBeenCalled();
    fetched();
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    expect(ops().running[REPO_B]).toBe("operation");
    found([]);
    expect(await asked).toBe(false);
    expect(ops().running[REPO_B]).toBeUndefined();
  });

  it("aucun commit trouvé : dit comment en choisir un", async () => {
    await open(REPO_B);
    vi.spyOn(api, "fixupTargets").mockResolvedValue([]);
    expect(await ops().findFixup(REPO_B)).toBe(false);
    expect(useApp.getState().notice?.text).toContain("clic droit");
  });
});

describe("branches empilées", () => {
  const b = (name: string, elsewhere = false) => ({ name, elsewhere });

  it("rebase : case cochée d'office, avec le nom des branches du dessous", async () => {
    await open(REPO_A);
    vi.spyOn(api, "stackBelow").mockResolvedValue([b("a"), b("b"), b("w", true)]);
    const spy = vi.spyOn(api, "rebaseOnto");
    const onto = local(REPO_A, "feature/profils")!;
    const run = ops().rebaseOnto(REPO_A, onto);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const request = useDialogs.getState().current!.request;
    if (request.kind !== "choice") throw new Error("choix attendu");
    expect(request.checks).toMatchObject([{ id: "refs", checked: true }]);
    expect(request.checks![0].label).toContain("a, b");
    expect(request.body).toContain("w");
    useDialogs.getState().answer("go", ["refs"]);
    await run;
    expect(spy).toHaveBeenCalledWith(REPO_A, onto.name, expect.any(Boolean), true);
  });

  it("rebase : le dit aussi quand la seule branche du dessous est dans un autre worktree", async () => {
    await open(REPO_A);
    vi.spyOn(api, "stackBelow").mockResolvedValue([b("w", true)]);
    const spy = vi.spyOn(api, "rebaseOnto");
    const run = ops().rebaseOnto(REPO_A, local(REPO_A, "feature/profils")!);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const request = useDialogs.getState().current!.request;
    if (request.kind !== "choice") throw new Error("choix attendu");
    expect(request.checks).toEqual([]);
    expect(request.body).toContain("w");
    useDialogs.getState().answer(null);
    expect(await run).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("branche réécrite : le dit quand celles du dessus sont toutes dans un autre worktree", async () => {
    await open(REPO_B);
    vi.spyOn(api, "stackBehind").mockResolvedValue([b("w", true)]);
    await ops().fixup(REPO_B, refs(REPO_B).head!);
    await vi.waitFor(() => expect(useApp.getState().notice?.text).toMatch(/^w .*worktree/));
    expect(useDialogs.getState().current).toBeNull();
  });

  it("proposition de rejouer : une autre question passe devant, sans l'annuler", async () => {
    await open(REPO_B);
    vi.spyOn(api, "stackBehind").mockResolvedValue([b("b")]);
    const spy = vi.spyOn(api, "restack").mockResolvedValue([{ branch: "b", conflict: null }]);
    await ops().fixup(REPO_B, refs(REPO_B).head!);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const offer = useDialogs.getState().current;
    const other = useDialogs.getState().choose({ repo: REPO_B, title: "push refusé", body: "", choices: [] });
    expect(useDialogs.getState().current!.request.title).toBe("push refusé");
    useDialogs.getState().answer("force");
    expect(await other).toBe("force");
    expect(useDialogs.getState().current).toBe(offer);
    useDialogs.getState().answer({ value: "", checked: false, picked: ["b"] });
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
  });

  it("branche réécrite : propose de rejouer celles du dessus, celles d'un autre worktree à part", async () => {
    await open(REPO_B);
    vi.spyOn(api, "stackBehind").mockResolvedValue([b("b"), b("c"), b("w", true)]);
    const spy = vi.spyOn(api, "restack").mockResolvedValue([{ branch: "b", conflict: null }, { branch: "c", conflict: { sha: "1234567890", subject: "suite", files: ["a.txt"] } }]);
    const old = refs(REPO_B).head!;
    await ops().fixup(REPO_B, old);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const request = useDialogs.getState().current!.request;
    if (request.kind !== "input") throw new Error("liste attendue");
    expect(request.picks!.checked).toEqual(["b", "c"]);
    expect(request.picks!.status!("w", "", false).disabled).toBe(true);
    useDialogs.getState().answer({ value: "", checked: false, picked: ["b", "c"] });
    await vi.waitFor(() => expect(useApp.getState().error).toMatch(/^c .*1234567.*a\.txt/));
    expect(spy).toHaveBeenCalledWith(REPO_B, old, refs(REPO_B).head, ["b", "c"]);
  });
});

describe("checkout", () => {
  it("passe sur une branche locale et sélectionne son commit", async () => {
    await open(REPO_A);
    expect(await ops().checkout(REPO_A, "feature/profils")).toBe(true);
    expect(refs(REPO_A).headBranch).toBe("feature/profils");
    expect(useGraph.getState().graphs[REPO_A].refs?.headBranch).toBe("feature/profils");
    expect(useGraph.getState().graphs[REPO_A].selected).toBe(local(REPO_A, "feature/profils")!.target);
  });

  it("transmet le réglage d'auto-stash", async () => {
    await open(REPO_B);
    const spy = vi.spyOn(api, "checkout");
    useApp.setState((s) => ({ settings: { ...s.settings, autoStash: false } }));
    await ops().checkout(REPO_B, "feature/profils");
    expect(spy).toHaveBeenCalledWith(REPO_B, "feature/profils", false);
  });

  it("l'auto-stash propre au dépôt passe avant le réglage", async () => {
    await open(REPO_B);
    const spy = vi.spyOn(api, "checkout");
    useApp.setState((s) => ({ settings: { ...s.settings, autoStash: false }, repoUi: { ...s.repoUi, [REPO_B]: { collapsed: [], hidden: [], autoStash: true } } }));
    await ops().checkout(REPO_B, "feature/profils");
    expect(spy).toHaveBeenCalledWith(REPO_B, "feature/profils", true);
  });

  it("stash gardé (conflits à la réapplication) : message persistant avec le nom du stash", async () => {
    await open(REPO_B);
    vi.spyOn(api, "checkout").mockResolvedValueOnce({ stashed: true, stashKept: true, conflicts: false });
    await ops().checkout(REPO_B, "feature/profils");
    const notice = useApp.getState().notice;
    expect(notice?.sticky).toBe(true);
    expect(notice?.text).toContain("GitGR-autostash: main");
  });

  it("une branche distante crée la locale qui la suit", async () => {
    await open(REPO_A);
    const h = mockHistory(REPO_A);
    h.refs = { ...h.refs, refs: h.refs.refs.filter((r) => r.short !== "feature/graph-rendering") };
    await ops().checkoutRemote(REPO_A, "origin/feature/graph-rendering");
    expect(local(REPO_A, "feature/graph-rendering")?.upstream).toBe("origin/feature/graph-rendering");
    expect(refs(REPO_A).headBranch).toBe("feature/graph-rendering");
  });

  it("une branche distante dont la locale existe : checkout de la locale, puis pull", async () => {
    await open(REPO_A);
    expect(local(REPO_A, "fix/ssh-agent")?.behind).toBe(1);
    const pull = vi.spyOn(api, "pull");
    expect(await ops().checkoutRemote(REPO_A, "origin/fix/ssh-agent")).toBe(true);
    expect(refs(REPO_A).headBranch).toBe("fix/ssh-agent");
    expect(pull).toHaveBeenCalledWith(REPO_A, "ff-only", true, false);
    expect(local(REPO_A, "fix/ssh-agent")?.behind).toBe(0);
  });

  it("« Ignorer les hooks » coché : pull et merge sans hooks (--no-verify)", async () => {
    await open(REPO_A);
    useApp.setState({ repoUi: { [REPO_A]: { collapsed: [], hidden: [], skipHooks: true } } });
    const pull = vi.spyOn(api, "pull").mockResolvedValue({ conflicts: false, stashConflict: false, stopped: false } as never);
    const merge = vi.spyOn(api, "mergeBranch").mockResolvedValue({ conflicts: false, stashConflict: false, stopped: false } as never);
    await ops().pull(REPO_A, "merge");
    expect(pull).toHaveBeenCalledWith(REPO_A, "merge", true, true);
    const feature = refs(REPO_A).refs.find((r) => r.kind === "local" && r.short !== refs(REPO_A).headBranch)!;
    await ops().mergeInto(REPO_A, feature);
    expect(merge).toHaveBeenCalledWith(REPO_A, feature.name, true, true);
    useApp.setState({ repoUi: {} });
  });

  it("déjà sur la locale (en retard) : seulement le pull", async () => {
    await open(REPO_A);
    await ops().checkout(REPO_A, "fix/ssh-agent");
    const pull = vi.spyOn(api, "pull");
    await ops().checkoutRemote(REPO_A, "origin/fix/ssh-agent");
    expect(pull).toHaveBeenCalledTimes(1);
    expect(local(REPO_A, "fix/ssh-agent")?.behind).toBe(0);
  });

  it("locale qui suit une autre branche : tirée depuis la distante, sans changer son suivi", async () => {
    await open(REPO_A);
    const h = mockHistory(REPO_A);
    h.refs = { ...h.refs, refs: h.refs.refs.map((r) => (r.kind === "local" && r.short === "fix/ssh-agent" ? { ...r, upstream: null } : r)) };
    await open(REPO_A);
    const pullFrom = vi.spyOn(api, "pullFrom");
    const pull = vi.spyOn(api, "pull");
    await ops().checkoutRemote(REPO_A, "origin/fix/ssh-agent");
    expect(pull).not.toHaveBeenCalled();
    expect(pullFrom).toHaveBeenCalledWith(REPO_A, "origin", "fix/ssh-agent", "ff-only", true, false);
    expect(local(REPO_A, "fix/ssh-agent")?.upstream).toBeNull();
  });

  it("locale créée à l'instant ou stash gardé : pas de pull", async () => {
    const h = mockHistory(REPO_A);
    h.refs = { ...h.refs, refs: h.refs.refs.filter((r) => r.short !== "feature/graph-rendering") };
    await open(REPO_A);
    const pull = vi.spyOn(api, "pull");
    await ops().checkoutRemote(REPO_A, "origin/feature/graph-rendering");
    vi.spyOn(api, "checkoutRemote").mockImplementationOnce(async () => {
      h.refs = { ...h.refs, headBranch: "fix/ssh-agent" };
      return [{ stashed: true, stashKept: true, conflicts: false }, "fix/ssh-agent"];
    });
    await ops().checkoutRemote(REPO_A, "origin/fix/ssh-agent");
    expect(pull).not.toHaveBeenCalled();
  });

  it("une erreur est affichée dans le toast", async () => {
    await open(REPO_A);
    vi.spyOn(api, "checkout").mockRejectedValueOnce("local_changes_conflict");
    expect(await ops().checkout(REPO_A, "feature/profils")).toBe(false);
    expect(useApp.getState().error).toBe("local_changes_conflict");
  });
});

describe("branches", () => {
  it("nouvelle branche : nom demandé, puis checkout", async () => {
    await open(REPO_A);
    const done = ops().newBranch(REPO_A, null, "main");
    expect(await answer({ value: "feature/neuve", checked: true })).toBe("Nouvelle branche");
    expect(await done).toBe(true);
    expect(refs(REPO_A).headBranch).toBe("feature/neuve");
  });

  it("nouvelle branche sans checkout, depuis un commit ; annuler ne fait rien", async () => {
    await open(REPO_A);
    const sha = mockHistory(REPO_A).commits[10].sha;
    const done = ops().newBranch(REPO_A, sha, sha.slice(0, 7));
    await answer({ value: "ici", checked: false });
    await done;
    expect(local(REPO_A, "ici")?.target).toBe(sha);
    expect(refs(REPO_A).headBranch).toBe("main");

    const spy = vi.spyOn(api, "createBranch");
    const cancelled = ops().newBranch(REPO_A, null, "main");
    await answer(null);
    expect(await cancelled).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("la saisie refuse un nom invalide ou déjà pris", async () => {
    await open(REPO_A);
    ops().newBranch(REPO_A, null, "main");
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const req = useDialogs.getState().current!.request;
    if (req.kind !== "input") throw new Error("saisie attendue");
    expect(req.validate?.("a b")).toMatch(/invalide/);
    expect(req.validate?.("main")).toBe("Une branche porte déjà ce nom.");
    expect(req.validate?.("libre")).toBeNull();
    useDialogs.getState().answer(null);
  });

  it("renommer", async () => {
    await open(REPO_A);
    const done = ops().renameBranch(REPO_A, "feature/profils");
    await answer({ value: "feature/profiles", checked: false });
    await done;
    expect(local(REPO_A, "feature/profiles")).toBeDefined();
    expect(local(REPO_A, "feature/profils")).toBeUndefined();
  });

  it("supprimer une branche : sans confirmation (elle s'annule), sauf si elle n'est pas fusionnée", async () => {
    await open(REPO_A);
    const done = ops().deleteBranch(REPO_A, "feature/graph-rendering");
    expect(await answer("force")).toBe("feature/graph-rendering n’est pas fusionnée");
    expect(await done).toBe(true);
    expect(local(REPO_A, "feature/graph-rendering")).toBeUndefined();
    // Le message propose de l'annuler ; l'annulation la recrée.
    const notice = useApp.getState().notice;
    expect(notice?.text).toBe("Branche feature/graph-rendering supprimée.");
    notice?.actions?.[0].onClick();
    await vi.waitFor(() => expect(local(REPO_A, "feature/graph-rendering")).toBeDefined());
  });

  it("supprimer sur le serveur marque la locale comme orpheline", async () => {
    await open(REPO_A);
    const done = ops().deleteRemoteBranch(REPO_A, "origin/fix/ssh-agent");
    await answer("delete");
    await done;
    expect(refs(REPO_A).refs.some((r) => r.short === "origin/fix/ssh-agent")).toBe(false);
    expect(local(REPO_A, "fix/ssh-agent")?.gone).toBe(true);
  });
});

describe("suppressions qui touchent plusieurs branches ou le serveur", () => {
  /** Branches dont la distante a disparu. */
  const withGone = (names: string[]) => {
    const g = useGraph.getState().graphs[REPO_A];
    const one = g.refs!.refs.find((r) => r.kind === "local")!;
    const gone = names.map((short) => ({ ...one, name: `refs/heads/${short}`, short, upstream: `origin/${short}`, gone: true }));
    useGraph.setState((st) => ({ graphs: { ...st.graphs, [REPO_A]: { ...g, refs: { ...g.refs!, refs: [...g.refs!.refs, ...gone] } } } }));
  };

  it("branches disparues : les non fusionnées gardées sauf confirmation, un échec est nommé", async () => {
    await open(REPO_A);
    withGone(["a", "b", "c"]);
    const del = vi.spyOn(api, "deleteBranch").mockImplementation(async (_p, b, force) => {
      if (b === "c") throw "branch_checked_out";
      if (b === "b" && !force) throw "branch_not_merged";
    });
    const run = ops().deleteGoneBranches(REPO_A);
    await answer({ value: "", checked: false, picked: ["a", "b", "c"] });
    await answer("keep");
    expect(await run).toBe(true);
    expect(del.mock.calls.map(([, b, force]) => [b, force])).toEqual([
      ["a", false],
      ["b", false],
      ["c", false],
    ]);

    withGone(["a", "b"]);
    del.mockClear();
    const again = ops().deleteGoneBranches(REPO_A);
    await answer({ value: "", checked: false, picked: ["b"] });
    await answer("force");
    expect(await again).toBe(true);
    expect(del.mock.calls.map(([, b, force]) => [b, force])).toEqual([
      ["b", false],
      ["b", true],
    ]);
  });

  it("branches disparues : aucune, ou rien de coché — rien n'est supprimé", async () => {
    await open(REPO_A);
    const del = vi.spyOn(api, "deleteBranch");
    const g = useGraph.getState().graphs[REPO_A];
    useGraph.setState((st) => ({ graphs: { ...st.graphs, [REPO_A]: { ...g, refs: { ...g.refs!, refs: g.refs!.refs.map((r) => ({ ...r, gone: false })) } } } }));
    expect(await ops().deleteGoneBranches(REPO_A)).toBe(false);
    expect(useApp.getState().notice?.text).toBe("Aucune branche locale ne suit une branche disparue du serveur.");
    withGone(["a"]);
    const run = ops().deleteGoneBranches(REPO_A);
    await answer({ value: "", checked: false, picked: [] });
    expect(await run).toBe(false);
    expect(del).not.toHaveBeenCalled();
  });

  it("locale et distante : la distante n'est pas touchée si la locale est gardée", async () => {
    await open(REPO_A);
    const del = vi.spyOn(api, "deleteBranch").mockImplementation(async (_p, _b, force) => {
      if (!force) throw "branch_not_merged";
    });
    const remote = vi.spyOn(api, "deleteRemoteBranch").mockResolvedValue(undefined as never);
    let run = ops().deleteBoth(REPO_A, "feature/x", "origin/feature/x");
    await answer("delete");
    await answer(null);
    expect(await run).toBe(false);
    expect(remote).not.toHaveBeenCalled();
    run = ops().deleteBoth(REPO_A, "feature/x", "origin/feature/x");
    await answer("delete");
    await answer("force");
    expect(await run).toBe(true);
    expect(del).toHaveBeenLastCalledWith(REPO_A, "feature/x", true);
    expect(remote.mock.calls).toEqual([[REPO_A, "origin/feature/x"]]);
  });

  it("tag : seulement là-bas, des deux côtés, ou ici ; refusé par le serveur, il reste ici", async () => {
    await open(REPO_A);
    const here = vi.spyOn(api, "deleteTag").mockResolvedValue(undefined as never);
    const there = vi.spyOn(api, "deleteRemoteTag").mockResolvedValue("origin" as never);
    const del = async (choice: string | null) => {
      here.mockClear();
      there.mockClear();
      const run = ops().deleteTag(REPO_A, "v1");
      await answer(choice);
      return [await run, there.mock.calls.length, here.mock.calls.length];
    };
    expect(await del("remote")).toEqual([true, 1, 0]);
    expect(await del("both")).toEqual([true, 1, 1]);
    expect(await del("local")).toEqual([true, 0, 1]);
    expect(await del(null)).toEqual([false, 0, 0]);
    there.mockRejectedValueOnce("auth_failed");
    expect(await del("both")).toEqual([false, 1, 0]);
  });

  it("annuler une opération en cours : seulement après confirmation", async () => {
    await open(REPO_A);
    const abort = vi.spyOn(api, "abortOperation").mockResolvedValue(undefined as never);
    let run = ops().abortOperation(REPO_A);
    await answer(null);
    expect(await run).toBe(false);
    expect(abort).not.toHaveBeenCalled();
    run = ops().abortOperation(REPO_A);
    await answer("abort");
    expect(await run).toBe(true);
    expect(abort).toHaveBeenCalledWith(REPO_A);
  });
});

describe("réseau", () => {
  it("push : la branche distante est mise à jour, plus rien à pousser", async () => {
    await open(REPO_A);
    expect(local(REPO_A, "main")?.ahead).toBe(1);
    await ops().push(REPO_A);
    expect(local(REPO_A, "main")?.ahead).toBe(0);
    expect(useApp.getState().summaries[REPO_A]?.data?.ahead).toBe(0);
    expect(useApp.getState().notice?.text).toBe("main poussée.");
  });

  it("push d'une branche sans distante : créée et suivie", async () => {
    await open(REPO_A);
    await ops().checkout(REPO_A, "feature/profils");
    await ops().push(REPO_A);
    expect(local(REPO_A, "feature/profils")?.upstream).toBe("origin/feature/profils");
  });

  it("push refusé : on propose de forcer (avec lease)", async () => {
    await open(REPO_A);
    const spy = vi.spyOn(api, "push").mockRejectedValueOnce("push_rejected");
    const done = ops().push(REPO_A);
    expect(await answer("force")).toBe("Push refusé");
    await done;
    expect(spy).toHaveBeenLastCalledWith(REPO_A, true, null);
  });

  it("pousser vers un remote choisi : sa branche du même nom, sans changer la branche suivie", async () => {
    // REPO_C a deux remotes : origin (suivi par main) et client, en retard.
    await open(REPO_C);
    const remote = (name: string) => refs(REPO_C).refs.find((r) => r.short === name);
    expect(remote("client/main")?.target).not.toBe(local(REPO_C, "main")!.target);
    expect(await ops().push(REPO_C, false, "client")).toBe(true);
    expect(remote("client/main")?.target).toBe(local(REPO_C, "main")!.target);
    expect(local(REPO_C, "main")).toMatchObject({ upstream: "origin/main", ahead: 1 });
    expect(useApp.getState().notice?.text).toBe("main poussée vers client.");
  });

  it("push refusé par un remote choisi : « Pull » tire depuis ce remote", async () => {
    await open(REPO_C);
    vi.spyOn(api, "push").mockRejectedValueOnce("push_rejected");
    const pull = vi.spyOn(api, "pullFrom");
    const done = ops().push(REPO_C, false, "client");
    expect(await answer("pull")).toBe("Push refusé");
    await done;
    expect(pull).toHaveBeenCalledWith(REPO_C, "client", "main", "ff-only", true, false);
  });

  it("pousser vers tous les remotes : un échec n'empêche pas les autres, et il est nommé", async () => {
    await open(REPO_C);
    const spy = vi.spyOn(api, "push");
    expect(await ops().pushAll(REPO_C)).toBe(true);
    // origin d'abord : une branche sans suivi suivra origin, pas le premier remote de la liste.
    expect(spy.mock.calls.map((c) => c[2])).toEqual(["origin", "client"]);
    expect(useApp.getState().notice?.text).toBe("main poussée vers origin, client.");

    spy.mockClear();
    spy.mockRejectedValueOnce("auth_failed");
    expect(await ops().pushAll(REPO_C)).toBe(false);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(useApp.getState().error).toMatch(/^origin : Authentification refusée/);
    expect(useApp.getState().notice).toMatchObject({ text: "main poussée vers client.", sticky: true });
    // L'erreur propose de recommencer.
    expect(useApp.getState().errorActions?.actions.map((a) => a.label)).toEqual(["Réessayer"]);

    // Un remote refuse (commits qu'on n'a pas) : « Pull puis push ».
    spy.mockClear();
    spy.mockRejectedValueOnce("push_rejected");
    const pull = vi.spyOn(api, "pull");
    expect(await ops().pushAll(REPO_C)).toBe(false);
    const actions = useApp.getState().errorActions?.actions ?? [];
    expect(actions.map((a) => a.label)).toEqual(["Pull puis push"]);
    actions[0].onClick();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(4));
  });

  it("fetch en échec réseau : « Réessayer » ; authentification refusée : les profils aussi", async () => {
    await open(REPO_A);
    const spy = vi.spyOn(api, "fetch").mockRejectedValueOnce("network_unreachable");
    expect(await ops().fetch(REPO_A)).toBe(false);
    expect(useApp.getState().errorActions?.actions.map((a) => a.label)).toEqual(["Réessayer"]);
    useApp.getState().errorActions!.actions[0].onClick();
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    spy.mockRejectedValueOnce("auth_failed");
    expect(await ops().fetch(REPO_A)).toBe(false);
    expect(useApp.getState().errorActions?.actions.map((a) => a.label)).toEqual(["Réessayer", "Profils et comptes…"]);
  });

  it("pousser vers tous une branche sans suivi : elle suit origin", async () => {
    await open(REPO_C);
    await ops().checkout(REPO_C, "feature/profils");
    expect(await ops().pushAll(REPO_C)).toBe(true);
    expect(local(REPO_C, "feature/profils")?.upstream).toBe("origin/feature/profils");
    expect(refs(REPO_C).refs.some((r) => r.short === "client/feature/profils")).toBe(true);
  });

  it("push refusé par le remote de la branche suivie : « Pull » tire la branche suivie", async () => {
    await open(REPO_C);
    vi.spyOn(api, "push").mockRejectedValueOnce("push_rejected");
    const pull = vi.spyOn(api, "pull");
    const pullFrom = vi.spyOn(api, "pullFrom");
    const done = ops().push(REPO_C, false, "origin");
    await answer("pull");
    await done;
    expect(pull).toHaveBeenCalledTimes(1);
    expect(pullFrom).not.toHaveBeenCalled();
  });

  it("tirer depuis un remote, arrêté sur des conflits : l'avertissement reste affiché", async () => {
    await open(REPO_C);
    vi.spyOn(api, "pullFrom").mockResolvedValueOnce({ stashed: true, stashKept: true, conflicts: true });
    expect(await ops().pullFrom(REPO_C, "client")).toBe(true);
    const notice = useApp.getState().notice;
    expect(notice?.sticky).toBe(true);
    expect(notice?.text).toMatch(/conflits/);
    expect(notice?.text).toContain("GitGR-autostash: main");
    // Le stash n'a pas encore été réappliqué : le supprimer perdrait les modifications.
    expect(notice?.text).not.toContain("supprimez");

    vi.spyOn(api, "abortOperation").mockResolvedValue(undefined as never);
    const aborted = ops().abortOperation(REPO_C);
    await answer("abort");
    expect(await aborted).toBe(true);
    expect(useApp.getState().notice).toBeNull();
  });

  it("tirer depuis un autre remote : la branche du même nom, la branche suivie ne change pas", async () => {
    await open(REPO_C);
    // main (1 commit local) contient déjà client/main : rien à tirer.
    const before = local(REPO_C, "main")!.target;
    expect(await ops().pullFrom(REPO_C, "client")).toBe(true);
    expect(local(REPO_C, "main")).toMatchObject({ target: before, upstream: "origin/main" });
    expect(useApp.getState().notice?.text).toBe("client/main tirée.");

    // Branche absente du remote : erreur de git, traduite.
    await ops().checkout(REPO_C, "feature/profils");
    expect(await ops().pullFrom(REPO_C, "client")).toBe(false);
    expect(useApp.getState().error).toBe("remote_ref_not_found");
  });

  it("ajouter un remote : nom et URL demandés, puis fetch si la case est cochée", async () => {
    await open(REPO_A);
    const fetch = vi.spyOn(api, "fetch");
    let done = ops().addRemote(REPO_A);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const request = useDialogs.getState().current!.request;
    // Nom déjà pris ou invalide : refusé à la frappe.
    expect(request.kind === "input" && request.validate?.("origin")).toBe("Un remote porte déjà ce nom.");
    expect(request.kind === "input" && request.validate?.("pas bon")).toMatch(/Nom invalide/);
    expect(await answer({ value: "client", second: "git@gitlab.client.fr:g/r.git", checked: true })).toBe("Ajouter un remote");
    expect(await done).toBe(true);
    expect(refs(REPO_A).remotes).toEqual([
      { name: "client", url: "git@gitlab.client.fr:g/r.git", pushUrl: null },
      { name: "origin", url: "git@gitlab.exemple.fr:demo/GitGR.git", pushUrl: null },
    ]);
    expect(useGraph.getState().graphs[REPO_A].refs?.remotes).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1);

    // Case décochée : pas de fetch, un message.
    done = ops().addRemote(REPO_A);
    await answer({ value: "miroir", second: "C:/depots/miroir.git", checked: false });
    expect(await done).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useApp.getState().notice?.text).toBe("Remote miroir ajouté.");
  });

  it("renommer un remote : ses branches et le profil choisi pour lui le suivent", async () => {
    await open(REPO_C);
    await useProfiles.getState().save([{ id: "p", name: "P", userName: "P", userEmail: "p@exemple.fr", sshKey: null, rules: [], color: 0 }]);
    await useProfiles.getState().setRemoteProfile(REPO_C, "client", "p");
    const done = ops().renameRemote(REPO_C, "client");
    expect(await answer({ value: "partenaire", checked: false })).toBe("Renommer le remote client");
    expect(await done).toBe(true);
    expect(refs(REPO_C).remotes.map((r) => r.name)).toEqual(["origin", "partenaire"]);
    expect(refs(REPO_C).refs.some((r) => r.short === "partenaire/main")).toBe(true);
    expect(refs(REPO_C).refs.some((r) => r.short.startsWith("client/"))).toBe(false);
    expect(useProfiles.getState().repoProfiles[REPO_C].remotes).toEqual({ partenaire: "p" });
    expect((await api.getState()).repoProfiles?.[REPO_C].remotes).toEqual({ partenaire: "p" });
  });

  it("renommer ou supprimer un remote : les préférences de sa section suivent", async () => {
    await open(REPO_C);
    useApp.getState().setRepoUi(REPO_C, { collapsed: ["tags", "remote:client/feature", "remote:client-bis"], hidden: ["remote:client"] });
    let done = ops().renameRemote(REPO_C, "client");
    await answer({ value: "partenaire", checked: false });
    await done;
    // `remote:client-bis` est un autre remote : pas touché.
    expect(useApp.getState().repoUi[REPO_C]).toEqual({ collapsed: ["tags", "remote:partenaire/feature", "remote:client-bis"], hidden: ["remote:partenaire"] });

    done = ops().removeRemote(REPO_C, "partenaire");
    await answer("remove");
    await done;
    expect(useApp.getState().repoUi[REPO_C]).toEqual({ collapsed: ["tags", "remote:client-bis"], hidden: [] });
  });

  it("changer l'URL d'un remote", async () => {
    await open(REPO_C);
    const done = ops().editRemoteUrl(REPO_C, "client");
    expect(await answer({ value: "ssh://git@gitlab.client.fr/autre.git", checked: false })).toBe("URL de client");
    expect(await done).toBe(true);
    expect(refs(REPO_C).remotes[0]).toEqual({ name: "client", url: "ssh://git@gitlab.client.fr/autre.git", pushUrl: null });
  });

  it("supprimer un remote : confirmation, ses branches distantes et son profil disparaissent", async () => {
    await open(REPO_C);
    await useProfiles.getState().setRemoteProfile(REPO_C, "client", null);
    const spy = vi.spyOn(api, "removeRemote");
    let done = ops().removeRemote(REPO_C, "client");
    expect(await answer(null)).toBe("Supprimer le remote client ?");
    expect(await done).toBe(false);
    expect(spy).not.toHaveBeenCalled();

    done = ops().removeRemote(REPO_C, "client");
    await answer("remove");
    expect(await done).toBe(true);
    expect(refs(REPO_C).remotes.map((r) => r.name)).toEqual(["origin"]);
    expect(refs(REPO_C).refs.some((r) => r.short.startsWith("client/"))).toBe(false);
    expect(useProfiles.getState().repoProfiles[REPO_C].remotes).toEqual({});
  });

  it("tirer depuis un remote dont la branche a divergé : on demande merge ou rebase", async () => {
    await open(REPO_C);
    const spy = vi.spyOn(api, "pullFrom").mockRejectedValueOnce("not_fast_forward");
    const done = ops().pullFrom(REPO_C, "client");
    expect(await answer("merge")).toBe("Les branches ont divergé");
    expect(await done).toBe(true);
    expect(spy.mock.calls.map((c) => c.slice(1, 4))).toEqual([
      ["client", "main", "ff-only"],
      ["client", "main", "merge"],
    ]);
  });

  it("pull : avance rapide", async () => {
    await open(REPO_A);
    await ops().checkout(REPO_A, "fix/ssh-agent");
    await ops().pull(REPO_A);
    const remote = refs(REPO_A).refs.find((r) => r.short === "origin/fix/ssh-agent")!;
    expect(local(REPO_A, "fix/ssh-agent")).toMatchObject({ target: remote.target, behind: 0 });
  });

  it("pull divergent en avance rapide : on demande merge ou rebase", async () => {
    await open(REPO_A);
    const spy = vi.spyOn(api, "pull").mockRejectedValueOnce("not_fast_forward").mockResolvedValueOnce({
      stashed: false,
      stashKept: false,
      conflicts: true,
    });
    const done = ops().pull(REPO_A);
    expect(await answer("rebase")).toBe("Les branches ont divergé");
    await done;
    expect(spy.mock.calls.map((c) => c[1])).toEqual(["ff-only", "rebase"]);
    // Arrêté sur des conflits : prévenu.
    expect(useApp.getState().notice?.text).toMatch(/conflits/);
  });

  it("fetch automatique : silencieux en cas d'erreur, ignoré si une commande tourne", async () => {
    await open(REPO_A);
    vi.spyOn(api, "fetch").mockRejectedValueOnce("network_unreachable");
    expect(await ops().fetch(REPO_A, true)).toBe(false);
    expect(useApp.getState().error).toBeNull();

    const spy = vi.spyOn(api, "fetch");
    spy.mockClear();
    useOps.setState({ running: { [REPO_A]: "push" } });
    await ops().fetch(REPO_A, true);
    expect(spy).not.toHaveBeenCalled();
  });

  it("les commandes d'un dépôt passent une par une", async () => {
    await open(REPO_A);
    const order: string[] = [];
    let release!: () => void;
    vi.spyOn(api, "fetch").mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          order.push("fetch:start");
          release = () => {
            order.push("fetch:end");
            r();
          };
        }),
    );
    vi.spyOn(api, "push").mockImplementationOnce(async () => {
      order.push("push");
    });
    const a = ops().fetch(REPO_A);
    const b = ops().push(REPO_A);
    await vi.waitFor(() => expect(order).toEqual(["fetch:start"]));
    expect(useOps.getState().running[REPO_A]).toBe("fetch");
    release();
    await Promise.all([a, b]);
    expect(order).toEqual(["fetch:start", "fetch:end", "push"]);
    expect(useOps.getState().running[REPO_A]).toBeUndefined();
  });
});

describe("stash", () => {
  it("stash puis pop rendent les modifications", async () => {
    await open(REPO_B);
    const before = useWork.getState().repos[REPO_B].status;
    await ops().stash(REPO_B);
    expect(useWork.getState().repos[REPO_B].status?.unstaged).toEqual([]);
    expect(useGraph.getState().graphs[REPO_B].refs?.stashes).toBe(1);
    await ops().pop(REPO_B);
    expect(useWork.getState().repos[REPO_B].status).toEqual(before);
    expect(useGraph.getState().graphs[REPO_B].refs?.stashes).toBe(0);
  });

  it("pop sans stash : erreur", async () => {
    await open(REPO_A);
    await ops().pop(REPO_A);
    expect(useApp.getState().error).toBe("no_stash");
  });
});

describe("dialogues", () => {
  it("une nouvelle demande annule celle affichée", async () => {
    const first = useDialogs.getState().choose({ title: "A", body: "", choices: [{ id: "x", label: "X" }] });
    const second = useDialogs.getState().choose({ title: "B", body: "", choices: [{ id: "y", label: "Y" }] });
    expect(await first).toBeNull();
    useDialogs.getState().answer("y");
    expect(await second).toBe("y");
    expect(useDialogs.getState().current).toBeNull();
  });
});

describe("publier", () => {
  const seedProfile = async () => {
    const account = { id: "github|https://github.com|octo", kind: "github" as const, url: "https://github.com", login: "octo", name: null };
    const profile = { id: "p-perso", name: "Perso", userName: "Demo", userEmail: "demo@exemple.fr", sshKey: "~/.ssh/id_ed25519", rules: [], color: 0, accounts: [account] };
    useProfiles.setState({ profiles: [profile], repoProfiles: {} });
    vi.spyOn(useProfiles.getState(), "confirmIdentity").mockResolvedValue(true);
  };

  it("ajoute le remote, lui donne le profil du compte, et pousse la branche avec son suivi", async () => {
    const h = mockHistory(REPO_C);
    h.refs = { ...h.refs, remotes: [], refs: h.refs.refs.filter((r) => r.kind !== "remote").map((r) => ({ ...r, upstream: null, ahead: 0, behind: 0 })) };
    await open(REPO_C);
    await seedProfile();
    const setRemoteProfile = vi.spyOn(useProfiles.getState(), "setRemoteProfile").mockResolvedValue(true);
    const push = vi.spyOn(api, "push");
    expect(await ops().publish(REPO_C, "origin", "git@github.com:octo/neuf.git", "p-perso", true)).toBe(true);
    expect(refs(REPO_C).remotes.map((r) => r.name)).toEqual(["origin"]);
    expect(setRemoteProfile).toHaveBeenCalledWith(REPO_C, "origin", "p-perso");
    expect(push).toHaveBeenCalledWith(REPO_C, false, "origin");
    expect(local(REPO_C, "main")?.upstream).toBe("origin/main");
  });

  it("sans push : seulement le remote ; un nom pris est refusé", async () => {
    const h = mockHistory(REPO_C);
    h.refs = { ...h.refs, remotes: [] };
    await open(REPO_C);
    await seedProfile();
    vi.spyOn(useProfiles.getState(), "setRemoteProfile").mockResolvedValue(true);
    const push = vi.spyOn(api, "push");
    expect(await ops().publish(REPO_C, "origin", "git@github.com:octo/neuf.git", "p-perso", false)).toBe(true);
    expect(push).not.toHaveBeenCalled();
    expect(await ops().publish(REPO_C, "origin", "git@github.com:octo/autre.git", null, true)).toBe(false);
    expect(useApp.getState().error).toBe("remote_exists");
  });
});

describe("exporter un patch", () => {
  const commits = [{ sha: "a", subject: "Un" }, { sha: "b", subject: "Deux" }];
  it("message coupé à l'import : dit une fois le fichier écrit", async () => {
    await open(REPO_B);
    const write = vi.spyOn(api, "exportPatch").mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    expect(await ops().exportPatch(REPO_B, commits)).toBe(true);
    expect(useApp.getState().notice?.text).toBe("2 commits exportés dans 2-commits.patch.");
    expect(await ops().exportPatch(REPO_B, commits.slice(0, 1))).toBe(true);
    expect(useApp.getState().notice?.text).toMatch(/^Commit exporté dans Un\.patch\. Son message sera coupé/);
    expect(write).toHaveBeenLastCalledWith(REPO_B, ["a"], "C:/Users/demo/Downloads/Un.patch");
  });
});

describe("appliquer un patch", () => {
  it("modifications gardées dans le stash : l'avertissement n'est pas remplacé", async () => {
    await open(REPO_B);
    vi.spyOn(api, "applyPatch").mockResolvedValue({ stashed: true, stashKept: true, conflicts: false, stopped: false });
    const done = ops().importPatch(REPO_B, "C:/x/a.patch");
    await answer("commits");
    expect(await done).toBe(true);
    expect(useApp.getState().notice?.text).toContain("GitGR-autostash: ");
  });
});
