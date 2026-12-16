import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

// Dépôt simulé « GitGR » : origin sur gitlab.exemple.fr (donc des merge requests), main suit
// origin/main, feature/profils n'a pas de distante. Backend simulé : src/lib/api.ts (createPull).

const sidebar = (page: Page) => page.getByRole("navigation", { name: "Branches et tags" });
const locals = (page: Page) => sidebar(page).locator(".side-group").first();
const branch = (page: Page, label: string) => locals(page).getByRole("treeitem", { name: new RegExp(`^${label}( |$)`) });
/** Branche de la section du remote origin (2e section de la barre latérale). */
const remoteBranch = (page: Page, label: string) => sidebar(page).locator(".side-group").nth(1).getByRole("treeitem", { name: new RegExp(`^${label}( |$)`) });
const graph = (page: Page) => page.getByRole("listbox", { name: "Historique des commits" });
const chip = (page: Page, label: string) => graph(page).locator(".chip", { has: page.locator(".chip-label", { hasText: new RegExp(`^${label}$`) }) });
const menu = (page: Page) => page.getByRole("menu");
const dialog = (page: Page) => page.getByRole("dialog", { name: /Créer une merge request|Merge request/ });

/** Profil « Boulot » (règle gitlab.exemple.fr) avec un compte sur cette instance, ou sans. */
async function seed(page: Page, withAccount: boolean) {
  await page.goto("/");
  await page.evaluate((withAccount) => {
    const state = { repos: [], session: { openTabs: [], active: null }, settings: { theme: "system", language: "system" } } as Record<string, unknown>;
    state.profiles = [
      {
        id: "p-boulot",
        name: "Boulot",
        userName: "Demo",
        userEmail: "demo@boulot.fr",
        sshKey: null,
        rules: ["gitlab.exemple.fr"],
        color: 1,
        accounts: withAccount ? [{ id: "gitlab|https://gitlab.exemple.fr|camille", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille", name: null }] : [],
      },
    ];
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  }, withAccount);
  await page.reload();
  await openNextRepo(page, "GitGR");
}

test("clic droit sur une autre branche : MR de la branche courante vers celle-ci, poussée d'abord", async ({ page }) => {
  await seed(page, true);
  await branch(page, "profils").dblclick();
  await expect(page.locator(".branch-chip-label")).toHaveText("feature/profils");

  await remoteBranch(page, "main").click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Créer une merge request de feature/profils vers origin/main…" }).click();

  const d = dialog(page);
  await expect(d.locator(".pull-route")).toHaveText(/feature\/profils.*origin\/main/);
  await expect(d.getByRole("combobox", { name: "Branche cible" })).toHaveValue("main");
  // Cible déjà choisie (clic droit sur origin/main) : la branche par défaut reste marquée.
  await d.getByRole("combobox", { name: "Branche cible" }).click();
  await expect(d.getByRole("listbox", { name: "Branche cible" }).getByRole("option").first()).toHaveText(/main\s*par défaut/);
  await d.getByRole("combobox", { name: "Branche cible" }).press("Escape");
  // Deux commits : titre tiré de la branche, description = liste des commits.
  await expect(d.getByLabel("Titre")).toHaveValue("Feature/profils");
  await expect(d.getByRole("textbox", { name: "Description" })).toHaveValue("- Début de feature/profils\n- Fin de feature/profils");
  await expect(d.getByText("feature/profils sera d’abord pushée vers origin.")).toBeVisible();
  // Un modèle nommé du dépôt : il remplace la description (proposée, donc sans confirmation).
  await d.getByRole("button", { name: /^Modèle/ }).click();
  await page.getByRole("menuitemradio", { name: "feature" }).click();
  await expect(d.getByRole("textbox", { name: "Description" })).toHaveValue("## Nouveauté\n\n## Captures");
  // Une description modifiée à la main : on demande avant de la remplacer.
  await d.getByRole("textbox", { name: "Description" }).fill("Mon texte");
  await d.getByRole("button", { name: /^Modèle/ }).click();
  await page.getByRole("menuitemradio", { name: "bug" }).click();
  await page.getByRole("alertdialog", { name: "Remplacer la description ?" }).getByRole("button", { name: "Remplacer" }).click();
  await expect(d.getByRole("textbox", { name: "Description" })).toHaveValue("## Bug corrigé\n\n## Comment le reproduire");

  await d.getByLabel("Titre").fill("Profils : règles par remote");
  await d.getByLabel("Brouillon").check();
  await d.getByRole("button", { name: "Créer la merge request" }).click();

  // Fenêtre fermée ; la MR annoncée dans un message, avec de quoi l'ouvrir et copier son lien.
  await expect(dialog(page)).toHaveCount(0);
  const done = page.locator(".toast", { hasText: "Merge request !42 créée — Draft: Profils : règles par remote" });
  await expect(done).toBeVisible();
  await expect(done.getByRole("button", { name: "Voir" })).toBeVisible();
  await expect(done.getByRole("button", { name: "Copier le lien", exact: true })).toBeVisible();
  const sent = await page.evaluate(() => (window as unknown as { __mockPulls: unknown[] }).__mockPulls);
  expect(sent).toEqual([
    {
      sourceRepo: "demo/gitgr",
      sourceBranch: "feature/profils",
      targetRepo: "demo/gitgr",
      targetBranch: "main",
      title: "Profils : règles par remote",
      body: "## Bug corrigé\n\n## Comment le reproduire",
      draft: true,
      assignees: [],
      reviewers: [],
      labels: [],
    },
  ]);
  // Poussée avec son suivi.
  await expect(chip(page, "feature/profils").locator(".chip-synced")).toBeVisible();
  await expect(remoteBranch(page, "profils")).toBeVisible();
  // « Voir » : la MR dans GitGR, à la place du graphe.
  await done.getByRole("button", { name: "Voir" }).click();
  await expect(page.locator(".pull-view")).toBeVisible();
  await expect(done).toHaveCount(0);
});

test("sur la branche courante : cible par défaut du dépôt, et refus d'une MR vers sa propre branche suivie", async ({ page }) => {
  await seed(page, true);
  await branch(page, "main").click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Créer une merge request…" }).click();
  const d = dialog(page);
  await expect(d.getByLabel("Branche cible")).toHaveValue("main");
  // Liste des cibles : la branche par défaut en tête, marquée.
  await d.getByLabel("Branche cible").click();
  await expect(d.getByRole("listbox", { name: "Branche cible" }).getByRole("option").first()).toHaveText(/main\s*par défaut/);
  await d.getByRole("combobox", { name: "Branche cible" }).press("Escape");
  await expect(d.getByText("La branche cible est celle que suit la branche courante.")).toBeVisible();
  await expect(d.getByRole("button", { name: "Créer la merge request" })).toBeDisabled();
  await d.getByLabel("Branche cible").fill("fix/ssh-agent");
  await expect(d.getByRole("button", { name: "Créer la merge request" })).toBeEnabled();
  await d.getByRole("button", { name: "Retour" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Pas d'entrée vers la branche que suit la courante.
  await remoteBranch(page, "main").click({ button: "right" });
  await expect(menu(page).getByRole("menuitem", { name: /merge request/ })).toHaveCount(0);
});

test("sans compte connecté : la raison et un lien vers les comptes", async ({ page }) => {
  await seed(page, false);
  await branch(page, "main").click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Créer une merge request…" }).click();
  const d = dialog(page);
  await expect(d.getByText("Aucun compte GitLab n’est connecté pour le profil du remote origin.")).toBeVisible();
  await expect(d.getByRole("button", { name: "Créer la merge request" })).toBeDisabled();
  await d.getByRole("button", { name: "Gérer les comptes…" }).click();
  await expect(page.locator(".profiles-page")).toBeVisible();
});

test("un autre profil a un compte sur la forge : l'associer au remote d'un clic ; branche cible au clavier", async ({ page }) => {
  await page.goto("/");
  // « Boulot » (règle du remote) sans compte ; « Perso » a un compte sur gitlab.exemple.fr.
  await page.evaluate(() => {
    const p = (id: string, name: string, rules: string[], accounts: unknown[]) => ({ id, name, userName: "Demo", userEmail: `${id}@x.fr`, sshKey: null, rules, color: 1, accounts });
    localStorage.setItem(
      "gitgr.mock-state",
      JSON.stringify({
        repos: [],
        session: { openTabs: [], active: null },
        settings: { theme: "system", language: "system" },
        profiles: [
          p("p-boulot", "Boulot", ["gitlab.exemple.fr"], []),
          p("p-perso", "Perso", [], [{ id: "gitlab|https://gitlab.exemple.fr|camille", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille", name: null }]),
        ],
      }),
    );
  });
  await page.reload();
  await openNextRepo(page, "GitGR");
  await branch(page, "main").click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Créer une merge request…" }).click();
  const d = dialog(page);
  await d.getByRole("button", { name: "Associer origin au profil Perso (camille)" }).click();
  await expect(d.getByText(/Aucun compte GitLab/)).toHaveCount(0);
  await expect(d).toContainText("Merge request créée par camille");

  // Branche cible : liste maison, au clavier (↓, Entrée choisit sans envoyer).
  const target = d.getByRole("combobox", { name: "Branche cible" });
  await target.fill("ssh");
  await target.press("ArrowDown");
  await expect(d.getByRole("listbox", { name: "Branche cible" }).getByRole("option").first()).toContainText("fix/ssh-agent");
  await target.press("Enter");
  await expect(target).toHaveValue("fix/ssh-agent");
  await expect(d).toBeVisible();
  // Liste ouverte : Échap la ferme, pas la fenêtre.
  await target.press("ArrowDown");
  await expect(d.getByRole("listbox", { name: "Branche cible" })).toBeVisible();
  await target.press("Escape");
  await expect(d.getByRole("listbox", { name: "Branche cible" })).toHaveCount(0);
  await expect(d).toBeVisible();
});

const fetches = (page: Page) => page.evaluate(() => (window as unknown as { __mockOptionFetches: { count: number } }).__mockOptionFetches.count);

test("relecteurs, assignés et étiquettes : liste préchargée à l'ouverture du dépôt, puis reprise sur un autre dépôt de l'organisation", async ({ page }) => {
  await seed(page, true);
  // Préchargée dès l'ouverture du dépôt (lecture simulée : 0,6 s), pas à celle de la fenêtre.
  await expect.poll(() => fetches(page)).toBe(1);
  await branch(page, "profils").dblclick();
  await expect(page.locator(".branch-chip-label")).toHaveText("feature/profils");
  await remoteBranch(page, "main").click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: /Créer une merge request de feature\/profils/ }).click();
  const d = dialog(page);
  await expect(d.getByRole("status").filter({ hasText: /Liste lue/ })).toBeVisible();

  // 300 personnes : la recherche filtre, seuls les premiers résultats sont affichés.
  const reviewers = d.getByRole("combobox", { name: "Relecteurs" });
  await reviewers.click();
  await expect(d.getByRole("option").first()).toBeVisible();
  await expect(d.getByText("… et 250 autres : précisez la recherche.")).toBeVisible();
  await reviewers.fill("développeur 42");
  await expect(d.getByRole("option")).toHaveCount(1);
  await reviewers.press("Enter");
  await expect(d.locator(".mpick-chip", { hasText: "dev-042" })).toBeVisible();
  // La liste se ferme après un choix ; ↓ la rouvre, Échap la ferme sans fermer la fenêtre.
  await expect(d.getByRole("listbox")).toHaveCount(0);
  await reviewers.press("ArrowDown");
  await expect(d.getByRole("listbox")).toBeVisible();
  await reviewers.press("Escape");
  await expect(d.getByRole("listbox")).toHaveCount(0);
  await expect(d).toBeVisible();

  // Assignés et Étiquettes aussi larges que Relecteurs.
  const width = async (name: string) => (await d.locator(".mpick-field", { has: page.getByRole("combobox", { name }) }).boundingBox())!.width;
  const full = await width("Relecteurs");
  expect(await width("Assignés")).toBeCloseTo(full, 0);
  expect(await width("Étiquettes")).toBeCloseTo(full, 0);

  await d.getByRole("button", { name: "M’assigner" }).click();
  await expect(d.locator(".mpick-chip", { hasText: "camille" })).toBeVisible();
  const labels = d.getByRole("combobox", { name: "Étiquettes" });
  // En bas de la fenêtre (petite hauteur) : la liste s'ouvre au-dessus du champ, entière à
  // l'écran, et non coupée sous le bas de la zone qui défile.
  await page.setViewportSize({ width: 1280, height: 560 });
  await labels.scrollIntoViewIfNeeded();
  await labels.click();
  const list = d.getByRole("listbox");
  await expect(list).toHaveClass(/(^| )up( |$)/);
  const lb = (await list.boundingBox())!;
  const db = (await d.boundingBox())!;
  expect(lb.y).toBeGreaterThanOrEqual(db.y);
  expect(lb.y + lb.height).toBeLessThanOrEqual((await labels.boundingBox())!.y);
  await labels.press("Escape");
  await labels.fill("bu");
  await d.getByRole("option", { name: /bug/ }).click();
  await d.getByRole("button", { name: "Créer la merge request" }).click();
  await expect(page.locator(".toast", { hasText: "Merge request !42 créée" })).toBeVisible();
  const sent = await page.evaluate(() => (window as unknown as { __mockPulls: { assignees: unknown; reviewers: unknown; labels: unknown }[] }).__mockPulls[0]);
  expect(sent.reviewers).toEqual([{ id: 141, login: "dev-042", name: "Développeur 42", avatar: "mock:dev-042" }]);
  expect(sent.assignees).toEqual([{ id: 7, login: "camille", name: "Camille Dupont", avatar: "mock:camille" }]);
  expect(sent.labels).toEqual(["bug"]);
  // Aucune lecture de plus : la fenêtre a pris la liste préchargée.
  expect(await fetches(page)).toBe(1);
  await page.locator(".toast").getByRole("button", { name: "Fermer" }).click();

  // Autre dépôt du même groupe (demo), lecture lente : la liste des autres dépôts sert en
  // attendant, et les derniers choix se reprennent en un clic.
  await page.evaluate(() => ((window as unknown as { __mockOptionFetches: { delay: number } }).__mockOptionFetches.delay = 5000));
  await openNextRepo(page, "api-backend");
  await locals(page).getByRole("treeitem", { name: /^main( |$)/ }).click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Créer une merge request…" }).click();
  await expect(d.getByRole("status").filter({ hasText: "En attendant la liste de ce dépôt : les personnes des autres dépôts de demo." })).toBeVisible();
  await d.getByRole("combobox", { name: "Assignés" }).fill("dev-298");
  await expect(d.getByRole("option", { name: /dev-298/ })).toBeVisible();
  await d.getByRole("button", { name: "Reprendre les derniers choix" }).click();
  await expect(d.locator(".mpick-chip")).toHaveText([/dev-042/, /camille/, /bug/]);

  // Des choix en cours : un clic à côté ne ferme pas, Échap demande d'abord confirmation.
  await page.mouse.click(5, 300);
  await expect(d).toBeVisible();
  await d.getByLabel("Titre").focus();
  await page.keyboard.press("Escape");
  await expect(d.getByRole("button", { name: "Continuer la saisie" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(d.getByRole("button", { name: "Créer la merge request" })).toBeVisible();
  await d.getByRole("button", { name: "Retour" }).click();
  await d.getByRole("button", { name: "Abandonner" }).click();
  await expect(d).toHaveCount(0);
});

test("MR depuis une branche qui n'est pas la courante, et vers un dépôt hors des remotes (fork)", async ({ page }) => {
  await seed(page, true);
  await expect(page.locator(".branch-chip-label")).toHaveText("main");
  // Clic droit sur feature/profils (pas la courante) : une MR depuis elle.
  await branch(page, "profils").click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Créer une merge request depuis feature/profils…" }).click();
  const d = dialog(page);
  await expect(d.locator(".pull-route")).toHaveText(/feature\/profils.*origin\/main/);
  await expect(d.getByText("feature/profils sera d’abord pushée vers origin.")).toBeVisible();

  // Autre dépôt : le dépôt d'origine d'un fork, sur la même forge.
  await d.getByRole("button", { name: /^Remote cible/ }).click();
  await page.getByRole("menuitemradio", { name: "Autre dépôt…" }).click();
  const repo = d.getByRole("textbox", { name: "Dépôt cible" });
  await expect(repo).toBeFocused();
  // Sur sa propre ligne, avec son aide ; l'erreur de forme seulement une fois le champ quitté.
  await expect(d.getByRole("combobox", { name: "Branche cible" })).toBeVisible();
  await repo.fill("amont");
  await expect(d.getByText("Indiquez le projet cible sous la forme groupe/projet.")).toHaveCount(0);
  await repo.press("Tab");
  await expect(d.getByText("Indiquez le projet cible sous la forme groupe/projet.")).toBeVisible();
  await expect(repo).toHaveAttribute("aria-invalid", "true");
  await repo.fill("amont/gitgr");
  await expect(d.locator(".pull-route")).toHaveText(/feature\/profils.*amont\/gitgr\/main/);
  await d.getByLabel("Titre").fill("Profils");
  await d.getByRole("button", { name: "Créer la merge request" }).click();
  await expect(dialog(page)).toHaveCount(0);
  const sent = await page.evaluate(() => (window as unknown as { __mockPulls: { sourceRepo: string; sourceBranch: string; targetRepo: string; targetBranch: string }[] }).__mockPulls);
  expect(sent.map(({ sourceRepo, sourceBranch, targetRepo, targetBranch }) => ({ sourceRepo, sourceBranch, targetRepo, targetBranch }))).toEqual([
    { sourceRepo: "demo/gitgr", sourceBranch: "feature/profils", targetRepo: "amont/gitgr", targetBranch: "main" },
  ]);
  // Poussée sans changer de branche.
  await expect(page.locator(".branch-chip-label")).toHaveText("main");
  await expect(remoteBranch(page, "profils")).toBeVisible();
});

test("fork : son dépôt d'origine proposé d'office comme cible", async ({ page }) => {
  await seed(page, true);
  await page.evaluate(() => localStorage.setItem("gitgr.mock-fork-parent", "amont/gitgr"));
  await branch(page, "profils").click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Créer une merge request depuis feature/profils…" }).click();
  const d = dialog(page);
  // Pas un remote : « Autre dépôt… » rempli avec le dépôt d'origine, et la raison dite.
  await expect(d.getByRole("textbox", { name: "Dépôt cible" })).toHaveValue("amont/gitgr");
  await expect(d).toContainText("Fork de amont/gitgr : la MR est proposée vers le dépôt d’origine.");
  await expect(d.locator(".pull-route")).toHaveText(/feature\/profils.*amont\/gitgr\/main/);
  // Un autre remote choisi : la raison s'en va.
  await d.getByRole("button", { name: /^Remote cible/ }).click();
  await page.getByRole("menuitemradio", { name: "origin" }).click();
  await expect(d).not.toContainText("Fork de amont/gitgr");
  await expect(d.locator(".pull-route")).toHaveText(/feature\/profils.*origin\/main/);
});

test("glisser une branche locale (pas la courante) sur une distante : MR de l'une vers l'autre", async ({ page }) => {
  await seed(page, true);
  const from = branch(page, "profils");
  const to = remoteBranch(page, "main");
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + 20, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 40, a.y + a.height / 2 + 10);
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.up();
  await menu(page).getByRole("menuitem", { name: "Créer une merge request de feature/profils vers origin/main…" }).click();
  await expect(dialog(page).locator(".pull-route")).toHaveText(/feature\/profils.*origin\/main/);
});
