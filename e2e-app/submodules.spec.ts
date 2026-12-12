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
    const banner = page.getByRole("status").filter({ hasText: "pas à jour" });
    await expect(banner).toHaveText(/Un submodule n’est pas à jour \(libs\/lib\)\./);
    await banner.getByRole("button", { name: "Mettre à jour" }).click();
    await expect(banner).toHaveCount(0);
    expect(git(theirs, "submodule", "status")).toMatch(/^ [0-9a-f]{40} libs\/lib/);

    const section = page.getByRole("navigation", { name: "Branches et tags" }).getByRole("group", { name: "Submodules" });
    const item = section.getByRole("treeitem", { name: "libs/lib" });
    await expect(item).toHaveAccessibleDescription("à jour");

    // Un commit dans le submodule : décalé, puis enregistré dans le parent.
    git(join(theirs, "libs/lib"), ...ID, "commit", "-q", "--allow-empty", "-m", "dans le submodule");
    await page.getByRole("button", { name: "Actualiser" }).click();
    await expect(item).toHaveAccessibleDescription("1 commit en avance sur le parent");
    await item.click({ button: "right" });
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

/** Étapes d'un test, dans le journal de la CI (plusieurs apps tournent à la fois). */
const step = (name: string) => (what: string) => {
  if (process.env.CI) console.log(`[${name}] ${what}`);
};

test("submodule en conflit après un merge : le commit de l'autre côté est gardé", async ({ sandbox }) => {
  const mark = step("conflit submodule");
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
  mark("dépôts prêts");

  const app = await launchApp(sandbox, [mine], {}, FILE_OK);
  try {
    const { page } = app;
    const conflicts = page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Conflits" });
    await conflicts.getByRole("option").filter({ hasText: "libs/lib" }).click();
    const view = page.getByRole("region", { name: "Résolution du conflit de libs/lib" });
    await expect(view).toContainText("Submodule en conflit");
    mark("vue du conflit");
    await view.getByRole("button", { name: `Garder : Branche fusionnée ${theirsSha.slice(0, 7)}` }).click();
    await expect.poll(() => git(mine, "ls-files", "-u")).toBe("");
    expect(git(mine, "rev-parse", ":libs/lib")).toBe(theirsSha);
    mark("conflit réglé");
  } finally {
    await app.close();
    mark("app fermée");
  }
});

test("onglet d'un submodule en HEAD détachée sur le commit de main : « Passer sur main »", async ({ sandbox }) => {
  const mark = step("HEAD détachée");
  const { mine, inner } = withSubmodule(sandbox);
  // Comme après un `git submodule update` : HEAD détachée sur le commit de main.
  git(inner, "switch", "-q", "--detach", "main");
  mark("dépôts prêts");

  const app = await launchApp(sandbox, [mine], {}, FILE_OK);
  try {
    const { page } = app;
    const section = page.getByRole("navigation", { name: "Branches et tags" }).getByRole("group", { name: "Submodules" });
    await section.getByRole("treeitem", { name: "libs/lib" }).click();
    await expect(page.getByRole("tab", { name: "lib", exact: true })).toHaveAttribute("aria-selected", "true");
    mark("onglet du submodule");
    const banner = page.getByRole("status").filter({ hasText: "HEAD détachée" });
    await banner.getByRole("button", { name: "Passer sur main (même commit)" }).click();
    await expect.poll(() => git(inner, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    await expect(banner).toHaveCount(0);
    mark("passé sur main");
  } finally {
    await app.close();
    mark("app fermée");
  }
});
