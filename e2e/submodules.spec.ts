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
  await expect(section.getByRole("treeitem", { name: "libs/moteur" })).toHaveAccessibleDescription("2 commits de plus que le commit enregistré par le parent");
  await expect(section.getByRole("treeitem", { name: "vendor/icones" })).toHaveAccessibleDescription("pas initialisé");
  await expect(section.getByRole("treeitem", { name: "themes/base" })).toHaveAccessibleDescription("modifications en cours");
  await expect(section.getByRole("treeitem", { name: "fonts" })).toHaveAccessibleDescription("à jour · dans themes/base");

  // Seul le submodule pas initialisé est signalé : le décalé l'a été par l'utilisateur.
  const banner = page.locator(".autostash-banner").filter({ hasText: "pas initialisé" });
  await expect(banner.getByRole("status")).toHaveText("Un submodule n’est pas initialisé (vendor/icones).");
  await banner.getByRole("button", { name: "Initialiser" }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByText("vendor/icones est à jour.")).toBeVisible();
  await expect(section.getByRole("treeitem", { name: "vendor/icones" })).toHaveAccessibleDescription("à jour");

  // Clic droit : actions d'un submodule avec des commits de plus, l'enregistrement d'abord.
  await section.getByRole("treeitem", { name: "libs/moteur" }).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem").nth(1)).toHaveText("Enregistrer ce commit dans le parent");
  await expect(menu.getByRole("menuitem", { name: "Revenir au commit enregistré" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Copier le SHA enregistré" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Copier le SHA extrait" })).toBeVisible();
});

test("diff d'un submodule : « abc → def » et les commits entre les deux, au clavier", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await details(page).locator(".file-row", { hasText: "moteur" }).click();
  const diff = page.getByRole("region", { name: "Diff de libs/moteur" });
  await expect(diff).toContainText("Le commit enregistré passe de a1b2c3d à 9f8e7d6 : 3 commits ajoutés.");
  // Pas de bascules de texte (blame, côte à côte…) pour un submodule.
  await expect(diff.getByRole("button", { name: "Côte à côte" })).toHaveCount(0);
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

test("fil d'Ariane complet pour un submodule imbriqué, chaque maillon ramène à son dépôt", async ({ page }) => {
  // L'imbriqué s'ouvre depuis le dépôt du haut ; son parent (git) est themes/base.
  await sidebar(page).getByRole("group", { name: "Submodules" }).getByRole("treeitem", { name: "fonts" }).click();
  await expect(tab(page, "fonts")).toHaveAttribute("aria-selected", "true");
  const crumb = page.getByRole("navigation", { name: "Dépôts parents" });
  await expect(crumb.getByRole("button")).toHaveText(["GitGR", "themes/base"]);
  await crumb.getByRole("button", { name: "GitGR" }).click();
  await expect(tab(page, "GitGR")).toHaveAttribute("aria-selected", "true");
});

test("l'onglet d'un submodule s'ouvre juste après celui de son parent", async ({ page }) => {
  await openNextRepo(page, "api-backend");
  await tab(page, "GitGR").click();
  await sidebar(page).getByRole("group", { name: "Submodules" }).getByRole("treeitem", { name: "libs/moteur" }).click();
  await expect(tab(page, "moteur")).toHaveAttribute("aria-selected", "true");
  const names = await page.getByRole("tab").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? e.textContent ?? ""));
  const at = (n: string) => names.findIndex((x) => x.includes(n));
  expect(at("moteur")).toBe(at("GitGR") + 1);
  expect(at("api-backend")).toBeGreaterThan(at("moteur"));
});

test("Entrée sur un commit du diff d'un submodule le sélectionne dans l'onglet du submodule", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await details(page).locator(".file-row", { hasText: "moteur" }).click();
  const list = page.getByRole("region", { name: "Diff de libs/moteur" }).getByRole("listbox", { name: "Commits de libs/moteur" });
  await list.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(tab(page, "moteur")).toHaveAttribute("aria-selected", "true");
  // Deuxième commit de la liste : le deuxième de l'historique simulé du submodule.
  await expect(graph(page).getByRole("option", { selected: true })).toHaveAttribute("aria-posinset", "2");
});

