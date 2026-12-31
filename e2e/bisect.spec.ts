import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

// Bisect simulé (src/lib/mockBranches.ts) : la plage est calculée sur l'historique simulé.

const graph = (page: Page) => page.getByRole("listbox", { name: "Historique des commits" });
const banner = (page: Page) => page.locator(".bisect-banner");

test("bisect : un mauvais, un bon, des verdicts jusqu'au premier mauvais commit, puis Terminer", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await expect(page.locator(".branch-chip-label")).toHaveText("main");

  await graph(page).getByRole("option").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Bisect : marquer comme mauvais" }).click();
  await expect(banner(page)).toContainText("marquez un commit bon");
  await expect(graph(page).locator(".bisect-mark.bad")).toHaveText("mauvais");

  await graph(page).getByRole("option").nth(12).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Bisect : marquer comme bon" }).click();
  await expect(banner(page)).toContainText(/testez [0-9a-f]{7} \(extrait\)/);
  await expect(page.locator(".branch-chip-label")).toHaveText(/^détachée à [0-9a-f]{7}$/);
  await expect(graph(page).locator(".bisect-mark.current")).toHaveCount(1);
  await expect(graph(page).locator(".commit-row.dim").first()).toBeVisible();
  // Les commits marqués, dans le bandeau : un clic va au commit.
  const marks = banner(page).getByRole("group", { name: "Commits marqués" });
  await expect(marks.getByRole("button")).toHaveText([/^mauvais [0-9a-f]{7}$/, /^bon [0-9a-f]{7}$/]);
  await graph(page).getByRole("option").first().click();
  await marks.getByRole("button", { name: /^bon / }).click();
  await expect(graph(page).getByRole("option", { selected: true }).locator(".bisect-mark.good")).toHaveCount(1);

  // Au clavier : Alt+G marque bon le commit à tester (comme le bouton, qui le dit).
  await expect(banner(page).getByRole("button", { name: "Bon", exact: true })).toHaveAttribute("aria-keyshortcuts", "Alt+G");
  const before = await banner(page).textContent();
  await graph(page).focus();
  await page.keyboard.press("Alt+g");
  await expect(banner(page)).not.toHaveText(before ?? "");
  // Toujours « Bon » : le mauvais connu finit par être le premier.
  for (let i = 0; i < 8 && !(await banner(page).textContent())?.includes("terminé"); i++) {
    await banner(page).getByRole("button", { name: "Bon", exact: true }).click();
    await expect(banner(page).getByRole("button", { name: /^(Arrêter|Terminer)$/ })).toBeEnabled();
  }
  await expect(banner(page)).toContainText("est le premier mauvais commit");
  await expect(graph(page).locator(".bisect-mark.firstBad")).toHaveText("premier mauvais");

  await banner(page).getByRole("button", { name: "Terminer" }).click();
  await expect(banner(page)).toHaveCount(0);
  // Le bandeau parti, le focus revient au graphe.
  await expect(graph(page)).toBeFocused();
  await expect(page.locator(".branch-chip-label")).toHaveText("main");
  await expect(graph(page).locator(".bisect-mark")).toHaveCount(0);
});

