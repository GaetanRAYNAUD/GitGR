// Section « Releases » dans la vraie app : releases lues sur un faux GitLab local avec le compte
// du profil du remote (token dans le trousseau, retiré à la fin).

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, git, launchApp, test } from "./app";

const TOKEN = "glpat-test-rel-0123";

test("section Releases : lues sur GitLab à la demande, état et lien", async ({ sandbox }) => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: "401 Unauthorized" });
    if (req.url === "/api/v4/user") return json(200, { id: 7, username: "camille", name: "Camille Boulot" });
    if (req.url === "/api/v4/projects/groupe%2Fprojet/releases?per_page=30")
      return json(200, [
        { tag_name: "v2.0.0", name: "Deux", released_at: "2030-01-01T00:00:00Z", upcoming_release: true, _links: { self: "http://gitlab/r/v2" }, author: { username: "camille" } },
        { tag_name: "v1.0.0", name: "", released_at: "2026-11-01T00:00:00Z", upcoming_release: false, _links: { self: "http://gitlab/r/v1" } },
      ]);
    json(404, { message: "404 Not Found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const mine = sandbox.clone("mine");
  git(mine, "remote", "add", "gitlab", `${url}/groupe/projet.git`);
  git(mine, "remote", "remove", "origin");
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
    const head = sidebar.getByRole("treeitem", { name: /^Releases/ });
    // Repliée d'office : rien n'est lu avant de la déplier.
    await expect(head).toHaveAttribute("aria-expanded", "false");
    expect(requests.some((r) => r.includes("/releases"))).toBe(false);
    await head.click();
    const items = sidebar.getByRole("group", { name: "Releases" }).getByRole("treeitem");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("à venir");
    // Sans nom : celui du tag ; la seule publiée est la dernière.
    await expect(items.nth(1)).toContainText("v1.0.0");
    await expect(items.nth(1)).toContainText("dernière");
  } finally {
    await app.close();
    server.close();
  }
});

test("détail d'une release : lue, modifiée et supprimée sur GitLab, commits lus en local", async ({ sandbox }) => {
  const requests: string[] = [];
  const bodies: unknown[] = [];
  let release: Record<string, unknown> | null = {
    tag_name: "v1.1.0",
    name: "Un point un",
    description: "### Nouveautés\n\n- ajoute b",
    released_at: "2026-11-01T00:00:00Z",
    upcoming_release: false,
    _links: { self: "http://gitlab/r/v1.1.0" },
    author: { id: 7, username: "camille", name: "Camille Boulot" },
    commit: { id: "0000000000000000000000000000000000000000" },
    assets: { links: [{ name: "app.AppImage", url: "http://gitlab/l", direct_asset_url: "http://gitlab/d" }], sources: [{ format: "zip", url: "http://gitlab/s.zip" }] },
  };
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: "401 Unauthorized" });
    if (req.url === "/api/v4/user") return json(200, { id: 7, username: "camille", name: "Camille Boulot" });
    if (req.url === "/api/v4/projects/groupe%2Fprojet/releases?per_page=30") return json(200, release ? [release] : []);
    if (req.url === "/api/v4/projects/groupe%2Fprojet/releases/v1.1.0") {
      if (!release) return json(404, { message: "404 Not Found" });
      if (req.method === "DELETE") {
        release = null;
        return json(200, {});
      }
      if (req.method === "PUT") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          const body = JSON.parse(raw) as { name: string; description: string };
          bodies.push(body);
          release = { ...release, name: body.name, description: body.description };
          json(200, release);
        });
        return;
      }
      return json(200, release);
    }
    json(404, { message: "404 Not Found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const mine = sandbox.clone("mine");
  git(mine, "tag", "v1.0.0");
  sandbox.commit(mine, "b.txt", "b\n", "feat: ajoute b");
  sandbox.commit(mine, "c.txt", "c\n", "fix: corrige c");
  git(mine, "tag", "-a", "v1.1.0", "-m", "v1.1.0");
  git(mine, "remote", "add", "gitlab", `${url}/groupe/projet.git`);
  git(mine, "remote", "remove", "origin");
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
    await sidebar.getByRole("treeitem", { name: /^Releases/ }).click();
    const items = sidebar.getByRole("group", { name: "Releases" }).getByRole("treeitem");
    await items.filter({ hasText: "Un point un" }).click();
    const view = page.getByRole("region", { name: "Release Un point un" });
    await expect(view).toContainText("Publiée par Camille Boulot");
    await expect(view.getByRole("heading", { name: "Nouveautés" })).toBeVisible();
    expect(requests).toContain("GET /api/v4/projects/groupe%2Fprojet/releases/v1.1.0");
    // Fichiers : le lien direct, puis l'archive des sources (GitLab : ni taille ni téléchargements).
    const files = view.getByRole("list", { name: "Fichiers joints" }).getByRole("button");
    await expect(files).toHaveText([/app\.AppImage/, /Code source \(zip\)/]);
    // Le tag est dans le clone : commits lus en local depuis v1.0.0.
    await expect(view.getByRole("button", { name: "2 commits depuis v1.0.0" })).toBeVisible();

    await view.getByRole("button", { name: "Modifier" }).click();
    const form = view.getByRole("form", { name: "Modifier la release Un point un" });
    // GitLab : ni brouillon ni pré-version.
    await expect(form.getByRole("checkbox")).toHaveCount(0);
    await form.getByLabel("Nom").fill("Version 1.1");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByRole("region", { name: "Release Version 1.1" })).toBeVisible();
    expect(bodies).toEqual([{ name: "Version 1.1", description: "### Nouveautés\n\n- ajoute b" }]);
    await expect(items.filter({ hasText: "Version 1.1" })).toHaveCount(1);

    await page.getByRole("region", { name: "Release Version 1.1" }).getByRole("button", { name: "Supprimer" }).click();
    await page.getByRole("alertdialog", { name: "Supprimer la release Version 1.1 ?" }).getByRole("button", { name: "Supprimer" }).click();
    await expect(page.getByRole("region", { name: "Release Version 1.1" })).toBeHidden();
    expect(requests).toContain("DELETE /api/v4/projects/groupe%2Fprojet/releases/v1.1.0");
    await expect(items).toHaveCount(0);
    // Le tag reste en local.
    expect(git(mine, "tag", "--list", "v1.1.0").trim()).toBe("v1.1.0");
  } finally {
    await app.close();
    server.close();
  }
});
