import { expect, test } from "@playwright/test";
import { openRepos } from "./fixtures";

test("F1 : la liste des raccourcis, groupée par zone, avec une recherche", async ({ page }) => {
  await page.goto("/");
  // Accueil affiché : l'app écoute le clavier (F1 pressée plus tôt serait perdue).
  await expect(page.getByRole("heading", { name: "Dépôts", level: 1 })).toBeVisible();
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
  // Accueil affiché : l'app écoute le clavier (F1 pressée plus tôt serait perdue).
  await expect(page.getByRole("heading", { name: "Dépôts", level: 1 })).toBeVisible();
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
  // Confirmé d'abord (plusieurs raccourcis peuvent être perdus d'un coup).
  await page.getByRole("alertdialog").getByRole("button", { name: "Rétablir", exact: true }).click();
  await expect(section.getByRole("row", { name: /Palette de commandes/ })).toContainText("CtrlP");
  await expect(section.getByRole("searchbox")).toBeFocused();
});

test("raccourcis des zones modifiables : Chercher dans le graphe et Commiter suivent la combinaison choisie", async ({ page }) => {
  await page.goto("/");
  await openRepos(page, 2);
  await page.getByRole("button", { name: "Réglages" }).click();
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Raccourcis clavier" }).click();
  const section = page.getByRole("region", { name: "Raccourcis clavier" });

  const change = async (name: string, combo: string) => {
    const row = section.getByRole("row", { name: new RegExp(`^${name}`) });
    await row.getByRole("button", { name: `Modifier le raccourci de « ${name} »` }).click();
    await page.keyboard.press(combo);
    await expect(row).toContainText("modifié");
    return row;
  };
  // Dans une zone : refus de ce que la zone prend déjà (Ctrl+A : tout sélectionner).
  const commitRow = section.getByRole("row", { name: /^Commiter/ });
  await commitRow.getByRole("button", { name: "Modifier le raccourci de « Commiter »" }).click();
  await page.keyboard.press("Control+a");
  await expect(commitRow.getByRole("alert")).toContainText("déjà le raccourci de « Tout sélectionner »");
  await page.keyboard.press("Escape");
  await change("Commiter", "Control+Alt+Enter");
  await change("Chercher dans le graphe", "Control+Alt+F");
  await page.getByRole("button", { name: "Réglages" }).click();

  // Aide du commit : la nouvelle combinaison.
  const panel = page.getByRole("complementary", { name: "Modifications en cours" });
  await panel.getByPlaceholder("Résumé").fill("feat: x");
  const commit = panel.getByRole("button", { name: /^Commiter/ });
  await expect(commit).toHaveAccessibleDescription("Ctrl+Alt+Entrée pour commiter.");
  await expect(commit).toHaveAttribute("aria-keyshortcuts", "Control+Alt+Enter");

  // Graphe : Ctrl+F ne fait plus rien, Ctrl+Alt+F ouvre la recherche.
  const graph = page.getByRole("listbox", { name: "Historique des commits" });
  await graph.getByRole("option").first().click();
  const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
  await page.keyboard.press("Control+f");
  await expect(bar).toHaveCount(0);
  await page.keyboard.press("Control+Alt+f");
  await expect(bar.getByRole("textbox")).toBeFocused();
});

test("combinaison prise par un autre raccourci modifiable : Entrée échange les deux", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dépôts", level: 1 })).toBeVisible();
  await page.keyboard.press("F1");
  const section = page.getByRole("region", { name: "Raccourcis clavier" });
  const push = section.getByRole("row", { name: /^Push/ });
  await push.getByRole("button", { name: "Modifier le raccourci de « Push »" }).click();
  // La combinaison actuelle reste affichée pendant la saisie.
  await expect(push).toContainText("actuel :");
  await page.keyboard.press("Control+Shift+L");
  await expect(push.getByRole("alert")).toContainText("Entrée : échanger les deux");
  await page.keyboard.press("Enter");
  await expect(push).toContainText("CtrlMajL");
  await expect(section.getByRole("row", { name: /^Pull/ })).toContainText("CtrlMajK");
  await expect(push.getByRole("button", { name: "Modifier le raccourci de « Push »" })).toBeFocused();
});