test("conflit sur un submodule : les deux commits, garder un côté", async ({ page }) => {
  await page.evaluate(() => (window as unknown as { __mockConflict: (p: string, f: string, t: string) => void }).__mockConflict("C:/Users/demo/Projects/GitGR", "libs/moteur", ""));
  await page.keyboard.press("F5");
  const panel = page.getByRole("complementary", { name: "Modifications en cours" });
  await panel.getByRole("listbox", { name: "Conflits" }).getByRole("option").filter({ hasText: "moteur" }).click();
  const view = page.getByRole("region", { name: "Résolution du conflit de libs/moteur" });
  await expect(view).toContainText("Submodule en conflit");
  await expect(view.getByRole("listbox", { name: "Commits de libs/moteur" }).getByRole("option")).toHaveCount(3);
  await expect(view.getByRole("button", { name: "Ouvrir dans un onglet" })).toBeEnabled();
  await view.getByRole("button", { name: /^Garder : .* 9f8e7d6$/ }).click();
  await expect(panel.getByRole("listbox", { name: "Conflits" })).toHaveCount(0);
});

test("HEAD détachée sur le commit d'une branche : « Passer sur main (même commit) »", async ({ page }) => {
  const head = graph(page).getByRole("option", { name: /main \(branche courante\)/ });
  await head.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Checkout de ce commit (HEAD détachée)" }).click();
  await expect(page.locator(".branch-chip-label")).toHaveText(/^détachée à [0-9a-f]{7}$/);
  const banner = page.locator(".autostash-banner").filter({ hasText: "Pas sur une branche" });
  await expect(banner).toContainText("le commit de main");
  await banner.getByRole("button", { name: "Passer sur main (même commit)" }).click();
  await expect(page.locator(".branch-chip-label")).toHaveText("main");
  await expect(banner).toHaveCount(0);
});

test("ajouter un submodule, changer son URL et sa branche, puis le retirer", async ({ page }) => {
  const section = sidebar(page).getByRole("group", { name: "Submodules" });
  const header = sidebar(page).getByRole("treeitem", { name: "Submodules" });
  const menu = page.getByRole("menu");
  const dialog = page.getByRole("dialog");
  await header.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Ajouter un submodule…" }).click();
  await dialog.getByRole("textbox", { name: "URL du dépôt" }).fill("https://github.com/exemple/outils.git");
  await dialog.getByRole("textbox", { name: "Dossier dans ce dépôt" }).fill("libs/moteur");
  await expect(dialog.getByText("Un submodule occupe déjà ce dossier.")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Dossier dans ce dépôt" }).fill("vendor/outils");
  await dialog.getByRole("button", { name: "Ajouter" }).click();
  await expect(page.getByText("Submodule « vendor/outils » ajouté. Il reste à le commiter.")).toBeVisible();
  const item = section.getByRole("treeitem", { name: "vendor/outils" });
  await expect(item).toBeVisible();

  await item.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Changer l’URL…" }).click();
  await expect(dialog.getByRole("textbox", { name: "URL du dépôt" })).toHaveValue("https://github.com/exemple/outils.git");
  await dialog.getByRole("textbox", { name: "URL du dépôt" }).fill("git@github.com:exemple/outils.git");
  await dialog.getByRole("button", { name: "Changer" }).click();
  await expect(page.getByText("URL de « vendor/outils » changée (.gitmodules indexé).")).toBeVisible();

  await item.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Changer la branche suivie…" }).click();
  await dialog.getByRole("textbox", { name: "Branche" }).fill("stable");
  await dialog.getByRole("button", { name: "Changer" }).click();
  await expect(page.getByText("« vendor/outils » suit maintenant la branche stable (.gitmodules indexé).")).toBeVisible();

  await item.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Retirer le submodule…" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Retirer le submodule « vendor/outils » ?" });
  await confirm.getByRole("button", { name: "Retirer" }).click();
  await expect(page.getByText("Submodule « vendor/outils » retiré. Il reste à le commiter.")).toBeVisible();
  await expect(item).toHaveCount(0);
});
