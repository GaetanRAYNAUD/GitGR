import { expect, test, type Page } from "@playwright/test";
import { openNextRepo, tab } from "./fixtures";

// Le backend simulé génère un historique de 1 200 commits (2 pages) avec des branches,
// des fusions et des tags ; voir src/lib/mockHistory.ts.

const graph = (page: Page) => page.getByRole("listbox", { name: "Historique des commits" });
const panel = (page: Page) => page.getByRole("complementary", { name: "Détails du commit" });
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Branches et tags" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
});

test("le graphe liste les commits avec leurs branches et le chargement se poursuit en bas", async ({ page }) => {
  const rows = graph(page).getByRole("option");
  await expect(rows.first()).toContainText("fix: correctif local pas encore poussé");
  await expect(rows.first()).toContainText("main");
  await expect(page.getByText("1000 commits chargés")).toBeVisible();

  // Fin de la liste : la page suivante arrive, l'historique est alors complet.
  await rows.first().click();
  await page.keyboard.press("End");
  // La page suivante arrive en approchant du bas ; Fin une fois l'historique complet.
  await expect(page.getByText("1200 commits", { exact: true })).toBeVisible();
  await page.keyboard.press("End");
  await expect(graph(page).getByRole("option", { selected: true })).toContainText("chore: initialisation du dépôt");
});

test("Alt+Début ramène au commit extrait (HEAD), aussi depuis la palette", async ({ page }) => {
  const rows = graph(page).getByRole("option");
  await rows.nth(8).click();
  await page.keyboard.press("End");
  await expect(rows.first()).not.toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Alt+Home");
  await expect(graph(page).getByRole("option", { selected: true })).toContainText("fix: correctif local pas encore poussé");

  await rows.nth(5).click();
  await page.keyboard.press("Control+p");
  await page.getByRole("dialog", { name: "Palette de commandes" }).getByRole("combobox").fill("head");
  await page.keyboard.press("Enter");
  await expect(graph(page).getByRole("option", { selected: true })).toContainText("fix: correctif local pas encore poussé");
});

test("sélectionner un commit affiche ses détails, puis le diff d'un fichier", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  await expect(panel(page).getByRole("heading", { name: "feat(graph): rendu canvas virtualisé" })).toBeVisible();
  await expect(panel(page)).toContainText(/fichiers? modifiés?/);

  await panel(page).locator(".file-row").first().click();
  const diff = page.getByRole("region", { name: /^Diff de / });
  await expect(diff).toBeVisible();
  await expect(diff.locator("tr.add").first()).toBeVisible();
  await expect(diff.locator("tr.del").first()).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(diff).toHaveCount(0);
  await expect(graph(page)).toBeVisible();
});

test("copier le code : en-tête, bloc, Ctrl+C, Ctrl+A ; le patch au clic droit", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // Le presse-papiers de Windows passe en fins de ligne CRLF.
  const clip = async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");
  await graph(page).getByRole("option").nth(1).click();
  await panel(page).locator(".file-row").first().click();
  const diff = page.getByRole("region", { name: /^Diff de / });
  await expect(diff.locator("tr.add").first()).toBeVisible();
  const name = (await diff.getAttribute("aria-label"))!.replace(/^Diff de /, "");

  // En-tête : le code de la version montrée, sans signes ni en-têtes.
  await diff.getByRole("button", { name: "Copier le code" }).click();
  await expect(page.getByText(`Code de ${name} copié.`)).toBeVisible();
  const code = await clip();
  expect(code).not.toMatch(/^(diff --git|@@|[+-])/m);
  expect(code).not.toContain("Ajout, ligne");
  const added = (await diff.locator("tr.add td.code").first().textContent())!.replace(/^Ajout, ligne \d+ :\+/, "");
  expect(code).toContain(added);

  await diff.locator(".diff-hunk").first().getByRole("button", { name: "Copier" }).click();
  const hunk = await clip();
  expect(code.startsWith(hunk)).toBe(true);

  // Au clavier : Ctrl+C dans la grille copie le code du bloc de la ligne active.
  await page.evaluate(() => navigator.clipboard.writeText(""));
  const grid = diff.getByRole("grid");
  await grid.focus();
  await page.keyboard.press("Control+c");
  await expect.poll(clip).toBe(hunk);

  // Ctrl+A : tout le code, et seulement lui (pas le reste de la page).
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.keyboard.press("Control+a");
  await expect(grid).toHaveClass(/all-code/);
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await page.keyboard.press("Control+c");
  await expect.poll(clip).toBe(code);
  // Échap défait la sélection sans fermer le diff.
  await page.keyboard.press("Escape");
  await expect(grid).not.toHaveClass(/all-code/);
  await expect(diff).toBeVisible();

  // Texte sélectionné à la souris : le code seul, sans les textes pour lecteur d'écran.
  const cell = diff.locator("tr.add td.code").first();
  await cell.evaluate((td) => {
    const r = document.createRange();
    r.selectNodeContents(td);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  });
  await page.keyboard.press("Control+c");
  await expect.poll(clip).toBe(added);

  // Le diff au format patch : clic droit sur le chemin, et sur un fichier du commit.
  await diff.locator(".diff-path").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copier le diff" }).click();
  await expect(page.getByText(`Diff de ${name} copié au format patch.`)).toBeVisible();
  const whole = await clip();
  expect(whole.startsWith(`diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ `)).toBe(true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await panel(page).locator(".file-row").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copier le diff" }).click();
  await expect.poll(clip).toBe(whole);
});

