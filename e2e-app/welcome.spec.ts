// Accueil dans la vraie app : état des dépôts récents et fetch espacé de ceux qui ne sont pas
// en onglet.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

test("accueil : un dépôt récent pas en onglet est récupéré en arrière-plan, son retard s'affiche", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  // Un commit poussé d'ailleurs : `mine` ne le voit qu'après un fetch.
  const other = sandbox.clone("other");
  sandbox.commit(other, "b.txt", "b\n", "ailleurs");
  git(other, "push", "-q");

  const app = await launchApp(sandbox, [mine], {
    session: { openTabs: [], active: null },
    settings: { theme: "dark", language: "fr", autoFetchMinutes: 10 },
  });
  try {
    const { page } = app;
    const row = page.getByRole("treeitem", { name: "mine" });
    await expect(row).toContainText("main");
    await expect(row).not.toContainText("↓");
    // Premier passage quelques secondes après l'affichage de l'accueil.
    await expect(row).toContainText("↓1", { timeout: 20_000 });
    expect(git(mine, "rev-parse", "origin/main")).toBe(git(other, "rev-parse", "HEAD"));
  } finally {
    await app.close();
  }
});

test("groupes : un onglet pour le groupe, ses dépôts chargés au premier clic, état enregistré", async ({ sandbox }) => {
  const front = sandbox.clone("front");
  const back = sandbox.clone("back");
  const [f, b] = [sandbox.top(front), sandbox.top(back)];
  const app = await launchApp(sandbox, [front], {
    groups: [{ id: "g1", name: "Client X", repos: [f, b] }],
    repos: [
      { path: f, name: "front", lastOpened: 2 },
      { path: b, name: "back", lastOpened: 1 },
    ],
  });
  try {
    const { page } = app;
    const tabs = page.getByRole("tablist", { name: "Dépôts ouverts" });
    await expect(tabs.getByRole("tab")).toHaveCount(1);
    await expect(tabs.getByRole("tab", { name: /^Client X, groupe de 2 dépôts/ })).toHaveAttribute("aria-selected", "true");
    const bar = page.getByRole("tablist", { name: "Dépôts du groupe Client X" });
    await expect(bar.getByRole("tab")).toHaveCount(2);
    // back n'est pas encore chargé : Alt+2 l'ouvre, dans le groupe.
    await page.keyboard.press("Alt+2");
    await expect(bar.getByRole("tab", { selected: true })).toHaveText(/back/);
    await expect(page.getByRole("listbox", { name: "Historique des commits" })).toBeVisible();
    await expect(tabs.getByRole("tab")).toHaveCount(1);
    // Dernier dépôt consulté et onglets ouverts : enregistrés par le backend.
    await expect
      .poll(() => {
        const state = JSON.parse(readFileSync(join(sandbox.root, "config", "state.json"), "utf8"));
        return [state.groups?.[0]?.last, state.session.openTabs.length];
      })
      .toEqual([b, 2]);
  } finally {
    await app.close();
  }
});

test("dossier qui n'est pas un dépôt : ses sous-dossiers qui en sont s'ouvrent dans un groupe à son nom", async ({ sandbox }) => {
  const api = sandbox.clone("projets/api");
  const site = sandbox.clone("projets/clients/site");
  sandbox.clone("projets/node_modules/paquet");
  const folder = join(sandbox.root, "projets");
  const app = await launchApp(sandbox, [], {
    repos: [{ path: folder, name: "projets", lastOpened: 1 }],
    session: { openTabs: [], active: null },
  });
  try {
    const { page } = app;
    await page.getByRole("treeitem", { name: "projets" }).click();
    const dialog = page.getByRole("dialog", { name: "« projets » n’est pas un dépôt Git" });
    await expect(dialog).toBeVisible();
    // Les deux dépôts, cochés d'office ; rien sous node_modules.
    await expect(dialog.getByRole("checkbox", { name: "api" })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "clients/site" })).toBeChecked();
    await expect(dialog.getByRole("checkbox")).toHaveCount(3);
    await dialog.getByRole("button", { name: "Ouvrir" }).click();
    const tabs = page.getByRole("tablist", { name: "Dépôts ouverts" });
    await expect(tabs.getByRole("tab", { name: /^projets, groupe de 2 dépôts/ })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect
      .poll(() => JSON.parse(readFileSync(join(sandbox.root, "config", "state.json"), "utf8")).groups?.[0]?.repos)
      .toEqual([sandbox.top(api), sandbox.top(site)]);
  } finally {
    await app.close();
  }
});

