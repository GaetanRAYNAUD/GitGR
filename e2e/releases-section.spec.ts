import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

// Dépôt simulé « GitGR » : origin sur gitlab.exemple.fr, compte camille.dupont (profil Boulot).
async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    const state = {
      repos: [],
      session: { openTabs: [], active: null },
      settings: { theme: "system", language: "system" },
      profiles: [
        {
          id: "p-boulot",
          name: "Boulot",
          userName: "Demo",
          userEmail: "demo@boulot.fr",
          sshKey: null,
          rules: ["gitlab.exemple.fr"],
          color: 1,
          accounts: [{ id: "gitlab|https://gitlab.exemple.fr|camille.dupont", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille.dupont", name: null }],
        },
      ],
    };
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await openNextRepo(page, "GitGR");
}

test("section Releases : repliée d'office, dépliée elle liste les releases et leur état", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  const head = sidebar.getByRole("treeitem", { name: /^Releases/ });
  await expect(head).toHaveAttribute("aria-expanded", "false");
  // Un filtre de la barre ne lit pas les releases d'une section jamais dépliée.
  await sidebar.getByRole("textbox", { name: "Filtrer" }).fill("v0.8");
  await expect(sidebar.getByRole("treeitem", { name: /^Releases/ })).toHaveCount(0);
  await sidebar.getByRole("textbox", { name: "Filtrer" }).fill("");
  await head.click();
  await expect(head).toHaveAttribute("aria-expanded", "true");
  const items = sidebar.getByRole("group", { name: "Releases" }).getByRole("treeitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("pré-version");
  await expect(items.nth(1)).toContainText("GitGR 0.8.0");
  await expect(items.nth(1)).toContainText("dernière");
  // Clic droit : montrer le tag dans le graphe (v0.8.0 est dans le dépôt simulé).
  await items.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Montrer le tag v0.8.0 dans le graphe" }).click();
  await expect(page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option", { selected: true })).toContainText("v0.8.0");
  // Le filtre de la barre cherche aussi dans les releases.
  await sidebar.getByRole("textbox", { name: "Filtrer" }).fill("rc.1");
  await expect(items).toHaveCount(1);
});
