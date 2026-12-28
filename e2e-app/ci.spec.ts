// Exécutions de CI dans la vraie app : pipelines lus sur un faux GitLab local avec le compte du
// profil du remote (token dans le trousseau, retiré à la fin), relance d'un échec.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, git, launchApp, test } from "./app";
import { McpClient } from "./mcp";

const TOKEN = "glpat-test-ci-0123";

test("exécutions de CI : pipelines lus sur GitLab, échec relancé", async ({ sandbox }) => {
  const requests: string[] = [];
  const launched: unknown[] = [];
  let played = false;
  let deploy = "";
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: "401 Unauthorized" });
    if (req.url === "/api/v4/user") return json(200, { id: 7, username: "camille", name: "Camille Boulot" });
    if (req.url?.startsWith("/api/v4/projects/groupe%2Fprojet/pipelines?"))
      return json(200, [
        { id: 77, status: "failed", ref: "main", sha: "a".repeat(40), source: "push", web_url: "http://gitlab/p/77", created_at: "2026-11-28T08:00:00Z", updated_at: "2026-11-28T08:01:00Z" },
        { id: 76, status: "success", ref: "main", sha: "b".repeat(40), source: "schedule", created_at: "2026-11-27T08:00:00Z" },
      ]);
    if (req.url?.startsWith("/api/v4/projects/groupe%2Fprojet/pipelines/76/jobs"))
      return json(200, [{ id: 761, name: "deploy", stage: "deploy", status: played ? "running" : "manual", web_url: "http://gitlab/j/761" }]);
    if (req.url === "/api/v4/projects/groupe%2Fprojet/jobs/761") return json(200, { id: 761, name: "deploy", status: deploy || "running", web_url: "http://gitlab/j/761" });
    if (req.url === "/api/v4/projects/groupe%2Fprojet/pipelines/77") return json(200, { id: 77, status: "failed", web_url: "http://gitlab/p/77" });
    if (req.url?.startsWith("/api/v4/projects/groupe%2Fprojet/pipelines/77/jobs")) return json(200, [{ id: 771, name: "test", stage: "test", status: "failed" }]);
    if (req.url === "/api/v4/projects/groupe%2Fprojet/jobs/761/play" && req.method === "POST") {
      played = true;
      return json(200, {});
    }
    if (req.url === "/api/v4/projects/groupe%2Fprojet/pipelines/77/retry" && req.method === "POST") return json(201, {});
    if (req.url === "/api/v4/projects/groupe%2Fprojet/pipelines/77/cancel" && req.method === "POST") return json(200, {});
    if (req.url === "/api/v4/projects/groupe%2Fprojet/pipeline" && req.method === "POST") {
      let text = "";
      req.on("data", (d) => (text += d));
      req.on("end", () => {
        launched.push(JSON.parse(text));
        json(201, { id: 78 });
      });
      return;
    }
    json(404, { message: "404 Not Found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const mine = sandbox.clone("mine");
  git(mine, "remote", "add", "gitlab", `${url}/groupe/projet.git`);
  git(mine, "remote", "remove", "origin");
  const boulot = { id: "boulot", name: "Boulot", userName: "Camille Boulot", userEmail: "camille@boulot.fr", sshKey: null, rules: [], color: 1 };
  const app = await launchApp(sandbox, [mine], { profiles: [boulot], repoProfiles: { [sandbox.top(mine)]: { active: "boulot", allowed: ["boulot"] } }, settings: { agentsEnabled: true, agentRepos: [sandbox.top(mine)] } });
  const client = new McpClient(sandbox);
  const { page } = app;
  try {
    await page.getByRole("button", { name: "Profils et comptes" }).click();
    await page.getByRole("navigation", { name: "Sections du profil" }).getByRole("button", { name: "Comptes" }).click();
    await page.getByRole("form", { name: "Comptes GitHub / GitLab" }).getByRole("button", { name: "Connecter un compte…" }).click();
    const connect = page.getByRole("dialog", { name: "Connecter un compte au profil « Boulot »" });
    await connect.getByRole("radio", { name: "GitLab" }).click();
    await connect.getByLabel("Instance").fill(url);
    await connect.getByLabel("Token personnel").fill(TOKEN);
    await connect.getByRole("button", { name: "Connecter", exact: true }).click();
    await expect(connect).toBeHidden();
    await page.getByRole("button", { name: "Fermer les profils" }).click();

    await page.keyboard.press("Control+p");
    await page.getByRole("combobox").fill("exécutions");
    await page.keyboard.press("Enter");
    const view = page.getByRole("region", { name: "Exécutions de CI" });
    const rows = view.getByRole("listbox").getByRole("option");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveAttribute("aria-label", "Pipeline #77, En échec");
    await rows.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Relancer les jobs en échec ou annulés" }).click();
    await expect(page.getByText("Pipeline #77 : jobs en échec relancés.")).toBeVisible();
    expect(requests).toContain("POST /api/v4/projects/groupe%2Fprojet/pipelines/77/retry");

    // Job manuel d'un pipeline réussi : lancé depuis son détail.
    await rows.nth(1).click();
    await view.getByRole("button", { name: "Lancer ce job" }).click();
    await expect(page.getByText("deploy : job lancé.")).toBeVisible();
    expect(requests).toContain("POST /api/v4/projects/groupe%2Fprojet/jobs/761/play");
    await expect(view.getByRole("treeitem", { name: /deploy, En cours/ })).toBeVisible();

    // Prévenu à la fin du job : relu toutes les 20 s.
    await view.getByRole("treeitem", { name: /deploy, En cours/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Me prévenir à la fin" }).click();
    await expect(page.getByText("deploy : GitGR vous préviendra à la fin.")).toBeVisible();
    deploy = "success";
    await expect(page.getByText("deploy : Réussi — mine · Pipeline #76 · main")).toBeVisible({ timeout: 30_000 });
    deploy = "";

    // Les mêmes actions par un agent : relancer les jobs en échec sans question, le reste confirmé.
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code", version: "1" }, capabilities: {} });
    const posts = (path: string) => requests.filter((r) => r === `POST /api/v4/projects/groupe%2Fprojet/${path}`).length;
    const confirm = page.getByRole("alertdialog", { name: "Claude Code demande une action sur la CI de mine" });
    expect((await client.call("ci_retry", { repo: mine, run: 77 })).error).toBeUndefined();
    expect(posts("pipelines/77/retry")).toBe(2);

    // Lire : la branche courante sur son remote, avec le compte de son profil.
    expect(await client.call("ci_runs", { repo: mine })).toMatchObject({ remote: "gitlab", branch: "main", runs: [{ id: 77, state: "failure", updated: "2026-11-28T08:01:00.000Z" }, { id: 76 }] });
    expect(await client.call("ci_jobs", { repo: mine, run: 77 })).toMatchObject({ jobs: [{ id: 771, name: "test", state: "failure" }] });
    expect((await client.call("ci_runs", { repo: mine, remote: "absent" })).error).toBe("unknown_remote");

    // Attendre : un échec et ses jobs, une attente qui expire, un numéro inconnu.
    expect(await client.call("ci_wait", { repo: mine, run: 77 })).toMatchObject({ ended: true, state: "failure", failedJobs: [{ id: 771, name: "test" }] });
    expect(await client.call("ci_wait", { repo: mine, job: 761, timeout: 0 })).toMatchObject({ ended: false, state: "running", name: "deploy" });
    expect((await client.call("ci_wait", { repo: mine, run: 12 })).error).toBeTruthy();

    played = false;
    const play = client.call("ci_play", { repo: mine, run: 76, job: 761 });
    await expect(confirm).toContainText("lancer le job manuel « deploy » (Pipeline #76)");
    await confirm.getByRole("button", { name: "Lancer le job" }).click();
    expect((await play).error).toBeUndefined();
    expect(posts("jobs/761/play")).toBe(2);

    const refused = client.call("ci_cancel", { repo: mine, run: 77 });
    await expect(confirm).toContainText("annuler l’exécution de CI Pipeline #77 (main)");
    await confirm.getByRole("button", { name: "Refuser" }).click();
    expect((await refused).error).toBe("refused_by_user");
    expect(posts("pipelines/77/cancel")).toBe(0);

    const dispatch = client.call("ci_dispatch", { repo: mine, branch: "main", variables: { CIBLE: "recette" } });
    await expect(confirm).toContainText("lancer un pipeline sur main, avec les paramètres ci-dessous, dans groupe/projet (gitlab)");
    await expect(confirm.locator(".dialog-output")).toHaveText('CIBLE = "recette"');
    await confirm.getByRole("button", { name: "Lancer", exact: true }).click();
    expect((await dispatch).error).toBeUndefined();
    expect(launched).toEqual([{ ref: "main", variables: [{ key: "CIBLE", value: "recette" }] }]);
  } finally {
    client.close();
    await app.close();
    server.close();
  }
});

test("lancer un workflow : ceux de la branche sur le remote, lus dans le dépôt", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "checkout", "-q", "-b", "wf");
  sandbox.write(mine, "keep", "");
  git(mine, "checkout", "-q", "main");
  const dir = `${mine}/.github/workflows`;
  await import("node:fs").then((fs) => fs.mkdirSync(dir, { recursive: true }));
  sandbox.write(mine, ".github/workflows/ci.yml", "name: CI\non: [push]\njobs: {}\n");
  sandbox.write(mine, ".github/workflows/version.yml", "name: Nouvelle version\non:\n  workflow_dispatch:\n    inputs:\n      niveau:\n        type: choice\n        default: patch\n        options: [patch, minor]\njobs: {}\n");
  git(mine, "add", ".github");
  git(mine, "commit", "-q", "-m", "workflows");
  git(mine, "push", "-q", "origin", "main");
  // Le remote se présente comme un dépôt GitHub (les refs distantes restent celles du clone).
  git(mine, "remote", "set-url", "origin", "git@github.com:demo/projet.git");
  const app = await launchApp(sandbox, [mine]);
  const { page } = app;
  try {
    await page.keyboard.press("Control+p");
    await page.getByRole("combobox").fill("lancer un workflow");
    // La commande n'est proposée qu'une fois les remotes du dépôt lus.
    await expect(page.getByRole("option", { name: /^Lancer un workflow/ })).toBeVisible();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Lancer un workflow" });
    await expect(dialog.getByRole("button", { name: /^Workflow/ })).toContainText("Nouvelle version");
    await expect(dialog.getByRole("button", { name: /^niveau/ })).toContainText("patch");
  } finally {
    await app.close();
  }
});
