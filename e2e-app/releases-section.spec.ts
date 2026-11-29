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
