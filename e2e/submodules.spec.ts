import { expect, test, type Page } from "@playwright/test";
import { openNextRepo, tab } from "./fixtures";

// Submodules simulés (src/lib/mockSubmodules.ts) : GitGR en a quatre — libs/moteur décalé de
// deux commits, vendor/icones pas initialisé, themes/base modifié et son submodule imbriqué.

const sidebar = (page: Page) => page.getByRole("navigation", { name: "Branches et tags" });
const graph = (page: Page) => page.getByRole("listbox", { name: "Historique des commits" });
const details = (page: Page) => page.getByRole("complementary", { name: "Détails du commit" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
});

test("section Submodules : états, bandeau du submodule pas initialisé, mise à jour", async ({ page }) => {
  const section = sidebar(page).getByRole("group", { name: "Submodules" });
  await expect(section.getByRole("treeitem")).toHaveCount(4);
  await expect(section.getByRole("treeitem", { name: "libs/moteur" })).toHaveAccessibleDescription("2 commits en avance sur le parent");
  await expect(section.getByRole("treeitem", { name: "vendor/icones" })).toHaveAccessibleDescription("pas initialisé");
  await expect(section.getByRole("treeitem", { name: "themes/base" })).toHaveAccessibleDescription("modifications en cours");
  await expect(section.getByRole("treeitem", { name: "fonts" })).toHaveAccessibleDescription("à jour");

  // Seul le submodule pas initialisé est signalé : le décalé l'a été par l'utilisateur.
  const banner = page.getByRole("status").filter({ hasText: "pas à jour" });
  await expect(banner).toHaveText(/Un submodule n’est pas à jour \(vendor\/icones\)\./);
  await banner.getByRole("button", { name: "Mettre à jour" }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByText("vendor/icones est à jour.")).toBeVisible();
  await expect(section.getByRole("treeitem", { name: "vendor/icones" })).toHaveAccessibleDescription("à jour");

  // Clic droit : actions d'un submodule décalé.
  await section.getByRole("treeitem", { name: "libs/moteur" }).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Mettre à jour (revenir au commit enregistré)" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Enregistrer ce commit dans le parent" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Copier le SHA" })).toBeVisible();
});

test("diff d'un submodule : « abc → def » et les commits entre les deux, au clavier", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await details(page).locator(".file-row", { hasText: "moteur" }).click();
  const diff = page.getByRole("region", { name: "Diff de libs/moteur" });
  await expect(diff).toContainText("a1b2c3d → 9f8e7d6");
  await expect(diff).toContainText("+3 commits");
  const list = diff.getByRole("listbox", { name: "Commits de libs/moteur" });
  await expect(list.getByRole("option")).toHaveCount(3);
  await list.focus();
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("feat(audio): réverbération");
});

test("ouvrir un submodule dans un onglet, puis Alt+↑ revient au dépôt parent", async ({ page }) => {
  await sidebar(page).getByRole("group", { name: "Submodules" }).getByRole("treeitem", { name: "libs/moteur" }).click();
  await expect(tab(page, "moteur")).toHaveAttribute("aria-selected", "true");
  const crumb = page.getByRole("region", { name: "Barre d’état" }).getByRole("button", { name: "GitGR", exact: true });
  await expect(crumb).toBeVisible();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(tab(page, "GitGR")).toHaveAttribute("aria-selected", "true");
});
