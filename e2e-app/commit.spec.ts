// Commit et push d'une branche neuve, dans la vraie app : hook qui échoue puis « Ignorer les
// hooks » (`--no-verify`), pastille Push d'une branche pas encore poussée.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

test("hook pre-commit qui échoue : erreur affichée ; « Ignorer les hooks » commite quand même", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const hooks = join(mine, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  // Comme husky sans `npm` dans le PATH.
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho 'npm: command not found' >&2\nexit 127\n", { mode: 0o755 });
  sandbox.write(mine, "n.txt", "nouveau\n");
  git(mine, "add", "n.txt");
  const start = git(mine, "rev-parse", "HEAD");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByPlaceholder("Résumé").fill("ajout de n");
    await page.getByRole("button", { name: /^Commiter/ }).click();
    await expect(page.getByRole("alert")).toContainText("npm: command not found");
    expect(git(mine, "rev-parse", "HEAD")).toBe(start);

    await page.getByRole("checkbox", { name: "Ignorer les hooks" }).check();
    await page.getByRole("button", { name: /^Commiter/ }).click();
    await expect.poll(() => git(mine, "log", "-1", "--format=%s")).toBe("ajout de n");
  } finally {
    await app.close();
  }
});

test("secret ou `.env` dans l'indexé : GitGR le montre avant de commiter", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.write(mine, "n.txt", "nouveau\n");
  sandbox.write(mine, ".env", "MOT=1\n");
  // Assemblé ici : ce fichier ne doit pas contenir de token.
  sandbox.write(mine, "conf.ts", `// conf\nexport const k = "${["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_")}";\n`);
  git(mine, "add", "-A");
  const start = git(mine, "rev-parse", "HEAD");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByPlaceholder("Résumé").fill("ajout de n");
    const commit = page.getByRole("button", { name: /^Commiter/ });
    await commit.click();
    const ask = page.getByRole("alertdialog", { name: "Commiter ces fichiers ?" });
    await expect(ask.getByRole("region", { name: "Trouvé dans l’indexé" })).toHaveText(".env : fichier d’environnement\nconf.ts:2 : token GitHub");
    await ask.getByRole("button", { name: "Retirer les 2 fichiers de l’index" }).click();
    await expect.poll(() => git(mine, "diff", "--cached", "--name-only")).toBe("n.txt");
    expect(git(mine, "rev-parse", "HEAD")).toBe(start);

    await commit.click();
    await expect.poll(() => git(mine, "log", "-1", "--format=%s")).toBe("ajout de n");
  } finally {
    await app.close();
  }
});

test("co-auteurs : choisis parmi les auteurs du dépôt, lus par git, repris par un amend", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "-c", "user.name=Zoé Leroy", "-c", "user.email=zoe@exemple.fr", "commit", "-q", "--allow-empty", "-m", "De Zoé");
  sandbox.write(mine, "n.txt", "nouveau\n");
  git(mine, "add", "n.txt");
  // Reste à commiter : la zone de commit ne se ferme pas après le premier.
  sandbox.write(mine, "reste.txt", "reste\n");
  const trailers = () => git(mine, "log", "-1", "--format=%s|%(trailers:key=Co-authored-by,valueonly,separator=%x2C)");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByPlaceholder("Résumé").fill("ajout de n");
    await page.getByPlaceholder("Description (optionnelle)").fill("Pourquoi.\n\nRefs: 12");
    await page.getByRole("button", { name: "Ajouter des co-auteurs" }).click();
    const field = page.getByRole("combobox", { name: "Co-auteurs" });
    await expect(field).toBeFocused();
    await field.fill("zoe");
    await expect(page.getByRole("listbox", { name: "Co-auteurs" }).getByRole("option", { name: /Zoé Leroy/ })).toBeVisible();
    await field.press("Enter");
    await page.getByRole("button", { name: /^Commiter/ }).click();
    await expect.poll(trailers).toBe("ajout de n|Zoé Leroy <zoe@exemple.fr>");
    expect(git(mine, "log", "-1", "--format=%b")).toBe("Pourquoi.\n\nRefs: 12\nCo-authored-by: Zoé Leroy <zoe@exemple.fr>");
    await expect(field).toHaveCount(0);

    await page.getByRole("checkbox", { name: "Amend" }).click();
    await expect(page.getByPlaceholder("Description (optionnelle)")).toHaveValue("Pourquoi.\n\nRefs: 12");
    await page.getByRole("button", { name: "Retirer Zoé Leroy" }).click();
    await page.getByRole("button", { name: "Modifier le dernier commit" }).click();
    await expect.poll(trailers).toBe("ajout de n|");
  } finally {
    await app.close();
  }
});

test("branche pas encore poussée : la pastille Push compte ses commits depuis origin/main", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "feat/neuve");
  sandbox.commit(mine, "a.txt", "a\n", "feat: a");
  sandbox.commit(mine, "b.txt", "b\n", "feat: b");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const push = page.getByRole("button", { name: "Push, 2 commits à pousser" });
    await expect(push).toBeVisible();
    await expect(push).toHaveAttribute("title", /2 commits depuis origin\/main/);
    // La liste de ce qui part au push : les deux commits de la branche.
    await page.locator('[data-tool="push"] + .badge').hover();
    await page.getByRole("button", { name: "Voir les 2 commits qui partent au push" }).click();
    const list = page.getByRole("listbox", { name: "2 commits" });
    await expect(list.getByRole("option", { name: "feat: b" })).toBeVisible();
    await expect(list.getByRole("option", { name: "feat: a" })).toBeVisible();
  } finally {
    await app.close();
  }
});

test("fichier non suivi : une seule de ses lignes indexée, le reste à indexer", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  writeFileSync(join(mine, "neuf.txt"), "un\ndeux\ntrois\n");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    await panel.getByRole("listbox", { name: "Non indexés", exact: true }).getByText("neuf.txt").click();
    const grid = page.getByRole("region", { name: "Diff de neuf.txt" }).getByRole("grid", { name: "Lignes du diff" });
    await grid.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("listbox", { name: "Indexés", exact: true })).toContainText("neuf.txt");
    await expect.poll(() => git(mine, "show", ":neuf.txt")).toBe("deux");
    expect(git(mine, "status", "--porcelain")).toContain("AM neuf.txt");
  } finally {
    await app.close();
  }
});
