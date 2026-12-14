import { expect, test } from "@playwright/test";
import { openNextRepo } from "./fixtures";

const graph = (page: import("@playwright/test").Page) => page.getByRole("listbox", { name: "Historique des commits" });

test("rebase interactif : depuis un commit, actions au clavier, déplacement, renommage, lancé", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await expect(page.locator(".branch-chip-label")).toHaveText("main");
  // Ligne 4 du graphe simulé : trois commits de main (premiers parents) jusqu’à HEAD.
  await graph(page).getByRole("option").nth(4).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();

  const view = page.getByRole("region", { name: "Rebase interactif" });
  const list = view.getByRole("listbox", { name: "Commits à rejouer, du plus ancien au plus récent" });
  await expect(list).toBeFocused();
  const rows = list.getByRole("option");
  const n = await rows.count();
  expect(n).toBeGreaterThanOrEqual(2);
  await expect(view.getByRole("button", { name: "Lancer le rebase" })).toBeDisabled();
  await expect(view).toContainText("Rien n’a changé.");
  const first = (await rows.nth(0).getAttribute("aria-label"))!.split(", ")[0];

  // Le premier ne peut pas être réuni à un précédent.
  await page.keyboard.press("s");
  await expect(view).toContainText("Le premier commit gardé (de la plage ou d’une branche) ne peut pas être réuni à un précédent.");
  await page.keyboard.press("p");
  // Déplacé en bas (Alt+↓), puis le nouveau premier renommé.
  await page.keyboard.press("Alt+ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("aria-label", `${first}, Garder`);
  await page.keyboard.press("Home");
  await page.keyboard.press("r");
  await page.keyboard.press("Enter");
  const msg = view.getByRole("textbox").first();
  await expect(msg).toBeFocused();
  await msg.fill("Nouveau message");
  await page.keyboard.press("Escape");
  await expect(list).toBeFocused();
  await expect(view.locator(".rebase-summary")).toContainText(/déplacés? · 1 renommé/);

  await view.getByRole("button", { name: "Lancer le rebase" }).click();
  await expect(view).toHaveCount(0);
  await expect(page.getByText("Rebase de main terminé.")).toBeVisible();
});

test("rebase interactif : plusieurs commits choisis, une action pour tous ; identité dite", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").nth(4).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
  const view = page.getByRole("region", { name: "Rebase interactif" });
  const list = view.getByRole("listbox", { name: "Commits à rejouer, du plus ancien au plus récent" });
  await expect(list).toBeFocused();
  await expect(list).toHaveAttribute("aria-multiselectable", "true");
  const rows = list.getByRole("option");
  // L'identité avec laquelle les commits seront recréés, dite avant de lancer.
  await expect(view.locator(".rebase-as")).toHaveText("Recréés par Démo <demo@exemple.fr>, sans signature");

  // Maj+↓ : les deux premiers ; D les retire tous les deux.
  await page.keyboard.press("Shift+ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toHaveCount(2);
  await page.keyboard.press("d");
  await expect(rows.nth(0)).toHaveAttribute("aria-label", /, Retirer$/);
  await expect(rows.nth(1)).toHaveAttribute("aria-label", /, Retirer$/);
  // Suppr sur une sélection toute retirée : rendue.
  await page.keyboard.press("Delete");
  await expect(rows.nth(0)).toHaveAttribute("aria-label", /, Garder$/);
  // Bloc suivi déplacé d'un cran (Alt+↓) : il garde sa sélection.
  const [a, b] = [(await rows.nth(0).getAttribute("aria-label"))!, (await rows.nth(1).getAttribute("aria-label"))!];
  await page.keyboard.press("Alt+ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("aria-label", a);
  await expect(rows.nth(2)).toHaveAttribute("aria-label", b);
  await expect(list.getByRole("option", { selected: true })).toHaveCount(2);
  // ↑ seul : la sélection revient à une ligne ; Ctrl+clic en ajoute une.
  await page.keyboard.press("ArrowUp");
  await expect(list.getByRole("option", { selected: true })).toHaveCount(1);
  await rows.nth(0).locator(".rebase-subject").click({ modifiers: ["Control"] });
  await expect(list.getByRole("option", { selected: true })).toHaveCount(2);
});

test("rebase interactif de la branche courante sur une autre, depuis le menu de celle-ci", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
  await locals.getByRole("treeitem", { name: /^graph-rendering/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rebase interactif de main ici…" }).click();
  await expect(page.getByRole("region", { name: "Rebase interactif" })).toContainText("Rebase interactif de main sur feature/graph-rendering");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Rebase interactif" })).toHaveCount(0);
});

test("rebase interactif : le message du commit réuni se voit et se modifie", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").nth(4).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
  const view = page.getByRole("region", { name: "Rebase interactif" });
  const list = view.getByRole("listbox");
  await expect(list).toBeFocused();
  // Le deuxième réuni dans le premier : le message proposé est celui des deux.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("s");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  const msg = view.getByRole("textbox", { name: /^Message du commit réuni/ });
  await expect(msg).toBeFocused();
  const proposed = await msg.inputValue();
  expect(proposed.split("\n\n").length).toBeGreaterThanOrEqual(2);
  await msg.fill("Les deux ensemble");
  await view.getByRole("button", { name: "Reprendre le message proposé" }).click();
  await expect(msg).toHaveValue(proposed);
  await msg.fill("Les deux ensemble");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText("Rebase de main terminé.")).toBeVisible();
  const steps = await page.evaluate(() => (window as unknown as { __mockRebases: { steps: { action: string; message: string | null }[] }[] }).__mockRebases.at(-1)!.steps);
  expect(steps[0]).toMatchObject({ action: "pick", message: "Les deux ensemble" });
  expect(steps[1]).toMatchObject({ action: "squash", message: null });
});

