import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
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
        accounts: [{ id: "gitlab|https://gitlab.exemple.fr|camille", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille", name: null }],
      },
    ];
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await openNextRepo(page, "GitGR");
}



test("issues : section de la barre latérale, vue d'une issue, commenter, fermer, branche proposée", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  await expect(sidebar.getByRole("treeitem", { name: /^Issues/ })).toContainText("1");
  // Filtres exclusifs : un groupe radio, aux flèches.
  const who = sidebar.getByRole("radiogroup", { name: "Issues ouvertes : lesquelles" });
  // Par défaut : les miennes ; ← passe à toutes, → revient.
  await expect(who.getByRole("radio", { name: "Les miennes" })).toHaveAttribute("aria-checked", "true");
  await who.getByRole("radio", { name: "Les miennes" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(sidebar.getByRole("treeitem", { name: /^Issues/ })).toContainText("2");
  await page.keyboard.press("ArrowRight");
  await expect(who.getByRole("radio", { name: "Les miennes" })).toHaveAttribute("aria-checked", "true");
  await expect(sidebar.getByRole("treeitem", { name: /^#9/ })).toHaveCount(0);
  await sidebar.getByRole("treeitem", { name: /^#12/ }).click();

  const view = page.getByRole("region", { name: /^Issue #12 / });
  await expect(view.locator(".pull-view-title")).toHaveText("Le graphe saute au rechargement");
  await expect(view.locator(".issue-milestone")).toHaveAttribute("title", "Jalon : v0.4");
  await expect(view.locator(".issue-text")).toContainText("Après un fetch, la sélection revient en haut.");
  await expect(view.locator(".issue-comment")).toHaveCount(1);

  const box = view.getByRole("textbox", { name: "Commenter" });
  // Brouillon gardé en quittant la vue, puis envoyé au clavier.
  await box.fill("Je regarde ça.");
  await view.getByRole("button", { name: "Retour au graphe" }).click();
  await expect(view).toHaveCount(0);
  await sidebar.getByRole("treeitem", { name: /^#12/ }).click();
  await expect(box).toHaveValue("Je regarde ça.");
  await expect(view).toContainText("En tant que camille");
  await box.press("Control+Enter");
  await expect(view.locator(".issue-comment")).toHaveCount(2);
  await expect(box).toHaveValue("");

  // #12 m'est assignée : se retirer puis se réassigner ; le focus reste sur le bouton.
  await view.getByRole("button", { name: "Me retirer" }).click();
  await expect(view).toContainText("Personne n’est assigné");
  await expect(view.getByRole("button", { name: "M’assigner" })).toBeFocused();
  await view.getByRole("button", { name: "M’assigner" }).click();
  await expect(view.getByRole("button", { name: "Me retirer" })).toBeFocused();

  await view.getByRole("button", { name: "Créer une branche…" }).click();
  const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
  await expect(dialog.getByLabel("Nom de la branche")).toHaveValue("12-le-graphe-saute-au-rechargement");
  await page.keyboard.press("Escape");

  // Fermer : confirmé d'abord.
  await view.getByRole("button", { name: "Fermer l’issue" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Fermer l’issue #12 ?" });
  await confirm.getByRole("button", { name: "Fermer l’issue" }).click();
  await expect(view.locator(".pull-state")).toHaveText("Fermée");
  await expect(view.getByRole("button", { name: "Rouvrir l’issue" })).toBeVisible();
});

test("issues : filtre par étiquette, parmi celles des issues lues", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  const filters = sidebar.getByRole("group", { name: "Filtre des issues" });
  await filters.getByRole("radio", { name: "Toutes" }).click();
  await expect(sidebar.getByRole("treeitem", { name: /^#9/ })).toBeVisible();
  await filters.getByRole("button", { name: "Étiquette" }).click();
  await page.getByRole("menu").getByRole("menuitemradio", { name: "bug" }).or(page.getByRole("menu").getByRole("menuitem", { name: "bug" })).click();
  await expect(filters.getByRole("button", { name: "Étiquette : bug" })).toHaveAttribute("class", /on/);
  await expect(sidebar.getByRole("treeitem", { name: /^#9/ })).toHaveCount(0);
  await expect(sidebar.getByRole("treeitem", { name: /^#12/ })).toBeVisible();
  // Retour à toutes.
  await filters.getByRole("button", { name: "Étiquette : bug" }).click();
  await page.getByRole("menu").getByText("Toutes les étiquettes").click();
  await expect(sidebar.getByRole("treeitem", { name: /^#9/ })).toBeVisible();
});

test("issues : où je suis mentionné", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  const mentioned = sidebar.getByRole("radio", { name: "Me mentionnent" });
  await expect(mentioned).toHaveAttribute("title", /GitLab : mention cherchée dans le titre et la description/);
  await mentioned.click();
  await expect(sidebar.getByRole("treeitem", { name: /^#9/ })).toBeVisible();
  await expect(sidebar.getByRole("treeitem", { name: /^#12/ })).toHaveCount(0);
});

test("issues : filtre par jalon", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  const filters = sidebar.getByRole("group", { name: "Filtre des issues" });
  await filters.getByRole("button", { name: "Jalon" }).click();
  await page.getByRole("menu").getByText("v0.4", { exact: true }).click();
  await expect(sidebar.getByRole("treeitem", { name: /^#9/ })).toHaveCount(0);
  await expect(sidebar.getByRole("treeitem", { name: /^#12/ })).toBeVisible();
  // Jalon et « Me mentionnent » ensemble : rien, et la liste le dit.
  await filters.getByRole("radio", { name: "Me mentionnent" }).click();
  await expect(sidebar.getByText("Aucune issue ne correspond à ces filtres.")).toBeVisible();
});