test("image modifiée : avant / après côte à côte, tailles, puis en fondu", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await panel(page).locator(".file-row", { hasText: "logo.png" }).click();
  const diff = page.getByRole("region", { name: "Diff de docs/logo.png" });
  await expect(diff.getByRole("img", { name: "Image avant la modification" })).toBeVisible();
  await expect(diff.getByRole("img", { name: "Image après la modification" })).toBeVisible();
  await expect(diff).toContainText("64 × 64 px");
  await expect(diff).toContainText("96 × 64 px");
  await expect(diff.locator(".bin-sizes")).toHaveText(/1,2 Ko → 1,8 Ko \(\+650 o\)/);
  await diff.getByRole("radio", { name: "Fondu" }).click();
  const slider = diff.getByRole("slider", { name: "Fondu entre Avant et Après" });
  await slider.focus();
  await page.keyboard.press("End");
  await expect(slider).toHaveValue("100");

  // Rideau : l'image d'après découpée à gauche du curseur (au clavier, flèches / Début).
  await diff.getByRole("radio", { name: "Rideau" }).click();
  const curtain = diff.getByRole("slider", { name: /^Rideau entre/ });
  await curtain.focus();
  await page.keyboard.press("Home");
  await expect(curtain).toHaveValue("0");
  await expect(curtain).toHaveAttribute("aria-valuetext", "100 % de « Après » visible");
  await expect(diff.locator(".bin-curtain-after")).toHaveCSS("clip-path", "inset(0px 0px 0px 0%)");
  await page.keyboard.press("End");
  // Le trait est au bord droit de la boîte des images, là où s'arrête la découpe.
  const box = await diff.locator(".bin-curtain").boundingBox();
  const line = await diff.locator(".bin-curtain-line").boundingBox();
  expect(Math.abs(line!.x + line!.width / 2 - (box!.x + box!.width))).toBeLessThan(2);
  // Le rideau se tire aussi sur l'image : un clic au quart y met le trait.
  await page.mouse.click(box!.x + box!.width / 4, box!.y + box!.height / 2);
  await expect(curtain).toHaveValue("25");
});

test("clic droit sur un fichier d'un commit : ouvrir, montrer dans le dossier, copier le chemin", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await graph(page).getByRole("option").nth(1).click();
  const file = panel(page).locator(".file-row").first();
  const name = (await file.getAttribute("title"))!.split(" → ").pop()!;
  const menu = page.getByRole("menu");

  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Montrer dans le dossier" }).click();
  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Ouvrir avec le programme par défaut" }).click();
  const opened = await page.evaluate(() => (window as unknown as { __mockOpened: { file: string; how: string }[] }).__mockOpened);
  expect(opened.map((o) => [o.file, o.how])).toEqual([
    [name, "reveal"],
    [name, "open"],
  ]);

  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copier le chemin", exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(name);
  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copier le chemin complet" }).click();
  const full = await page.evaluate(() => navigator.clipboard.readText());
  // Dépôt simulé C:/Users/demo/Projects/GitGR : séparateur « / » gardé.
  expect(full.endsWith(`/${name}`) && full.length > name.length + 1).toBe(true);
});

test("historique d'un fichier : ses commits, diff au double-clic, retour à l'historique puis au graphe", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  const file = panel(page).locator(".file-row").first();
  const name = (await file.getAttribute("title"))!.split(" → ").pop()!;
  await file.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Historique du fichier" }).click();

  const view = page.getByRole("region", { name: "Historique du fichier" });
  await expect(view).toContainText(`Historique de ${name}`);
  const rows = view.getByRole("listbox", { name: /commits?/ }).getByRole("option");
  const row = rows.filter({ hasText: "feat(graph): rendu canvas virtualisé" });
  await expect(row).toHaveCount(1);
  await row.dblclick();
  const diff = page.getByRole("region", { name: /^Diff de / });
  await expect(diff).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(diff).toHaveCount(0);
  await expect(view).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(graph(page)).toBeVisible();
});

