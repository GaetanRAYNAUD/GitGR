import { expect, test, type Page } from "@playwright/test";
import { openRepos, openNextRepo } from "./fixtures";

// Git LFS dans le backend simulé : GitGR suit `*.psd` (design/maquette.psd, dans le dernier
// commit, pas encore téléchargé) ; dotfiles suit `*.zip` sans git-lfs installé.

const graph = (page: Page) => page.getByRole("listbox", { name: "Historique des commits" });
const details = (page: Page) => page.getByRole("complementary", { name: "Détails du commit" });
const work = (page: Page) => page.getByRole("complementary", { name: "Modifications en cours" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("fichier LFS dans un commit : pas encore téléchargé, puis Télécharger", async ({ page }) => {
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").first().click();
  await details(page).locator(".file-row", { hasText: "maquette.psd" }).click();
  const diff = page.getByRole("region", { name: "Diff de design/maquette.psd" });
  const line = diff.locator(".bin-lfs");
  await expect(line).toContainText("LFS");
  await expect(line).toContainText("Pas encore téléchargé");
  // Taille du fichier lui-même, pas celle du pointeur.
  await expect(diff.locator(".bin-sizes")).toContainText("Mo");
  // Le bouton dit la taille à télécharger ; une fois fait, c'est annoncé et le focus reste sur la ligne.
  await line.getByRole("button", { name: /^Télécharger \(.+ Mo\)$/ }).click();
  await expect(line).toContainText("Fichier téléchargé.");
  await expect(line).not.toContainText("Pas encore");
  await expect(line.getByRole("button")).toHaveCount(0);
  await expect(line).toBeFocused();
});

test("git-lfs manquant : bandeau, puis « Plus tard »", async ({ page }) => {
  await openRepos(page, 3);
  const banner = page.getByRole("status").filter({ hasText: "Git LFS n’est pas installé" });
  await expect(banner).toContainText("*.zip");
  await expect(banner.getByRole("button", { name: "Installer Git LFS" })).toBeVisible();
  await banner.getByRole("button", { name: "Plus tard" }).click();
  await expect(banner).toHaveCount(0);
});

test("clic droit sur un fichier : le suivre avec Git LFS", async ({ page }) => {
  await openRepos(page, 2);
  const unstaged = work(page).getByRole("listbox", { name: "Unstaged", exact: true });
  const menu = page.getByRole("menu");
  await unstaged.getByText("notes.txt").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Suivre les fichiers *.txt avec Git LFS" }).click();
  await expect(page.getByText("Les fichiers *.txt sont maintenant suivis avec Git LFS.")).toBeVisible();
  // Motif déjà suivi : plus proposé, mais « Ne plus suivre » l'est.
  await unstaged.getByText("notes.txt").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: /^Suivre les fichiers/ })).toHaveCount(0);
  await expect(unstaged.locator(".file-row", { hasText: "notes.txt" }).locator(".file-kind")).toHaveText("LFS");
  await menu.getByRole("menuitem", { name: "Ne plus suivre les fichiers *.txt avec Git LFS" }).click();
  await expect(page.getByText("Les fichiers *.txt ne sont plus suivis avec Git LFS.")).toBeVisible();
  await expect(unstaged.locator(".file-row", { hasText: "notes.txt" }).locator(".file-kind")).toHaveCount(0);
});

test("fichiers LFS marqués dans les listes", async ({ page }) => {
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").first().click();
  const row = details(page).locator(".file-row", { hasText: "maquette.psd" });
  await expect(row.locator(".file-kind")).toHaveText("LFS");
  await expect(row).toHaveAccessibleDescription(/suivi par Git LFS/);
});
