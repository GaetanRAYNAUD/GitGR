import { expect, test, type Page } from "@playwright/test";
import { openRepos } from "./fixtures";

// Rangement des phrases de passe : choisi à la première saisie, modifiable
// dans Réglages › Sécurité ; en mémoire, une phrase de passe qui manque est demandée au premier usage.

const profiles = (page: Page) => page.locator(".profiles-page");

/** Crée un profil dont la clé SSH est protégée, et ouvre sa sous-page « Clé SSH ». */
async function lockedKeyProfile(page: Page) {
  await page.getByRole("button", { name: "Profils et comptes" }).click();
  await profiles(page).getByRole("button", { name: "Nouveau profil" }).first().click();
  await page.getByLabel("Nom du profil").fill("Boulot");
  await page.getByLabel("Nom (user.name)").fill("Camille Dupont");
  await page.getByLabel("E-mail (user.email)").fill("camille@boulot.fr");
  await page.getByRole("navigation", { name: "Sections du profil" }).getByRole("button", { name: "Clé SSH" }).click();
  await page.getByLabel("Fichier de clé privée").fill("C:/Users/demo/.ssh/locked_ed25519");
  await expect(profiles(page)).toContainText("Protégée par une phrase de passe : enregistrez-la");
}

const choice = (page: Page) => page.getByRole("alertdialog", { name: "Où garder vos phrases de passe ?" });

async function openSecurity(page: Page) {
  await page.getByRole("button", { name: "Réglages" }).click();
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Sécurité" }).click();
  return page.getByRole("radiogroup", { name: "Rangement des phrases de passe" });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openRepos(page, 1);
});

