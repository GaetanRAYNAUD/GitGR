import { expect, test } from "@playwright/test";

test("F1 : la liste des raccourcis, groupée par zone, avec une recherche", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("F1");
  const section = page.getByRole("region", { name: "Raccourcis clavier" });
  await expect(section.getByRole("heading", { name: "Barre d’outils du dépôt" })).toBeVisible();
  await expect(section.getByRole("row", { name: /Push/ })).toContainText("CtrlMajK");

  const search = section.getByRole("searchbox", { name: "Chercher un raccourci (action ou touche)" });
  // F1 : le focus est dans la recherche.
  await expect(search).toBeFocused();
  await search.fill("ctrl+maj+k");
  await expect(section.getByRole("row")).toHaveCount(1);
  await search.fill("ctrl maj k");
  await expect(section.getByRole("row")).toHaveCount(1);
  await search.fill("zzz");
  await expect(section).toContainText("Aucun raccourci ne correspond.");
  // Échap vide d'abord la recherche, puis ferme les réglages.
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(section.getByRole("row").first()).toBeVisible();
});

test("raccourcis modifiables : refus d'une combinaison prise, nouvelle combinaison active, rétablir", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("F1");
  const section = page.getByRole("region", { name: "Raccourcis clavier" });
  const row = section.getByRole("row", { name: /Palette de commandes/ });
  await row.getByRole("button", { name: "Modifier le raccourci de « Palette de commandes »" }).click();
  const capture = row.getByRole("button", { name: /Appuyez sur la combinaison/ });
  await expect(capture).toBeFocused();
  // Prise par Push, puis sans Ctrl ni Alt : refusées, avec leur raison.
  await page.keyboard.press("Control+Shift+K");
  await expect(row.getByRole("alert")).toContainText("déjà le raccourci de « Push »");
  await page.keyboard.press("Shift+M");
  await expect(row.getByRole("alert")).toContainText("gênerait la saisie");
  await page.keyboard.press("Control+Alt+M");
  await expect(row).toContainText("modifié");
  await expect(row).toContainText("CtrlAltM");
  await expect(row.getByRole("button", { name: /^Modifier le raccourci/ })).toBeFocused();

  // La nouvelle combinaison ouvre la palette ; l'ancienne ne fait plus rien.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+p");
  await expect(page.getByRole("dialog", { name: "Palette de commandes" })).toHaveCount(0);
  await page.keyboard.press("Control+Alt+m");
  await expect(page.getByRole("dialog", { name: "Palette de commandes" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Rétablir : Ctrl+P à nouveau.
  await page.keyboard.press("F1");
  await section.getByRole("button", { name: "Rétablir tous les raccourcis" }).click();
  await expect(section.getByRole("row", { name: /Palette de commandes/ })).toContainText("CtrlP");
});
