import { expect, test } from "@playwright/test";
import { openNextRepo } from "./fixtures";

test("palette de commandes : Ctrl+P, recherche floue, raccourci affiché, checkout d'une branche", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await expect(page.locator(".branch-chip-label")).toHaveText("main");

  await page.keyboard.press("Control+p");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  const input = palette.getByRole("combobox");
  await expect(input).toBeFocused();
  // Sans recherche : rangées sous des en-têtes de groupe.
  await expect(palette.locator(".palette-head").first()).toHaveText("Dépôt");
  await input.fill("push");
  const first = palette.getByRole("option").first();
  await expect(first).toContainText("Push");
  await expect(first).toContainText("CtrlMajK");

  // Une branche locale : son checkout.
  await input.fill("checkout profils");
  await expect(palette.getByRole("option").first()).toContainText("Checkout : feature/profils");
  await input.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page.locator(".branch-chip-label")).toHaveText("feature/profils");

  // Grisée : dit pourquoi, la palette reste ouverte.
  await page.keyboard.press("Control+p");
  await input.fill("pop");
  await expect(palette.getByRole("option").first()).toHaveAttribute("aria-disabled", "true");
  // Raison sur la ligne active ; Entrée ne lance rien et la redit.
  await expect(palette.getByRole("option").first()).toContainText("Aucun stash à réappliquer.");
  await input.press("Enter");
  await expect(palette.getByRole("status")).toHaveText("Aucun stash à réappliquer.");
  await expect(palette).toBeVisible();

  // Aucun résultat : chercher le texte dans le graphe.
  await input.fill("zzqx");
  await expect(palette).toContainText("Aucune commande ne correspond.");
  await expect(palette.getByRole("option")).toHaveText(/Chercher « zzqx » dans le graphe/);
  await input.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page.locator(".graph-find-input")).toHaveValue("zzqx");
  await page.keyboard.press("Escape");
  // Ctrl+P ouvre, puis referme.
  await page.keyboard.press("Control+p");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Control+p");
  await expect(palette).toHaveCount(0);
});

test("palette : actions du commit sélectionné, dernières commandes en tête", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option").nth(1).click();

  await page.keyboard.press("Control+p");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  const input = palette.getByRole("combobox");
  await input.fill("revert");
  const revert = palette.getByRole("option").first();
  await expect(revert).toContainText("Revert");
  await expect(revert).toContainText(/Commit [0-9a-f]{7}/);

  // Lancer « Réglages » : elle revient en tête à la prochaine ouverture, sans recherche.
  await input.fill("réglages");
  await input.press("Enter");
  await expect(palette).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+p");
  await expect(palette.getByRole("option").first()).toContainText("Réglages");
});

test("palette : actions du fichier ouvert (blame depuis son diff)", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option").nth(1).click();
  await page.getByRole("complementary", { name: "Détails du commit" }).locator(".file-row").first().click();
  const diff = page.getByRole("region", { name: /^Diff de / });
  const name = (await diff.getAttribute("aria-label"))!.replace(/^Diff de /, "");

  await page.keyboard.press("Control+p");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  const input = palette.getByRole("combobox");
  await input.fill("blame");
  const blame = palette.getByRole("option").first();
  await expect(blame).toContainText(`Fichier ${name}`);
  await input.press("Enter");
  await expect(page.getByRole("region", { name: "Blame" })).toContainText(`Blame de ${name}`);

  // Depuis le blame : l'historique du même fichier.
  await page.keyboard.press("Control+p");
  await input.fill("historique du fichier");
  await expect(palette.getByRole("option").first()).toContainText(`Fichier ${name}`);
  await input.press("Enter");
  await expect(page.getByRole("region", { name: /^Historique/ })).toBeVisible();
});

