import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { mockHistory } from "../lib/mockHistory";
import type { AgentCiAction, AgentCiPlan, AgentForge, AgentOutcome, McpCall, NewPull, Worktree } from "../lib/types";
import { REPO_A, REPO_B, REPO_C } from "../test/utils";
import { allowedRepos, authorized, cancelCall, levelOf, useAgents } from "./agents";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useProfiles } from "./profiles";
import { nextEntry } from "./undo";

let seq = 0;
const call = (tool: string, args: Record<string, unknown> = {}): McpCall => ({ id: ++seq, client: "Claude Code", tool, args: { repo: REPO_A, ...args } });
const run = (tool: string, args: Record<string, unknown> = {}) => useAgents.getState().handle(call(tool, args));
const error = (r: AgentOutcome) => ("error" in r ? r.error : undefined);
const data = (r: AgentOutcome) => ("data" in r ? r.data : undefined);

/** Attend la fenêtre de demande, puis y répond ; renvoie son titre. */
async function answer(value: string | null, checks?: string[]) {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  const title = useDialogs.getState().current!.request.title;
  useDialogs.getState().answer(value, checks);
  return title;
}

/** Cases proposées par la fenêtre affichée. */
async function offered() {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  const req = useDialogs.getState().current!.request;
  return req.kind === "choice" ? req.checks : undefined;
}

const WT = `${REPO_A}-essai`;
const WT2 = `${REPO_A}-autre`;
/** Worktrees de REPO_A, vus depuis chacun d'eux ; les autres dépôts n'en ont pas. */
function withWorktrees() {
  const w = (path: string, main: boolean, here: string): Worktree => ({ path, head: null, branch: null, main, current: path === here, locked: null, prunable: null });
  vi.spyOn(api, "listWorktrees").mockImplementation(async (path) =>
    [REPO_A, WT, WT2].includes(path) ? [w(REPO_A, true, path), w(WT, false, path), w(WT2, false, path)] : [w(path, true, path)],
  );
}

beforeEach(() => {
  useApp.setState((s) => ({ settings: { ...s.settings, agentsEnabled: true, agentsLevel: undefined, agentRepos: [REPO_A], agentWorktrees: undefined, agentRepoLevels: undefined }, groups: [] }));
  useAgents.setState({ session: [], sessionWorktrees: [], mains: {}, active: {}, hidden: {}, log: [] });
});
afterEach(() => vi.restoreAllMocks());

