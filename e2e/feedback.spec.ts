import { expect, test } from "@playwright/test";

test("signaler un bug sans compte GitHub, depuis la barre de titre : fenêtre, puis la page de GitHub déjà remplie", async ({ page }) => {
  await page.goto("/");
  // L'ouverture du navigateur (window.open du backend simulé) est notée, sans quitter la page.
  await page.evaluate(() => {
    window.open = (u?: string | URL) => {
      (window as unknown as { __openedUrl: string }).__openedUrl = String(u);
      return null;
    };
  });
  await page.getByRole("button", { name: "Signaler un bug" }).click();
  const dialog = page.getByRole("dialog", { name: "Signaler un bug" });
  await expect(dialog).toContainText("Pas de compte github.com connecté");
  const body = dialog.getByRole("textbox", { name: "Description", exact: true });
  await expect(body).toHaveValue(/Environnement/);
  await dialog.getByRole("textbox", { name: "Titre" }).fill("Plantage");
  // Le modèle tel quel ne suffit pas.
  await expect(dialog.getByRole("button", { name: "Continuer dans le navigateur" })).toBeDisabled();
  await expect(dialog).toContainText("Décrivez ce qui se passe.");
  await body.press("Control+Home");
  await body.pressSequentially("Plante au démarrage");
  await dialog.getByRole("button", { name: "Continuer dans le navigateur" }).click();
  await expect(dialog).toHaveCount(0);
  await page.waitForFunction(() => (window as unknown as { __openedUrl?: string }).__openedUrl);
  const url = new URL(await page.evaluate(() => (window as unknown as { __openedUrl: string }).__openedUrl));
  expect(url.pathname).toBe("/GaetanRAYNAUD/GitGR/issues/new");
  expect(url.searchParams.get("body")).toContain("## Étapes pour reproduire");
  expect(url.searchParams.get("title")).toBe("Plantage");
  expect(url.searchParams.get("labels")).toBe("bug");
});

test("proposer une amélioration avec un compte GitHub : fenêtre au clavier depuis la palette", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const state = {
      repos: [],
      session: { openTabs: [], active: null },
      settings: { theme: "system", language: "system" },
      profiles: [
        {
          id: "p",
          name: "Perso",
          userName: "Demo",
          userEmail: "demo@perso.fr",
          sshKey: null,
          rules: [],
          color: 1,
          accounts: [{ id: "github|https://github.com|demo", kind: "github", url: "https://github.com", login: "demo", name: null }],
        },
      ],
    };
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Réglages" })).toBeVisible();
  await page.keyboard.press("Control+p");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  await palette.getByRole("combobox").fill("amélioration");
  await palette.getByRole("combobox").press("Enter");
  const dialog = page.getByRole("dialog", { name: "Proposer une amélioration" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("en tant que demo");
  await expect(dialog.getByRole("textbox", { name: "Description", exact: true })).toHaveValue(/## Le besoin/);
  // Le titre a le focus ; Tab vers la description, Ctrl+Entrée crée l'issue.
  await expect(dialog.getByRole("textbox", { name: "Titre" })).toBeFocused();
  await page.keyboard.type("Un thème sépia");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Lire le soir. ");
  await page.keyboard.press("Control+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Issue #\d+ créée\. Merci !/)).toBeVisible();
});
