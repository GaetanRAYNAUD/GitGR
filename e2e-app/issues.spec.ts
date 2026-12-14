// Issues dans la vraie app : lues sur un faux GitLab local avec le compte du profil du remote
// (token dans le trousseau, retiré à la fin), commentaire envoyé ; issue créée avec un modèle du
// dépôt, modifiée, supprimée.

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { expect, git, launchApp, test } from "./app";

const TOKEN = "glpat-test-issues-0123";

test("issues : liste lue sur GitLab, vue d'une issue, commentaire envoyé", async ({ sandbox }) => {
  const requests: string[] = [];
  const notes: string[] = [];
  /** Corps reçus (création, modification) et l'issue créée, telle que le faux GitLab la rend. */
  const sent: Record<string, unknown>[] = [];
  let created: Record<string, unknown> | null = null;
  const read = (req: import("node:http").IncomingMessage, then: (body: Record<string, unknown>) => void) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => then(JSON.parse(body || "{}")));
  };
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: "401 Unauthorized" });
    if (req.url === "/api/v4/user") return json(200, { id: 7, username: "camille", name: "Camille Boulot" });
    if (req.url?.startsWith("/api/v4/projects/groupe%2Fprojet/issues?state=closed"))
      return json(200, [{ iid: 3, title: "Ancien plantage", state: "closed", author: { id: 8, username: "max", state: "active" }, assignees: [], labels: [], user_notes_count: 0, web_url: "http://gitlab/i/3", updated_at: "2026-11-20T08:00:00Z" }]);
    if (req.url?.startsWith("/api/v4/projects/groupe%2Fprojet/issues?state=opened"))
      return json(200, [{ iid: 5, title: "Lent au démarrage", state: "opened", author: { id: 8, username: "max", state: "active" }, assignees: [], labels: [], user_notes_count: 0, web_url: "http://gitlab/i/5", updated_at: "2026-11-28T08:00:00Z" }]);
    if (req.url === "/api/v4/projects/groupe%2Fprojet/issues/5?with_labels_details=true")
      return json(200, { iid: 5, title: "Lent au démarrage", state: "opened", author: { id: 8, username: "max", state: "active" }, description: "Dix secondes.", assignees: [], labels: [], user_notes_count: notes.length, web_url: "http://gitlab/i/5", created_at: "2026-11-27T08:00:00Z" });
    if (req.url?.startsWith("/api/v4/projects/groupe%2Fprojet/issues/5/notes?")) return json(200, notes.map((b, k) => ({ id: k, body: b, system: false, author: { id: 7, username: "camille", state: "active" }, created_at: "2026-11-28T09:00:00Z" })));
    if (req.url === "/api/v4/projects/groupe%2Fprojet/issues/5/notes" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        notes.push(JSON.parse(body).body);
        json(201, {});
      });
      return;
    }
    if (req.url === "/api/v4/projects/groupe%2Fprojet/issues" && req.method === "POST")
      return read(req, (b) => {
        sent.push(b);
        created = { iid: 6, title: b.title, state: "opened", author: { id: 7, username: "camille", state: "active" }, description: b.description, assignees: [], labels: [], user_notes_count: 0, web_url: "http://gitlab/i/6", created_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T10:00:00Z" };
        json(201, created);
      });
    if (req.url?.startsWith("/api/v4/projects/groupe%2Fprojet/issues/6") && created) {
      if (req.method === "PUT")
        return read(req, (b) => {
          sent.push(b);
          created = { ...created, title: b.title, description: b.description };
          json(200, created);
        });
      if (req.method === "DELETE") {
        created = null;
        res.writeHead(204);
        return res.end();
      }
      if (req.url.includes("/notes")) return json(200, []);
      return json(200, created);
    }
    json(404, { message: "404 Not Found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const mine = sandbox.clone("mine");
  git(mine, "remote", "add", "gitlab", `${url}/groupe/projet.git`);
  git(mine, "remote", "remove", "origin");
  // Modèle d'issue du dépôt, proposé dans la fenêtre.
  mkdirSync(join(mine, ".gitlab", "issue_templates"), { recursive: true });
  writeFileSync(join(mine, ".gitlab", "issue_templates", "Bug.md"), "## Étapes\n1. \n");
  git(mine, "add", ".gitlab");
  git(mine, "commit", "-q", "-m", "Modèle d'issue");
  const boulot = { id: "boulot", name: "Boulot", userName: "Camille Boulot", userEmail: "camille@boulot.fr", sshKey: null, rules: [], color: 1 };
  const app = await launchApp(sandbox, [mine], { profiles: [boulot], repoProfiles: { [sandbox.top(mine)]: { active: "boulot", allowed: ["boulot"] } } });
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

    const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
    // Les fermées, à la demande (state=closed), puis retour aux ouvertes.
    const closed = sidebar.getByRole("group", { name: "Filtre des issues" }).getByRole("checkbox", { name: "Fermées" });
    await closed.click();
    await expect(sidebar.getByRole("treeitem", { name: /^#3/ })).toBeVisible();
    await closed.click();
    await sidebar.getByRole("treeitem", { name: /^#5/ }).click();
    const view = page.getByRole("region", { name: /^Issue #5 / });
    await expect(view.locator(".issue-text")).toContainText("Dix secondes.");
    await view.getByRole("textbox", { name: "Commenter" }).fill("Je regarde");
    await view.getByRole("button", { name: "Commenter" }).click();
    await expect.poll(() => notes).toEqual(["Je regarde"]);
    await expect(view.locator(".issue-comment")).toContainText("Je regarde");

    // Nouvelle issue, avec le modèle du dépôt.
    // Barre latérale étroite (fenêtre de la CI) : les boutons de l'en-tête n'apparaissent qu'au
    // survol de celui-ci ; masqués, le titre de la section passe par-dessus.
    await sidebar.getByRole("treeitem", { name: /^Issues/ }).hover();
    await sidebar.getByRole("button", { name: "Nouvelle issue…" }).click();
    const dialog = page.getByRole("dialog", { name: "Nouvelle issue" });
    await dialog.getByRole("button", { name: /^Modèle/ }).click();
    await page.getByRole("menu").getByText("Bug", { exact: true }).click();
    await dialog.getByRole("textbox", { name: "Titre" }).fill("Plante à l’ouverture");
    await dialog.getByRole("button", { name: "Créer l’issue" }).click();
    const created6 = page.getByRole("region", { name: /^Issue #6 / });
    await expect(created6.locator(".pull-view-title")).toHaveText("Plante à l’ouverture");
    expect(sent[0]).toMatchObject({ title: "Plante à l’ouverture", description: "## Étapes\n1." });

    // Modifiée.
    await created6.getByRole("button", { name: "Modifier" }).click();
    await created6.getByRole("textbox", { name: "Titre" }).fill("Plante à l’ouverture d’un dépôt");
    await created6.getByRole("button", { name: "Enregistrer" }).click();
    await expect(created6.locator(".pull-view-title")).toHaveText("Plante à l’ouverture d’un dépôt");
    expect(sent[1]).toMatchObject({ title: "Plante à l’ouverture d’un dépôt", assignee_ids: [0], labels: "" });

    // Supprimée.
    await created6.getByRole("button", { name: "Supprimer…" }).click();
    await page.getByRole("alertdialog", { name: "Supprimer l’issue #6 ?" }).getByRole("button", { name: "Supprimer l’issue" }).click();
    await expect(created6).toHaveCount(0);
    expect(requests).toContain("DELETE /api/v4/projects/groupe%2Fprojet/issues/6");
  } finally {
    await app.close();
    server.close();
  }
});