test("palette : thème, branches récentes, commiter, revenir au graphe, fermer l'onglet", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  const input = palette.getByRole("combobox");
  const run = async (text: string, label: string | RegExp) => {
    await page.keyboard.press("Control+p");
    await input.fill(text);
    await expect(palette.getByRole("option").first()).toContainText(label);
    await input.press("Enter");
    await expect(palette).toHaveCount(0);
  };

  // Thème : les deux autres que celui en cours.
  await run("thème sombre", "Thème : Sombre");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await run("branches récentes", "Branches récentes");
  // Aucun checkout récent dans le dépôt simulé : le menu propose les branches locales.
  await expect(page.getByRole("menu", { name: "Branches récentes" })).toContainText("Branches locales");
  await page.keyboard.press("Escape");

  // Commiter : rien à commiter dans le dépôt simulé, la raison est dite.
  await page.keyboard.press("Control+p");
  await input.fill("commiter");
  await expect(palette.getByRole("option").first()).toContainText("Aucune modification à commiter.");
  await page.keyboard.press("Escape");

  // Revenir au graphe ferme la vue du centre.
  await page.keyboard.press("Control+p");
  await input.fill("reflog");
  await input.press("Enter");
  await expect(page.locator(".reflog-view, [aria-label^='Reflog']").first()).toBeVisible();
  await run("revenir au graphe", "Revenir au graphe");
  await expect(page.locator(".graph-scroll")).toBeFocused();

  await run("fermer l'onglet", "Fermer l’onglet");
  await expect(page.getByRole("tab", { name: "GitGR" })).toHaveCount(0);
});

test("palette : verdicts du bisect, nouveau worktree", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  const graph = page.getByRole("listbox", { name: "Historique des commits" });
  const banner = page.locator(".bisect-banner");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  const input = palette.getByRole("combobox");
  await graph.getByRole("option").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Bisect : marquer comme mauvais" }).click();
  await expect(banner).toBeVisible();
  await graph.getByRole("option").nth(12).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Bisect : marquer comme bon" }).click();
  await expect(banner).toContainText(/testez [0-9a-f]{7}/);
  const before = await banner.textContent();
  const sha = /testez ([0-9a-f]{7})/.exec(before ?? "")![1];

  await page.keyboard.press("Control+p");
  await input.fill("bisect bon");
  await palette.getByRole("option", { name: new RegExp(`^Bisect : marquer ${sha} comme bon`) }).click();
  await expect(banner).not.toHaveText(before!);

  await page.keyboard.press("Control+p");
  await input.fill("nouveau worktree");
  await expect(palette.getByRole("option").first()).toContainText("Nouveau worktree depuis");
  await input.press("Enter");
  await expect(page.getByRole("dialog", { name: "Nouveau worktree" }).or(page.getByRole("dialog").filter({ hasText: "worktree" })).first()).toBeVisible();
});

test("palette : alias git, lettres trouvées soulignées, actions destructives marquées", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await page.keyboard.press("Control+p");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  const input = palette.getByRole("combobox");

  // « co » : l'alias git du checkout met les checkout en tête, devant « Commiter… ».
  await input.fill("co");
  await expect(palette.getByRole("option").first()).toContainText("Checkout");
  // Lettres trouvées soulignées, le nom lu en entier.
  await input.fill("push");
  await expect(palette.getByRole("option").first().locator("mark.fuzzy-hit")).toHaveText("Push");
  await page.keyboard.press("Escape");

  // Reset d'un commit : destructif, en rouge et dit.
  await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option").nth(2).click();
  await page.keyboard.press("Control+p");
  await input.fill("reset");
  const reset = palette.getByRole("option").filter({ hasText: /^Reset/ }).first();
  await expect(reset).toHaveClass(/danger/);
  await expect(reset).toHaveAttribute("aria-description", /Action destructive/);
});

test("commit sélectionné : les actions rangées en sous-menu restent dans la palette", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option").nth(3).click();
  await page.keyboard.press("Control+p");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  for (const name of ["Nouveau tag ici…", "Créer un worktree…", "Exporter en .patch…", "Copier le lien GitGR", "Bisect : marquer comme mauvais", "Reset de main ici…"]) {
    await palette.getByRole("combobox").fill(name);
    await expect(palette.getByRole("option", { name }).first()).toBeVisible();
  }
});
