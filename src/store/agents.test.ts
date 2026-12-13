import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { mockHistory } from "../lib/mockHistory";
import type { McpCall } from "../lib/types";
import { REPO_A } from "../test/utils";
import { cancelCall, useAgents } from "./agents";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useProfiles } from "./profiles";
import { nextEntry } from "./undo";

let seq = 0;
const call = (tool: string, args: Record<string, unknown> = {}): McpCall => ({ id: ++seq, client: "Claude Code", tool, args: { repo: REPO_A, ...args } });
const run = (tool: string, args: Record<string, unknown> = {}) => useAgents.getState().handle(call(tool, args));
const error = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent?.error;

/** Attend la fenêtre de demande, puis y répond ; renvoie son titre. */
async function answer(value: string | null) {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  const title = useDialogs.getState().current!.request.title;
  useDialogs.getState().answer(value);
  return title;
}

beforeEach(() => {
  useApp.setState((s) => ({ settings: { ...s.settings, agentsEnabled: true, agentsLevel: undefined, agentRepos: [REPO_A], agentRepoLevels: undefined } }));
  useAgents.setState({ session: [], active: {}, hidden: {}, log: [] });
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
  });
});
