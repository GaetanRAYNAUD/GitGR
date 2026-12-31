// Liens GitGR (`gitgr://open/…`) dans la vraie app : lancée par un lien, elle retrouve le dépôt
// d'après son remote et montre le commit ; un dépôt absent propose de le cloner.

import { expect, git, launchApp, test } from "./app";

test("lancée par le lien d'un commit : le dépôt du remote s'ouvre, le commit sélectionné", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "remote", "add", "gh", "https://github.com/Demo/Lien.git");
  sandbox.commit(mine, "b.txt", "b\n", "commit visé");
  const sha = git(mine, "rev-parse", "HEAD");
  sandbox.commit(mine, "c.txt", "c\n", "commit suivant");

  const app = await launchApp(sandbox, [mine], {}, {}, [`gitgr://open/github/github.com/demo/lien/-/commit/${sha}`]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await expect(graph.getByRole("option", { name: /commit visé/ })).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    // Le menu du commit donne le lien à partager (page du site).
    await graph.getByRole("option", { name: /commit suivant/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
    await expect(page.getByRole("menuitem", { name: "Copier le lien GitGR" })).toBeVisible();
  } finally {
    await app.close();
  }
});

test("lien d'un dépôt absent : « Cloner… » ouvre le clonage avec son adresse", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const app = await launchApp(sandbox, [mine], {}, {}, ["gitgr://open/gitlab/gitlab.com/groupe/sous/absent/-/pull/3"]);
  try {
    const { page } = app;
    await expect(page.getByText("Le dépôt gitlab.com/groupe/sous/absent n’est pas dans GitGR.")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Cloner…" }).click();
    const dialog = page.getByRole("dialog", { name: /Cloner/ });
    await expect(dialog.getByRole("textbox").first()).toHaveValue("https://gitlab.com/groupe/sous/absent.git");
  } finally {
    await app.close();
  }
});
