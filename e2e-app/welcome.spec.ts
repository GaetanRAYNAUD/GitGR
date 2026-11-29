// Accueil dans la vraie app : état des dépôts récents et fetch espacé de ceux qui ne sont pas
// en onglet.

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