test("premier secret : le rangement est demandé une fois, puis modifiable dans les paramètres", async ({ page }) => {
  await lockedKeyProfile(page);
  // Annulé : rien n'est demandé ensuite, la question reviendra.
  await page.getByRole("button", { name: "Enregistrer la phrase de passe…" }).click();
  await expect(choice(page)).toBeVisible();
  await expect(choice(page).getByRole("radio", { name: /Trousseau du système/ })).toBeChecked();
  await choice(page).getByRole("button", { name: "Retour" }).click();
  await expect(choice(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Mémoire choisie : la phrase de passe est demandée, gardée jusqu'à la fermeture.
  await page.getByRole("button", { name: "Enregistrer la phrase de passe…" }).click();
  await choice(page).getByRole("radio", { name: /Mémoire de GitGR/ }).check();
  await expect(choice(page)).toContainText("Jamais écrites sur le disque");
  await choice(page).getByRole("button", { name: "Continuer" }).click();
  const pass = page.getByRole("dialog", { name: "Phrase de passe de la clé" });
  await expect(pass).toContainText("gardée en mémoire jusqu’à la fermeture de GitGR");
  await pass.locator("input[type=password]").fill("secret");
  await pass.getByRole("button", { name: "Enregistrer" }).click();
  await expect(profiles(page)).toContainText("Phrase de passe en mémoire jusqu’à la fermeture de GitGR.");

  // Une fois choisi, plus de question.
  await page.getByRole("button", { name: "Oublier la phrase de passe" }).click();
  await expect(profiles(page)).toContainText("elle sera demandée au premier usage");
  await page.getByRole("button", { name: "Enregistrer la phrase de passe…" }).click();
  await expect(page.getByRole("dialog", { name: "Phrase de passe de la clé" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fermer les profils" }).click();

  // Réglages › Sécurité : le choix, modifiable.
  const storage = await openSecurity(page);
  await expect(storage.getByRole("radio", { name: "Mémoire de GitGR" })).toHaveAttribute("aria-checked", "true");
  await storage.getByRole("radio", { name: "Trousseau du système" }).click();
  await expect(page.getByText("Phrases de passe rangées dans le trousseau du système.")).toBeVisible();
  await expect(storage.getByRole("radio", { name: "Trousseau du système" })).toHaveAttribute("aria-checked", "true");
  // Vers la mémoire : confirmé (les secrets quittent le trousseau).
  await storage.getByRole("radio", { name: "Mémoire de GitGR" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Garder les phrases de passe en mémoire ?" });
  await confirm.getByRole("button", { name: "Retour" }).click();
  await expect(storage.getByRole("radio", { name: "Trousseau du système" })).toHaveAttribute("aria-checked", "true");
  await storage.getByRole("radio", { name: "Mémoire de GitGR" }).click();
  await confirm.getByRole("button", { name: "Retirer du trousseau" }).click();
  await expect(storage.getByRole("radio", { name: "Mémoire de GitGR" })).toHaveAttribute("aria-checked", "true");
});

test("compte GitHub / GitLab : son token va au trousseau, aucune question de rangement", async ({ page }) => {
  await lockedKeyProfile(page);
  await page.getByRole("navigation", { name: "Sections du profil" }).getByRole("button", { name: "Comptes" }).click();
  await page.getByRole("form", { name: "Comptes GitHub / GitLab" }).getByRole("button", { name: "Connecter un compte…" }).click();
  await expect(page.getByRole("dialog", { name: "Connecter un compte au profil « Boulot »" })).toBeVisible();
  await expect(choice(page)).toHaveCount(0);
});

test("trousseau indisponible : seule la mémoire est proposée", async ({ page }) => {
  await page.evaluate(() => Object.assign(window, { __mockKeyringUnavailable: true }));
  await lockedKeyProfile(page);
  await page.getByRole("button", { name: "Enregistrer la phrase de passe…" }).click();
  await expect(choice(page)).toContainText("Le trousseau du système ne répond pas");
  await expect(choice(page).getByRole("radio")).toHaveCount(1);
  await expect(choice(page).getByRole("radio", { name: /Mémoire de GitGR/ })).toBeChecked();
  await choice(page).getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByRole("dialog", { name: "Phrase de passe de la clé" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Fermer les profils" }).click();

  // Réglages › Sécurité : le trousseau est grisé, la mémoire reste choisie.
  const storage = await openSecurity(page);
  await expect(storage.getByRole("radio", { name: "Trousseau du système" })).toBeDisabled();
  await expect(storage.getByRole("radio", { name: "Mémoire de GitGR" })).toHaveAttribute("aria-checked", "true");
});

test("secret qui manque en mémoire : demandé au premier usage, une demande à la fois", async ({ page }) => {
  type Win = { __mockSecretPrompt: (subject: string) => Promise<string | null>; __answers: (string | null)[] };
  await page.evaluate(() => {
    const w = window as unknown as Win;
    w.__answers = [];
    void w.__mockSecretPrompt("C:/Users/demo/.ssh/id_ed25519").then((v) => w.__answers.push(v));
    void w.__mockSecretPrompt("C:/Users/demo/.ssh/travail").then((v) => w.__answers.push(v));
  });
  const answers = () => page.evaluate(() => (window as unknown as Win).__answers);

  const pass = page.getByRole("dialog", { name: "Phrase de passe de la clé SSH" });
  await expect(pass).toContainText("C:/Users/demo/.ssh/id_ed25519");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await pass.locator("input[type=password]").fill("phrase");
  await pass.getByRole("button", { name: "Continuer" }).click();
  await expect.poll(answers).toEqual(["phrase"]);

  // La suivante, une fois la première fermée ; refusée (Échap).
  await expect(pass).toContainText("C:/Users/demo/.ssh/travail");
  await page.keyboard.press("Escape");
  await expect.poll(answers).toEqual(["phrase", null]);

  // Abandonnée par le backend (délai dépassé) : la fenêtre se ferme.
  const id = await page.evaluate(() => {
    void (window as unknown as Win).__mockSecretPrompt("C:/k");
    return 3;
  });
  await expect(pass).toBeVisible();
  await page.evaluate((n) => (window as unknown as { __mockSecretClose: (id: number) => void }).__mockSecretClose(n), id);
  await expect(pass).toHaveCount(0);
});
