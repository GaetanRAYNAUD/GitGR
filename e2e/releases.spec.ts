import { expect, test } from "@playwright/test";
import { openNextRepo } from "./fixtures";

/** Profil « Boulot » (règle gitlab.exemple.fr), avec ou sans compte sur cette instance. */
async function seed(page: import("@playwright/test").Page, withAccount: boolean) {
  await page.goto("/");
  await page.evaluate((withAccount) => {
    const state = { repos: [], session: { openTabs: [], active: null }, settings: { theme: "system", language: "system" } } as Record<string, unknown>;
    state.profiles = [
      {
        id: "p-boulot",
        name: "Boulot",
        userName: "Demo",
        userEmail: "demo@boulot.fr",
        sshKey: null,
        rules: ["gitlab.exemple.fr"],
        color: 1,
        accounts: withAccount ? [{ id: "gitlab|https://gitlab.exemple.fr|camille", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille", name: null }] : [],
      },
    ];
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  }, withAccount);
  await page.reload();
  await openNextRepo(page, "GitGR");
}

const tagItem = (page: import("@playwright/test").Page) =>
  page.getByRole("navigation", { name: "Branches et tags" }).getByRole("treeitem", { name: /^v0\.8\.0/ });

test("release d'un tag : notes tirées des commits, créée sur GitLab avec le compte du remote", async ({ page }) => {
  await seed(page, true);
  await page.getByRole("navigation", { name: "Branches et tags" }).getByRole("treeitem", { name: /^Tags/ }).click();
  await tagItem(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Créer la release…" }).click();

  const d = page.getByRole("dialog", { name: "Nouvelle release v0.8.0" });
  await expect(d).toContainText("Commits depuis v0.7.0");
  await expect(d).toContainText("Sur GitLab, demo/gitgr");
  const notes = d.getByLabel("Notes (Markdown)");
  await expect(notes).toHaveValue(/### Corrections\n\n- correctif local pas encore poussé/);
  // Merge requests fusionnées depuis le tag précédent, en tête, avec leur numéro GitLab.
  await expect(notes).toHaveValue(/^### Merge requests fusionnées\n\n- Graphe virtualisé \(!14\)\n- Profils par dépôt \(!12\)\n/);
  // GitLab : ni brouillon ni pré-version, et la fenêtre dit que la release sera publique.
  await expect(d.getByRole("checkbox", { name: /^Brouillon/ })).toHaveCount(0);
  await expect(d).toContainText("GitLab publie la release tout de suite");
  // Nom vide : le bouton dit pourquoi.
  await d.getByLabel("Nom").fill("  ");
  await expect(d.getByRole("button", { name: "Publier la release" })).toBeDisabled();
  await expect(d).toContainText("Donnez un nom à la release.");
  // Échap avec une saisie : la confirmation s'affiche au-dessus de la fenêtre ; Retour garde la saisie.
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("alertdialog", { name: /Abandonner/ });
  await expect(confirm).toBeVisible();
  const box = await confirm.boundingBox();
  const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[role=alertdialog]") !== null, [box!.x + box!.width / 2, box!.y + 20]);
  expect(top).toBe(true);
  await confirm.getByRole("button", { name: "Retour" }).click();
  await expect(d).toBeVisible();
  await d.getByLabel("Pousser d’abord le tag v0.8.0 sur origin").uncheck();
  await d.getByLabel("Nom").fill("Version 0.8");
  await d.getByRole("button", { name: "Publier la release" }).click();
  await expect(d).toHaveCount(0);
  await expect(page.getByText("Release v0.8.0 créée.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ouvrir la release" })).toBeVisible();
  const created = await page.evaluate(() => (window as unknown as { __mockReleases: { tag: string; name: string; repo: string }[] }).__mockReleases);
  expect(created).toMatchObject([{ tag: "v0.8.0", name: "Version 0.8" }]);
});

test("release sans compte pour le remote : le bouton dit pourquoi", async ({ page }) => {
  await seed(page, false);
  await page.getByRole("navigation", { name: "Branches et tags" }).getByRole("treeitem", { name: /^Tags/ }).click();
  await tagItem(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Créer la release…" }).click();
  const d = page.getByRole("dialog", { name: "Nouvelle release v0.8.0" });
  await expect(d.getByRole("button", { name: "Publier la release" })).toBeDisabled();
  await expect(d).toContainText("Pas de compte pour origin");
  await expect(d.getByRole("button", { name: "Gérer les comptes…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(d).toHaveCount(0);
});