test("blame d'un fichier à un commit : blocs par commit, détails au clic, puis l'historique du fichier", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  const file = panel(page).locator(".file-row").first();
  const name = (await file.getAttribute("title"))!.split(" → ").pop()!;
  await file.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Blame", exact: true }).click();

  const view = page.getByRole("region", { name: "Blame" });
  await expect(view).toContainText(`Blame de ${name}`);
  const starts = view.locator("tr.start .blame-commit");
  await expect(starts.first()).toContainText("feat(graph): rendu canvas virtualisé");
  await starts.nth(1).click();
  await expect(view.locator("tr.on").first()).toBeVisible();
  const picked = (await starts.nth(1).locator(".blame-summary").textContent())!;
  await expect(panel(page).getByRole("heading", { name: picked })).toBeVisible();

  // Historique ouvert depuis le blame : Échap revient au blame, puis au graphe.
  await view.getByRole("button", { name: "Historique du fichier" }).click();
  await expect(page.getByRole("region", { name: "Historique du fichier" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(graph(page)).toBeVisible();
});

test("blame et historique au clavier : focus à l'ouverture, flèches, Entrée, Maj+F10, focus rendu au fichier", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  const file = panel(page).locator(".file-row").first();
  await file.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Blame", exact: true }).click();
  const view = page.getByRole("region", { name: "Blame" });
  const grid = view.getByRole("grid");
  await expect(grid).toBeFocused();
  // F7 : début du bloc suivant ; Entrée : ses détails à droite.
  await page.keyboard.press("F7");
  const second = (await view.locator("tr.start").nth(1).getAttribute("id"))!;
  await expect(grid).toHaveAttribute("aria-activedescendant", second);
  await page.keyboard.press("Enter");
  const picked = (await view.locator("tr.start").nth(1).locator(".blame-summary").textContent())!;
  await expect(panel(page).getByRole("heading", { name: picked })).toBeVisible();
  // Maj+F10 : les actions du commit.
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Blame avant ce commit" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view).toBeVisible();

  // Historique : la liste a le focus, ↓ choisit le commit suivant (le diff à droite suit),
  // Entrée passe dans le diff.
  await view.getByRole("button", { name: "Historique du fichier" }).click();
  const history = page.getByRole("region", { name: "Historique du fichier" });
  const list = history.getByRole("listbox");
  await expect(list).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toHaveCount(1);
  const sha = (await list.getByRole("option", { selected: true }).locator(".file-history-sha").textContent())!;
  await expect(history.locator(".file-history-diff .diff-head")).toContainText(sha);
  await page.keyboard.press("Enter");
  await expect(history.locator(".file-history-diff").getByRole("grid")).toBeFocused();
  // Espace marque le commit, ↓ en choisit un autre : le diff compare les deux versions.
  await list.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await expect(history.locator(".file-history-compare")).toContainText("..");
  await history.getByRole("button", { name: "Arrêter la comparaison" }).click();
  await expect(history.locator(".file-history-compare")).toHaveCount(0);
  // Voir dans le graphe : ses commits mis en avant, les autres estompés.
  await history.getByRole("button", { name: "Voir dans le graphe" }).click();
  await expect(history).toHaveCount(0);
  await expect(page.getByRole("search")).toContainText("src/");
  await expect(graph(page).locator(".dim").first()).toBeVisible();
});

test("historique d'un fichier : double-clic ouvre le diff en plein écran, Échap revient", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  await panel(page).locator(".file-row").first().click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Historique du fichier" }).click();
  const history = page.getByRole("region", { name: "Historique du fichier" });
  await history.getByRole("option").nth(1).dblclick();
  await expect(page.getByRole("region", { name: /^Diff de / })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(history).toBeVisible();
});

test("filtre par auteur : depuis un commit, puis un second auteur ; les autres commits estompés", async ({ page }) => {
  const first = graph(page).getByRole("option").first();
  const byAuthor = page.getByRole("menuitem", { name: "Commits de Sam Leroy" });
  // Seulement sur le nom de l'auteur : ailleurs sur la ligne, le menu du commit sans lui.
  await first.locator(".commit-msg").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Copier le SHA" })).toBeVisible();
  await expect(byAuthor).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Et sur son nom dans les détails du commit.
  await panel(page).locator(".person-id").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["Commits de Sam Leroy"]);
  await page.keyboard.press("Escape");
  await first.locator(".commit-author-name").click({ button: "right" });
  await byAuthor.click();
  const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
  await expect(bar.getByRole("button", { name: "Filtrer par auteur" })).toHaveAttribute("aria-pressed", "true");
  await expect(bar.locator(".mpick-chip-text")).toHaveText(["Sam Leroy"]);
  await expect(bar.getByRole("status")).toContainText(/commits? trouvés?|\d+ \/ \d+/);
  await expect(graph(page).locator(".commit-row.dim").first()).toBeVisible();
  for (const row of await graph(page).locator(".commit-row.found .commit-author").allTextContents()) expect(row).toContain("Sam Leroy");

  // Un second auteur, choisi au clavier dans la liste.
  const field = bar.getByRole("combobox");
  await field.fill("Camille");
  await field.press("Enter");
  await expect(bar.locator(".mpick-chip-text")).toHaveText(["Sam Leroy", "Camille Dupont"]);
  await expect(graph(page).locator(".commit-row.found .commit-author", { hasText: "Camille Dupont" }).first()).toBeVisible();

  // Retour à la recherche par texte : le filtre disparaît.
  await bar.getByRole("button", { name: "Filtrer par auteur" }).click();
  await expect(bar.getByRole("textbox")).toBeVisible();
  await expect(graph(page).locator(".commit-row.dim")).toHaveCount(0);
});

