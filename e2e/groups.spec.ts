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
  // Le nom du nouveau groupe s'ouvre en édition : Échap garde le nom par défaut.
  await expect(page.getByRole("textbox", { name: "Renommer le groupe" })).toBeFocused();
  await page.keyboard.press("Escape");
  await tab(page, "api-backend").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ajouter au groupe" }).click();
  await page.getByRole("menuitemradio", { name: "Groupe", exact: true }).click();
}

test("nouveau groupe : son nom s'ouvre en édition, sélectionné ; Entrée le valide", async ({ page }) => {
  await page.goto("/");
  await openRepos(page, 2);
  await tab(page, "GitGR").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ajouter au groupe" }).click();
  await page.getByRole("menuitem", { name: "Nouveau groupe" }).click();
  const field = page.getByRole("textbox", { name: "Renommer le groupe" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Groupe");
  // Nom par défaut sélectionné : la frappe le remplace.
  await page.keyboard.type("Client X");
  await page.keyboard.press("Enter");
  await expect(field).toHaveCount(0);
  await expect(tabs(page).getByRole("tab", { name: /^Client X, groupe de 1 dépôt/ })).toBeVisible();
});

test("nouveau groupe depuis l'accueil : la fenêtre « Renommer le groupe » s'ouvre", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const gitgr = "C:/Users/demo/Projects/GitGR";
    localStorage.setItem(
      "gitgr.mock-state",
      JSON.stringify({ repos: [{ path: gitgr, name: "GitGR", lastOpened: 1 }], session: { openTabs: [], active: null }, settings: { theme: "system", language: "system" } }),
    );
  });
  await page.reload();
  await page.getByRole("treeitem", { name: "GitGR" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ajouter au groupe" }).click();
  await page.getByRole("menuitem", { name: "Nouveau groupe" }).click();
  const dialog = page.getByRole("dialog", { name: "Renommer le groupe" });
  await expect(dialog.getByLabel("Nom")).toHaveValue("Groupe");
  await dialog.getByLabel("Nom").fill("Client Z");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("treeitem", { name: /^Client Z, 1 dépôt/ })).toBeVisible();
});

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
  const row = page.getByRole("treeitem", { name: /^Client X, 2 dépôts/ });
  await expect(page.getByText("2 dépôts", { exact: false }).first()).toBeVisible();
  await page.getByRole("button", { name: "Déplier Client X" }).click();
  await expect(page.locator(".wl-row.nested")).toHaveCount(2);
  // Ouvrir le groupe depuis l'accueil : son dernier dépôt consulté.
  await row.click();
  await expect(groupBar(page, "Client X").getByRole("tab", { selected: true })).toHaveText(/api-backend/);
  // Un seul dépôt chargé : l'autre reste dans la deuxième barre, ouvert au premier clic.
  await expect(tabs(page).getByRole("tab")).toHaveCount(2);
});

test("groupes : icône du groupe (clic droit sur son onglet), sans avatar de dépôt proposé", async ({ page }) => {
  await page.goto("/");
  await groupFirstTwo(page);
  const group = tabs(page).getByRole("tab", { name: /^Groupe, groupe de 2 dépôts/ });
  await group.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Icône…" }).click();
  const popover = page.getByRole("dialog", { name: "Icône de l’onglet Groupe" });
  await expect(popover.getByRole("button", { name: "Avatar du dépôt" })).toHaveCount(0);
  await popover.getByRole("button", { name: "Choisir une image…" }).click();
  await expect(tabs(page).locator(".tab-group .tab-icon img")).toBeVisible();
  // Les dépôts du groupe gardent leur pastille.
  await expect(groupBar(page, "Groupe").locator(".tab-icon")).toHaveCount(0);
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
  await page.getByRole("treeitem", { name: /^Client X, 2 dépôts/ }).click();
  const bar = groupBar(page, "Client X");
  await expect(bar.getByRole("tab", { selected: true })).toHaveText(/GitGR/);
  await expect(bar.getByRole("tab", { name: /disparu/ })).toHaveClass(/missing/);
});

