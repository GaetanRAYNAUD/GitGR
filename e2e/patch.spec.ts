import { expect, test } from "@playwright/test";
import { openNextRepo } from "./fixtures";

type Drop = { __mockFileDrop(paths: string[] | null): void };
const drop = (page: import("@playwright/test").Page, ...paths: string[]) => page.evaluate((p) => (window as unknown as Drop).__mockFileDrop(p), paths);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("patch déposé sur la fenêtre : contenu montré, puis commits créés", async ({ page }) => {
  // Aucun dépôt affiché : dit, sans rien ouvrir.
  await drop(page, "C:/Users/demo/Downloads/graphe.patch");
  await expect(page.getByText("Ouvrez d’abord le dépôt où appliquer ce patch.")).toBeVisible();

  await openNextRepo(page, "GitGR");
  await drop(page, "C:/Users/demo/Downloads/graphe.patch");
  const dialog = page.getByRole("alertdialog", { name: "Appliquer graphe.patch ?" });
  await expect(dialog).toContainText("2 commits, 2 fichiers.");
  await expect(dialog.getByRole("region", { name: "Contenu du patch" })).toContainText("src/graph/render.ts +12 −3");
  await dialog.getByRole("button", { name: "Créer les 2 commits" }).click();
  await expect(page.getByText(/2 commits du patch ajoutés sur /)).toBeVisible();
});

test("depuis le menu d'un autre onglet : son dépôt s'affiche, avec le patch", async ({ page }) => {
  await openNextRepo(page, "GitGR");
  await openNextRepo(page, "api-backend");
  await page.getByRole("tab", { name: /^GitGR/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Appliquer un patch…" }).click();
  await expect(page.getByRole("alertdialog", { name: "Appliquer graphe.patch ?" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /^GitGR/ })).toHaveAttribute("aria-selected", "true");
});

test("simple diff : aux fichiers seulement ; refusé, le patch suivant n'est pas proposé", async ({ page }) => {
  await openNextRepo(page, "GitGR");
  await drop(page, "C:/x/a.diff", "C:/x/b.patch");
  const dialog = page.getByRole("alertdialog", { name: "Appliquer a.diff ?" });
  await expect(dialog.getByRole("button", { name: /Créer/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Retour" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});