test("filtre par auteur depuis les détails du commit : un diff ouvert laisse la place au graphe", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await panel(page).locator(".file-row").first().click();
  await expect(page.getByRole("region", { name: /^Diff de / })).toBeVisible();
  await panel(page).locator(".person-id").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Commits de Sam Leroy" }).click();
  await expect(page.getByRole("region", { name: /^Diff de / })).toHaveCount(0);
  await expect(page.getByRole("search", { name: "Chercher dans le graphe" }).locator(".mpick-chip-text")).toHaveText(["Sam Leroy"]);
  await expect(graph(page).locator(".commit-row.found").first()).toBeVisible();
});

test("Ctrl+F : commits trouvés mis en avant, Entrée pour passer de l'un à l'autre, Échap ferme", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await page.keyboard.press("Control+f");
  const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
  const input = bar.getByRole("textbox");
  await expect(input).toBeFocused();
  await input.fill("perf: rendu virtualisé");
  await expect(bar.getByRole("status")).toContainText(/commits? trouvés? · parmi les 1000 commits chargés/);
  await expect(graph(page).locator(".commit-row.found").first()).toBeVisible();
  await expect(graph(page).locator(".commit-row.dim").first()).toBeVisible();

  await input.press("Enter");
  const selected = graph(page).getByRole("option", { selected: true });
  await expect(selected).toContainText("perf: rendu virtualisé");
  await expect(bar.getByRole("status")).toContainText(/^1 \/ \d+/);
  await input.press("Shift+Enter");
  await expect(selected).toContainText("perf: rendu virtualisé");

  await input.fill("introuvable-xyz");
  await expect(bar.getByRole("status")).toContainText("Aucun commit trouvé");
  await input.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(graph(page).locator(".commit-row.dim")).toHaveCount(0);
  await expect(graph(page)).toBeFocused();
});

test("navigation au clavier dans le graphe", async ({ page }) => {
  const rows = graph(page).getByRole("option");
  await rows.first().click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
});

test("un parent cliqué dans les détails devient la sélection", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  const parent = panel(page).locator(".parents button").first();
  const sha = await parent.innerText();
  await parent.click();
  await expect(graph(page).getByRole("option", { selected: true })).toContainText(sha);
});

test("barre latérale : clic sur une branche, sections repliables et masquables (mémorisé)", async ({ page }) => {
  // Les branches `feature/…` sont rangées dans un dossier « feature ».
  await expect(sidebar(page).getByRole("treeitem", { name: /^feature/ }).first()).toHaveAttribute("aria-expanded", "true");
  await sidebar(page).getByRole("treeitem", { name: "graph-rendering" }).first().click();
  await expect(graph(page).getByRole("option", { selected: true })).toContainText("feat(graph): rendu canvas virtualisé");

  await sidebar(page).getByRole("treeitem", { name: /Local/ }).click();
  await expect(sidebar(page).getByRole("treeitem", { name: /Local/ })).toHaveAttribute("aria-expanded", "false");

  await sidebar(page).getByRole("button", { name: "Sections affichées" }).click();
  await page.getByRole("checkbox", { name: "Tags" }).uncheck();
  await page.keyboard.press("Escape");
  await expect(sidebar(page).getByRole("treeitem", { name: /^Tags/ })).toHaveCount(0);

  // Après redémarrage, les choix sont conservés.
  await page.reload();
  await expect(sidebar(page).getByRole("treeitem", { name: /Local/ })).toHaveAttribute("aria-expanded", "false");
  await expect(sidebar(page).getByRole("button", { name: /1 section masquée/ })).toBeVisible();
});

test("chaque onglet garde sa sélection", async ({ page }) => {
  await graph(page).getByRole("option").nth(3).click();
  const subject = await graph(page).getByRole("option", { selected: true }).locator(".commit-msg").innerText();

  await page.getByRole("button", { name: "Accueil" }).click();
  await page.getByRole("button", { name: "Ouvrir", exact: true }).click();
  await expect(tab(page, "api-backend")).toHaveAttribute("aria-selected", "true");
  // api-backend a des modifications : la ligne « en cours » y est sélectionnée d'office.
  await expect(graph(page).getByRole("option", { selected: true })).toContainText("Modifications en cours");

  await tab(page, "GitGR").click();
  await expect(graph(page).getByRole("option", { selected: true })).toContainText(subject);
});

test("Échap ferme le menu des sections sans fermer le diff ouvert", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  await panel(page).locator(".file-row").first().click();
  const diff = page.getByRole("region", { name: /^Diff de / });
  await expect(diff).toBeVisible();

  await sidebar(page).getByRole("button", { name: "Sections affichées" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Sections affichées" })).toHaveCount(0);
  await expect(diff).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(diff).toHaveCount(0);
});

test("fichiers d'un commit en arborescence, choix conservé au redémarrage", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await panel(page).getByRole("button", { name: "Arborescence" }).click();
  const files = panel(page).getByRole("tree", { name: /fichiers? modifiés?/ });
  await expect(files.locator(".file-dir-row").first()).toBeVisible();

  await page.reload();
  await graph(page).getByRole("option").first().click();
  await expect(panel(page).getByRole("button", { name: "Arborescence" })).toHaveAttribute("aria-pressed", "true");
  await expect(files.locator(".file-dir-row").first()).toBeVisible();
});

