// Rebase interactif dans la vraie app : `git rebase -i` piloté par la liste de GitGR.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

test("rebase interactif : un commit retiré, un renommé, deux inversés ; vrai historique réécrit", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const name of ["x", "y", "z"]) sandbox.commit(mine, `${name}.txt`, `${name}\n`, `ajout de ${name}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /^ajout de x/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
    const view = page.getByRole("region", { name: "Rebase interactif" });
    const list = view.getByRole("listbox");
    await expect(list.getByRole("option")).toHaveCount(3);
    await expect(list).toBeFocused();

    // x : retiré ; y : renommé ; z remonté avant y.
    await page.keyboard.press("d");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("r");
    await page.keyboard.press("Enter");
    await view.getByRole("textbox").fill("y, renommé");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Alt+ArrowUp");
    await view.getByRole("button", { name: "Lancer le rebase" }).click();
    await expect(page.getByText("Rebase de main terminé.")).toBeVisible();

    expect(git(mine, "log", "--format=%s", "-n", "3").split("\n")).toEqual(["y, renommé", "ajout de z", "init"]);
    expect(existsSync(join(mine, "x.txt"))).toBe(false);
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});

test("rebase interactif : deux commits choisis ensemble puis retirés, identité dite avant de lancer", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const name of ["x", "y", "z"]) sandbox.commit(mine, `${name}.txt`, `${name}\n`, `ajout de ${name}`);
  git(mine, "config", "user.name", "Réécrivain");
  git(mine, "config", "user.email", "re@exemple.fr");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /^ajout de x/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
    const view = page.getByRole("region", { name: "Rebase interactif" });
    const list = view.getByRole("listbox");
    await expect(list).toBeFocused();
    await expect(view.locator(".rebase-as")).toHaveText(/^Recréés par Réécrivain <re@exemple\.fr>, (sans signature|signés \(\w+\))$/);

    // x et y choisis (Maj+↓), retirés d'une touche.
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("d");
    await page.keyboard.press("Control+Enter");
    await expect(page.getByText("Rebase de main terminé.")).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(["ajout de z", "init"]);
    expect(git(mine, "log", "-1", "--format=%cn")).toBe("Réécrivain");
  } finally {
    await app.close();
  }
});

test("rebase interactif : arrêt pour modifier un commit, ce qui est indexé y est ajouté", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const name of ["x", "y"]) sandbox.commit(mine, `${name}.txt`, `${name}\n`, `ajout de ${name}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /^ajout de x/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
    const view = page.getByRole("region", { name: "Rebase interactif" });
    await expect(view.getByRole("listbox")).toBeFocused();
    // E : s'arrêter sur x pour le modifier.
    await page.keyboard.press("e");
    await expect(view.getByText("1 à modifier")).toBeVisible();
    await view.getByRole("button", { name: "Lancer le rebase" }).click();
    await expect(page.getByText(/Rebase arrêté sur [0-9a-f]{7} pour le modifier/)).toBeVisible();

    // Une modification non indexée : « Continuer » explique ce qu'il faut faire.
    sandbox.write(mine, "x.txt", "x modifié\n");
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText("Des modifications ne sont pas indexées", { exact: false })).toBeVisible();
    git(mine, "add", "x.txt");
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText(/Rebase arrêté sur [0-9a-f]{7}/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Rebase en cours" })).toHaveCount(0);

    expect(git(mine, "log", "--format=%s", "-n", "3").split("\n")).toEqual(["ajout de y", "ajout de x", "init"]);
    expect(git(mine, "show", "HEAD~1:x.txt").trim()).toBe("x modifié");
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});

