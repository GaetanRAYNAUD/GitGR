import { expect, test, type Page } from "@playwright/test";
import { openRepos, tab } from "./fixtures";

// Groupes de dépôts dans l'interface simulée : trois dépôts (GitGR, api-backend, dotfiles).

const tabs = (page: Page) => page.getByRole("tablist", { name: "Dépôts ouverts" });
const groupBar = (page: Page, name: string) => page.getByRole("tablist", { name: `Dépôts du groupe ${name}` });

async function groupFirstTwo(page: Page) {
  await openRepos(page, 3);
  // Clic droit sur GitGR › Ajouter au groupe › Nouveau groupe ; puis api-backend dans ce groupe.
  await tab(page, "GitGR").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ajouter au groupe" }).click();
  await page.getByRole("menuitem", { name: "Nouveau groupe" }).click();
  await tab(page, "api-backend").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ajouter au groupe" }).click();
  await page.getByRole("menuitemradio", { name: "Groupe", exact: true }).click();
}

test("groupes : un onglet pour le groupe, ses dépôts dans la deuxième barre, Alt+chiffre", async ({ page }) => {
  await page.goto("/");
  await groupFirstTwo(page);
  // Barre principale : le groupe (deux dépôts) et dotfiles.
  await expect(tabs(page).getByRole("tab")).toHaveCount(2);
  const group = tabs(page).getByRole("tab", { name: /^Groupe, groupe de 2 dépôts/ });
  await group.click();
  const bar = groupBar(page, "Groupe");
  await expect(bar.getByRole("tab")).toHaveCount(2);
  // Jamais consulté depuis sa création : le groupe s'ouvre sur son premier dépôt.
  await expect(bar.getByRole("tab", { selected: true })).toHaveText(/GitGR/);
  // Alt+2 : le deuxième dépôt du groupe ; Alt+Pg↓ : le suivant (on reboucle), Alt+Pg↑ : retour.
  await page.keyboard.press("Alt+2");
  await expect(bar.getByRole("tab", { selected: true })).toHaveText(/api-backend/);
  await page.keyboard.press("Alt+PageDown");
  await expect(bar.getByRole("tab", { selected: true })).toHaveText(/GitGR/);
  await page.keyboard.press("Alt+PageUp");
  await expect(bar.getByRole("tab", { selected: true })).toHaveText(/api-backend/);
  // Hors du groupe, la deuxième barre disparaît ; y revenir rouvre le dernier consulté.
  await tab(page, "dotfiles").click();
  await expect(bar).toHaveCount(0);
  await group.click();
  await expect(bar.getByRole("tab", { selected: true })).toHaveText(/api-backend/);
  // Ctrl+Tab : le groupe compte pour un onglet.
  await page.keyboard.press("Control+Tab");
  await expect(tab(page, "dotfiles")).toHaveAttribute("aria-selected", "true");

  // Renommer le groupe, puis le fermer : ses dépôts quittent la barre, le groupe reste à l'accueil.
  await group.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Renommer le groupe" }).click();
  await page.getByRole("textbox", { name: "Renommer le groupe" }).fill("Client X");
  await page.keyboard.press("Enter");
  const renamed = tabs(page).getByRole("tab", { name: /^Client X, groupe/ });
  await renamed.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Fermer le groupe" }).click();
  await expect(tabs(page).getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "Accueil" }).click();
  const row = page.getByRole("button", { name: /^Client X 2 dépôts/ });
  await expect(page.getByText("2 dépôts", { exact: false }).first()).toBeVisible();
  await page.getByRole("button", { name: "Déplier Client X" }).click();
  await expect(page.locator(".repo-row.in-group")).toHaveCount(2);
  // Ouvrir le groupe depuis l'accueil : son dernier dépôt consulté.
  await row.click();
  await expect(groupBar(page, "Client X").getByRole("tab", { selected: true })).toHaveText(/api-backend/);
  // Un seul dépôt chargé : l'autre reste dans la deuxième barre, ouvert au premier clic.
  await expect(tabs(page).getByRole("tab")).toHaveCount(2);
});

test("groupes : « + » ajoute un dépôt récent, un dépôt se retire du groupe", async ({ page }) => {
  await page.goto("/");
  await groupFirstTwo(page);
  await tabs(page).getByRole("tab", { name: /^Groupe, groupe/ }).click();
  const bar = groupBar(page, "Groupe");
  await page.getByRole("button", { name: "Ajouter un dépôt à Groupe" }).click();
  await page.getByRole("menuitem", { name: "dotfiles" }).click();
  await expect(bar.getByRole("tab")).toHaveCount(3);
  await expect(tabs(page).getByRole("tab")).toHaveCount(1);
  // Retirer : clic droit dans la deuxième barre.
  await bar.getByRole("tab", { name: /dotfiles/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Retirer du groupe Groupe" }).click();
  await expect(bar.getByRole("tab")).toHaveCount(2);
  await expect(tabs(page).getByRole("tab")).toHaveCount(2);
  // Défaire le groupe : les dépôts redeviennent des onglets séparés.
  await tabs(page).getByRole("tab", { name: /^Groupe, groupe/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Défaire le groupe" }).click();
  await expect(tabs(page).getByRole("tab")).toHaveCount(3);
});

test("groupes : lâcher un onglet sur le milieu d'un autre crée un groupe ; sur le bord, le déplace", async ({ page }) => {
  await page.goto("/");
  await openRepos(page, 3);
  const from = await tab(page, "dotfiles").boundingBox();
  const to = await tab(page, "GitGR").boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(from!.x + from!.width / 2 - 20, from!.y + from!.height / 2, { steps: 4 });
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 8 });
  await expect(page.locator(".tab.drop-into")).toHaveCount(1);
  await page.mouse.up();
  await expect(tabs(page).getByRole("tab")).toHaveCount(2);
  await expect(tabs(page).getByRole("tab", { name: /^Groupe, groupe de 2 dépôts/ })).toBeVisible();
});

test("groupes : un dernier dépôt introuvable cède la place aux autres du groupe", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const gitgr = "C:/Users/demo/Projects/GitGR";
    const state = {
      repos: [{ path: gitgr, name: "GitGR", lastOpened: 1 }],
      session: { openTabs: [], active: null },
      settings: { theme: "system", language: "system" },
      groups: [{ id: "g1", name: "Client X", repos: ["C:/Users/demo/disparu", gitgr], last: "C:/Users/demo/disparu" }],
    };
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await page.getByRole("button", { name: /^Client X 2 dépôts/ }).click();
  const bar = groupBar(page, "Client X");
  await expect(bar.getByRole("tab", { selected: true })).toHaveText(/GitGR/);
  await expect(bar.getByRole("tab", { name: /disparu/ })).toHaveClass(/missing/);
});