test("branche courante et modifications en attente mises en avant", async ({ page }) => {
  // GitGR (propre) : la branche dans la barre, la ligne du commit courant marquée, pas de pastille.
  await expect(page.locator(".branch-chip-label")).toHaveText("main");
  await expect(graph(page).locator(".commit-row.head")).toHaveCount(1);
  await expect(page.locator(".changes-pill")).toHaveCount(0);

  await page.getByRole("button", { name: "Accueil" }).click();
  await page.getByRole("button", { name: "Ouvrir", exact: true }).click();
  await expect(tab(page, "api-backend")).toHaveAttribute("aria-selected", "true");
  const pill = page.locator(".changes-pill");
  await expect(pill.locator(".pill-label")).toHaveText("4 modifications en attente");
  // Autre commit choisi, puis la pastille ramène aux modifications en cours.
  await graph(page).getByRole("option").nth(3).click();
  await pill.click();
  await expect(graph(page).getByRole("option", { selected: true })).toContainText("Modifications en cours");
  await expect(pill).toHaveClass(/\bon\b/);
});

test("badge ↑ du bouton Push : commits qui partent et leurs fichiers, avant de pousser", async ({ page }) => {
  await page.locator('[data-tool="push"] + .badge').hover();
  await page.getByRole("button", { name: "Voir le commit qui part au push" }).click();
  const view = page.getByRole("region", { name: "Ce qui part au push" });
  await expect(view.locator(".pull-view-title")).toHaveText("1 commit à pusher vers origin/main");
  // La vue prend toute la largeur : pas de panneau des détails.
  await expect(panel(page)).toHaveCount(0);
  const commits = view.getByRole("listbox", { name: "1 commit" }).getByRole("option");
  await expect(commits).toHaveCount(2);
  await expect(commits.first()).toHaveText(/Toute la plage/);
  await expect(commits.nth(1)).toContainText("fix: correctif local pas encore poussé");
  await view.locator(".file-row").first().click();
  await expect(view.locator(".diff-body tr.add").first()).toBeVisible();
  // Choisir le commit centre la vue sur lui : ses fichiers ; « Toute la plage » revient au cumul.
  await commits.nth(1).click();
  await expect(view.locator(".section-h").nth(1)).toContainText(/dans [0-9a-f]{7}/);
  await expect(view.locator(".diff-body tr.add").first()).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(commits.first()).toHaveAttribute("aria-selected", "true");
  await expect(view.locator(".section-h").nth(1)).not.toContainText(/dans [0-9a-f]{7}/);
  // Échap revient au graphe.
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(graph(page)).toBeVisible();
});

test.describe("sélection de plusieurs commits", () => {
  const picked = (page: Page) => page.getByRole("complementary", { name: "Commits sélectionnés" });

  test("Maj+clic : plage, fichiers cumulés et diff de la plage ; un clic simple revient à un commit", async ({ page }) => {
    const rows = graph(page).getByRole("option");
    await rows.nth(4).click();
    await rows.nth(6).click({ modifiers: ["Shift"] });
    await expect(graph(page).getByRole("option", { selected: true })).toHaveCount(3);
    await expect(picked(page)).toContainText("3 commits sélectionnés");
    await expect(picked(page).getByRole("listbox", { name: "Commits choisis" }).getByRole("option")).toHaveCount(3);
    // Maj+↓ étend la plage d'un commit.
    await page.keyboard.press("Shift+ArrowDown");
    await expect(picked(page)).toContainText("4 commits sélectionnés");

    await rows.nth(1).click();
    await expect(picked(page)).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
  });

  test("plage : « Copier le diff » au clic droit d'un fichier cumulé", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const rows = graph(page).getByRole("option");
    await rows.nth(4).click();
    await rows.nth(6).click({ modifiers: ["Shift"] });
    await picked(page).locator(".file-row").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copier le diff" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^diff --git a\/\S+ b\/\S+\s/);
  });

  test("Ctrl+clic sur des commits épars : liste seulement, puis cherry-pick du lot sur la branche courante", async ({ page }) => {
    const rows = graph(page).getByRole("option");
    // Trois commits espacés, aucun de fusion (refusés au cherry-pick).
    const all = await rows.locator(".commit-msg").allInnerTexts();
    const idx = [2, 9, 15].map((i) => all.findIndex((m, k) => k >= i && !m.startsWith("Merge")));
    const subjects = idx.map((i) => all[i]);
    await rows.nth(idx[0]).click();
    await rows.nth(idx[1]).click({ modifiers: ["Control"] });
    await rows.nth(idx[2]).click({ modifiers: ["Control"] });
    await expect(picked(page)).toContainText("Sélectionnez une plage contiguë");
    await picked(page).getByRole("button", { name: "Cherry-pick (3)" }).click();
    await expect(page.getByText("Cherry-pick de 3 commits sur main terminé.")).toBeVisible();
    // Les trois nouveaux commits en haut, le plus récent d'abord (appliqués du plus ancien au plus récent).
    await expect(rows.nth(0)).toContainText(subjects[0]);
    await expect(rows.nth(2)).toContainText(subjects[2]);
  });
});