test("rebase interactif : une ligne glissée à la souris change de place, Échap rend l'ordre", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").nth(4).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
  const view = page.getByRole("region", { name: "Rebase interactif" });
  const rows = view.getByRole("listbox", { name: "Commits à rejouer, du plus ancien au plus récent" }).getByRole("option");
  const first = (await rows.nth(0).getAttribute("aria-label"))!;
  const second = (await rows.nth(1).getAttribute("aria-label"))!;

  await rows.nth(0).locator(".rebase-grip").dragTo(rows.nth(1));
  await expect(rows.nth(0)).toHaveAttribute("aria-label", second);
  await expect(rows.nth(1)).toHaveAttribute("aria-label", first);

  // Échap pendant le glisser : l'ordre d'avant revient.
  const box = (await rows.nth(0).locator(".rebase-grip").boundingBox())!;
  const to = (await rows.nth(1).boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 5 });
  await expect(rows.nth(0)).toHaveAttribute("aria-label", first);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(rows.nth(0)).toHaveAttribute("aria-label", second);
});
test("rebase interactif d'une plage avec des merges : branche en retrait, merge gardé, déplacement limité à sa branche", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  // Ligne 7 du graphe simulé : sous le merge de feature/sujet-79.
  await graph(page).getByRole("option").nth(7).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rebase interactif à partir d’ici…" }).click();
  const view = page.getByRole("region", { name: "Rebase interactif" });
  const list = view.getByRole("listbox", { name: "Commits à rejouer, du plus ancien au plus récent" });
  await expect(list).toBeFocused();
  await expect(view).toContainText("Plage avec des merges : ils sont gardés, avec la forme des branches.");
  const merge = list.getByRole("option", { name: /^Merge branch 'feature\/sujet-79', Garder$/ });
  await expect(merge).toHaveAccessibleDescription(/^merge, /);
  const side = list.locator(".rebase-row.side");
  const n = await side.count();
  expect(n).toBeGreaterThanOrEqual(1);
  await expect(side.first()).toHaveAccessibleDescription(/dans la branche mergée par 4975832/);

  // Le merge : garder ou renommer seulement.
  await merge.click();
  await page.keyboard.press("s");
  await expect(view.getByRole("status").filter({ hasText: "Un merge se garde ou se renomme seulement." })).toBeVisible();
  await expect(merge).toHaveAttribute("aria-label", /, Garder$/);
  await view.locator("#" + (await merge.getAttribute("id"))!).getByRole("button").click();
  await expect(page.getByRole("menuitemradio")).toHaveCount(2);
  await page.keyboard.press("Escape");

  // Le dernier commit de la branche ne passe pas sous le merge.
  await side.last().click();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(view.getByRole("status").filter({ hasText: "Un commit ne quitte pas sa branche" })).toBeVisible();
  await page.keyboard.press("r");
  await page.keyboard.press("Enter");
  await view.getByRole("textbox").first().fill("Commit de la branche renommé");
  await page.keyboard.press("Escape");
  await view.getByRole("button", { name: "Lancer le rebase" }).click();
  await expect(page.getByText("Rebase de main terminé.")).toBeVisible();
});
