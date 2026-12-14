// Un profil par remote, de bout en bout : deux vrais serveurs SSH locaux qui n'acceptent
// chacun que leur clé, un dépôt avec un remote sur chacun, et deux profils désignés par leurs
// règles. Fetch et « Pousser vers tous les remotes » doivent présenter à chaque serveur la clé
// du profil de son remote ; un profil choisi à la main pour un remote change la clé présentée.
//
// Les remotes passent par des alias du ~/.ssh/config de test (`Host serveur-entreprise`…) :
// la config ssh générée par GitGR doit donc bien inclure celle de l'utilisateur.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, git, launchApp, test } from "./app";
import { msys, sshdAvailable, startServer, useSsh } from "./sshd";

test.skip(!sshdAvailable, "sshd de Git pour Windows introuvable");

/** Bouton de la barre d'outils, avec son badge cliquable quand il en a un (enveloppe `.tool-badged`). */
const tool = (page: Page, name: string) =>
  page
    .locator(".tools")
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .locator("xpath=(ancestor::*[contains(concat(' ', @class, ' '), ' tool-badged ')] | .)[1]");
const menu = (page: Page) => page.getByRole("menu");
/** En-tête de la section d'un remote, dans la barre latérale. */
const remote = (page: Page, name: string) =>
  page.locator(".refs-sidebar .section-btn").filter({ has: page.locator(".section-name", { hasText: new RegExp(`^${name}$`) }) });
/** Alertes affichées, pour qu'un échec de commande apparaisse dans le message du test. */
const alerts = async (page: Page) => (await page.getByRole("alert").allTextContents()).join(" | ");

test("deux remotes, deux serveurs SSH : chaque remote prend la clé de son profil", async ({ sandbox }) => {
  const entreprise = await startServer(sandbox, "entreprise");
  const client = await startServer(sandbox, "client");
  writeFileSync(
    join(entreprise.home, ".ssh", "config"),
    [
      "Host serveur-entreprise",
      "  HostName 127.0.0.1",
      `  Port ${entreprise.port}`,
      "Host serveur-client",
      "  HostName 127.0.0.1",
      `  Port ${client.port}`,
    ].join("\n") + "\n",
  );

  // `mine` : origin sur le serveur de l'entreprise, client sur celui du client.
  const mine = sandbox.clone("mine");
  const clientBare = join(sandbox.root, "client.git");
  git(sandbox.root, "init", "-q", "--bare", "-b", "main", clientBare);
  git(mine, "remote", "add", "client", clientBare);
  git(mine, "push", "-q", "client", "main");
  useSsh(mine, "origin", `ssh://serveur-entreprise${msys(sandbox.remote)}`);
  useSsh(mine, "client", `ssh://serveur-client${msys(clientBare)}`);

  // Du nouveau sur chaque serveur, poussé sans passer par ssh.
  const other = sandbox.clone("other");
  sandbox.commit(other, "b.txt", "distant\n", "distant: b");
  git(other, "push", "-q");
  git(other, "remote", "add", "client", clientBare);
  git(other, "push", "-q", "client", "HEAD~1:refs/heads/chez-le-client");

  const profile = (id: string, name: string, sshKey: string, rule: string, color: number) => ({
    id,
    name,
    userName: "Camille",
    userEmail: `camille@${id}.fr`,
    sshKey,
    rules: [rule],
    color,
  });
  const app = await launchApp(
    sandbox,
    [mine],
    {
      profiles: [profile("entreprise", "Entreprise", entreprise.key, "serveur-entreprise", 0), profile("client", "Client", client.key, "serveur-client", 2)],
      // Profil du dépôt (identité des commits) : le client. Sa clé ne vaut pas pour origin.
      repoProfiles: { [sandbox.top(mine)]: { active: "client", allowed: ["client"] } },
    },
    { HOME: entreprise.home },
  );
  const { page } = app;
  try {
    await expect(page.locator(".status-profile")).toHaveText("Client");
    await expect(remote(page, "origin").locator(".section-profile")).toHaveText("Entreprise");
    await expect(remote(page, "client").locator(".section-profile")).toHaveText("Client");

    // Fetch de tous les remotes : chacun avec sa clé.
    await tool(page, "Fetch").click();
    await expect
      .poll(async () => [git(mine, "log", "-1", "--format=%s", "origin/main"), git(mine, "branch", "-r", "--list", "client/chez-le-client").trim(), await alerts(page)].join(" | "), {
        timeout: 20_000,
      })
      .toBe("distant: b | client/chez-le-client | ");

    // Pousser vers tous les remotes : les deux serveurs reçoivent le commit.
    git(mine, "merge", "-q", "--ff-only", "origin/main");
    sandbox.commit(mine, "c.txt", "local\n", "local: c");
    await page.keyboard.press("F5");
    await page.getByRole("button", { name: "Pousser vers…" }).click();
    await menu(page).getByRole("menuitem", { name: "Pousser vers tous les remotes" }).click();
    await expect
      .poll(async () => [git(sandbox.remote, "log", "-1", "--format=%s", "main"), git(clientBare, "log", "-1", "--format=%s", "main"), await alerts(page)].join(" | "), { timeout: 20_000 })
      .toBe("local: c | local: c | ");
    await expect(page.getByRole("status").filter({ hasText: "main poussée vers origin, client." })).toBeVisible();
    // L'auteur du commit reste celui du profil du dépôt… vérifié sur un commit fait dans l'app
    // par profiles.spec.ts ; ici, seule la clé change selon le remote.

    // Profil choisi à la main pour le remote du client : la clé de l'entreprise y est refusée.
    await remote(page, "client").click({ button: "right" });
    await expect(menu(page).getByRole("menuitemradio", { name: "Profil automatique (Client)" })).toHaveAttribute("aria-checked", "true");
    await menu(page).getByRole("menuitemradio", { name: /^Entreprise ·/ }).click();
    await expect(remote(page, "client").locator(".section-profile")).toHaveText("Entreprise");
    await tool(page, "Fetch").click();
    await expect(page.getByRole("alert")).toContainText("Authentification refusée");
    await page.getByRole("alert").getByRole("button", { name: "Fermer" }).click();

    // Retour au choix automatique : le fetch repasse.
    git(other, "push", "-q", "client", "HEAD:refs/heads/chez-le-client");
    await remote(page, "client").click({ button: "right" });
    await menu(page).getByRole("menuitemradio", { name: "Profil automatique (Client)" }).click();
    await tool(page, "Fetch").click();
    await expect
      .poll(async () => [git(mine, "log", "-1", "--format=%s", "client/chez-le-client"), await alerts(page)].join(" | "), { timeout: 20_000 })
      .toBe("distant: b | ");
  } finally {
    await app.close();
    entreprise.stop();
    client.stop();
  }
});

