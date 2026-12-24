import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

// Clone léger : bandeau au-dessus du graphe, récupération de l'historique au clavier, « Plus tard ».

const text = (page: Page) => page.getByText(/^Historique incomplet/);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { __mockShallow: boolean }).__mockShallow = true));
  await page.goto("/");
  await openNextRepo(page, "GitGR");
});

test("le bandeau récupère l'historique, au clavier, puis disparaît", async ({ page }) => {
  await expect(text(page)).toBeVisible();
  const fetch = page.getByRole("button", { name: "Récupérer tout l’historique" });
  await fetch.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Historique complet récupéré.")).toBeVisible();
  await expect(text(page)).toHaveCount(0);
});

test("« Plus tard » masque le bandeau", async ({ page }) => {
  await expect(text(page)).toBeVisible();
  const banner = page.locator(".autostash-banner").filter({ has: text(page) });
  await banner.getByRole("button", { name: "Plus tard" }).click();
  await expect(text(page)).toHaveCount(0);
});
