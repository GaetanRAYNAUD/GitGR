// Git LFS dans la vraie app : suivre un type de fichier au clic droit (git lfs track), puis
// voir le fichier derrière le pointeur dans le diff du commit.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

// PNG de 1 × 1 px.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("suivre les *.png avec Git LFS, puis le commit montre l'image et non le pointeur", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "lfs", "install", "--local");
  writeFileSync(join(mine, "logo.png"), PNG);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const unstaged = page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Non indexés", exact: true });
    // L'entrée n'apparaît qu'une fois l'état LFS du dépôt lu, et reste grisée pendant une
    // opération : menu rouvert jusqu'à ce qu'elle soit là et active.
    const track = page.getByRole("menu").getByRole("menuitem", { name: "Suivre les fichiers *.png avec Git LFS" });
    await expect(async () => {
      if (await page.getByRole("menu").isVisible()) await page.keyboard.press("Escape");
      await unstaged.getByText("logo.png").click({ button: "right" });
      await expect(track).toBeEnabled({ timeout: 1000 });
    }).toPass();
    await track.click();
    await expect(page.getByText("Les fichiers *.png sont maintenant suivis avec Git LFS.")).toBeVisible();
    expect(readFileSync(join(mine, ".gitattributes"), "utf8")).toContain("*.png filter=lfs diff=lfs merge=lfs -text");
    // Motif suivi : plus proposé, « Ne plus suivre » à la place ; le fichier porte la marque LFS.
    await unstaged.getByText("logo.png").click({ button: "right" });
    await expect(page.getByRole("menu").getByRole("menuitem", { name: /^Suivre les fichiers/ })).toHaveCount(0);
    await expect(page.getByRole("menu").getByRole("menuitem", { name: "Ne plus suivre les fichiers *.png avec Git LFS" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(unstaged.locator(".file-row", { hasText: "logo.png" }).locator(".file-kind")).toHaveText("LFS");

    git(mine, "add", "logo.png");
    git(mine, "commit", "-q", "-m", "ajout du logo");
    expect(git(mine, "cat-file", "-p", "HEAD:logo.png")).toMatch(/^version https:\/\/git-lfs\.github\.com\/spec\/v1/);

    await page.getByRole("button", { name: "Actualiser" }).click();
    await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option", { name: /ajout du logo/ }).click();
    await page.getByRole("complementary", { name: "Détails du commit" }).locator(".file-row", { hasText: "logo.png" }).click();
    const diff = page.getByRole("region", { name: "Diff de logo.png" });
    await expect(diff.locator(".bin-lfs")).toHaveText(/LFS\s*Téléchargé$/);
    await expect(diff.getByRole("img").first()).toBeVisible();
  } finally {
    await app.close();
  }
});

test("ne plus suivre un motif avec Git LFS", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "lfs", "install", "--local");
  git(mine, "lfs", "track", "*.png");
  git(mine, "add", ".gitattributes");
  git(mine, "commit", "-q", "-m", "lfs");
  writeFileSync(join(mine, "logo.png"), PNG);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const unstaged = page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Non indexés", exact: true });
    const untrack = page.getByRole("menu").getByRole("menuitem", { name: "Ne plus suivre les fichiers *.png avec Git LFS" });
    await expect(async () => {
      if (await page.getByRole("menu").isVisible()) await page.keyboard.press("Escape");
      await unstaged.getByText("logo.png").click({ button: "right" });
      await expect(untrack).toBeEnabled({ timeout: 1000 });
    }).toPass();
    await untrack.click();
    await expect(page.getByText("Les fichiers *.png ne sont plus suivis avec Git LFS.")).toBeVisible();
    expect(readFileSync(join(mine, ".gitattributes"), "utf8")).not.toContain("*.png");
    expect(git(mine, "diff", "--cached", "--name-only")).toBe(".gitattributes");
  } finally {
    await app.close();
  }
});