test("icône d'onglet : image copiée dans le dossier de GitGR, gardée sans l'original, retirée puis effacée", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const top = sandbox.top(mine);
  // L'image d'origine, comme dans un dossier Téléchargements.
  const downloads = join(sandbox.root, "Téléchargements");
  mkdirSync(downloads, { recursive: true });
  const original = join(downloads, "logo.png");
  writeFileSync(original, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const config = join(sandbox.root, "config");
  const state = () => JSON.parse(readFileSync(join(config, "state.json"), "utf8")) as { repos: { path: string; icon?: string }[] };

  let app = await launchApp(sandbox, [mine]);
  let icon = "";
  try {
    const { page } = app;
    // La fenêtre « Ouvrir » du système ne se pilote pas : le fichier est donné à l'app.
    await page.evaluate((file) => ((window as unknown as { __gitgrPickImage: string }).__gitgrPickImage = file), original);
    await page.getByRole("tab").filter({ hasText: "mine" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Icône…" }).click();
    const dialog = page.getByRole("dialog", { name: "Icône de l’onglet mine" });
    await dialog.getByRole("button", { name: "Choisir une image…" }).click();
    await expect(page.locator(".tab.on .tab-icon img")).toBeVisible();
    await expect.poll(() => state().repos[0].icon ?? "").toMatch(/^[0-9a-f]{16}\.png$/);
    icon = state().repos[0].icon!;
    expect(existsSync(join(config, "icons", icon))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  } finally {
    await app.close();
  }

  // L'original supprimé : l'icône reste, lue dans le dossier de GitGR.
  rmSync(original);
  app = await launchApp(sandbox, [mine], { repos: [{ path: top, name: "mine", lastOpened: 1, icon }] });
  try {
    const { page } = app;
    await expect(page.locator(".tab.on .tab-icon img")).toBeVisible();
    await page.getByRole("tab").filter({ hasText: "mine" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Icône…" }).click();
    await page.getByRole("dialog", { name: "Icône de l’onglet mine" }).getByRole("button", { name: "Retirer l’icône" }).click();
    await expect(page.locator(".tab.on .tab-dot.dot")).toBeVisible();
    // Plus utilisée par personne : effacée du dossier de GitGR.
    await expect.poll(() => existsSync(join(config, "icons", icon))).toBe(false);
    expect(state().repos[0].icon).toBeUndefined();
  } finally {
    await app.close();
  }
});

test("Initialiser : un dossier neuf devient un dépôt sur la branche choisie, ouvert dans un onglet", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const folder = join(sandbox.root, "neuf", "projet");
  const app = await launchApp(sandbox, [mine], { session: { openTabs: [], active: null } });
  try {
    const { page } = app;
    await page.getByRole("button", { name: "Initialiser" }).click();
    const dialog = page.getByRole("dialog", { name: "Initialiser un dépôt" });
    await dialog.getByRole("textbox", { name: "Dossier" }).fill(folder);
    await dialog.getByRole("textbox", { name: "Branche initiale" }).fill("trunk");
    await dialog.getByRole("button", { name: "Créer le dépôt" }).click();
    await expect(dialog).toBeHidden();
    const tabs = page.getByRole("tablist", { name: "Dépôts ouverts" });
    await expect(tabs.getByRole("tab", { name: /^projet/ })).toHaveAttribute("aria-selected", "true");
    expect(git(folder, "symbolic-ref", "--short", "HEAD")).toBe("trunk");

    // Un dossier qui est déjà un dépôt : refusé, la fenêtre reste ouverte.
    await page.getByRole("button", { name: "Accueil" }).click();
    await page.getByRole("button", { name: "Initialiser" }).click();
    await dialog.getByRole("textbox", { name: "Dossier" }).fill(sandbox.top(mine));
    await dialog.getByRole("button", { name: "Créer le dépôt" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Ce dossier est déjà un dépôt Git : ouvrez-le plutôt.");
  } finally {
    await app.close();
  }
});
