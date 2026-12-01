import { expect, test, type Page } from "@playwright/test";

// Dépôt simulé sur GitHub (site-web) : brouillon, pré-version, tailles et téléchargements.
async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    const path = "C:/Users/demo/Projects/site-web";
    localStorage.setItem(
      "gitgr.mock-state",
      JSON.stringify({
        repos: [{ path, name: "site-web", lastOpened: 1 }],
        session: { openTabs: [path], active: path },
        settings: { theme: "system", language: "system" },
        profiles: [
          { id: "p-perso", name: "Perso", userName: "Demo", userEmail: "demo@perso.fr", sshKey: null, rules: ["github.com"], color: 2, accounts: [{ id: "github|https://github.com|demo", kind: "github", url: "https://github.com", login: "demo", name: null }] },
        ],
      }),
    );
  });
  await page.reload();
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  await sidebar.getByRole("treeitem", { name: /^Releases/ }).click();
  return sidebar.getByRole("group", { name: "Releases" }).getByRole("treeitem");
}

test("détail d'une release : notes, fichiers joints, commits, retour au graphe", async ({ page }) => {
  const items = await seed(page);
  await items.filter({ hasText: "GitGR 0.8.0" }).click();
  const view = page.getByRole("region", { name: "Release GitGR 0.8.0" });
  await expect(view).toContainText("Dernière");
  await expect(view).toContainText("Publiée par Camille Dupont");
  await expect(items.filter({ hasText: "GitGR 0.8.0" })).toHaveAttribute("aria-selected", "true");
  // Notes en Markdown.
  await expect(view.getByRole("heading", { name: "Nouveautés" })).toBeVisible();
  // Fichiers joints : taille et téléchargements ; archives des sources en dernier.
  const files = view.getByRole("list", { name: "Fichiers joints" }).getByRole("button");
  await expect(files).toHaveCount(6);
  await expect(files.nth(0)).toContainText("GitGR_0.8.0_x64-setup.exe");
  await expect(files.nth(0)).toContainText("412 téléchargements");
  await expect(files.nth(5)).toContainText("Code source (tar.gz)");
  // Commits depuis le tag précédent, repliés ; un clic montre le commit dans le graphe.
  const fold = view.getByRole("button", { name: /commits depuis v0\.7\.0/ });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await fold.click();
  // La liste dépliée est celle que le titre contrôle.
  await view.locator(`[id="${await fold.getAttribute("aria-controls")}"]`).getByRole("button").first().click();
  await expect(view).toBeHidden();
  await expect(page.getByRole("listbox", { name: "Historique des commits" })).toBeVisible();
  // Échap ferme la vue.
  await items.filter({ hasText: "GitGR 0.8.0" }).click();
  await expect(view).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view).toBeHidden();
});

test("modifier une release : brouillon, publier, supprimer", async ({ page }) => {
  const items = await seed(page);
  await items.filter({ hasText: "v0.9.0-rc.1" }).click();
  const view = page.getByRole("region", { name: "Release v0.9.0-rc.1" });
  await expect(view).toContainText("Pré-version");
  // Tag absent du dépôt : dit, sans lien vers le graphe ni commits.
  await expect(view).toContainText("absent en local");
  await view.getByRole("button", { name: "Modifier" }).click();
  const form = view.getByRole("form", { name: "Modifier la release v0.9.0-rc.1" });
  await form.getByLabel("Nom").fill("Candidate 0.9");
  await form.getByRole("checkbox", { name: /Brouillon/ }).check();
  await form.getByRole("textbox", { name: "Notes (Markdown)" }).press("Control+Enter");
  await expect(form).toBeHidden();
  const renamed = page.getByRole("region", { name: "Release Candidate 0.9" });
  await expect(renamed).toContainText("Brouillon créé par Sam Leroy");
  await expect(items.filter({ hasText: "Candidate 0.9" })).toContainText("brouillon");
  // Publier : confirmé.
  await renamed.getByRole("button", { name: "Publier" }).click();
  await page.getByRole("alertdialog", { name: "Publier Candidate 0.9 ?" }).getByRole("button", { name: "Publier" }).click();
  await expect(renamed).toContainText("Publiée par Sam Leroy");
  await expect(renamed.getByRole("button", { name: "Publier" })).toHaveCount(0);
  // Supprimer : confirmé, la vue se ferme et la release quitte la liste.
  await renamed.getByRole("button", { name: "Supprimer" }).click();
  await page.getByRole("alertdialog", { name: "Supprimer la release Candidate 0.9 ?" }).getByRole("button", { name: "Supprimer" }).click();
  await expect(renamed).toBeHidden();
  await expect(items).toHaveCount(2);
  await expect(page.getByText("Release Candidate 0.9 supprimée.")).toBeVisible();
});
