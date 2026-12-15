import { expect, test, type Page } from "@playwright/test";
import { openNextRepo, openRepos } from "./fixtures";

// Barre d'outils du dépôt : une tabulation, flèches, raccourcis Ctrl+Maj+lettre, et des
// actions impossibles qui restent focalisables et disent pourquoi.

const bar = (page: Page) => page.getByRole("toolbar", { name: "Actions du dépôt" });
const graph = (page: Page) => page.getByRole("listbox", { name: "Historique des commits" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
});

test("une seule tabulation, flèches d'un outil à l'autre, noms avec les compteurs", async ({ page }) => {
  await expect(bar(page).locator('button[tabindex="0"]')).toHaveCount(1);
  // Push porte le nombre de commits à pousser dans son nom.
  await expect(bar(page).getByRole("button", { name: "Push, 1 commit à pusher" })).toBeVisible();
  // Grisé mais focalisable, avec sa raison.
  const pop = bar(page).getByRole("button", { name: "Pop" });
  await expect(pop).toHaveAttribute("aria-disabled", "true");
  await expect(pop).toHaveAttribute("aria-description", "Aucun stash");

  await bar(page).locator('button[tabindex="0"]').focus();
  await page.keyboard.press("End");
  await expect(bar(page).getByRole("button", { name: "Actualiser" })).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(bar(page).getByRole("button", { name: /^Pull/ })).toBeFocused();
  // Le dernier outil focalisé garde l'arrêt de tabulation.
  await expect(bar(page).getByRole("button", { name: /^Pull/ })).toHaveAttribute("tabindex", "0");

  // Le menu du mode de pull dit qu'il est ouvert.
  const chevron = bar(page).getByRole("button", { name: "Mode du pull" });
  await chevron.click();
  await expect(chevron).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("menu", { name: "Mode du pull" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chevron).toHaveAttribute("aria-expanded", "false");
});

test("Ctrl+Maj+F fait un fetch ; la pastille de branche amène le graphe au commit courant", async ({ page }) => {
  await page.keyboard.press("Control+Shift+F");
  await expect(page.getByText("Fetch terminé.")).toBeVisible();

  await graph(page).getByRole("option").nth(5).click();
  await page.getByRole("button", { name: /^GitGR — main —/ }).click();
  await expect(graph(page).getByRole("option", { selected: true })).toHaveAttribute("aria-label", /HEAD \(commit courant\)/);
});

test("merge en cours : pastille dans la barre, actions grisées avec la raison, raccourci refusé", async ({ page }) => {
  await page.keyboard.press("Control+t");
  await page.getByRole("button", { name: "Ouvrir", exact: true }).click();
  const lines = (...l: string[]) => l.map((x) => `${x}\n`).join("");
  await page.evaluate(
    ([f, t]) =>
      (window as unknown as { __mockConflict: (p: string, f: string, t: string, v: unknown) => void }).__mockConflict("C:/Users/demo/work/api-backend", f, t, {
        base: "",
        ours: "a\n",
        theirs: "b\n",
      }),
    ["c.txt", lines("<<<<<<< HEAD", "a", "=======", "b", ">>>>>>> x")] as const,
  );
  await page.keyboard.press("F5");

  const pill = page.getByRole("button", { name: "Merge en cours" });
  await expect(pill).toBeVisible();
  const reason = "Merge en cours : terminez-le ou annulez-le d’abord";
  for (const name of [/^Pull/, /^Branche/, /^Stash/]) {
    await expect(bar(page).getByRole("button", { name })).toHaveAttribute("aria-description", reason);
  }
  // Le raccourci ne lance rien et dit pourquoi.
  await page.keyboard.press("Control+Shift+L");
  await expect(page.getByRole("status").filter({ hasText: reason })).toBeVisible();
  // La pastille mène aux modifications en cours (conflits, Continuer / Annuler l'opération).
  await pill.click();
  await expect(page.getByRole("complementary", { name: "Modifications en cours" })).toBeVisible();
});

test("badge : le cliquer lance l'outil ; survolé ou aux flèches, « Voir le commit… »", async ({ page }) => {
  const push = bar(page).getByRole("button", { name: /^Push/ });
  const tip = bar(page).getByRole("button", { name: "Voir le commit qui part au push" });
  // Aux flèches : après Push, la bulle se montre et s'active comme un bouton.
  await push.focus();
  await page.keyboard.press("ArrowRight");
  await expect(tip).toBeFocused();
  await expect(tip).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Ce qui part au push" })).toBeVisible();

  await page.locator('[data-tool="push"] + .badge').click();
  await expect(page.getByText("main pushée.")).toBeVisible();
  await expect(page.locator('[data-tool="push"] + .badge')).toHaveCount(0);
});

test("les outils ne bougent pas quand une pastille apparaît à leur gauche", async ({ page }) => {
  for (const width of [1400, 1170, 980]) {
    await page.setViewportSize({ width, height: 760 });
    const left = async () => (await bar(page).boundingBox())!.x;
    const before = await left();
    await page.evaluate(() => ((window as unknown as { __mockNetworkDelay: number }).__mockNetworkDelay = 60_000));
    await page.keyboard.press("Control+Shift+F");
    const stop = page.getByRole("button", { name: "Arrêter le fetch en cours" });
    await expect(stop).toBeVisible({ timeout: 5000 });
    expect(await left()).toBe(before);
    // Rien ne passe sous les outils.
    const box = (await stop.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(before);
    await stop.click();
    await expect(stop).toHaveCount(0);
  }
});

test("barre d'état : ↑ ouvre ce qui part au push, lu en toutes lettres", async ({ page }) => {
  await page.goto("/");
  await openRepos(page, 2);
  const bar = page.getByRole("region", { name: "Barre d’état" });
  await bar.getByRole("button", { name: "1 commit à pusher" }).click();
  await expect(page.getByRole("region", { name: "Ce qui part au push" })).toBeVisible();
});

test("commande réseau qui dure : temps écoulé, Arrêter l'arrête (aussi depuis la palette)", async ({ page }) => {
  await page.evaluate(() => ((window as unknown as { __mockNetworkDelay: number }).__mockNetworkDelay = 60_000));
  await page.keyboard.press("Control+Shift+F");
  // Rien les deux premières secondes (pas de clignotement), puis le temps écoulé.
  await expect(page.getByText(/^Fetch depuis \d+ s$/)).toBeVisible({ timeout: 5000 });
  await page.getByRole("button", { name: "Arrêter le fetch en cours" }).click();
  await expect(page.getByText("Commande arrêtée.")).toBeVisible();
  await expect(page.getByText(/^Fetch depuis/)).toHaveCount(0);
  // La pastille partie, le focus passe au bouton de la commande (pas au corps de la page).
  await expect(bar(page).getByRole("button", { name: "Fetch" })).toBeFocused();
  await expect(page.getByText("Fetch terminé.")).toHaveCount(0);

  // Depuis la palette, au clavier.
  await page.keyboard.press("Control+Shift+F");
  await page.keyboard.press("Control+p");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  await palette.getByRole("combobox").fill("arrêter le fetch");
  await palette.getByRole("combobox").press("Enter");
  await expect(page.getByText("Commande arrêtée.")).toBeVisible();
  await expect(bar(page).getByRole("button", { name: "Fetch" })).not.toHaveAttribute("aria-busy", "true");
});
