// Serveur MCP des agents, dans la vraie app : un client MCP de test lance `gitgr mcp` (le relais
// stdio) avec le dossier de config du bac à sable, comme Claude Code le ferait.

import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { EXE, expect, git, launchApp, test, type Sandbox } from "./app";

/** Client MCP minimal : une ligne JSON-RPC par message, réponses rangées par id. */
class McpClient {
  private proc: ChildProcess;
  private buf = "";
  private seq = 0;
  private waiting = new Map<number, (msg: { result?: Record<string, unknown>; error?: unknown }) => void>();

  constructor(sandbox: Sandbox) {
    this.proc = spawn(EXE, ["mcp"], { env: { ...process.env, GITGR_CONFIG_DIR: join(sandbox.root, "config") }, stdio: ["pipe", "pipe", "inherit"] });
    this.proc.stdout!.on("data", (d: Buffer) => {
      this.buf += d.toString();
      let nl: number;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        this.waiting.get(msg.id)?.(msg);
        this.waiting.delete(msg.id);
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.seq;
    const reply = new Promise<{ result?: Record<string, unknown>; error?: unknown }>((r) => this.waiting.set(id, r));
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return reply;
  }

  /** Appel d'outil : son résultat structuré (`error` en cas d'erreur). */
  async call(name: string, args: Record<string, unknown>) {
    const msg = await this.request("tools/call", { name, arguments: args });
    return (msg.result?.structuredContent ?? {}) as Record<string, unknown>;
  }

  close() {
    this.proc.stdin!.end();
    this.proc.kill();
  }
}

test("agent MCP : refusé GitGR fermé, puis commit avec le profil, refus d'une suppression, annulation, push", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const top = sandbox.top(mine);
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "s.txt", "s\n", "sujet non fusionné");
  git(mine, "switch", "-q", "main");

  const client = new McpClient(sandbox);
  try {
    const init = await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code", version: "1" }, capabilities: {} });
    expect((init.result?.serverInfo as { name: string }).name).toBe("gitgr");
    const tools = await client.request("tools/list");
    expect((tools.result?.tools as { name: string }[]).map((t) => t.name)).toContain("commit");
    // GitGR fermé : rien ne se fait, l'agent est prié de l'ouvrir.
    expect((await client.call("status", { repo: mine })).error).toBe("app_not_running");

    const boulot = { id: "boulot", name: "Boulot", userName: "Camille Boulot", userEmail: "camille@boulot.fr", sshKey: null, rules: [], color: 1 };
    const app = await launchApp(sandbox, [mine], {
      profiles: [boulot],
      repoProfiles: { [top]: { active: "boulot", allowed: ["boulot"] } },
      settings: { agentsEnabled: true },
    });
    try {
      const { page } = app;
      sandbox.write(mine, "n.txt", "nouveau\n");
      // Premier appel : GitGR demande l'autorisation pour ce dépôt.
      const staged = client.call("stage", { repo: mine, paths: ["n.txt"] });
      const ask = page.getByRole("alertdialog", { name: "Autoriser Claude Code sur mine ?" });
      await expect(ask).toBeVisible();
      await ask.getByRole("button", { name: "Toujours autoriser" }).click();
      expect((await staged).error).toBeUndefined();

      // Commit : identité du profil du dépôt, pas la config git.
      const commit = await client.call("commit", { repo: mine, message: "ajout de n par l'agent", push: false });
      expect(commit.error).toBeUndefined();
      expect(git(mine, "log", "-1", "--format=%s|%ae")).toBe("ajout de n par l'agent|camille@boulot.fr");
      expect(commit.sha).toBe(git(mine, "rev-parse", "HEAD"));
      await expect(page.locator(".agent-banner")).toContainText("Claude Code travaille dans ce dépôt");

      // Suppression d'une branche non fusionnée : confirmée dans GitGR, refusée ici.
      const del = client.call("delete_branch", { repo: mine, branch: "sujet" });
      const confirm = page.getByRole("alertdialog", { name: /Claude Code veut supprimer la branche sujet \(non fusionnée, 1 commit\)/ });
      await expect(confirm).toBeVisible();
      await confirm.getByRole("button", { name: "Refuser" }).click();
      expect((await del).error).toBe("refused_by_user");
      expect(git(mine, "branch", "--list", "sujet")).toContain("sujet");

      // Annuler : le commit de l'agent (les modifications restent indexées), puis recommit et push.
      const before = git(mine, "rev-parse", "HEAD~1");
      expect((await client.call("undo", { repo: mine })).error).toBeUndefined();
      expect(git(mine, "rev-parse", "HEAD")).toBe(before);
      expect(git(mine, "diff", "--cached", "--name-only")).toBe("n.txt");
      expect((await client.call("commit", { repo: mine, message: "ajout de n, bis" })).error).toBeUndefined();
      expect((await client.call("push", { repo: mine })).error).toBeUndefined();
      expect(git(mine, "log", "-1", "--format=%s", "origin/main")).toBe("ajout de n, bis");

      // Lecture : l'état, par GitGR.
      const status = await client.call("status", { repo: mine });
      expect(status.branch).toBe("main");
      expect(status.ahead).toBe(0);
    } finally {
      await app.close();
    }
    // GitGR refermé : de nouveau refusé.
    expect((await client.call("status", { repo: mine })).error).toMatch(/^app_(not_running|closed)$/);
  } finally {
    client.close();
  }
});
