import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { mockHistory } from "../lib/mockHistory";
import { REPO_A, REPO_B } from "../test/utils";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useGraph } from "./graph";
import { areaOf, changedCount, fullMessage, useWork } from "./worktree";

// REPO_B (api-backend) a des modifications simulées : 2 fichiers non indexés, 1 non suivi,
// 2 indexés (dont log.rs des deux côtés). REPO_A (GitGR) est propre.
const w = () => useWork.getState();
const repo = () => w().repos[REPO_B];
const paths = (list: { path: string }[] | undefined) => list?.map((f) => f.path);

afterEach(() => vi.restoreAllMocks());

describe("copie de travail : état", () => {
  it("lit les fichiers indexés, non indexés et non suivis", async () => {
    await w().refresh(REPO_B);
    expect(paths(repo().status?.unstaged)).toEqual(["src/graph/render.ts", "src-tauri/src/git/log.rs", "notes.txt"]);
    expect(paths(repo().status?.staged)).toEqual(["src-tauri/src/git/log.rs", "src/graph/lanes.ts"]);
    expect(changedCount(repo().status)).toBe(4);
    await w().refresh(REPO_A);
    expect(changedCount(w().repos[REPO_A].status)).toBe(0);
  });

  it("une réponse plus ancienne n'écrase pas la plus récente", async () => {
    let resolveOld!: (v: Awaited<ReturnType<typeof api.workStatus>>) => void;
    vi.spyOn(api, "workStatus")
      .mockImplementationOnce(() => new Promise((r) => (resolveOld = r)))
      .mockResolvedValueOnce({ staged: [], unstaged: [], conflicted: [], operation: null, mergeMessage: null });
    const old = w().refresh(REPO_B);
    await w().refresh(REPO_B);
    resolveOld({ staged: [], unstaged: [{ path: "x", oldPath: null, status: "M" }], conflicted: [], operation: null, mergeMessage: null });
    await old;
    expect(repo().status?.unstaged).toEqual([]);
  });

  it("côté du diff selon la liste et le statut", () => {
    const f = (status: "M" | "?") => ({ path: "a", oldPath: null, status });
    expect(areaOf(f("M"), "unstaged")).toBe("unstaged");
    expect(areaOf(f("?"), "unstaged")).toBe("untracked");
    expect(areaOf(f("M"), "staged")).toBe("staged");
    expect(areaOf(f("M"), "conflicted")).toBe("conflicted");
  });
});

