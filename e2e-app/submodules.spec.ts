// Submodules dans la vraie app : bandeau d'un submodule pas initialisé après un clone, mise à
// jour, commit dans le submodule enregistré dans le parent, onglet du submodule et retour ;
// conflit sur un submodule et HEAD détachée dans son onglet.

import { join } from "node:path";
import { expect, git, launchApp, test, type Sandbox } from "./app";

// Remotes locaux : git refuse le protocole « file » pour les submodules sans ce réglage.
const FILE_OK = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "protocol.file.allow", GIT_CONFIG_VALUE_0: "always" };
const ID = ["-c", "user.name=Lib", "-c", "user.email=lib@exemple.fr", "-c", "commit.gpgsign=false"];

test("submodule : initialisé depuis le bandeau, commit enregistré dans le parent, onglet et Alt+↑", async ({ sandbox }) => {
  const libRemote = join(sandbox.root, "lib.git");
  git(sandbox.root, "init", "-q", "--bare", "-b", "main", libRemote);
  const libWork = join(sandbox.root, "lib-work");
  git(sandbox.root, "clone", "-q", libRemote, libWork);
  sandbox.write(libWork, "lib.txt", "1\n");
  git(libWork, "add", "lib.txt");
  git(libWork, ...ID, "commit", "-q", "-m", "lib");
  git(libWork, "push", "-q", "origin", "HEAD:main");

  const mine = sandbox.clone("mine");
  git(mine, "-c", "protocol.file.allow=always", "submodule", "add", "-q", libRemote, "libs/lib");
  git(mine, "commit", "-q", "-m", "ajout du submodule");
  git(mine, "push", "-q");
  const theirs = sandbox.clone("theirs");

  const app = await launchApp(sandbox, [theirs], {}, FILE_OK);
  try {
    const { page } = app;
    const banner = page.locator(".autostash-banner").filter({ hasText: "pas initialisé" });
    await expect(banner.getByRole("status")).toHaveText("Un submodule n’est pas initialisé (libs/lib).");
    await banner.getByRole("button", { name: "Initialiser" }).click();
    await expect(banner).toHaveCount(0);
    expect(git(theirs, "submodule", "status")).toMatch(/^ [0-9a-f]{40} libs\/lib/);

    const section = page.getByRole("navigation", { name: "Branches et tags" }).getByRole("group", { name: "Submodules" });
    const item = section.getByRole("treeitem", { name: "libs/lib" });
    await expect(item).toHaveAccessibleDescription("à jour");

    // Un commit dans le submodule : décalé, puis enregistré dans le parent.
    git(join(theirs, "libs/lib"), ...ID, "commit", "-q", "--allow-empty", "-m", "dans le submodule");
    await page.getByRole("button", { name: "Actualiser" }).click();
    await expect(item).toHaveAccessibleDescription("1 commit de plus que le commit enregistré par le parent");
    // « Voir les commits entre les deux » : le diff du submodule, depuis n'importe quel commit choisi.
    await item.click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Voir les commits entre les deux" }).click();
    await expect(page.getByRole("listbox", { name: "Commits de libs/lib" }).getByRole("option")).toHaveCount(1);
    await item.click({ button: "right" });
    // Des commits de plus seulement : l'enregistrement vient en premier.
    await expect(page.getByRole("menu").getByRole("menuitem").nth(1)).toHaveText("Enregistrer ce commit dans le parent");
    await page.getByRole("menu").getByRole("menuitem", { name: "Enregistrer ce commit dans le parent" }).click();
    await expect.poll(() => git(theirs, "diff", "--cached", "--name-only")).toBe("libs/lib");

    // Onglet du submodule, puis retour au parent.
    await item.click();
    await expect(page.getByRole("tab", { name: "lib", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("region", { name: "Barre d’état" }).getByRole("button", { name: "theirs", exact: true })).toBeVisible();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(page.getByRole("tab", { name: "theirs", exact: true })).toHaveAttribute("aria-selected", "true");
  } finally {
    await app.close();
  }
});

/** Dépôt `mine` avec le submodule `libs/lib` (dépôt `lib.git`, un commit) ; renvoie le dossier
 *  du dépôt et celui du submodule. */
function withSubmodule(sandbox: Sandbox): { mine: string; inner: string } {
  const libRemote = join(sandbox.root, "lib.git");
  git(sandbox.root, "init", "-q", "--bare", "-b", "main", libRemote);
  const libWork = join(sandbox.root, "lib-work");
  git(sandbox.root, "clone", "-q", libRemote, libWork);
  sandbox.write(libWork, "lib.txt", "1\n");
  git(libWork, "add", "lib.txt");
  git(libWork, ...ID, "commit", "-q", "-m", "lib");
  git(libWork, "push", "-q", "origin", "HEAD:main");
  const mine = sandbox.clone("mine");
  git(mine, "-c", "protocol.file.allow=always", "submodule", "add", "-q", libRemote, "libs/lib");
  git(mine, "commit", "-q", "-m", "ajout du submodule");
  return { mine, inner: join(mine, "libs/lib") };
}

test("submodule en conflit après un merge : le commit de l'autre côté est gardé", async ({ sandbox }) => {
  const { mine, inner } = withSubmodule(sandbox);
  const base = git(inner, "rev-parse", "HEAD");
  // Chaque branche du parent enregistre son propre commit du submodule.
  git(mine, "switch", "-q", "-c", "sujet");
  git(inner, ...ID, "commit", "-q", "--allow-empty", "-m", "leur");
  const theirsSha = git(inner, "rev-parse", "HEAD");
  git(mine, "commit", "-qam", "submodule : leur commit");
  git(mine, "switch", "-q", "main");
  git(inner, "switch", "-q", "-c", "nous", base);
  git(inner, ...ID, "commit", "-q", "--allow-empty", "-m", "nôtre");
  git(mine, "commit", "-qam", "submodule : notre commit");
  try {
    git(mine, "merge", "-q", "sujet");
  } catch {
    // Conflit attendu sur le gitlink.
  }

  const app = await launchApp(sandbox, [mine], {}, FILE_OK);
  try {
    const { page } = app;
    const conflicts = page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Conflits" });
    // La ligne montre le nom (« lib ») puis le dossier (« libs »), pas le chemin entier.
    await expect(conflicts.getByRole("option")).toHaveCount(1);
    await conflicts.getByRole("option").click();
    const view = page.getByRole("region", { name: "Résolution du conflit de libs/lib" });
    await expect(view).toContainText("Submodule en conflit");
    await view.getByRole("button", { name: `Garder : Branche fusionnée ${theirsSha.slice(0, 7)}` }).click();
    await expect.poll(() => git(mine, "ls-files", "-u")).toBe("");
    expect(git(mine, "rev-parse", ":libs/lib")).toBe(theirsSha);
  } finally {
    await app.close();
  }
});

test("submodule en conflit : un troisième commit extrait dans le submodule est gardé", async ({ sandbox }) => {
  const { mine, inner } = withSubmodule(sandbox);
  const base = git(inner, "rev-parse", "HEAD");
  git(mine, "switch", "-q", "-c", "sujet");
  git(inner, ...ID, "commit", "-q", "--allow-empty", "-m", "leur");
  git(mine, "commit", "-qam", "submodule : leur commit");
  git(mine, "switch", "-q", "main");
  git(inner, "switch", "-q", "-c", "nous", base);
  git(inner, ...ID, "commit", "-q", "--allow-empty", "-m", "nôtre");
  git(mine, "commit", "-qam", "submodule : notre commit");
  try {
    git(mine, "merge", "-q", "sujet");
  } catch {
    // Conflit attendu sur le gitlink.
  }
  // Ni l'un ni l'autre : un commit fait dans le submodule pour réunir les deux.
  git(inner, ...ID, "commit", "-q", "--allow-empty", "-m", "les deux");
  const third = git(inner, "rev-parse", "HEAD");

  const app = await launchApp(sandbox, [mine], {}, FILE_OK);
  try {
    const { page } = app;
    await page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Conflits" }).getByRole("option").click();
    const view = page.getByRole("region", { name: "Résolution du conflit de libs/lib" });
    await view.getByRole("button", { name: `Garder le commit extrait ${third.slice(0, 7)}` }).click();
    await expect.poll(() => git(mine, "ls-files", "-u")).toBe("");
    expect(git(mine, "rev-parse", ":libs/lib")).toBe(third);
  } finally {
    await app.close();
  }
});

test("onglet d'un submodule en HEAD détachée sur le commit de main : « Passer sur main »", async ({ sandbox }) => {
  const { mine, inner } = withSubmodule(sandbox);
  // Comme après un `git submodule update` : HEAD détachée sur le commit de main.
  git(inner, "switch", "-q", "--detach", "main");

  const app = await launchApp(sandbox, [mine], {}, FILE_OK);
  try {
    const { page } = app;
    const section = page.getByRole("navigation", { name: "Branches et tags" }).getByRole("group", { name: "Submodules" });
    await section.getByRole("treeitem", { name: "libs/lib" }).click();
    await expect(page.getByRole("tab", { name: "lib", exact: true })).toHaveAttribute("aria-selected", "true");
    const banner = page.locator(".autostash-banner").filter({ hasText: "Pas sur une branche" });
    await banner.getByRole("button", { name: "Passer sur main (même commit)" }).click();
    await expect.poll(() => git(inner, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    await expect(banner).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("submodule : ajouté, branche et URL changées, puis retiré", async ({ sandbox }) => {
  const libRemote = join(sandbox.root, "lib.git");
  git(sandbox.root, "init", "-q", "--bare", "-b", "main", libRemote);
  const libWork = join(sandbox.root, "lib-work");
  git(sandbox.root, "clone", "-q", libRemote, libWork);
  sandbox.write(libWork, "lib.txt", "1\n");
  git(libWork, "add", "lib.txt");
  git(libWork, ...ID, "commit", "-q", "-m", "lib");
  git(libWork, "push", "-q", "origin", "HEAD:main");
  const mine = sandbox.clone("mine");

  const app = await launchApp(sandbox, [mine], {}, FILE_OK);
  try {
    const { page } = app;
    const dialog = page.getByRole("dialog");
    // Pas encore de submodule : par la palette.
    await expect(page.locator(".branch-chip-label")).toHaveText("main");
    await page.keyboard.press("Control+p");
    const palette = page.getByRole("dialog", { name: "Palette de commandes" });
    await palette.getByRole("combobox").fill("ajouter un submodule");
    await expect(palette.getByRole("option").first()).toContainText("Ajouter un submodule…");
    await palette.getByRole("combobox").press("Enter");
    await dialog.getByRole("textbox", { name: "URL du dépôt" }).fill(libRemote);
    await dialog.getByRole("textbox", { name: "Dossier dans ce dépôt" }).fill("libs/lib");
    await dialog.getByRole("button", { name: "Ajouter" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Submodule « libs/lib » ajouté." })).toBeVisible({ timeout: 20_000 });
    expect(git(mine, "diff", "--cached", "--name-only")).toBe(".gitmodules\nlibs/lib");

    const item = page.getByRole("navigation", { name: "Branches et tags" }).getByRole("group", { name: "Submodules" }).getByRole("treeitem", { name: "libs/lib" });
    await item.click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Changer la branche suivie…" }).click();
    await dialog.getByRole("textbox", { name: "Branche" }).fill("main");
    await dialog.getByRole("button", { name: "Changer" }).click();
    await expect(page.getByRole("status").filter({ hasText: "suit maintenant la branche main" })).toBeVisible();
    expect(git(mine, "show", ":.gitmodules")).toContain("branch = main");

    await item.click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Changer l’URL…" }).click();
    await dialog.getByRole("textbox", { name: "URL du dépôt" }).fill("https://exemple.fr/lib.git");
    await dialog.getByRole("button", { name: "Changer" }).click();
    await expect(page.getByRole("status").filter({ hasText: "URL de « libs/lib » changée" })).toBeVisible({ timeout: 40_000 });
    expect(git(mine, "show", ":.gitmodules")).toContain("url = https://exemple.fr/lib.git");

    await item.click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Retirer le submodule…" }).click();
    await page.getByRole("alertdialog", { name: "Retirer le submodule « libs/lib » ?" }).getByRole("button", { name: "Retirer" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Submodule « libs/lib » retiré." })).toBeVisible();
    await expect(item).toHaveCount(0);
    expect(git(mine, "ls-files", "--stage", "libs/lib")).toBe("");
  } finally {
    await app.close();
  }
});