test("deux remotes sur le même serveur SSH, deux clés : chacun la sienne, fetch d'un seul remote", async ({ sandbox }) => {
  const server = await startServer(sandbox, "serveur");
  // Second serveur lancé seulement pour sa clé (celle du profil « Perso »).
  const second = await startServer(sandbox, "perso");
  writeFileSync(join(server.home, ".ssh", "config"), ["Host serveur", "  HostName 127.0.0.1", `  Port ${server.port}`].join("\n") + "\n");

  const mine = sandbox.clone("mine");
  const persoBare = join(sandbox.root, "perso.git");
  git(sandbox.root, "init", "-q", "--bare", "-b", "main", persoBare);
  git(mine, "remote", "add", "perso", persoBare);
  git(mine, "push", "-q", "perso", "main");
  useSsh(mine, "origin", `ssh://serveur${msys(sandbox.remote)}`);
  useSsh(mine, "perso", `ssh://serveur${msys(persoBare)}`);
  // Une branche de plus sur chaque remote, poussée sans ssh.
  const other = sandbox.clone("other");
  git(other, "push", "-q", "origin", "HEAD:refs/heads/chez-origin");
  git(other, "push", "-q", persoBare, "HEAD:refs/heads/chez-perso");

  const profile = (id: string, name: string, sshKey: string, rule: string, color: number) => ({ id, name, userName: "Camille", userEmail: `camille@${id}.fr`, sshKey, rules: [rule], color });
  const app = await launchApp(
    sandbox,
    [mine],
    {
      profiles: [profile("travail", "Travail", server.key, "serveur", 0), profile("perso", "Perso", second.key, "aucun-hote-ici", 2)],
      repoProfiles: { [sandbox.top(mine)]: { active: "travail", allowed: ["travail"] } },
    },
    { HOME: server.home },
  );
  const { page } = app;
  try {
    // Le remote perso prend le profil Perso : même hôte, autre clé.
    await remote(page, "perso").click({ button: "right" });
    await menu(page).getByRole("menuitemradio", { name: /^Perso ·/ }).click();
    await expect(remote(page, "perso").locator(".section-profile")).toHaveText("Perso");

    // Le serveur n'accepte que la clé de Travail : le fetch de perso présente bien l'autre.
    await remote(page, "perso").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Fetch de perso" }).click();
    await expect(page.getByRole("alert")).toContainText("Authentification refusée", { timeout: 20_000 });
    await page.getByRole("alert").getByRole("button", { name: "Fermer" }).click();
    await remote(page, "origin").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Fetch de origin" }).click();
    await expect.poll(async () => [git(mine, "branch", "-r", "--list", "origin/chez-origin").trim(), await alerts(page)].join(" | "), { timeout: 20_000 }).toBe("origin/chez-origin | ");

    // Il n'accepte plus que celle de Perso : le fetch de perso passe, et lui seul (rien de chez-origin ne bouge).
    writeFileSync(join(sandbox.root, "serveur", "authorized_keys"), readFileSync(`${second.key}.pub`));
    await remote(page, "perso").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Fetch de perso" }).click();
    await expect.poll(async () => [git(mine, "branch", "-r", "--list", "perso/chez-perso").trim(), await alerts(page)].join(" | "), { timeout: 20_000 }).toBe("perso/chez-perso | ");
    await expect(page.getByRole("status").filter({ hasText: "perso récupéré." })).toBeVisible();
  } finally {
    await app.close();
    server.stop();
    second.stop();
  }
});