describe("copie de travail : indexation", () => {
  it("indexe puis retire un fichier ; tout indexer / tout retirer", async () => {
    await w().refresh(REPO_B);
    const render = repo().status!.unstaged[0];
    await w().stage(REPO_B, [render]);
    expect(paths(repo().status?.staged)).toContain("src/graph/render.ts");
    expect(paths(repo().status?.unstaged)).not.toContain("src/graph/render.ts");

    await w().unstageAll(REPO_B);
    expect(repo().status?.staged).toEqual([]);
    await w().stageAll(REPO_B);
    expect(repo().status?.unstaged).toEqual([]);
  });

  it("indexer le fichier relu ouvre le suivant à indexer ; le dernier reste ouvert", async () => {
    await w().refresh(REPO_B);
    const [render, log, notes] = repo().status!.unstaged;
    await w().openDiff(REPO_B, render, "unstaged");
    await w().stage(REPO_B, [render]);
    expect(repo().diff?.file.path).toBe(log.path);
    expect(repo().diff?.area).toBe("unstaged");
    // Le dernier de la liste : le plus proche au-dessus qui reste à indexer.
    await w().openDiff(REPO_B, notes, "untracked");
    await w().stage(REPO_B, [notes]);
    expect(repo().diff?.file.path).toBe(log.path);
    // Plus rien à indexer : le diff reste sur le fichier, côté indexé.
    await w().stage(REPO_B, [repo().status!.unstaged[0]]);
    expect(repo().status?.unstaged).toEqual([]);
    expect(repo().diff?.file.path).toBe(log.path);
    expect(repo().diff?.area).toBe("staged");
  });

  it("indexer un autre fichier que celui relu ne change pas de diff", async () => {
    await w().refresh(REPO_B);
    const [render, log] = repo().status!.unstaged;
    await w().openDiff(REPO_B, render, "unstaged");
    await w().stage(REPO_B, [log]);
    expect(repo().diff?.file.path).toBe(render.path);
  });

  it("« Ignorer les hooks » : commit sans hooks (--no-verify)", async () => {
    await w().refresh(REPO_B);
    useApp.setState({ repoUi: { [REPO_B]: { collapsed: [], hidden: [], skipHooks: true } } });
    w().setDraft(REPO_B, { summary: "Sans hooks" });
    const spy = vi.spyOn(api, "commit").mockResolvedValue("abc");
    await w().commit(REPO_B);
    expect(spy).toHaveBeenCalledWith(REPO_B, "Sans hooks", false, true);
    useApp.setState({ repoUi: {} });
  });

  it("secret dans l'indexé : demande avant de commiter ; retirer ne commite pas", async () => {
    await w().refresh(REPO_B);
    w().setDraft(REPO_B, { summary: "Config" });
    vi.spyOn(api, "stagedFindings").mockResolvedValue([{ file: ".env", kind: "env" }, { file: "a.ts", line: 12, kind: "token", service: "GitHub" }]);
    const commit = vi.spyOn(api, "commit").mockResolvedValue("abc");
    const unstage = vi.spyOn(api, "unstageFiles").mockResolvedValue();
    const answer = async (id: string | null) => {
      await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
      const request = useDialogs.getState().current!.request;
      useDialogs.getState().answer(id);
      return request;
    };
    let run = w().commit(REPO_B);
    // Second clic pendant la question : sans effet.
    expect(await w().commit(REPO_B)).toBe(false);
    expect(await answer("unstage")).toMatchObject({ output: expect.stringMatching(/^\.env.*\na\.ts:12.*GitHub/) });
    expect(await run).toBe(false);
    expect(unstage).toHaveBeenCalledWith(REPO_B, [".env", "a.ts"]);
    expect(commit).not.toHaveBeenCalled();

    run = w().commit(REPO_B);
    await answer("commit");
    expect(await run).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("second clic une fois le contrôle passé : un seul commit", async () => {
    await w().refresh(REPO_B);
    w().setDraft(REPO_B, { summary: "Une fois" });
    vi.spyOn(api, "stagedFindings").mockResolvedValue([]);
    const commit = vi.spyOn(api, "commit").mockResolvedValue("abc");
    const readRefs = api.repoRefs;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const refs = vi.spyOn(api, "repoRefs").mockImplementation(async (path) => {
      await held;
      return readRefs(path);
    });
    const first = w().commit(REPO_B);
    await vi.waitFor(() => expect(refs).toHaveBeenCalled());
    const second = w().commit(REPO_B);
    release();
    expect(await second).toBe(false);
    expect(await first).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("premier commit : ce qu'un agent a fait GitGR fermé est repris avant, sous lui dans la pile", async () => {
    vi.resetModules();
    const [{ api }, { useWork }, { useUndo }] = await Promise.all([import("../lib/api"), import("./worktree"), import("./undo")]);
    const state = { head: "a", headBranch: "main", branches: {} };
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(api, "agentUndoLeft").mockImplementation(async () => {
      await held;
      return [{ label: "commit", before: state, after: state, soft: true, agent: "Codex" }];
    });
    vi.spyOn(api, "stagedFindings").mockResolvedValue([]);
    const refs = vi.spyOn(api, "repoRefs");
    await useWork.getState().refresh(REPO_B);
    useWork.getState().setDraft(REPO_B, { summary: "Après l'agent" });
    const done = useWork.getState().commit(REPO_B);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(refs).not.toHaveBeenCalled();
    release();
    expect(await done).toBe(true);
    expect(useUndo.getState().stacks[REPO_B]?.undo.map((e) => e.agent)).toEqual(["Codex", undefined]);
    vi.restoreAllMocks();
  });

  it("commit refusé par un hook : un nouvel essai part sans attendre la relecture du dépôt", async () => {
    await w().refresh(REPO_B);
    w().setDraft(REPO_B, { summary: "Encore" });
    vi.spyOn(api, "stagedFindings").mockResolvedValue([]);
    const commit = vi.spyOn(api, "commit").mockRejectedValueOnce("hook").mockResolvedValue("abc");
    const readStatus = api.workStatus;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const status = vi.spyOn(api, "workStatus").mockImplementation(async (path) => {
      await held;
      return readStatus(path);
    });
    const first = w().commit(REPO_B);
    await vi.waitFor(() => expect(status).toHaveBeenCalled());
    const second = w().commit(REPO_B);
    await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(2));
    release();
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    vi.restoreAllMocks();
    useApp.setState({ error: null });
  });

  it("un renommage indexé est retiré avec son ancien chemin", async () => {
    await w().refresh(REPO_B);
    const spy = vi.spyOn(api, "unstageFiles").mockResolvedValue();
    await w().unstage(REPO_B, [{ path: "neuf.rs", oldPath: "vieux.rs", status: "R" }]);
    expect(spy).toHaveBeenCalledWith(REPO_B, ["neuf.rs", "vieux.rs"]);
  });

  it("abandonner : suivi restauré, non suivi supprimé", async () => {
    await w().refresh(REPO_B);
    const spy = vi.spyOn(api, "discardFiles");
    const [render, , notes] = repo().status!.unstaged;
    await w().discard(REPO_B, [render, notes]);
    expect(spy).toHaveBeenCalledWith(REPO_B, ["src/graph/render.ts"], ["notes.txt"]);
    expect(paths(repo().status?.unstaged)).toEqual(["src-tauri/src/git/log.rs"]);
  });

  it("indexer des lignes du diff ouvert, avec son empreinte ; le diff suit le fichier", async () => {
    await w().refresh(REPO_B);
    const render = repo().status!.unstaged[0];
    await w().openDiff(REPO_B, render, "unstaged");
    const fp = repo().diff!.data!.fingerprint;
    const spy = vi.spyOn(api, "stageLines");
    // Ligne 3 du hunk 0 : « + const width… ».
    await w().applyLines(REPO_B, [{ hunk: 0, line: 3 }], "stage");
    expect(spy).toHaveBeenCalledWith(REPO_B, "src/graph/render.ts", null, [{ hunk: 0, line: 3 }], fp, false);
    // Il reste des changements non indexés : le diff reste ouvert de ce côté, rechargé.
    expect(repo().diff?.area).toBe("unstaged");
    expect(repo().diff?.data?.hunks[0].lines.some((l) => l.text.includes("width"))).toBe(false);

    // Tout le reste indexé : le diff bascule côté indexé.
    const rest = repo().diff!.data!.hunks[0].lines.flatMap((l, i) => (l.kind !== " " ? [{ hunk: 0, line: i }] : []));
    await w().applyLines(REPO_B, rest, "stage");
    expect(repo().diff?.area).toBe("staged");
  });

  it("une erreur git est affichée dans le toast et l'état est relu", async () => {
    await w().refresh(REPO_B);
    vi.spyOn(api, "stageAll").mockRejectedValueOnce("diff_changed");
    const status = vi.spyOn(api, "workStatus");
    await w().stageAll(REPO_B);
    expect(useApp.getState().error).toBe("diff_changed");
    expect(status).toHaveBeenCalled();
    expect(repo().busy).toBe(false);
  });

  it("une seule action à la fois", async () => {
    await w().refresh(REPO_B);
    const spy = vi.spyOn(api, "stageAll");
    await Promise.all([w().stageAll(REPO_B), w().stageAll(REPO_B)]);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("copie de travail : commit", () => {
  it("message complet : résumé, ligne vide, description", () => {
    expect(fullMessage({ summary: " titre ", body: "", amend: false })).toBe("titre");
    expect(fullMessage({ summary: "titre", body: "\ncorps\n", amend: false })).toBe("titre\n\ncorps");
    expect(fullMessage({ summary: "titre", body: "", amend: false, coAuthors: ["Zoé <z@x.fr>"] })).toBe("titre\n\nCo-authored-by: Zoé <z@x.fr>");
  });

  it("amend : les co-auteurs du message vont dans leur champ, et le brouillon revient avec les siens", async () => {
    await w().refresh(REPO_B);
    w().setDraft(REPO_B, { summary: "a", body: "b", coAuthors: ["Max <m@x.fr>"] });
    vi.spyOn(api, "headMessage").mockResolvedValueOnce("titre\n\ncorps\n\nCo-authored-by: Zoé <z@x.fr>\n");
    await w().setAmend(REPO_B, true);
    expect(repo().draft).toMatchObject({ summary: "titre", body: "corps", coAuthors: ["Zoé <z@x.fr>"] });
    await w().setAmend(REPO_B, false);
    expect(repo().draft).toEqual({ summary: "a", body: "b", coAuthors: ["Max <m@x.fr>"], amend: false });
  });

  it("commite l'index, vide le brouillon et recharge le graphe", async () => {
    await useGraph.getState().refresh(REPO_B);
    await w().refresh(REPO_B);
    w().setDraft(REPO_B, { summary: "feat: test", body: "détails" });
    const spy = vi.spyOn(api, "commit");
    expect(await w().commit(REPO_B)).toBe(true);
    expect(spy).toHaveBeenCalledWith(REPO_B, "feat: test\n\ndétails", false, false);
    expect(repo().draft).toEqual({ summary: "", body: "", amend: false });
    expect(repo().status?.staged).toEqual([]);
    await vi.waitFor(() => expect(useGraph.getState().graphs[REPO_B].commits[0].subject).toBe("feat: test"));
  });

  it("amend pré-remplit avec le dernier message et restaure le brouillon en le décochant", async () => {
    await w().refresh(REPO_B);
    w().setDraft(REPO_B, { summary: "en cours" });
    await w().setAmend(REPO_B, true);
    const head = mockHistory(REPO_B).commits.find((c) => c.sha === mockHistory(REPO_B).refs.head)!;
    expect(repo().draft).toMatchObject({ summary: head.subject, amend: true });
    await w().setAmend(REPO_B, false);
    expect(repo().draft).toMatchObject({ summary: "en cours", amend: false });
  });

  it("un commit refusé garde le brouillon", async () => {
    await w().refresh(REPO_B);
    vi.spyOn(api, "commit").mockRejectedValueOnce("identity_missing");
    w().setDraft(REPO_B, { summary: "x" });
    expect(await w().commit(REPO_B)).toBe(false);
    expect(repo().draft.summary).toBe("x");
    expect(useApp.getState().error).toBe("identity_missing");
  });
});
