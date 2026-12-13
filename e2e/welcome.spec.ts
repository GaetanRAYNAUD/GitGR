// Accueil (interface simulée) : lanceur au clavier, retrait avec « Annuler », glisser-déposer
// d'un dossier, fenêtre « Initialiser un dépôt ».

import { expect, test, type Page } from "@playwright/test";
import { homeButton, openRepos, tab } from "./fixtures";

const search = (page: Page) => page.getByRole("textbox", { name: "Rechercher un dépôt" });
const list = (page: Page) => page.getByRole("tree", { name: "Récents" });
/** Ligne active de la liste (celle que désigne `aria-activedescendant`). */
async function activeName(page: Page) {
  const id = await list(page).getAttribute("aria-activedescendant");
  return page.locator(`[id="${id}"]`).getAttribute("aria-label");
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("accueil au clavier : la recherche a le focus, ↓ entre dans la liste, Entrée ouvre", async ({ page }) => {
  await openRepos(page, 3);
  await homeButton(page).click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(list(page)).toBeFocused();
  expect(await activeName(page)).toBe("dotfiles");
  await page.keyboard.press("ArrowDown");
  expect(await activeName(page)).toBe("api-backend");
  // Une lettre reprend la recherche ; Entrée ouvre le premier résultat.
  await page.keyboard.type("gitg");
  await expect(search(page)).toBeFocused();
  await expect(search(page)).toHaveValue("gitg");
  await page.keyboard.press("Enter");
  await expect(tab(page, "GitGR")).toHaveAttribute("aria-selected", "true");
});

test("Suppr retire un dépôt de la liste ; Annuler le rend", async ({ page }) => {
  await openRepos(page, 2);
  await homeButton(page).click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Delete");
  await expect(list(page).getByRole("treeitem")).toHaveText([/^GitGR/]);
  await page.getByRole("button", { name: "Annuler" }).click();
  await expect(list(page).getByRole("treeitem")).toHaveText([/^api-backend/, /^GitGR/]);
  await expect(tab(page, "api-backend")).toHaveCount(1);
});

test("glisser un dossier sur la fenêtre : un voile, puis le dépôt s'ouvre", async ({ page }) => {
  await page.evaluate(() => (window as unknown as { __mockFileDrop(p: string[] | null): void }).__mockFileDrop(null));
  await expect(page.getByText("Déposez un dossier pour l’ouvrir")).toBeVisible();
  await page.evaluate(() => (window as unknown as { __mockFileDrop(p: string[] | null): void }).__mockFileDrop(["C:/Users/demo/Projects/GitGR"]));
  await expect(page.getByText("Déposez un dossier pour l’ouvrir")).toBeHidden();
  await expect(tab(page, "GitGR")).toHaveAttribute("aria-selected", "true");
  // Un dossier qui n'est pas un dépôt : le message habituel.
  await homeButton(page).click();
  await page.evaluate(() => (window as unknown as { __mockFileDrop(p: string[] | null): void }).__mockFileDrop(["C:/Users/demo/pas-un-depot"]));
  await expect(page.getByRole("alert")).toContainText("n’est pas un dépôt Git");
});

test("Initialiser : la fenêtre crée le dépôt et l'ouvre ; une branche invalide est refusée", async ({ page }) => {
  await page.getByRole("button", { name: "Initialiser" }).click();
  const dialog = page.getByRole("dialog", { name: "Initialiser un dépôt" });
  await expect(dialog.getByRole("textbox", { name: "Dossier" })).toBeFocused();
  await expect(dialog.getByRole("textbox", { name: "Branche initiale" })).toHaveValue("main");
  await dialog.getByRole("textbox", { name: "Dossier" }).fill("C:/Users/demo/Projects/nouveau");
  await dialog.getByRole("textbox", { name: "Branche initiale" }).fill("pas bon");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Branche initiale" }).fill("trunk");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(tab(page, "nouveau")).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => (window as unknown as { __mockInitialized: unknown[] }).__mockInitialized)).toEqual([
    { path: "C:/Users/demo/Projects/nouveau", branch: "trunk" },
  ]);
});