describe("agents (serveur MCP)", () => {
  it("rien sans les agents activés", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentsEnabled: false } }));
    expect(error(await run("status"))).toBe("disabled");
  });

  it("demande l'autorisation au premier appel sur un dépôt, une seule fois", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentRepos: [] } }));
    const first = run("status");
    const second = run("branches");
    expect(await answer("always")).toBe("Autoriser Claude Code sur GitGR ?");
    expect(error(await first)).toBeUndefined();
    expect(error(await second)).toBeUndefined();
    expect(useApp.getState().settings.agentRepos).toEqual([REPO_A]);
    // Déjà autorisé : plus de question.
    expect(error(await run("status"))).toBeUndefined();
    expect(useDialogs.getState().current).toBeNull();
  });

  it("un refus d'autorisation est rendu à l'agent et noté au journal", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentRepos: [] } }));
    const r = run("status");
    await answer(null);
    expect(error(await r)).toBe("repo_refused");
    expect(useAgents.getState().log?.slice(-1)[0]).toMatchObject({ tool: "status", result: "refused", repo: REPO_A });
  });

  it("« jusqu'à la fermeture » n'enregistre pas l'autorisation", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentRepos: [] } }));
    const r = run("status");
    await answer("once");
    await r;
    expect(useAgents.getState().session).toEqual([REPO_A]);
    expect(useApp.getState().settings.agentRepos).toEqual([]);
  });

  describe("portée de l'autorisation", () => {
    beforeEach(() => {
      withWorktrees();
      useApp.setState((s) => ({ settings: { ...s.settings, agentRepos: [] } }));
    });
    const group = (repos: string[]) => useApp.setState({ groups: [{ id: "g", name: "Client", repos }] });

    it("hors d'un groupe, seule la case des worktrees ; sans case cochée, le dépôt seul", async () => {
      const r = run("status");
      expect((await offered())?.map((c) => c.id)).toEqual(["worktrees"]);
      await answer("always");
      await r;
      expect(allowedRepos()).toEqual([{ path: REPO_A, repo: "always", worktrees: null }]);
      const other = run("status", { repo: WT });
      await answer(null);
      expect(error(await other)).toBe("repo_refused");
    });

    it("tout le groupe : la demande déjà en attente d'un autre dépôt passe sans fenêtre", async () => {
      group([REPO_A, REPO_B]);
      const a = run("status");
      expect((await offered())?.map((c) => c.id)).toEqual(["group", "worktrees"]);
      const b = run("status", { repo: REPO_B });
      await answer("once", ["group"]);
      expect(error(await a)).toBeUndefined();
      expect(error(await b)).toBeUndefined();
      expect(useAgents.getState().session).toEqual([REPO_A, REPO_B]);
      expect(useApp.getState().settings.agentRepos).toEqual([]);
      expect(authorized(REPO_C)).toBe(false);
      expect(useAgents.getState().sessionWorktrees).toEqual([]);
    });

    it("les deux cases : les worktrees de chaque dépôt du groupe", async () => {
      group([REPO_A, REPO_B]);
      const r = run("status");
      await answer("always", ["group", "worktrees"]);
      await r;
      expect(useApp.getState().settings).toMatchObject({ agentRepos: [REPO_A, REPO_B], agentWorktrees: [REPO_A, REPO_B] });
    });

    it("worktrees : les suivants passent sans question, au niveau du dépôt principal", async () => {
      const r = run("status", { repo: WT });
      await answer("always", ["worktrees"]);
      await r;
      // Sans la case du dépôt principal, lui n'est pas autorisé.
      expect(authorized(REPO_A)).toBe(false);
      expect(allowedRepos()).toContainEqual({ path: REPO_A, repo: null, worktrees: "always" });
      useApp.setState((s) => ({ settings: { ...s.settings, agentRepoLevels: { [REPO_A]: "read" } } }));
      expect(error(await run("status", { repo: WT2 }))).toBeUndefined();
      expect(useDialogs.getState().current).toBeNull();
      expect(levelOf(WT2)).toBe("read");
      expect(error(await run("fetch", { repo: WT2 }))).toBe("not_allowed");
    });

    it("demande d'un worktree : le dépôt principal autorisé aussi, sur option", async () => {
      const r = run("status", { repo: WT });
      expect((await offered())?.map((c) => c.id)).toEqual(["main", "worktrees"]);
      await answer("always", ["main"]);
      expect(error(await r)).toBeUndefined();
      expect(useApp.getState().settings.agentRepos).toEqual([WT, REPO_A]);
      expect(authorized(WT2)).toBe(false);
      // Déjà autorisé : plus proposé au worktree suivant.
      const next = run("status", { repo: WT2 });
      expect((await offered())?.map((c) => c.id)).toEqual(["worktrees"]);
      await answer(null);
      await next;
    });

    it("couper l'accès d'un worktree coupe ceux du dépôt ; « Annuler » les rend", async () => {
      const r = run("status");
      await answer("once", ["worktrees"]);
      await r;
      expect(error(await run("status", { repo: WT }))).toBeUndefined();
      const notify = vi.spyOn(useApp.getState(), "notify");
      useAgents.getState().revoke(WT);
      expect([authorized(REPO_A), authorized(WT), authorized(WT2)]).toEqual([true, false, false]);
      notify.mock.calls[0][2]![0].onClick();
      expect(authorized(WT)).toBe(true);
      useAgents.getState().revoke(REPO_A);
      expect(allowedRepos()).toEqual([]);
    });

    it("dépôt principal inconnu (submodule) : pas de case pour les worktrees", async () => {
      vi.spyOn(api, "listWorktrees").mockResolvedValue([{ path: "C:/x/.git/modules/y", head: null, branch: null, main: true, current: false, locked: null, prunable: null }]);
      const r = run("status");
      expect(await offered()).toEqual([]);
      await answer(null);
      await r;
    });
  });

  it("lecture seule : l'écriture est refusée", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "read" } }));
    expect(error(await run("fetch"))).toBe("not_allowed");
    expect(error(await run("status"))).toBeUndefined();
  });

  it("actions courantes : une action destructive est confirmée, le refus revient à l'agent", async () => {
    const spy = vi.spyOn(api, "deleteBranch");
    const r = run("delete_branch", { branch: "feature/graph-rendering" });
    // Le dépôt dans le titre, l'action dans le texte, son verbe sur le bouton.
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    const req = useDialogs.getState().current!.request;
    expect(req.kind === "choice" && req.body).toMatch(/^Action : supprimer la branche feature\/graph-rendering \(non (fusionnée|mergée), 3 commits\)\./);
    expect(req.kind === "choice" && req.choices[0].label).toBe("Supprimer la branche");
    expect(await answer(null)).toBe("Claude Code demande une action destructive dans GitGR");
    expect(error(await r)).toBe("refused_by_user");
    expect(spy).not.toHaveBeenCalled();
  });

  it("tout : l'action destructive passe sans question, et s'annule au nom de l'agent", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "all" } }));
    const r = await run("delete_branch", { branch: "feature/profils" });
    expect(error(r)).toBeUndefined();
    expect(mockHistory(REPO_A).refs.refs.some((x) => x.short === "feature/profils" && x.kind === "local")).toBe(false);
    expect(nextEntry(REPO_A, "undo")).toMatchObject({ label: "deleteBranch", agent: "Claude Code" });
    expect(error(await run("undo"))).toBeUndefined();
    expect(mockHistory(REPO_A).refs.refs.some((x) => x.short === "feature/profils" && x.kind === "local")).toBe(true);
  });

  it("annuler ne touche pas à une action de l'utilisateur", async () => {
    expect(error(await run("undo"))).toBe("nothing_to_undo");
  });

  it("une écriture montre le bandeau et passe par la file du dépôt", async () => {
    const r = await run("create_branch", { name: "agent/essai", checkout: false });
    expect(error(r)).toBeUndefined();
    expect(useAgents.getState().active[REPO_A]?.agent).toBe("Claude Code");
    useAgents.getState().hide(REPO_A);
    expect(useAgents.getState().hidden[REPO_A]).toBe(true);
    expect(mockHistory(REPO_A).refs.refs.some((x) => x.short === "agent/essai")).toBe(true);
    useAgents.getState().revoke(REPO_A);
    expect(useAgents.getState().active[REPO_A]).toBeUndefined();
    expect(useApp.getState().settings.agentRepos).toEqual([]);
  });

  it("reset : une révision (branche) devient le SHA de son commit, une inconnue est refusée", async () => {
    const spy = vi.spyOn(api, "resetTo").mockResolvedValue();
    const main = mockHistory(REPO_A).refs.refs.find((r) => r.kind === "local" && r.short === "main")!;
    expect(error(await run("reset", { target: "main", mode: "soft" }))).toBeUndefined();
    expect(spy).toHaveBeenCalledWith(REPO_A, main.target, "soft");
    expect(error(await run("reset", { target: "absente" }))).toBe("unknown_ref");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("push d'un tag : lui seul, jamais en force, jamais la branche à sa place", async () => {
    const branch = vi.spyOn(api, "push");
    const tag = vi.spyOn(api, "pushTag").mockResolvedValue("origin");
    const r = await run("push", { tag: "v1" });
    expect(data(r)).toEqual({ pushedTag: "v1", remote: "origin" });
    expect(tag).toHaveBeenCalledWith(REPO_A, "v1", null);
    // Refusé avant la fenêtre de confirmation du push forcé.
    expect(error(await run("push", { tag: "v1", force_with_lease: true }))).toBe("tag_force");
    expect(error(await run("push", { tag: "" }))).toBe("invalid_argument");
    expect(error(await run("push", { tag: "--all" }))).toBe("invalid_argument");
    expect(tag).toHaveBeenCalledTimes(1);
    tag.mockRejectedValue("push_rejected");
    expect(error(await run("push", { tag: "v1" }))).toBe("remote_tag_differs");
    expect(branch).not.toHaveBeenCalled();
  });

  it("refuse un nom de branche invalide et un chemin hors du dépôt", async () => {
    expect(error(await run("create_branch", { name: "-x" }))).toBe("invalid_argument");
    expect(error(await run("stage", { paths: ["../secret"] }))).toBe("invalid_path");
    expect(error(await run("status", { repo: "" }))).toBe("missing_argument");
  });

  it("le niveau propre à un dépôt passe avant le niveau général", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "all", agentRepoLevels: { [REPO_A]: "read" } } }));
    expect(error(await run("fetch"))).toBe("not_allowed");
    useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "read", agentRepoLevels: { [REPO_A]: "all" } } }));
    expect(error(await run("delete_branch", { branch: "feature/profils" }))).toBeUndefined();
    expect(useDialogs.getState().current).toBeNull();
  });

  it("couper l'accès retire aussi le niveau propre au dépôt", () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentRepoLevels: { [REPO_A]: "all" } } }));
    useAgents.getState().revoke(REPO_A);
    expect(useApp.getState().settings.agentRepos).toEqual([]);
    expect(useApp.getState().settings.agentRepoLevels).toEqual({});
  });

  it("l'agent annule pendant la confirmation : la fenêtre se ferme, rien n'est fait", async () => {
    const spy = vi.spyOn(api, "deleteBranch");
    const progress = vi.spyOn(api, "mcpProgress");
    const c = call("delete_branch", { branch: "feature/graph-rendering" });
    const r = useAgents.getState().handle(c);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    expect(progress).toHaveBeenCalledWith(c.id, "Waiting for the user to confirm this action in GitGR.");
    cancelCall(c.id);
    expect(error(await r)).toBe("cancelled");
    expect(useDialogs.getState().current).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("l'appel qui a posé la question d'autorisation est annulé : la question est reposée pour les autres", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentRepos: [] } }));
    const c = call("status");
    const first = useAgents.getState().handle(c);
    const second = run("branches");
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    cancelCall(c.id);
    expect(error(await first)).toBe("cancelled");
    await answer("once");
    expect(error(await second)).toBeUndefined();
  });

  it("une annulation arrivée avant son appel l'arrête dès son arrivée", async () => {
    const spy = vi.spyOn(api, "fetch");
    const c = call("fetch");
    cancelCall(c.id);
    expect(error(await useAgents.getState().handle(c))).toBe("cancelled");
    expect(spy).not.toHaveBeenCalled();
  });

  it("une écriture dit à l'agent quand elle s'exécute", async () => {
    const progress = vi.spyOn(api, "mcpProgress");
    const c = call("fetch");
    expect(error(await useAgents.getState().handle(c))).toBeUndefined();
    expect(progress).toHaveBeenCalledWith(c.id, "Running fetch in GitGR.");
  });

  it("stage_lines : les lignes du diff passent par le stage par lignes de l'app", async () => {
    const read = vi.spyOn(api, "mcpRead");
    const stage = vi.spyOn(api, "stageLines").mockResolvedValue();
    const r = await run("stage_lines", { path: "src/main.ts", lines: ["+3", "-2..4"] });
    expect(error(r)).toBeUndefined();
    expect(read).toHaveBeenCalledWith(REPO_A, "line_refs", { path: "src/main.ts", lines: ["+3", "-2..4"], unstage: false });
    expect(stage).toHaveBeenCalledWith(REPO_A, "src/main.ts", null, [{ hunk: 0, line: 1 }], "mock", false);
    expect(error(await run("stage_lines", { path: "../x", lines: ["+1"] }))).toBe("invalid_path");
  });

  it("le journal en ressource : lu par le backend, avec les autorisations en vigueur, sans rien y noter", async () => {
    useAgents.setState({ session: [REPO_B] });
    const read = vi.spyOn(api, "agentsActivity").mockResolvedValue({ entries: [] });
    const r = await useAgents.getState().handle({ id: ++seq, client: "a", tool: "activity", args: {} });
    expect(data(r)).toEqual({ entries: [] });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, repos: [REPO_A, REPO_B] }));
    expect(useAgents.getState().log).toEqual([]);
  });

  it("l'issue est rendue au backend, même une erreur imprévue ; un « oui » sans effet finit par un refus", async () => {
    const reply = vi.spyOn(api, "mcpReply");
    const check = vi.spyOn(api, "agentCheck").mockRejectedValueOnce("boum");
    const c = call("status");
    await useAgents.getState().handle(c);
    expect(reply).toHaveBeenLastCalledWith(c, null, { error: "boum" });
    check.mockResolvedValue({ state: "ask", root: REPO_A, main: null, mainRoot: null, summary: "status" });
    expect(error(await run("status"))).toBe("repo_refused");
  });

  it("show_in_gitgr : un fichier sans modification est refusé, permis en lecture seule", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "read" } }));
    expect(error(await run("show_in_gitgr", { path: "pas/modifie.txt" }))).toBe("no_changes");
    expect(error(await run("show_in_gitgr", {}))).toBe("missing_argument");
  });

  // Remote, compte, branche et arguments : vérifiés par le backend (tests de agent_forge.rs).
  describe("PR / MR et CI", () => {
    const forge: AgentForge = { remote: "origin", kind: "github", url: "https://github.com", repo: "demo/gitgr", account: "github|https://github.com|octo" };
    const plan = (action: AgentCiAction, data: Record<string, unknown> = {}): AgentCiPlan => ({ forge, action, data });
    const planned = (action: AgentCiAction, data?: Record<string, unknown>) => vi.spyOn(api, "agentCiPlan").mockResolvedValue(plan(action, data));
    const body = async () => {
      await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
      return useDialogs.getState().current!.request as { title: string; body: string };
    };

    it("lecture : l'appel passe au backend ; un refus garde ses précisions", async () => {
      const read = vi.spyOn(api, "agentForgeRead").mockResolvedValue({ jobs: [] });
      expect(data(await run("ci_jobs", { run: 12 }))).toEqual({ jobs: [] });
      expect(read).toHaveBeenCalledWith(REPO_A, "ci_jobs", { repo: REPO_A, run: 12 });
      read.mockRejectedValue({ error: "no_account" });
      const refused = await run("pulls");
      expect(refused).toEqual({ error: "no_account" });
    });

    it("create_pull : la branche est poussée par la file du dépôt avant l'ouverture", async () => {
      const pull = { forge, request: { sourceBranch: "sujet", targetBranch: "main", title: "Ajout" } as NewPull, push: { branch: "sujet", current: false, remote: "origin" } };
      const planPull = vi.spyOn(api, "agentPullPlan").mockResolvedValue(pull);
      const push = vi.spyOn(api, "pushBranch").mockResolvedValue(undefined);
      const create = vi.spyOn(api, "agentPullCreate");
      const identity = vi.spyOn(useProfiles.getState(), "confirmIdentity").mockResolvedValue(false);
      expect(error(await run("create_pull", { title: "Ajout" }))).toBe("refused_by_user");
      expect(push).not.toHaveBeenCalled();

      identity.mockResolvedValue(true);
      push.mockRejectedValueOnce("push_rejected");
      expect(error(await run("create_pull", { title: "Ajout" }))).toBe("push_rejected");
      expect(create).not.toHaveBeenCalled();

      const r = await run("create_pull", { title: "Ajout" });
      expect(data(r)).toMatchObject({ number: 42, source: "sujet", target: "main", pushedFirst: true });
      expect(push).toHaveBeenLastCalledWith(REPO_A, "sujet", false, "origin");
      expect(create).toHaveBeenCalledExactlyOnceWith(pull);

      planPull.mockRejectedValue({ error: "unknown_reviewer", extra: { unknown: ["inconnu"] } });
      expect(await run("create_pull", { title: "Ajout" })).toEqual({ error: "unknown_reviewer", extra: { unknown: ["inconnu"] } });
    });

    it("create_pull : la branche courante suit son remote, déjà poussée rien ne part", async () => {
      vi.spyOn(useProfiles.getState(), "confirmIdentity").mockResolvedValue(true);
      const request = { sourceBranch: "main", targetBranch: "prod", title: "Ajout" } as NewPull;
      const planPull = vi.spyOn(api, "agentPullPlan").mockResolvedValue({ forge, request, push: { branch: "main", current: true, remote: null } });
      const push = vi.spyOn(api, "push").mockResolvedValue(undefined);
      expect(error(await run("create_pull", { title: "Ajout" }))).toBeUndefined();
      expect(push).toHaveBeenCalledExactlyOnceWith(REPO_A, false, null);
      planPull.mockResolvedValue({ forge, request, push: null });
      expect(data(await run("create_pull", { title: "Ajout" }))).toMatchObject({ pushedFirst: false });
      expect(push).toHaveBeenCalledTimes(1);
    });

    it("ci_wait : s'arrête à l'annulation et quand l'accès est coupé", async () => {
      const stops = new Map<number, (v: null) => void>();
      const wait = vi.spyOn(api, "agentCiWait").mockResolvedValueOnce({ run: 300, ended: true, state: "success" });
      expect(data(await run("ci_wait", { run: 300 }))).toEqual({ run: 300, ended: true, state: "success" });
      expect(wait.mock.lastCall?.[3]).toBeGreaterThan(13 * 60_000);

      wait.mockImplementation((id) => new Promise((resolve) => stops.set(id, resolve)));
      const stop = vi.spyOn(api, "agentCiStop").mockImplementation(async (id) => stops.get(id)?.(null));
      const id = 9901;
      const cancelled = useAgents.getState().handle({ id, client: "claude-code", tool: "ci_wait", args: { repo: REPO_A, run: 301 } });
      await vi.waitFor(() => expect(stops.has(id)).toBe(true));
      cancelCall(id);
      expect(error(await cancelled)).toBe("cancelled");
      expect(stop).toHaveBeenCalledExactlyOnceWith(id);

      const cut = run("ci_wait", { run: 301 });
      await vi.waitFor(() => expect(stops.size).toBe(2));
      useAgents.getState().revoke(REPO_A);
      expect(error(await cut)).toBe("repo_refused");
    });

    it("ci_retry : sans question ; refusé en lecture seule, sans rien demander au backend", async () => {
      const make = planned({ do: "retryRun", run: 12 }, { retried: { run: 12 } });
      const go = vi.spyOn(api, "agentCiRun");
      expect(data(await run("ci_retry", { run: 12 }))).toEqual({ retried: { run: 12 } });
      expect(go).toHaveBeenCalledTimes(1);
      make.mockClear();
      useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "read" } }));
      expect(error(await run("ci_retry", { run: 12 }))).toBe("not_allowed");
      expect(error(await run("ci_dispatch", { workflow: "release.yml" }))).toBe("not_allowed");
      expect(make).not.toHaveBeenCalled();
    });

    it("ci_dispatch : confirmé avec ses paramètres, puis lancé tel que confirmé", async () => {
      const make = vi.spyOn(api, "agentCiPlan").mockRejectedValueOnce({ error: "unknown_workflow", extra: { branch: "main", available: [{ file: "release.yml" }] } });
      const go = vi.spyOn(api, "agentCiRun");
      const list = await run("ci_dispatch");
      expect(list).toMatchObject({ error: "unknown_workflow", extra: { available: [{ file: "release.yml" }] } });
      expect(useDialogs.getState().current).toBeNull();

      const action: AgentCiAction = { do: "dispatch", workflow: "release.yml", name: "Nouvelle version", branch: "main", inputs: {}, variables: {}, params: "level=minor, dry=true" };
      make.mockResolvedValue(plan(action, { started: {} }));
      const refused = run("ci_dispatch", { workflow: "release.yml" });
      const asked = await body();
      expect(asked.title).toContain("demande une action sur la CI de");
      expect(asked.body).toContain("« Nouvelle version » sur main, avec level=minor, dry=true");
      useDialogs.getState().answer(null);
      expect(error(await refused)).toBe("refused_by_user");
      expect(go).not.toHaveBeenCalled();

      make.mockClear();
      const yes = run("ci_dispatch", { workflow: "release.yml" });
      await answer("allow");
      expect(error(await yes)).toBeUndefined();
      // Un seul plan : ce qui est lancé est ce qui a été montré.
      expect(make).toHaveBeenCalledTimes(1);
      expect(go).toHaveBeenCalledExactlyOnceWith(plan(action, { started: {} }));

      go.mockRejectedValue({ error: "ci_dispatch_refused:Paramètre requis" });
      const no = run("ci_dispatch", { workflow: "release.yml" });
      await answer("allow");
      expect(error(await no)).toBe("ci_dispatch_refused:Paramètre requis");
    });

    it.each<[string, AgentCiAction, string]>([
      ["ci_cancel", { do: "cancel", run: 987, name: null, number: null, branch: null }, "annuler l’exécution de CI #987"],
      ["ci_cancel", { do: "cancel", run: 987, name: "CI", number: 12, branch: "main" }, "annuler l’exécution de CI CI #12 (main)"],
      ["ci_cancel", { do: "cancel", run: 77, name: "", number: null, branch: "main" }, "annuler l’exécution de CI Pipeline #77 (main)"],
      ["ci_play", { do: "play", run: 299, job: 2992, name: "deploy" }, "lancer le job manuel « deploy » (Pipeline #299)"],
      ["ci_dispatch", { do: "dispatch", workflow: "", name: "", branch: "main", inputs: {}, variables: {}, params: "" }, "lancer un pipeline sur main"],
    ])("%s : confirmation « %s »", async (tool, action, text) => {
      planned(action);
      const r = run(tool);
      expect((await body()).body).toContain(text);
      useDialogs.getState().answer("allow");
      expect(error(await r)).toBeUndefined();
    });
  });
});
