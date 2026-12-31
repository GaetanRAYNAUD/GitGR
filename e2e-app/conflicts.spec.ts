// Conflits qu'on ne règle pas ligne à ligne, dans la vraie app : image binaire modifiée des deux
// côtés, fichier modifié ici et supprimé de l'autre côté.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

// PNG 2×1 et 1×1.
const PNG2 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwHwQZGAAm8gP9CtIkSQAAAABJRU5ErkJggg==", "base64");
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("merge en conflit : image gardée de l'autre côté, fichier supprimé de l'autre côté gardé ici", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  writeFileSync(join(mine, "logo.png"), PNG1);
  writeFileSync(join(mine, "d.txt"), "1\n");
  git(mine, "add", ".");
  git(mine, "commit", "-qm", "base");
  git(mine, "switch", "-q", "-c", "sujet");
  writeFileSync(join(mine, "logo.png"), PNG2);
  git(mine, "rm", "-q", "d.txt");
  git(mine, "commit", "-qam", "sujet");
  git(mine, "switch", "-q", "main");
  writeFileSync(join(mine, "logo.png"), Buffer.concat([PNG1, Buffer.from([0])]));
  writeFileSync(join(mine, "d.txt"), "2\n");
  git(mine, "commit", "-qam", "nous");
  try {
    git(mine, "merge", "-q", "sujet");
  } catch {
    // Conflit attendu.
  }

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const conflicts = page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Conflits" });
    await conflicts.getByRole("option").filter({ hasText: "logo.png" }).click();
    const view = page.getByRole("region", { name: "Résolution du conflit de logo.png" });
    await expect(view.getByRole("img", { name: "Branche fusionnée" })).toBeVisible();
    await expect(view).toContainText("2 × 1 px");
    await view.getByRole("button", { name: "Garder : Branche fusionnée" }).click();

    const next = page.getByRole("region", { name: "Résolution du conflit de d.txt" });
    await expect(next).toContainText("supprimé de « Branche fusionnée »");
    // Ce que notre côté a changé, vu avant de choisir.
    await expect(next.getByRole("region", { name: "Ce que « Notre branche » a changé dans le fichier" }).locator("tr.add")).toContainText("2");
    await next.getByRole("button", { name: "Garder : Notre branche" }).click();
    await expect(next).toHaveCount(0);

    expect(readFileSync(join(mine, "logo.png")).equals(PNG2)).toBe(true);
    expect(existsSync(join(mine, "d.txt"))).toBe(true);
    expect(git(mine, "diff", "--name-only", "--diff-filter=U")).toBe("");
  } finally {
    await app.close();
  }
});

test("merge lancé depuis GitGR qui s'arrête en conflit : la résolution s'ouvre d'office", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "a.txt", "sujet\n2\n3\n4\n5\n", "sujet");
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "a.txt", "main\n2\n3\n4\n5\n", "main");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^sujet/ }).click({ button: "right" });
    await page.getByRole("menu").first().getByRole("menuitem", { name: "Merge dans main" }).click();
    const view = page.getByRole("region", { name: "Résolution du conflit de a.txt" });
    await expect(view).toBeVisible();
    await expect(view.getByRole("group", { name: /^Conflit 1 \/ 1/ })).toBeVisible();
  } finally {
    await app.close();
  }
});

