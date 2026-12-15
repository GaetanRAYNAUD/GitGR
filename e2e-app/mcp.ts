// Client MCP de test : lance `gitgr mcp` (le relais stdio) sur le dossier de config du bac à sable.

import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { EXE, type Sandbox } from "./app";

/** Client MCP minimal : une ligne JSON-RPC par message, réponses rangées par id. */
export class McpClient {
  private proc: ChildProcess;
  private buf = "";
  private seq = 0;
  private waiting = new Map<number, (msg: { result?: Record<string, unknown>; error?: unknown }) => void>();
  /** Notifications reçues (`notifications/progress`…), dans l'ordre. */
  notifications: { method: string; params: Record<string, unknown> }[] = [];
  /** Réponses reçues, par id (pour vérifier qu'un appel annulé n'en a pas). */
  answered = new Set<number>();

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
        if (msg.id === undefined) {
          this.notifications.push(msg);
          continue;
        }
        this.answered.add(msg.id);
        this.waiting.get(msg.id)?.(msg);
        this.waiting.delete(msg.id);
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}) {
    return this.send(method, params).reply;
  }

  /** Requête, avec son id (pour l'annuler). */
  send(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.seq;
    const reply = new Promise<{ result?: Record<string, unknown>; error?: unknown }>((r) => this.waiting.set(id, r));
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return { id, reply };
  }

  notify(method: string, params: Record<string, unknown>) {
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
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
