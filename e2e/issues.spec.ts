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
  const who = sidebar.getByRole("radiogroup", { name: "Issues : lesquelles" });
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

test("issues : créer une issue avec un modèle, la modifier, la supprimer", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  await sidebar.getByRole("button", { name: "Nouvelle issue…" }).click();
  const dialog = page.getByRole("dialog", { name: "Nouvelle issue" });
  await expect(dialog).toContainText("Sur GitLab · demo/gitgr · en tant que camille");
  // Sans titre : le bouton est grisé et dit pourquoi.
  await expect(dialog.getByRole("button", { name: "Créer l’issue" })).toBeDisabled();
  await expect(dialog).toContainText("Donnez un titre à l’issue.");
  // Le modèle remplit la description et ajoute ses étiquettes.
  await dialog.getByRole("button", { name: /^Modèle/ }).click();
  await page.getByRole("menu").getByText("Bug", { exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Description (Markdown)" })).toHaveValue(/## Ce qui se passe/);
  await expect(dialog.getByRole("button", { name: /bug/ }).first()).toBeVisible();
  await dialog.getByRole("textbox", { name: "Titre" }).fill("Le panneau des stashs clignote");
  await dialog.getByRole("button", { name: "M’assigner" }).click();
  // Jalon parmi ceux ouverts du dépôt.
  await dialog.getByRole("button", { name: "Jalon Aucun jalon" }).click();
  await page.getByRole("menu").getByRole("menuitemradio", { name: "v0.5" }).click();
  await expect(dialog.getByRole("button", { name: "Jalon v0.5" })).toBeVisible();
  // Échap avec une saisie : confirmation d'abord, puis retour à la saisie.
  await page.keyboard.press("Escape");
  await expect(dialog).toContainText("Abandonner cette issue ?");
  await dialog.getByRole("button", { name: "Continuer la saisie" }).click();
  await dialog.getByRole("textbox", { name: "Titre" }).press("Control+Enter");
  await expect(dialog).toHaveCount(0);

  // Créée : sa vue s'ouvre à la place du graphe.
  const view = page.getByRole("region", { name: /^Issue #13 / });
  await expect(view.locator(".pull-view-title")).toHaveText("Le panneau des stashs clignote");
  await expect(view).toContainText("Assignée à Camille Dupont");
  await expect(view.locator(".pull-label")).toHaveText("bug");
  await expect(view.locator(".issue-milestone")).toHaveText("v0.5");

  // Modifier : titre, étiquettes et jalon, enregistrés d'un bloc (Ctrl+Entrée).
  await view.getByRole("button", { name: "Modifier" }).click();
  const form = view.getByRole("form", { name: "Modifier l’issue #13" });
  await form.getByRole("button", { name: "Jalon v0.5" }).click();
  await page.getByRole("menu").getByRole("menuitemradio", { name: "v0.4" }).click();
  await form.getByRole("textbox", { name: "Titre" }).fill("Le panneau des stashs clignote au survol");
  await form.getByRole("textbox", { name: "Titre" }).press("Control+Enter");
  await expect(form).toHaveCount(0);
  await expect(view.locator(".pull-view-title")).toHaveText("Le panneau des stashs clignote au survol");
  await expect(view.locator(".issue-milestone")).toHaveText("v0.4");
  await expect(view.getByRole("button", { name: "Modifier" })).toBeFocused();

  // Modifier puis Échap avec un changement : confirmation, et rien n'est enregistré.
  await view.getByRole("button", { name: "Modifier" }).click();
  await form.getByRole("textbox", { name: "Titre" }).fill("Autre");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Abandonner" }).click();
  await expect(form).toHaveCount(0);
  await expect(view).toBeVisible();
  await expect(view.locator(".pull-view-title")).toHaveText("Le panneau des stashs clignote au survol");

  // Supprimer : confirmé, puis la vue se ferme et l'issue quitte la liste.
  await view.getByRole("button", { name: "Supprimer…" }).click();
  await page.getByRole("alertdialog", { name: "Supprimer l’issue #13 ?" }).getByRole("button", { name: "Supprimer l’issue" }).click();
  await expect(view).toHaveCount(0);
  await expect(sidebar.getByRole("treeitem", { name: /^#13/ })).toHaveCount(0);
});

test("issues : supprimer sans en avoir le droit dit pourquoi", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  await sidebar.getByRole("treeitem", { name: /^#12/ }).click();
  const view = page.getByRole("region", { name: /^Issue #12 / });
  await view.getByRole("button", { name: "Supprimer…" }).click();
  await page.getByRole("alertdialog", { name: "Supprimer l’issue #12 ?" }).getByRole("button", { name: "Supprimer l’issue" }).click();
  await expect(view.getByRole("alert")).toContainText("n’a pas le droit de supprimer cette issue");
  await expect(view).toBeVisible();
});

test("issues : la branche d'une issue est liée, et sa PR / MR la ferme", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  await sidebar.getByRole("treeitem", { name: /^#12/ }).click();
  const view = page.getByRole("region", { name: /^Issue #12 / });
  await expect(view.getByRole("group", { name: "Travail lié :" })).toHaveCount(0);
  await view.getByRole("button", { name: "Créer une branche…" }).click();
  const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
  await dialog.getByRole("button", { name: "Créer" }).click();
  await expect(dialog).toHaveCount(0);

  // La branche créée apparaît dans le travail lié ; un clic la montre dans le graphe.
  const links = view.getByRole("group", { name: "Travail lié :" });
  await expect(links.getByRole("button", { name: /12-le-graphe-saute-au-rechargement/ })).toBeVisible();

  // Sa merge request propose « Closes #12 ».
  await page.keyboard.press("Control+p");
  await page.keyboard.type("Créer une PR");
  await page.keyboard.press("Enter");
  const pull = page.getByRole("dialog", { name: "Créer une merge request" });
  await expect(pull.getByRole("textbox", { name: "Description" })).toHaveValue(/Closes #12$/);
  await expect(pull).toContainText("Ferme l’issue #12 « Le graphe saute au rechargement » au merge.");
  // Rien de saisi à la main : Échap ferme sans confirmation.
  await page.keyboard.press("Escape");
  await expect(pull).toHaveCount(0);

  await links.getByRole("button", { name: /12-le-graphe-saute-au-rechargement/ }).click();
  await expect(view).toHaveCount(0);
});

test("issues : les fermées, à la demande", async ({ page }) => {
  await seed(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  const filters = sidebar.getByRole("group", { name: "Filtre des issues" });
  // Une case, pas un quatrième choix exclusif : elle s'ajoute à « Toutes / Les miennes / … ».
  const closed = filters.getByRole("checkbox", { name: "Fermées" });
  await expect(closed).not.toBeChecked();
  await closed.click();
  await expect(closed).toBeChecked();
  // Le compteur dit que la liste est filtrée (visible même section repliée).
  await expect(sidebar.getByRole("treeitem", { name: /^Issues/ }).locator(".section-filtered")).toBeVisible();
  await expect(sidebar.getByRole("treeitem", { name: /^#5/ })).toBeVisible();
  await expect(sidebar.getByRole("treeitem", { name: /^#12/ })).toHaveCount(0);
  // Fermées et me mentionnent : rien, et la liste le dit.
  await filters.getByRole("radio", { name: "Me mentionnent" }).click();
  await expect(sidebar.getByText(/^Aucune issue fermée ne vous mentionne dans son titre/)).toBeVisible();
  await closed.click();
  await expect(sidebar.getByRole("treeitem", { name: /^#9/ })).toBeVisible();
});

test("issues : préfixe des branches réglable", async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("gitgr.mock-state") ?? "{}");
    state.settings = { ...state.settings, issueBranchPrefix: "feature/" };
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await openNextRepo(page, "GitGR");
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  await sidebar.getByRole("treeitem", { name: /^#12/ }).click();
  await page.getByRole("region", { name: /^Issue #12 / }).getByRole("button", { name: "Créer une branche…" }).click();
  await expect(page.getByRole("dialog", { name: "Nouvelle branche" }).getByLabel("Nom de la branche")).toHaveValue("feature/12-le-graphe-saute-au-rechargement");
});