test("groupes : réordonner les dépôts de la deuxième barre (clavier, menu, glisser)", async ({ page }) => {
  await page.goto("/");
  await groupFirstTwo(page);
  await tabs(page).getByRole("tab", { name: /^Groupe, groupe/ }).click();
  const bar = groupBar(page, "Groupe");
  const names = () => bar.getByRole("tab");
  await expect(names()).toHaveText([/GitGR/, /api-backend/]);
  // Ctrl+Maj+Pg↓ dans la barre : le dépôt qui a le focus avance (pas le groupe dans la barre principale).
  await bar.getByRole("tab", { name: /GitGR/ }).focus();
  await page.keyboard.press("Control+Shift+PageDown");
  await expect(names()).toHaveText([/api-backend/, /GitGR/]);
  await expect(bar.getByRole("tab", { name: /GitGR/ })).toBeFocused();
  await expect(tabs(page).getByRole("tab").first()).toHaveAccessibleName(/^Groupe, groupe/);
  // Menu : « Déplacer à gauche ».
  await bar.getByRole("tab", { name: /GitGR/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Déplacer à gauche" }).click();
  await expect(names()).toHaveText([/GitGR/, /api-backend/]);
  // Glisser GitGR après api-backend ; l'ordre est gardé au rechargement.
  const from = await bar.getByRole("tab", { name: /GitGR/ }).boundingBox();
  const to = await bar.getByRole("tab", { name: /api-backend/ }).boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width - 4, to!.y + to!.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(names()).toHaveText([/api-backend/, /GitGR/]);
  await page.reload();
  await tabs(page).getByRole("tab", { name: /^Groupe, groupe/ }).click();
  await expect(names()).toHaveText([/api-backend/, /GitGR/]);
});

test("groupes : ↓ / ↑ entre l'onglet du groupe et ses dépôts, « Défaire » s'annule", async ({ page }) => {
  await page.goto("/");
  await groupFirstTwo(page);
  const group = tabs(page).getByRole("tab", { name: /^Groupe, groupe/ });
  await group.click();
  await group.focus();
  await page.keyboard.press("ArrowDown");
  const bar = groupBar(page, "Groupe");
  await expect(bar.getByRole("tab", { selected: true })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(group).toBeFocused();
  // Alt+2 depuis la barre : le focus suit le dépôt affiché.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Alt+2");
  await expect(bar.getByRole("tab", { name: /api-backend/ })).toBeFocused();

  await group.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Défaire le groupe" }).click();
  await expect(tabs(page).getByRole("tab")).toHaveCount(3);
  await page.locator(".toast").getByRole("button", { name: "Annuler" }).click();
  await expect(tabs(page).getByRole("tab", { name: /^Groupe, groupe de 2 dépôts/ })).toBeVisible();
});

test("groupes à l'accueil : menu du groupe, dépôt introuvable à retirer", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const gitgr = "C:/Users/demo/Projects/GitGR";
    localStorage.setItem(
      "gitgr.mock-state",
      JSON.stringify({
        repos: [{ path: gitgr, name: "GitGR", lastOpened: 1 }],
        session: { openTabs: [], active: null },
        settings: { theme: "system", language: "system" },
        groups: [{ id: "g1", name: "Client X", repos: [gitgr, "C:/Users/demo/disparu"] }],
      }),
    );
  });
  await page.reload();
  const row = page.getByRole("treeitem", { name: /^Client X, 2 dépôts/ });
  // La liste se prend au clavier depuis la recherche ; → déplie le groupe.
  await page.getByRole("textbox", { name: "Rechercher un dépôt" }).press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  const lost = page.locator(".wl-row.wl-missing");
  await expect(lost).toContainText("Introuvable");
  await lost.getByRole("button", { name: "Retirer" }).click();
  await expect(page.getByRole("treeitem", { name: /^Client X, 1 dépôt/ })).toBeVisible();
  // Maj+F10 sur la ligne : le menu du groupe (renommer par une fenêtre).
  await page.getByRole("tree").focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Renommer le groupe" }).click();
  await page.getByRole("dialog").getByLabel("Nom").fill("Client Y");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("treeitem", { name: /^Client Y, 1 dépôt/ })).toBeVisible();
});

test("panneau de gauche : sections masquées d'un dépôt appliquées à l'autre du groupe, puis annulé", async ({ page }) => {
  await page.goto("/");
  await groupFirstTwo(page);
  const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
  const tags = sidebar.getByRole("treeitem", { name: /^Tags/ });
  const bar = groupBar(page, "Groupe");
  await tabs(page).getByRole("tab", { name: /^Groupe/ }).click();
  await bar.getByRole("tab", { name: "GitGR" }).click();
  await tags.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Masquer cette section" }).click();
  await expect(tags).toHaveCount(0);

  // Par dépôt : l'autre garde la sienne, jusqu'à ce qu'on l'applique.
  await bar.getByRole("tab", { name: "api-backend" }).click();
  await expect(tags).toBeVisible();
  await bar.getByRole("tab", { name: "GitGR" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Appliquer son panneau de gauche au groupe" }).click();
  await expect(tags).toHaveCount(0);
  await page.getByRole("button", { name: "Annuler", exact: true }).last().click();
  await expect(tags).toBeVisible();

  // Depuis le menu des sections aussi ; hors d'un groupe, l'entrée n'existe pas.
  await page.getByRole("button", { name: "Sections affichées" }).click();
  await page.getByRole("button", { name: "Appliquer aux autres dépôts du groupe" }).click();
  await expect(page.getByText("Panneau de gauche appliqué à l’autre dépôt de « Groupe ».")).toBeVisible();
  await tab(page, "dotfiles").click();
  await page.getByRole("button", { name: "Sections affichées" }).click();
  await expect(page.getByRole("dialog", { name: "Sections affichées" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Appliquer aux autres dépôts du groupe" })).toHaveCount(0);
});
