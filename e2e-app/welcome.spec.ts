// Accueil dans la vraie app : état des dépôts récents et fetch espacé de ceux qui ne sont pas
// en onglet.

import { readFileSync } from "node:fs";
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
    const row = page.getByRole("button", { name: /^mine / });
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
