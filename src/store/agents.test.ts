import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { mockHistory } from "../lib/mockHistory";
import type { McpCall, Worktree } from "../lib/types";
import { REPO_A, REPO_B, REPO_C } from "../test/utils";
import { allowedRepos, authorized, cancelCall, levelOf, useAgents } from "./agents";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useProfiles } from "./profiles";
import { nextEntry } from "./undo";

let seq = 0;
const call = (tool: string, args: Record<string, unknown> = {}): McpCall => ({ id: ++seq, client: "Claude Code", tool, args: { repo: REPO_A, ...args } });
const run = (tool: string, args: Record<string, unknown> = {}) => useAgents.getState().handle(call(tool, args));
const error = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent?.error;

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
    expect(r.structuredContent).toEqual({ pushedTag: "v1", remote: "origin" });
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

  it("le journal en ressource ne montre que les dépôts autorisés", async () => {
    useAgents.setState({
      log: [
        { at: 1, client: "a", repo: REPO_A, tool: "status", summary: "status", result: "done" },
        { at: 2, client: "a", repo: "/ailleurs", tool: "status", summary: "status", result: "done" },
      ],
    });
    const r = await useAgents.getState().handle({ id: ++seq, client: "a", tool: "activity", args: {} });
    expect((r.structuredContent?.entries as { repo: string }[]).map((e) => e.repo)).toEqual([REPO_A]);
  });

  it("show_in_gitgr : un fichier sans modification est refusé, permis en lecture seule", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "read" } }));
    expect(error(await run("show_in_gitgr", { path: "pas/modifie.txt" }))).toBe("no_changes");
    expect(error(await run("show_in_gitgr", {}))).toBe("missing_argument");
  });

  describe("forge (compte du profil)", () => {
    const seed = () => {
      const h = mockHistory(REPO_A);
      h.refs = { ...h.refs, remotes: [{ name: "origin", url: "git@github.com:demo/GitGR.git", pushUrl: null }] };
      const account = { id: "github|https://github.com|octo", kind: "github" as const, url: "https://github.com", login: "octo", name: null };
      const profile = { id: "p-perso", name: "Perso", userName: "Demo", userEmail: "demo@exemple.fr", sshKey: "", rules: [], color: 0, accounts: [account] };
      useProfiles.setState({ profiles: [profile], repoProfiles: { [REPO_A]: { active: "p-perso", remotes: {} } } as never });
      vi.spyOn(useProfiles.getState(), "confirmIdentity").mockResolvedValue(true);
    };

    it("sans compte pour le remote : no_account", async () => {
      useProfiles.setState({ profiles: [], repoProfiles: {} });
      expect(error(await run("pulls"))).toBe("no_account");
    });

    it("create_pull : avec le compte du profil, vers la branche par défaut, relecteurs connus seulement", async () => {
      seed();
      const create = vi.spyOn(api, "createPull");
      vi.spyOn(api, "cachedPullOptions").mockResolvedValue({ people: [{ id: 5, login: "Camille" }], labels: [], fetchedAt: 0, fromOwner: false, truncated: false });
      expect(error(await run("create_pull", { title: "Ajout", reviewers: ["inconnu"] }))).toBe("unknown_reviewer");
      expect(create).not.toHaveBeenCalled();
      const r = await run("create_pull", { title: "Ajout", body: "Pourquoi", branch: "feature/profils", reviewers: ["camille"] });
      expect(error(r)).toBeUndefined();
      expect(r.structuredContent).toMatchObject({ number: 42, target: "main", source: "feature/profils" });
      expect(create).toHaveBeenCalledWith("github", "https://github.com", "github|https://github.com|octo", expect.objectContaining({
        sourceRepo: "demo/gitgr",
        sourceBranch: "feature/profils",
        targetBranch: "main",
        title: "Ajout",
        body: "Pourquoi",
        reviewers: [{ id: 5, login: "Camille" }],
      }));
    });

    it("ci_runs : les exécutions de la branche courante, avec le compte du profil", async () => {
      seed();
      const runs = vi.spyOn(api, "ciRuns");
      const r = await run("ci_runs");
      expect(error(r)).toBeUndefined();
      expect(runs).toHaveBeenCalledWith("github", "https://github.com", "github|https://github.com|octo", "demo/gitgr", "main", undefined);
      expect(Array.isArray(r.structuredContent?.runs)).toBe(true);
    });

    it("ci_wait : attend la fin, dit ce qui a échoué, s'arrête à l'annulation", async () => {
      seed();
      vi.useFakeTimers();
      try {
        const state = vi.spyOn(api, "ciState").mockResolvedValue({ state: "running", name: "CI", url: null });
        const r = run("ci_wait", { run: 300 });
        await vi.advanceTimersByTimeAsync(25_000);
        expect(state).toHaveBeenCalledTimes(2);
        state.mockResolvedValue({ state: "failure", name: "CI", url: null });
        await vi.advanceTimersByTimeAsync(25_000);
        expect((await r).structuredContent).toMatchObject({ run: 300, ended: true, state: "failure", failedJobs: [{ id: 3002, name: "test" }] });

        // Toujours en cours à la fin de l'attente : dit, pas une erreur.
        state.mockResolvedValue({ state: "running", name: "CI", url: null });
        const slow = run("ci_wait", { run: 301, timeout: 30 });
        await vi.advanceTimersByTimeAsync(35_000);
        expect((await slow).structuredContent).toMatchObject({ ended: false, state: "running" });
        expect(error(await run("ci_wait", { run: 1, job: 2 }))).toBe("run_or_job");

        const id = 9901;
        const stopped = useAgents.getState().handle({ id, client: "claude-code", tool: "ci_wait", args: { repo: REPO_A, run: 301 } });
        await vi.advanceTimersByTimeAsync(5_000);
        cancelCall(id);
        await vi.advanceTimersByTimeAsync(100);
        expect(error(await stopped)).toBe("cancelled");

        // Accès coupé pendant l'attente : rien n'est rendu.
        const cut = run("ci_wait", { run: 301, timeout: null });
        await vi.advanceTimersByTimeAsync(5_000);
        useAgents.getState().revoke(REPO_A);
        await vi.advanceTimersByTimeAsync(100);
        expect(error(await cut)).toBe("repo_refused");
        useApp.getState().updateSettings({ agentRepos: [REPO_A] });

        // Numéro inconnu : erreur tout de suite.
        state.mockRejectedValue("provider_not_found");
        expect(error(await run("ci_wait", { run: 12 }))).toBe("provider_not_found");
      } finally {
        vi.useRealTimers();
      }
    });

    const github = ["github", "https://github.com", "github|https://github.com|octo", "demo/gitgr"] as const;
    const body = async () => {
      await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
      return useDialogs.getState().current!.request as { title: string; body: string };
    };

    it("ci_retry : une exécution ou un job, sans question ; refusé en lecture seule", async () => {
      seed();
      const retry = vi.spyOn(api, "ciRetry");
      const retryJob = vi.spyOn(api, "ciRetryJob");
      expect(error(await run("ci_retry", { run: 12 }))).toBeUndefined();
      expect(retry).toHaveBeenCalledWith(...github, 12);
      expect(error(await run("ci_retry", { job: 34 }))).toBeUndefined();
      expect(retryJob).toHaveBeenCalledWith(...github, 34);
      expect(error(await run("ci_retry"))).toBe("run_or_job");
      expect(error(await run("ci_retry", { run: 12, job: 34 }))).toBe("run_or_job");
      expect(error(await run("ci_retry", { run: "12" }))).toBe("invalid_argument");
      useApp.setState((s) => ({ settings: { ...s.settings, agentsLevel: "read" } }));
      expect(error(await run("ci_retry", { run: 12 }))).toBe("not_allowed");
      expect(error(await run("ci_dispatch", { workflow: "release.yml" }))).toBe("not_allowed");
    });

    it("ci_dispatch : la liste des workflows sans nom, puis une confirmation avec les paramètres", async () => {
      seed();
      const dispatch = vi.spyOn(api, "ciDispatch");
      const list = await run("ci_dispatch");
      expect(error(list)).toBe("unknown_workflow");
      expect(list.structuredContent?.available).toMatchObject([{ file: "release.yml" }]);
      expect(error(await run("ci_dispatch", { workflow: "release.yml", variables: { A: "1" } }))).toBe("variables_gitlab_only");
      expect(useDialogs.getState().current).toBeNull();

      const refused = run("ci_dispatch", { workflow: "Nouvelle version", inputs: { level: "minor", dry: true } });
      const asked = await body();
      expect(asked.title).toContain("demande une action sur la CI de");
      expect(asked.body).toContain("« Nouvelle version » sur main, avec level=minor, dry=true");
      useDialogs.getState().answer(null);
      expect(error(await refused)).toBe("refused_by_user");
      expect(dispatch).not.toHaveBeenCalled();

      const yes = run("ci_dispatch", { workflow: "release.yml", inputs: { level: "minor", dry: true } });
      await answer("allow");
      expect(error(await yes)).toBeUndefined();
      expect(dispatch).toHaveBeenCalledWith(...github, "release.yml", "main", { level: "minor", dry: "true" }, {});

      const no = run("ci_dispatch", { workflow: "release.yml", inputs: { FAIL: 1 } });
      await answer("allow");
      expect(error(await no)).toBe("ci_dispatch_refused");
    });

    it("ci_dispatch : lance ce qui a été confirmé, sur le remote que suit la branche", async () => {
      seed();
      const h = mockHistory(REPO_A);
      const refs = h.refs;
      h.refs = {
        ...refs,
        remotes: [...refs.remotes, { name: "amont", url: "git@github.com:equipe/GitGR.git", pushUrl: null }],
        refs: refs.refs.map((r) => (r.kind === "local" && r.short === "main" ? { ...r, upstream: "amont/main" } : r)),
      };
      const dispatch = vi.spyOn(api, "ciDispatch");
      const r = run("ci_dispatch", { workflow: "release.yml" });
      expect((await body()).body).toContain("sur main");
      // La branche courante change pendant que la question est affichée.
      h.refs = { ...h.refs, headBranch: "feature/profils" };
      useDialogs.getState().answer("allow");
      expect(error(await r)).toBeUndefined();
      expect(dispatch).toHaveBeenLastCalledWith("github", "https://github.com", github[2], "equipe/gitgr", "release.yml", "main", {}, {});

      const named = run("ci_dispatch", { workflow: "release.yml", branch: "main" });
      await answer("allow");
      expect(error(await named)).toBeUndefined();
      expect(dispatch.mock.lastCall?.[3]).toBe("equipe/gitgr");
    });

    it("ci_cancel : confirmé ; ci_play : réservé à GitLab, sans question pour rien", async () => {
      seed();
      const cancel = vi.spyOn(api, "ciCancel");
      const r = run("ci_cancel", { run: 987 });
      expect((await body()).body).toContain("annuler l’exécution de CI #987");
      useDialogs.getState().answer("allow");
      expect(error(await r)).toBeUndefined();
      expect(cancel).toHaveBeenCalledWith(...github, 987);
      expect(error(await run("ci_play", { run: 1, job: 2 }))).toBe("manual_jobs_gitlab_only");
      expect(error(await run("ci_play", { job: 2 }))).toBe("missing_argument");
    });

    it("ci_play (GitLab) : seulement un job manuel, nommé dans la confirmation", async () => {
      seed();
      const h = mockHistory(REPO_A);
      h.refs = { ...h.refs, remotes: [{ name: "origin", url: "git@gitlab.com:demo/GitGR.git", pushUrl: null }] };
      const account = { id: "gitlab|https://gitlab.com|octo", kind: "gitlab" as const, url: "https://gitlab.com", login: "octo", name: null };
      useProfiles.setState((s) => ({ profiles: s.profiles.map((p) => ({ ...p, accounts: [account] })) }));
      const play = vi.spyOn(api, "ciPlayJob");
      expect(error(await run("ci_play", { run: 299, job: 1 }))).toBe("unknown_job");
      const r = run("ci_play", { run: 299, job: 2992 });
      expect((await body()).body).toContain("lancer le job manuel « deploy »");
      useDialogs.getState().answer("allow");
      expect(error(await r)).toBeUndefined();
      expect(play).toHaveBeenCalledWith("gitlab", "https://gitlab.com", account.id, "demo/gitgr", 2992);
      expect(error(await run("ci_play", { run: 299, job: 2992 }))).toBe("job_not_manual");
      expect(error(await run("ci_dispatch", { workflow: "x.yml" }))).toBe("workflow_github_only");
    });
  });
});