test("reset de main sur un commit plus ancien, puis le reflog retrouve l'ancienne position", async ({ page }) => {
  const rows = graph(page).getByRole("option");
  const lost = await rows.first().locator(".commit-msg").innerText();
  await rows.nth(1).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Reset de main ici…" }).click();
  const dialog = page.getByRole("alertdialog", { name: /^Reset de main sur/ });
  await dialog.getByRole("radio", { name: "Soft" }).check();
  await dialog.getByRole("button", { name: "Reset soft" }).click();
  await expect(page.getByText(/main est maintenant sur/)).toBeVisible();

  await page.getByRole("button", { name: "Reflog" }).click();
  const view = page.getByRole("region", { name: "Reflog" });
  const entries = view.getByRole("listbox", { name: "Où était HEAD" }).getByRole("option");
  // Opération traduite, ref choisie dans le titre.
  await expect(entries.first()).toContainText("Reset");
  await expect(view.getByRole("combobox", { name: "Où était" })).toHaveValue("HEAD");
  // L'ancienne position de HEAD : clic, ses détails à droite.
  await entries.nth(1).click();
  await expect(panel(page)).toContainText(lost);
  // Clic droit : ses actions (nouvelle branche…).
  await entries.nth(1).click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Nouvelle branche ici…" })).toBeVisible();
  await page.keyboard.press("Escape");
  // Au clavier : la liste a le focus, Maj+F10 ouvre aussi les actions de la position.
  await view.getByRole("listbox").focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Nouvelle branche ici…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
});

test("chercher dans les modifications : résultats, détails au clic, erreur d'expression, retour au graphe", async ({ page }) => {
  await page.getByRole("button", { name: "Chercher", exact: true }).click();
  const view = page.getByRole("region", { name: "Recherche dans les modifications" });
  await view.getByLabel("Texte cherché").fill("perf: rendu virtualisé");
  await view.getByRole("button", { name: "Chercher" }).click();
  const results = view.getByRole("listbox", { name: /commits?/ }).getByRole("option");
  await expect(results.first()).toContainText("perf: rendu virtualisé des lignes");
  // Après la recherche, la liste a le focus.
  await expect(view.getByRole("listbox", { name: /commits?/ })).toBeFocused();
  // Deux volets : le commit choisi, ses fichiers où le texte change et leur diff ; pas de panneau.
  await results.first().click();
  await expect(panel(page)).toHaveCount(0);
  await expect(view.locator(".search-detail .section-h")).toContainText(/où le texte change dans [0-9a-f]{7}/);
  await expect(view.locator(".search-detail .diff-body tr.add").first()).toBeVisible();

  await view.getByLabel("Regex").check();
  await view.getByLabel("Texte cherché").fill("perf(");
  await view.getByRole("button", { name: "Chercher" }).click();
  await expect(view.getByRole("alert")).toContainText("Expression régulière invalide.");
  // Les résultats précédents restent affichés sous l'erreur.
  await expect(results.first()).toBeVisible();
  await view.getByLabel("Texte cherché").focus();

  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(graph(page)).toBeVisible();
});

test("résultats de la recherche dans les modifications mis en évidence dans le graphe, F3 pour les parcourir", async ({ page }) => {
  await page.getByRole("button", { name: "Chercher", exact: true }).click();
  const view = page.getByRole("region", { name: "Recherche dans les modifications" });
  await view.getByLabel("Texte cherché").fill("perf: rendu virtualisé");
  await view.getByRole("button", { name: "Chercher" }).click();
  await expect(view.getByRole("listbox", { name: /commits?/ }).getByRole("option").first()).toBeVisible();
  await view.getByRole("button", { name: "Voir dans le graphe" }).click();

  await expect(view).toHaveCount(0);
  const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
  await expect(bar).toContainText("Changements de « perf: rendu virtualisé »");
  await expect(graph(page).locator(".commit-row.found").first()).toBeVisible();
  await graph(page).focus();
  await page.keyboard.press("F3");
  await expect(graph(page).getByRole("option", { selected: true })).toContainText("perf: rendu virtualisé");
  await expect(bar.getByRole("status")).toContainText(/^1 \/ \d+/);
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(graph(page).locator(".commit-row.dim")).toHaveCount(0);
});

test("recherche dans les modifications : « Copier le diff » au clic droit du fichier montré", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Chercher", exact: true }).click();
  const view = page.getByRole("region", { name: "Recherche dans les modifications" });
  await view.getByLabel("Texte cherché").fill("perf: rendu virtualisé");
  await view.getByRole("button", { name: "Chercher" }).click();
  await view.getByRole("listbox", { name: /commits?/ }).getByRole("option").first().click();
  const path = view.locator(".diff-head .diff-path").first();
  await expect(path).toBeVisible();
  const name = (await path.innerText()).trim();
  await path.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copier le diff" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(`diff --git a/${name} b/${name}`);
});

test("clic droit sur un commit : revert, un nouveau commit l'annule en haut de main", async ({ page }) => {
  const rows = graph(page).getByRole("option");
  const all = await rows.locator(".commit-msg").allInnerTexts();
  const i = all.findIndex((m, k) => k >= 3 && !m.startsWith("Merge"));
  await rows.nth(i).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Revert de ce commit" }).click();
  await expect(page.getByText("Revert sur main terminé.")).toBeVisible();
  await expect(rows.first()).toContainText(`Revert "${all[i]}"`);
});

