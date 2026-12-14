import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

// Backend simulé : src/lib/mockNotifications.ts (deux notifications par compte au départ).

const ACCOUNT = "gitlab|https://gitlab.exemple.fr|camille.dupont";
const bell = (page: Page) => page.locator(".notif-wrap > button");
const panel = (page: Page) => page.getByRole("dialog", { name: "Notifications" });

async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate((account) => {
    const state = {
      repos: [],
      session: { openTabs: [], active: null },
      settings: { theme: "system", language: "system" },
      profiles: [
        {
          id: "p-boulot",
          name: "Boulot",
          userName: "Demo",
          userEmail: "demo@boulot.fr",
          sshKey: null,
          rules: ["gitlab.exemple.fr"],
          color: 1,
          accounts: [{ id: account, kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille.dupont", name: null }],
        },
      ],
    };
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  }, ACCOUNT);
  await page.reload();
}

test("cloche : badge, panneau par dépôt, ouverture de la MR dans GitGR, vu et lu", async ({ page }) => {
  await seed(page);
  await openNextRepo(page, "GitGR");
  await expect(bell(page)).toHaveAccessibleName("Notifications (2 nouvelles)");
  await bell(page).click();
  await expect(panel(page).locator(".notif-group")).toHaveText(["gitlab.exemple.fr · demo/gitgr", "gitlab.exemple.fr · demo/api-backend"]);

  // Dépôt ouvert dont origin est demo/gitgr : la MR s'ouvre dans GitGR.
  await panel(page).getByRole("button", { name: /Corriger la phrase de passe/ }).click();
  await expect(page.locator(".pull-view .pull-view-title")).toHaveText("Corriger la phrase de passe de l'agent SSH");
  await expect(bell(page)).toHaveAccessibleName("Notifications (1 nouvelle)");

  // Marquer comme lu sur GitLab : retirée de la liste.
  await bell(page).click();
  await panel(page).getByRole("button", { name: "Marquer comme lu sur GitLab" }).first().click();
  await expect(panel(page).locator(".notif-item")).toHaveCount(1);
  await panel(page).getByRole("button", { name: "Masquer les pastilles" }).click();
  await expect(bell(page)).toHaveAccessibleName("Notifications");
  await expect(page.locator(".notif-badge")).toHaveCount(0);
});

test("cloche au clavier : Ctrl+Maj+N, une tabulation pour la liste, Échap rend le focus", async ({ page }) => {
  await seed(page);
  await openNextRepo(page, "GitGR");
  await page.keyboard.press("Control+Shift+N");
  const items = panel(page).locator(".notif-main");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await expect(items.nth(0)).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("Home");
  await expect(items.first()).toBeFocused();
  // Suppr : marquée comme lue sur le serveur.
  await page.keyboard.press("Delete");
  await expect(panel(page).locator(".notif-item")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(bell(page)).toBeFocused();
});

test("nouvelle notification : annoncée par le système ; réglages pour la couper", async ({ page }) => {
  await seed(page);
  await expect(bell(page)).toHaveAccessibleName("Notifications (2 nouvelles)");
  await page.evaluate((account) => {
    (window as unknown as { __mockAddNotification: (n: unknown) => void }).__mockAddNotification({
      id: "n9", account, kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "demo/gitgr", subject: "pull", number: 12,
      title: "Rendu du graphe", reason: "ci_failed", webUrl: null, updatedAt: Math.floor(Date.now() / 1000),
    });
  }, ACCOUNT);
  await bell(page).click();
  await panel(page).getByRole("button", { name: "Actualiser" }).click();
  await expect(bell(page)).toHaveAccessibleName("Notifications (3 nouvelles)");
  const sent = await page.evaluate(() => (window as unknown as { __mockSystemNotifications: unknown[] }).__mockSystemNotifications);
  expect(sent).toEqual([{ title: "Pipeline / checks en échec", body: "demo/gitgr !12 — Rendu du graphe" }]);

  // Réglages : fréquence, notifications du système, tout couper (la cloche disparaît).
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Réglages" }).click();
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Notifications" }).click();
  await page.getByRole("radiogroup", { name: "Fréquence" }).getByRole("radio", { name: "Rapide" }).click();
  await page.getByRole("checkbox", { name: "Notifications du système" }).uncheck();
  await page.getByRole("checkbox", { name: "Notifications des comptes GitHub / GitLab" }).uncheck();
  await expect(bell(page)).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Notifications du système" })).toBeDisabled();
  await expect(page.getByRole("radiogroup", { name: "Fréquence" }).getByRole("radio", { name: "Rapide" })).toBeDisabled();
});

test("notification d'une issue : ouverte dans GitGR, numéro en #", async ({ page }) => {
  await seed(page);
  await openNextRepo(page, "GitGR");
  await expect(bell(page)).toHaveAccessibleName("Notifications (2 nouvelles)");
  await page.evaluate((account) => {
    (window as unknown as { __mockAddNotification: (n: unknown) => void }).__mockAddNotification({
      id: "n8", account, kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "demo/gitgr", subject: "issue", number: 12,
      title: "Le graphe saute au rechargement", reason: "assigned", webUrl: null, updatedAt: Math.floor(Date.now() / 1000),
    });
  }, ACCOUNT);
  await bell(page).click();
  await panel(page).getByRole("button", { name: "Actualiser" }).click();
  const item = panel(page).getByRole("button", { name: /Le graphe saute au rechargement/ });
  await expect(item).toContainText("#12");
  await item.click();
  await expect(page.getByRole("region", { name: /^Issue #12 / })).toBeVisible();
});

test("clic sur la notification du système : ouvre ce qu'elle annonce", async ({ page }) => {
  await seed(page);
  await openNextRepo(page, "GitGR");
  await expect(bell(page)).toHaveAccessibleName("Notifications (2 nouvelles)");
  await page.evaluate((account) => {
    (window as unknown as { __mockAddNotification: (n: unknown) => void }).__mockAddNotification({
      id: "n7", account, kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "demo/gitgr", subject: "issue", number: 12,
      title: "Le graphe saute au rechargement", reason: "assigned", webUrl: null, updatedAt: Math.floor(Date.now() / 1000),
    });
  }, ACCOUNT);
  await bell(page).click();
  await panel(page).getByRole("button", { name: "Actualiser" }).click();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  // Une seule nouvelle : le clic ouvre l'issue dans GitGR, comme depuis la cloche.
  await page.evaluate(() => (window as unknown as { __mockClickSystemNotification: (i: number) => void }).__mockClickSystemNotification(0));
  await expect(page.getByRole("region", { name: /^Issue #12 / })).toBeVisible();
});