test("rebase interactif : réunir deux commits avec un message choisi", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const name of ["x", "y", "z"]) sandbox.commit(mine, `${name}.txt`, `${name}\n`, `ajout de ${name}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /^ajout de x/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
    const view = page.getByRole("region", { name: "Rebase interactif" });
    await expect(view.getByRole("listbox")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("s");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    const msg = view.getByRole("textbox", { name: /^Message du commit réuni/ });
    await expect(msg).toHaveValue("ajout de x\n\najout de y");
    await msg.fill("x et y");
    await view.getByRole("button", { name: "Lancer le rebase" }).click();
    await expect(page.getByText("Rebase de main terminé.")).toBeVisible();

    expect(git(mine, "log", "--format=%s", "-n", "3").split("\n")).toEqual(["ajout de z", "x et y", "init"]);
    expect(git(mine, "show", "--name-only", "--format=", "HEAD~1").split("\n").sort()).toEqual(["x.txt", "y.txt"]);
  } finally {
    await app.close();
  }
});

test("rebase interactif : deux commits inversés en glissant une ligne à la souris", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const name of ["x", "y"]) sandbox.commit(mine, `${name}.txt`, `${name}\n`, `ajout de ${name}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option", { name: /^ajout de x/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
    const view = page.getByRole("region", { name: "Rebase interactif" });
    const rows = view.getByRole("listbox").getByRole("option");
    await expect(rows).toHaveCount(2);
    const from = (await rows.nth(1).locator(".rebase-grip").boundingBox())!;
    const to = (await rows.nth(0).boundingBox())!;
    await page.mouse.move(from.x + 4, from.y + 4);
    await page.mouse.down();
    await page.mouse.move(from.x + 4, from.y - 6, { steps: 2 });
    await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(rows.nth(0)).toHaveAttribute("aria-label", /^ajout de y/);
    await view.getByRole("button", { name: "Lancer le rebase" }).click();
    await expect(page.getByText("Rebase de main terminé.")).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(["ajout de x", "ajout de y"]);
  } finally {
    await app.close();
  }
});
test("rebase interactif d'une plage avec des merges : merge gardé, commit de la branche renommé, ordre dans la ligne principale", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "a\n", "ajout de a");
  git(mine, "switch", "-q", "-c", "feature");
  for (const name of ["f1", "f2"]) sandbox.commit(mine, `${name}.txt`, `${name}\n`, `ajout de ${name}`);
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "b.txt", "b\n", "ajout de b");
  git(mine, "merge", "-q", "--no-ff", "-m", "Fusion de feature", "feature");
  sandbox.commit(mine, "c.txt", "c\n", "ajout de c");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /^ajout de a/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
    const view = page.getByRole("region", { name: "Rebase interactif" });
    const list = view.getByRole("listbox");
    // a, b (ligne principale), f1, f2 (branche), le merge, c.
    await expect(list.getByRole("option")).toHaveCount(6);
    await expect(view).toContainText("Plage avec des fusions");
    await expect(list).toBeFocused();

    // b remonté avant a ; f1 renommé.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Alt+ArrowUp");
    await list.getByRole("option", { name: /^ajout de f1/ }).click();
    await page.keyboard.press("r");
    await page.keyboard.press("Enter");
    await view.getByRole("textbox").fill("f1, renommé");
    await page.keyboard.press("Escape");
    await view.getByRole("button", { name: "Lancer le rebase" }).click();
    await expect(page.getByText("Rebase de main terminé.")).toBeVisible();

    // Le merge est refait (deux parents, même message), la branche garde sa forme.
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(["ajout de c", "Fusion de feature"]);
    expect(git(mine, "rev-list", "--parents", "-n", "1", "HEAD~1").split(" ")).toHaveLength(3);
    expect(git(mine, "log", "--format=%s", "HEAD~1^1", "-n", "2").split("\n")).toEqual(["ajout de a", "ajout de b"]);
    expect(git(mine, "log", "--format=%s", "HEAD~1^2", "-n", "2").split("\n")).toEqual(["ajout de f2", "f1, renommé"]);
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});

test("rebase interactif : une branche fusionnée deux fois repart de sa première partie, réécrite", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "a\n", "ajout de a");
  git(mine, "switch", "-q", "-c", "feature");
  for (const name of ["f1", "f2"]) sandbox.commit(mine, `${name}.txt`, `${name}\n`, `ajout de ${name}`);
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "b.txt", "b\n", "ajout de b");
  git(mine, "merge", "-q", "--no-ff", "-m", "Fusion de feature", "feature");
  git(mine, "switch", "-q", "feature");
  sandbox.commit(mine, "f3.txt", "f3\n", "ajout de f3");
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "c.txt", "c\n", "ajout de c");
  git(mine, "merge", "-q", "--no-ff", "-m", "Seconde fusion de feature", "feature");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /^ajout de a/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
    const view = page.getByRole("region", { name: "Rebase interactif" });
    const list = view.getByRole("listbox");
    // a, b, f1, f2, première fusion, c, f3, seconde fusion : f1 et f2 une seule fois.
    await expect(list.getByRole("option")).toHaveCount(8);
    await expect(list).toBeFocused();
    // a renommé : tout est réécrit.
    await page.keyboard.press("r");
    await page.keyboard.press("Enter");
    await view.getByRole("textbox").fill("a, renommé");
    await page.keyboard.press("Escape");
    await view.getByRole("button", { name: "Lancer le rebase" }).click();
    await expect(page.getByText("Rebase de main terminé.")).toBeVisible();

    expect(git(mine, "log", "--first-parent", "--format=%s", "-n", "5").split("\n")).toEqual(["Seconde fusion de feature", "ajout de c", "Fusion de feature", "ajout de b", "a, renommé"]);
    // f3 repart de f2 réécrit (le second parent de la première fusion).
    expect(git(mine, "rev-parse", "HEAD^2^")).toBe(git(mine, "rev-parse", "HEAD~2^2"));
    expect(git(mine, "log", "--format=%s", "HEAD^2", "-n", "3").split("\n")).toEqual(["ajout de f3", "ajout de f2", "ajout de f1"]);
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});