test("squash des deux derniers commits de main : un seul commit, avec le message choisi", async ({ page }) => {
  const rows = graph(page).getByRole("option");
  // HEAD et son parent (lu dans les détails).
  await rows.nth(0).click();
  const parent = (await panel(page).locator(".parents .link").first().innerText()).trim();
  await graph(page).getByRole("option").filter({ has: page.locator(".commit-sha", { hasText: parent }) }).click({ modifiers: ["Control"] });
  await page.getByRole("complementary", { name: "Commits sélectionnés" }).getByRole("button", { name: "Squash (2)…" }).click();
  const dialog = page.getByRole("dialog", { name: "Squash de 2 commits" });
  await dialog.getByRole("textbox").fill("deux en un");
  await dialog.getByRole("button", { name: "Réunir" }).click();
  // Le second est déjà sur origin/main : confirmation demandée.
  await page.getByRole("alertdialog", { name: "Commits déjà pushés" }).getByRole("button", { name: "Réunir quand même" }).click();
  await expect(page.getByText("2 commits réunis en un seul.")).toBeVisible();
  await expect(rows.first()).toContainText("deux en un");
});

test("message d'un commit : modifié depuis le panneau, puis du menu (déjà pushé), brouillon gardé, annulé", async ({ page }) => {
  const rows = graph(page).getByRole("option");
  await rows.nth(0).click();
  await panel(page).getByRole("button", { name: "Modifier le message…" }).click();
  const form = panel(page).getByRole("form", { name: "Modifier le message du commit" });
  const summary = form.getByRole("textbox", { name: /Message de commit/ });
  await expect(summary).toBeFocused();
  await expect(summary).toHaveValue("fix: correctif local pas encore poussé");
  // Vide : rien ne part.
  await summary.fill("");
  await page.keyboard.press("Control+Enter");
  await expect(form.getByRole("button", { name: "Enregistrer" })).toHaveAttribute("aria-disabled", "true");
  await summary.fill("fix: titre corrigé");
  // Un autre commit regardé entre-temps : le texte reste.
  await rows.nth(2).click();
  await expect(form).toHaveCount(0);
  await rows.nth(0).click();
  await expect(summary).toHaveValue("fix: titre corrigé");
  await form.getByRole("textbox", { name: /Description/ }).fill("Nouvelle description.");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText("Message du commit modifié.")).toBeVisible();
  await expect(rows.first()).toContainText("fix: titre corrigé");
  await expect(panel(page).getByRole("heading", { name: "fix: titre corrigé" })).toBeFocused();
  await expect(panel(page)).toContainText("Nouvelle description.");

  // Échap : rien de changé, le titre reprend le focus.
  await panel(page).getByRole("button", { name: "Modifier le message…" }).click();
  await page.keyboard.press("Escape");
  await expect(panel(page).getByRole("heading", { name: "fix: titre corrigé" })).toBeFocused();

  // Le parent est déjà sur origin/main : confirmation.
  const parent = (await panel(page).locator(".parents .link").first().innerText()).trim();
  await graph(page).getByRole("option").filter({ has: page.locator(".commit-sha", { hasText: parent }) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Modifier le message…" }).click();
  await summary.fill("titre du parent");
  await page.keyboard.press("Enter");
  await page.getByRole("alertdialog", { name: "Modifier un commit déjà pushé ?" }).getByRole("button", { name: "Modifier quand même" }).click();
  await expect(graph(page).getByRole("option", { name: /titre du parent/ })).toHaveAttribute("aria-selected", "true");
  await expect(rows.first()).toContainText("fix: titre corrigé");
});

test("message d'un commit d'une autre branche : grisé, avec la raison", async ({ page }) => {
  await sidebar(page).getByRole("treeitem", { name: /^graph-rendering/ }).first().click();
  const row = graph(page).getByRole("option", { selected: true });
  await expect(row).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Copier le SHA" })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Modifier le message…" })).toHaveCount(0);
  await row.click({ button: "right" });
  const item = page.getByRole("menuitem", { name: "Modifier le message…" });
  await expect(item).toBeDisabled();
  await expect(item).toHaveAttribute("title", /n’est pas sur main/);
});

test("tout au clavier : focus au graphe, menu d'un commit (Maj+F10), détails (Entrée), retour (Ctrl+G)", async ({ page }) => {
  // À l'ouverture du dépôt, le focus est déjà sur le graphe.
  await expect(graph(page)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Copier le SHA" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(graph(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(panel(page).locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Control+g");
  await expect(graph(page)).toBeFocused();
});

test("ligne « en cours » : clic droit pour tout indexer, stasher ou tout annuler", async ({ page }) => {
  await openNextRepo(page, "api-backend");
  const wip = graph(page).getByRole("option", { name: /^Modifications en cours/ });
  await wip.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Tout stager", "Stasher les modifications", "Ajouter le stagé à un commit…", "Tout abandonner…"]);
  await menu.getByRole("menuitem", { name: "Tout abandonner…" }).click();
  await expect(page.getByRole("alertdialog").or(page.getByRole("dialog"))).toContainText("Abandonner toutes les modifications ?");
});