test("résultat d'un conflit : une ligne glissée par son numéro change de place", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "a.txt", "sujet un\nsujet deux\n", "sujet");
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "a.txt", "main un\nmain deux\n", "main");
  try {
    git(mine, "merge", "-q", "sujet");
  } catch {
    // Conflit attendu.
  }

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const conflicts = page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Conflits" });
    await conflicts.getByRole("option").filter({ hasText: "a.txt" }).click();
    const view = page.getByRole("region", { name: "Résolution du conflit de a.txt" });
    const change = view.getByRole("group", { name: /^Conflit 1/ });
    await change.getByRole("button", { name: /^Mettre .* dans le résultat$/ }).first().click();
    const edit = change.getByRole("textbox");
    await expect(edit).toHaveValue("main un\nmain deux");
    // Souris : la deuxième ligne, prise par son numéro, déposée au-dessus de la première.
    const from = (await change.locator(".mres-line .mres-grip").nth(1).boundingBox())!;
    const to = (await change.locator(".mres-line").first().boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, from.y - 4, { steps: 3 });
    await page.mouse.move(to.x + 10, to.y + 2, { steps: 4 });
    await expect(change.locator(".mres-line.drop-before")).toHaveCount(1);
    await page.mouse.up();
    await expect(edit).toHaveValue("main deux\nmain un");
    await expect(change.locator(".mres-line.drop-before")).toHaveCount(0);

    // Une ligne de l'autre côté glissée sous la dernière ligne du résultat : copiée là.
    const side = (await change.getByRole("checkbox", { name: "sujet deux" }).boundingBox())!;
    const last = (await change.locator(".mres-line").last().boundingBox())!;
    await page.mouse.move(side.x + 30, side.y + side.height / 2);
    await page.mouse.down();
    await page.mouse.move(side.x + 20, side.y + side.height / 2 + 6, { steps: 2 });
    await page.mouse.move(last.x + 10, last.y + last.height - 2, { steps: 5 });
    await expect(change.locator(".mres-line.drop-after")).toHaveCount(1);
    await page.mouse.up();
    await expect(edit).toHaveValue("main deux\nmain un\nsujet deux");
    await expect(change.getByRole("checkbox", { name: "sujet deux" })).toHaveAttribute("aria-checked", "false");
  } finally {
    await app.close();
  }
});

test("conflit déjà réglé une fois : résolu comme la dernière fois, à relire, sans toucher à la config Git", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "a.txt", "sujet\n2\n3\n4\n5\n", "sujet");
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "a.txt", "main\n2\n3\n4\n5\n", "main");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByRole("tab", { name: /mine/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Réutiliser les résolutions de conflit" }).click();
    await page.getByRole("menu").last().getByRole("menuitemradio", { name: "Toujours" }).click();

    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    const merge = async () => {
      await locals.getByRole("treeitem", { name: /^sujet/ }).click({ button: "right" });
      await page.getByRole("menu").first().getByRole("menuitem", { name: "Merge dans main" }).click();
    };
    const view = page.getByRole("region", { name: "Résolution du conflit de a.txt" });
    const save = view.getByRole("button", { name: /^Enregistrer/ });

    await merge();
    await expect(view.getByText(/Résolu comme la dernière fois/)).toHaveCount(0);
    await view.getByRole("group", { name: /^Conflit 1/ }).getByRole("textbox").fill("sujet et main");
    // Au clavier : le message du merge arrêté passe au-dessus du bouton.
    await expect(save).toBeEnabled();
    await page.keyboard.press("Control+s");
    await expect(view).toHaveCount(0);
    // Merge terminé puis annulé hors de l'app : le même conflit se présente de nouveau.
    git(mine, "commit", "-qm", "merge");
    git(mine, "reset", "-q", "--hard", "HEAD~1");
    await page.keyboard.press("F5");
    await expect(page.getByRole("button", { name: /modifications? en attente/ })).toHaveCount(0);

    await merge();
    await expect(view.getByText(/Résolu comme la dernière fois/)).toBeVisible();
    await expect(view.getByRole("group", { name: /^Conflit 1/ }).getByRole("textbox")).toHaveValue("sujet et main");
    await view.getByRole("button", { name: "Retour au graphe" }).click();
    await page.getByRole("button", { name: "1 modification en attente" }).click();
    const row = page.getByRole("listbox", { name: "Conflits" }).getByRole("option").filter({ hasText: "a.txt" });
    await expect(row).toContainText("Déjà résolu");
    await row.click();
    // Oubliée : les marqueurs reviennent dans le fichier.
    await view.getByRole("button", { name: "Oublier cette résolution" }).click();
    await expect(view.getByText(/Résolu comme la dernière fois/)).toHaveCount(0);
    await expect(save).toBeDisabled();
    expect(readFileSync(join(mine, "a.txt"), "utf8")).toContain("<<<<<<<");
    expect(git(mine, "config", "--local", "--list")).not.toContain("rerere");
  } finally {
    await app.close();
  }
});