test("bisect avec vos termes : avant / après le changement à la place de bon / mauvais", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Bisect avec vos termes" }).hover();
  await page.getByRole("menuitem", { name: "Ce commit est après le changement…" }).click();
  const dialog = page.getByRole("dialog", { name: "Bisect avec vos termes" });
  // Un nom réservé par git est refusé avant d'aller plus loin.
  await dialog.getByLabel("Avant le changement").fill("run");
  await expect(dialog).toContainText("« run » est réservé par Git");
  await dialog.getByLabel("Avant le changement").fill("lent");
  await dialog.getByLabel("Après le changement").fill("rapide");
  await dialog.getByRole("button", { name: "Commencer" }).click();
  await expect(banner(page)).toContainText("marquez un commit plus ancien comme « lent »");
  await expect(graph(page).locator(".bisect-mark.bad")).toHaveText("rapide");

  await graph(page).getByRole("option").nth(12).click({ button: "right" });
  // Bisect commencé : les termes à la place de bon / mauvais, plus de « vos termes ».
  await expect(page.getByRole("menuitem", { name: "Bisect avec vos termes" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Bisect : marquer comme « lent »" }).click();
  await expect(banner(page).getByRole("button", { name: "Lent", exact: true })).toBeVisible();
  for (let i = 0; i < 8 && !(await banner(page).textContent())?.includes("terminé"); i++) {
    await banner(page).getByRole("button", { name: "Lent", exact: true }).click();
    await expect(banner(page).getByRole("button", { name: /^(Arrêter|Terminer)$/ })).toBeEnabled();
  }
  await expect(banner(page)).toContainText("est le premier commit « rapide »");
  await expect(graph(page).locator(".bisect-mark.firstBad")).toHaveText("premier « rapide »");
  await banner(page).getByRole("button", { name: "Terminer" }).click();
  await expect(banner(page)).toHaveCount(0);
});

test("bisect automatique : commande de test, arrêt avec la sortie, puis premier mauvais commit", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Bisect : marquer comme mauvais" }).click();
  await expect(banner(page)).toBeVisible();
  await graph(page).getByRole("option").nth(12).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Bisect : marquer comme bon" }).click();
  await expect(banner(page)).toContainText(/testez [0-9a-f]{7}/);

  // Commande introuvable : git s'arrête, la sortie est montrée.
  await banner(page).getByRole("button", { name: "Automatique…" }).click();
  let dialog = page.getByRole("dialog", { name: "Bisect automatique" });
  await dialog.getByLabel("Commande de test").fill("introuvable --test");
  await dialog.getByRole("button", { name: "Lancer" }).click();
  const stopped = page.getByRole("alertdialog", { name: "Bisect automatique arrêté" }).or(page.getByRole("dialog", { name: "Bisect automatique arrêté" }));
  await expect(stopped.locator(".dialog-output")).toContainText("command not found");
  await stopped.getByRole("button", { name: "Fermer" }).click();

  // Une commande longue : sa sortie arrive en direct (dépliable), « Interrompre » l'arrête et
  // le bisect reprend à la main.
  await banner(page).getByRole("button", { name: "Automatique…" }).click();
  dialog = page.getByRole("dialog", { name: "Bisect automatique" });
  await dialog.getByLabel("Commande de test").fill("sleep 60");
  await dialog.getByRole("button", { name: "Lancer" }).click();
  await expect(banner(page)).toContainText("« sleep 60 » en cours");
  await expect(banner(page).locator(".bisect-last")).toHaveText(/essai \d+/);
  await banner(page).getByRole("button", { name: "Sortie" }).click();
  await expect(banner(page).getByRole("button", { name: "Sortie" })).toHaveAttribute("aria-expanded", "true");
  const log = page.getByRole("log", { name: "Sortie de « sleep 60 »" });
  await expect(log).toContainText("essai 3");
  await banner(page).getByRole("button", { name: "Interrompre" }).click();
  await expect(page.getByText("Bisect automatique interrompu.", { exact: false })).toBeVisible();
  await expect(log).toHaveCount(0);
  await expect(banner(page)).toContainText(/testez [0-9a-f]{7}/);

  // La commande précédente est reprise ; une qui marche va jusqu'au bout.
  await banner(page).getByRole("button", { name: "Automatique…" }).click();
  dialog = page.getByRole("dialog", { name: "Bisect automatique" });
  await expect(dialog.getByLabel("Commande de test")).toHaveValue("sleep 60");
  await dialog.getByLabel("Commande de test").fill("npm test");
  await dialog.getByRole("button", { name: "Lancer" }).click();
  await expect(banner(page)).toContainText("est le premier mauvais commit");
});