test("annoter un diff : marge de blame (Ctrl+Alt+B), clic = détails, B au clavier, clic droit sur les numéros", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  await panel(page).locator(".file-row").first().dblclick();
  const diff = page.getByRole("region", { name: /^Diff de / });
  await expect(diff.locator(".ann")).toHaveCount(0);
  await page.keyboard.press("Control+Alt+b");
  await expect(diff.getByRole("button", { name: "Annoter (blame)" })).toHaveAttribute("aria-pressed", "true");
  const starts = diff.locator(".ann.start");
  await expect(starts.first()).toContainText("·");
  // Clic sur la marge : le commit de la ligne dans le panneau des détails.
  const summary = (await starts.first().getAttribute("title"))!.split("\n")[0];
  await starts.first().click();
  await expect(panel(page).getByRole("heading", { name: summary })).toBeVisible();
  // Au clavier : B sur la ligne active donne aussi ses détails, Maj+B ses actions.
  const grid = diff.getByRole("grid");
  await grid.focus();
  await page.keyboard.press("Shift+b");
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Blame avant ce commit" })).toBeVisible();
  await page.keyboard.press("Escape");
  // Clic droit sur un numéro : masquer les annotations.
  await diff.locator("td.ln").first().click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Masquer les annotations" }).click();
  await expect(diff.locator(".ann")).toHaveCount(0);
});

test("détails : signature du commit vérifiée, rien pour un commit non signé", async ({ page }) => {
  await graph(page).getByRole("option").first().click();
  await expect(panel(page).locator(".signature-line")).toHaveText(/Signé \(SSH\), vérifié/);
  await graph(page).getByRole("option").nth(1).click();
  await expect(panel(page).getByRole("heading", { name: "feat(graph): rendu canvas virtualisé" })).toBeVisible();
  await expect(panel(page).locator(".signature-line")).toHaveCount(0);
});

test("commits d'un fichier mis en avant dans le graphe, depuis son clic droit", async ({ page }) => {
  await graph(page).getByRole("option").nth(1).click();
  const file = panel(page).locator(".file-row").first();
  const name = (await file.getAttribute("title"))!.split(" → ").pop()!.split("\n")[0];
  await file.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mettre en avant ses commits dans le graphe" }).click();
  const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
  await expect(bar).toContainText(`Changements de « ${name} »`);
  await expect(graph(page).locator(".commit-row.found").first()).toBeVisible();
  await expect(graph(page).locator(".commit-row.dim").first()).toBeVisible();
});

test("une branche mise en avant dans le graphe : ses commits, les autres estompés", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await page.getByRole("tree").getByRole("treeitem", { name: /ssh-agent/ }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Mettre en avant ses commits dans le graphe" }).click();
  const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
  await expect(bar).toContainText("Commits de « fix/ssh-agent »");
  await expect(graph(page).locator(".commit-row.found").first()).toBeVisible();
  await expect(graph(page).locator(".commit-row.dim").first()).toBeVisible();
});

test("blame d'un très long fichier : seules les lignes proches de la vue rendues, Fin et F7 y vont", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").nth(1).click();
  await panel(page).locator(".file-row", { hasText: "package-lock.json" }).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Blame", exact: true }).click();
  const grid = page.getByRole("region", { name: "Blame" }).getByRole("grid");
  await expect(grid).toBeFocused();
  await expect(grid).toHaveAttribute("aria-rowcount", "12000");
  expect(await grid.locator("tr[data-row]").count()).toBeLessThan(200);
  // Fin : la dernière ligne rendue, active et en vue.
  await page.keyboard.press("End");
  await expect(grid).toHaveAttribute("aria-activedescendant", "blame-l-11999");
  await expect(grid.locator("tr.active")).toContainText("ligne 12000 de package-lock.json");
  await expect(grid.locator("tr.active")).toBeInViewport();
  // Début, puis F7 : le début du bloc suivant (blocs de 7 lignes).
  await page.keyboard.press("Home");
  await page.keyboard.press("F7");
  await expect(grid).toHaveAttribute("aria-activedescendant", "blame-l-7");
  await expect(grid.locator("tr.active")).toBeInViewport();
  expect(await grid.locator("tr[data-row]").count()).toBeLessThan(200);
});

test("très long diff : affiché d'office, seules les lignes proches de la vue rendues", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await graph(page).getByRole("option").nth(1).click();
  await panel(page).locator(".file-row", { hasText: "package-lock.json" }).click();
  const diff = page.getByRole("region", { name: "Diff de package-lock.json" });
  const grid = diff.getByRole("grid");
  await expect(grid).toBeVisible();
  expect(await grid.locator("tr[data-item]").count()).toBeLessThan(300);
  // Fin : la dernière ligne (bloc 30) rendue et active.
  await grid.focus();
  await page.keyboard.press("End");
  await expect(grid.locator("tr.active")).toContainText("paquet-29-199");
  await expect(grid.locator("tr.active")).toBeInViewport();
});