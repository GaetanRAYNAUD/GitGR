import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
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
        accounts: [{ id: "gitlab|https://gitlab.exemple.fr|camille", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille", name: null }],
      },
    ];
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await openNextRepo(page, "GitGR");
}

test("exécutions de CI : depuis la palette, filtres, relancer un échec, depuis le menu d'une branche", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("exécutions");
  await page.keyboard.press("Enter");
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  const list = view.getByRole("listbox", { name: "Exécutions, la plus récente d’abord" });
  await expect(list.getByRole("option")).toHaveCount(3);
  await expect(list).toBeFocused();
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-label", "CI, En cours");

  // Filtre par pipeline (GitLab ; deux dans la liste : CI et Nuit).
  await view.getByRole("button", { name: /^Pipeline/ }).click();
  await page.getByRole("menuitemradio", { name: "Nuit" }).click();
  await expect(list.getByRole("option")).toHaveCount(1);
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-label", /^Nuit/);
  await view.getByRole("button", { name: /^Pipeline/ }).click();
  await page.getByRole("menuitemradio", { name: "Tous les pipelines" }).click();
  await expect(list.getByRole("option")).toHaveCount(3);

  // Filtre d'état : un groupe radio, aux flèches.
  const states = view.getByRole("radiogroup", { name: /état/i });
  await states.getByRole("radio", { name: "Toutes" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(states.getByRole("radio", { name: "En échec" })).toHaveAttribute("aria-checked", "true");
  await expect(list.getByRole("option")).toHaveCount(1);
  await list.getByRole("option").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Relancer les jobs en échec ou annulés" }).click();
  await expect(page.getByText("CI : jobs en échec relancés.")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
  await locals.getByRole("treeitem", { name: /^main( |$)/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Voir ses exécutions de CI" }).click();
  await expect(view.getByRole("listbox").getByRole("option")).toHaveCount(2);
  await expect(view.getByRole("button", { name: /^Branche/ })).toContainText("main");
});

test("CI d'un commit dans ses détails : une pastille par exécution, rien pour un commit sans CI", async ({ page }) => {
  await seed(page);
  const graph = page.getByRole("listbox", { name: "Historique des commits" });
  const details = page.getByRole("complementary", { name: "Détails du commit" });
  await graph.getByRole("option").first().click();
  const ci = details.getByRole("group", { name: "Exécutions de CI de ce commit" });
  await expect(ci.getByRole("button", { name: "CI, Réussie" })).toBeVisible();
  await expect(ci.getByRole("button", { name: "E2E, En échec" })).toBeVisible();
  // Un autre commit : pas d'exécution, pas de ligne.
  await graph.getByRole("option").nth(2).click();
  await expect(details.getByRole("heading")).toBeVisible();
  await page.waitForTimeout(600);
  await expect(ci).toHaveCount(0);
});

test("détail d'une exécution : jobs, étape en échec dépliée, journal en couleurs, recherche, annuler", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("exécutions");
  await page.keyboard.press("Enter");
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  const list = view.getByRole("listbox", { name: "Exécutions, la plus récente d’abord" });
  await expect(list).toBeFocused();

  // Entrée sur l'exécution en échec (la 2e) : ses jobs, le job en échec choisi d'office.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  // Jobs rangés par état, comme l'onglet Checks : en échec ouvert, réussis repliés.
  const jobs = view.getByRole("tree", { name: "Jobs de l’exécution" });
  await expect(view.locator(".ci-detail .checks-total")).toHaveText("1 / 2 réussis");
  await expect(jobs.getByRole("treeitem", { name: "En échec (1)" })).toHaveAttribute("aria-expanded", "true");
  await expect(jobs.getByRole("treeitem", { name: "Réussis (1)" })).toHaveAttribute("aria-expanded", "false");
  await expect(jobs.getByRole("treeitem", { selected: true })).toHaveAttribute("aria-label", /test, En échec/);
  await expect(view.getByRole("button", { name: "Relancer le job en échec" })).toBeVisible();
  // Entrée sur l'exécution : le journal a le focus. Un autre job choisi ensuite au clavier : le
  // focus reste dans la liste (le journal ne le reprend pas).
  await expect(view.getByRole("region", { name: "Journal du job test" })).toBeFocused();
  await jobs.focus();
  await page.keyboard.press("End");
  await expect(jobs).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(jobs.getByRole("treeitem", { selected: true })).toHaveAttribute("aria-label", /lint, Réussi/);
  await expect(jobs).toBeFocused();
  await jobs.getByRole("treeitem", { name: /^test, / }).click();
  const log = view.getByRole("region", { name: "Journal du job test" });
  // Sections du journal (GitLab) : celles qui contiennent une erreur dépliées et marquées ;
  // couleurs ANSI ; ce qui suit la dernière section : « Fin du job ».
  await expect(log.locator(".ci-step-head").filter({ hasText: /Executing step_script/ })).toHaveAttribute("aria-expanded", "true");
  await expect(log.locator(".ci-step-head").filter({ hasText: /Executing step_script/ })).toContainText("contient une erreur");
  await expect(log.locator(".ci-step-head").filter({ hasText: /^Fin du job/ })).toHaveAttribute("aria-expanded", "true");
  await expect(log.locator(".ci-step-head").filter({ hasText: /^Début du job/ })).toHaveAttribute("aria-expanded", "false");
  await expect(log.locator(".ci-line").last()).toHaveText(/ERROR: Job failed: exit code 1/);
  await expect(log.locator(".ansi-1").last()).toHaveText("ERROR: Job failed: exit code 1");
  await expect(log.locator(".ci-step-head").filter({ hasText: /Install/ })).toContainText("55 s");

  // Recherche (Ctrl+F depuis le journal) : sur le résultat (étape repliée ouverte au besoin).
  // Étapes au clavier : ↑ / ↓ de l'une à l'autre, ← / → les replient / déplient ; « Copier
  // l'étape ».
  const install = log.locator(".ci-step-head").filter({ hasText: /Install/ });
  await install.focus();
  await page.keyboard.press("ArrowRight");
  await expect(install).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(install).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowDown");
  await expect(install).not.toBeFocused();
  await expect(log.locator(".ci-step-head:focus")).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await expect(install).toBeFocused();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await log.getByRole("button", { name: /^Copier l’étape « Install/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /Étape « Install.* » copiée\./ })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.length).toBeGreaterThan(0);
  expect(copied).not.toContain("\u001b");

  await log.focus();
  await page.keyboard.press("Control+f");
  const search = view.getByRole("textbox", { name: "Chercher dans le journal" });
  await expect(search).toBeFocused();
  await search.fill("ops.test");
  await search.press("Enter");
  await expect(view.getByRole("status").filter({ hasText: "1 / 1" })).toBeVisible();
  await expect(log.locator(".ci-step-head").filter({ hasText: /Executing step_script/ })).toHaveAttribute("aria-expanded", "true");
  await expect(log.locator(".ci-line.current")).toHaveText(/ops\.test\.ts \(1 en échec\)/);
  // Le mot trouvé est surligné, pas seulement la ligne.
  await expect(log.locator(".ci-line.current mark")).toHaveText("ops.test");
  await expect(log.locator(".ansi-1").first()).toHaveText("✗");

  // Échap : la recherche, puis le détail, puis l'écran.
  await search.press("Escape");
  await expect(search).toHaveValue("");
  // Le détail suit la ligne choisie dans la liste (le focus y reste).
  await list.focus();
  await page.keyboard.press("ArrowUp");
  await expect(view.getByRole("region", { name: "Journal du job build" })).toBeVisible();
  await expect(list).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(log).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(jobs).toHaveCount(0);
  await expect(list).toBeFocused();
  // La croix ferme aussi le détail, et rend le focus à la liste.
  await page.keyboard.press("Enter");
  await view.getByRole("button", { name: "Fermer le détail de l’exécution" }).click();
  await expect(jobs).toHaveCount(0);
  await expect(list).toBeFocused();

  // Exécution en cours : GitLab donne le journal en cours ; annulation avec confirmation.
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(view.getByRole("region", { name: "Journal du job build" })).toContainText("Compilation…");
  await list.getByRole("option").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Annuler l’exécution…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Annuler l’exécution" }).click();
  await expect(page.getByText("CI : annulation demandée.")).toBeVisible();
  // Focus rendu après la confirmation.
  await expect(page.locator("body")).not.toBeFocused();
});

test("job manuel de GitLab : groupe « À lancer », lancé du menu au clavier ou du bouton", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("exécutions");
  await page.keyboard.press("Enter");
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  await view.getByRole("option", { name: /^Nuit/ }).click();
  const jobs = view.getByRole("tree", { name: "Jobs de l’exécution" });
  // Jamais replié d'office : c'est une action à faire.
  await expect(jobs.getByRole("treeitem", { name: "À lancer (1)" })).toHaveAttribute("aria-expanded", "true");
  await expect(view.locator(".ci-detail .checks-summary")).toContainText("1 à lancer");
  await jobs.getByRole("treeitem", { name: /deploy, Manuel/ }).click();
  await expect(view.getByRole("button", { name: "Relancer ce job" })).toHaveCount(0);
  await expect(view.getByRole("button", { name: "Lancer ce job" })).toBeVisible();
  await jobs.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Lancer ce job" }).click();
  await expect(page.getByText("deploy : job lancé.")).toBeVisible();
  await expect(jobs.getByRole("treeitem", { name: "En cours (1)" })).toBeVisible();
  await expect(jobs.getByRole("treeitem", { name: /À lancer/ })).toHaveCount(0);
});

test("CI dans la barre latérale et le graphe : pastille sur les commits, section qui ouvre une exécution", async ({ page }) => {
  await seed(page);
  const graph = page.getByRole("listbox", { name: "Historique des commits" });
  // Exécution en cours sur le dernier commit, en échec sur le troisième (historique simulé).
  await expect(graph.getByRole("option").nth(0)).toHaveAttribute("aria-label", /CI : En cours \(CI\)/);
  await expect(graph.getByRole("option").nth(2).locator(".graph-ci.ci-failure")).toBeVisible();
  await expect(graph.getByRole("option").nth(1).locator(".graph-ci")).toHaveCount(0);

  // Section repliée d'office ; dépliée, ses exécutions ; un clic ouvre la vue sur celle-ci.
  const tree = page.getByRole("tree");
  const section = tree.getByRole("treeitem", { name: "CI", exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
  const failed = tree.getByRole("treeitem", { name: "CI, En échec" });
  await expect(failed).toBeVisible();
  await failed.click();
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  await expect(view.getByRole("listbox", { name: "Exécutions, la plus récente d’abord" }).getByRole("option", { selected: true })).toHaveAttribute("aria-label", "CI, En échec");
  await expect(view.getByRole("tree", { name: "Jobs de l’exécution" })).toBeVisible();
  // Ouverte depuis la barre latérale : la liste des jobs a le focus ; Ctrl+J passe au journal et
  // revient. Échap remonte d'un niveau à chaque fois : le journal vers les jobs, le détail, l'écran.
  const jobsTree = view.getByRole("tree", { name: "Jobs de l’exécution" });
  await expect(jobsTree).toBeFocused();
  await page.keyboard.press("Control+j");
  await expect(view.getByRole("region", { name: /^Journal du job/ })).toBeFocused();
  await page.keyboard.press("Control+j");
  await expect(jobsTree).toBeFocused();
  await page.keyboard.press("Control+j");
  await page.keyboard.press("Escape");
  await expect(jobsTree).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);

  await tree.getByRole("treeitem", { name: "Toutes les exécutions" }).click();
  await expect(view.getByRole("listbox", { name: "Exécutions, la plus récente d’abord" }).getByRole("option")).toHaveCount(3);
});

test("lancer un pipeline à la main : variables, refus de GitLab, puis l'exécution dans la liste", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("lancer un workflow");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Lancer un pipeline" });
  await expect(dialog).toContainText("main");
  // Le premier champ a le focus : la branche.
  await expect(dialog.getByRole("button", { name: /^Branche/ })).toBeFocused();
  const variables = dialog.getByLabel(/Variables/);
  await variables.fill("pas une variable");
  await expect(dialog.getByRole("button", { name: "Lancer" })).toBeDisabled();
  await expect(variables).toHaveAccessibleDescription("Ligne 1 : pas de la forme NOM=valeur.");
  // GitLab refuse : le message reste dans la fenêtre.
  await variables.fill("FAIL=1");
  await dialog.getByRole("button", { name: "Lancer" }).click();
  await expect(dialog.getByRole("alert")).toContainText("GitLab ne connaît pas la branche main : pushez-la sur origin, puis relancez.");
  await expect(dialog.getByRole("alert")).toContainText("Reference not found");
  // Le focus revient au bouton qui a lancé (pas au corps de la page).
  await expect(dialog.getByRole("button", { name: "Lancer" })).toBeFocused();
  await variables.fill("DEPLOY=staging");
  await page.keyboard.press("Control+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Pipeline lancé sur main.")).toBeVisible();
  // La branche locale a un commit non poussé : la fenêtre le disait (vérifié à la réouverture).

  // L'écran des exécutions : la nouvelle exécution en tête, « Lancer… » rouvre la fenêtre.
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("exécutions");
  await page.keyboard.press("Enter");
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  await expect(view.getByRole("listbox").getByRole("option").first()).toHaveAttribute("aria-label", "Pipeline #400, En attente");
  await view.getByRole("button", { name: "Lancer…" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("status").filter({ hasText: "non pushé" })).toContainText("main a 1 commit non pushé");
  // Les variables de la fois précédente sont reprises ; une saisie demande confirmation avant Échap.
  await expect(variables).toHaveValue("DEPLOY=staging");
  await variables.fill("DEPLOY=prod");
  await page.keyboard.press("Escape");
  await expect(dialog.getByText("Abandonner la saisie ?")).toBeVisible();
  await dialog.getByRole("button", { name: "Abandonner" }).click();
  await expect(dialog).toHaveCount(0);
});

test("lancer un workflow GitHub (dépôt simulé sur GitHub) : workflow, paramètres, lancement", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const path = "C:/Users/demo/Projects/site-web";
    localStorage.setItem(
      "gitgr.mock-state",
      JSON.stringify({
        repos: [{ path, name: "site-web", lastOpened: 1 }],
        session: { openTabs: [path], active: path },
        settings: { theme: "system", language: "system" },
        profiles: [
          { id: "p-perso", name: "Perso", userName: "Demo", userEmail: "demo@perso.fr", sshKey: null, rules: ["github.com"], color: 2, accounts: [{ id: "github|https://github.com|demo", kind: "github", url: "https://github.com", login: "demo", name: null }] },
        ],
      }),
    );
  });
  await page.reload();
  // Onglet du dépôt ouvert : la palette connaît ses commandes (Ctrl+P plus tôt serait perdu).
  await expect(page.getByRole("tab", { name: "site-web" })).toBeVisible();
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("lancer un workflow");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Lancer un workflow" });
  await expect(dialog).toContainText("Sur GitHub · demo/site-web");
  await expect(dialog.getByRole("button", { name: /^Workflow/ })).toContainText("Nouvelle version");
  await expect(dialog).toContainText(".github/workflows/release.yml");
  // Paramètres : le choix (première option par défaut), la case, le texte libre.
  await expect(dialog.getByRole("button", { name: /^level/ })).toContainText("patch");
  await dialog.getByRole("button", { name: /^level/ }).click();
  await page.getByRole("menuitemradio", { name: "minor" }).or(page.getByRole("menuitem", { name: "minor" })).click();
  await dialog.getByRole("checkbox", { name: /dry/ }).check();
  await dialog.getByRole("textbox", { name: /note/ }).fill("Correctifs");
  await dialog.getByRole("button", { name: "Lancer" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("« Nouvelle version » lancé sur main.")).toBeVisible();
  // « Voir les exécutions » : toutes les branches (pas seulement main), numéro de chaque exécution.
  await page.getByRole("button", { name: "Voir", exact: true }).click();
  const runs = page.getByRole("region", { name: "Exécutions de CI" });
  await expect(runs.getByRole("button", { name: /^Branche/ })).toContainText("Toutes les branches");
  await expect(runs.getByRole("listbox").getByRole("option", { name: /^CI #42, / })).toBeVisible();
  await page.keyboard.press("Escape");

  // Une branche où aucun workflow ne se lance à la main : la raison, bouton désactivé.
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("lancer un workflow");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: /^Branche/ }).click();
  await page.getByRole("menuitemradio", { name: "feature/graph-rendering" }).or(page.getByRole("menuitem", { name: "feature/graph-rendering" })).click();
  await expect(dialog).toContainText("Aucun workflow de cette branche ne se lance à la main");
  await expect(dialog.getByRole("button", { name: "Lancer" })).toBeDisabled();
});

test("exécutions de CI : un clic ouvre les jobs, colonnes nommées", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("exécutions");
  await page.keyboard.press("Enter");
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  await expect(view.locator(".ci-head")).toContainText("Pipeline");
  await expect(view.locator(".ci-head")).toContainText("Déclencheur");
  const list = view.getByRole("listbox", { name: "Exécutions, la plus récente d’abord" });
  await list.getByRole("option", { name: "CI, En échec" }).click();
  await expect(view.getByRole("tree", { name: "Jobs de l’exécution" })).toBeVisible();
  await expect(view.getByRole("button", { name: "Ouvrir sur GitLab" })).toBeVisible();
});

test("barre des exécutions de CI : filtres près du titre, « En tant que » au bout, F5 sur Relire", async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 900 });
  await seed(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("exécutions");
  await page.keyboard.press("Enter");
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  await expect(view.getByRole("listbox").getByRole("option")).toHaveCount(3);
  const head = view.locator("header");
  const title = await head.locator(".pull-view-title").boundingBox();
  const branch = await view.getByRole("button", { name: /^Branche/ }).boundingBox();
  const as = await head.locator(".ci-as").boundingBox();
  const bar = await head.boundingBox();
  // Le premier filtre suit le titre, au lieu d'être rejeté à l'autre bout d'un grand écran.
  expect(branch!.x - (title!.x + title!.width)).toBeLessThan(40);
  const states = await view.getByRole("radiogroup", { name: /état/i }).boundingBox();
  expect(states!.x).toBeLessThan(bar!.x + bar!.width / 2);
  expect(as!.x + as!.width).toBeGreaterThan(bar!.x + bar!.width - 40);
  const refresh = view.getByRole("button", { name: "Actualiser la CI" });
  await expect(refresh).toHaveAttribute("aria-keyshortcuts", "F5");
  await expect(refresh).toHaveAttribute("title", "Actualiser la CI (F5)");
});

test("me prévenir à la fin : cloche sur la ligne, message, notification qui ouvre l'exécution", async ({ page }) => {
  await page.clock.install();
  await seed(page);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("exécutions");
  await page.keyboard.press("Enter");
  const view = page.getByRole("region", { name: "Exécutions de CI" });
  const rows = view.getByRole("listbox").getByRole("option");
  // Finie : rien à suivre.
  await rows.nth(1).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Me prévenir à la fin" })).toBeDisabled();
  await page.keyboard.press("Escape");

  await rows.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Me prévenir à la fin" }).click();
  await expect(rows.first().getByTitle("GitGR vous préviendra à la fin")).toBeVisible();
  // Le détail a la même commande, en bascule.
  await rows.first().click();
  const bell = view.getByRole("button", { name: "Me prévenir à la fin" });
  await expect(bell).toHaveAttribute("aria-pressed", "true");
  await bell.press("Enter");
  await expect(bell).toHaveAttribute("aria-pressed", "false");
  await bell.press("Enter");
  await expect(bell).toHaveAttribute("aria-pressed", "true");

  // Un job suivi a sa cloche lui aussi.
  const job = view.getByRole("treeitem", { name: /build/ });
  await job.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Me prévenir à la fin" }).click();
  await expect(job.getByTitle("GitGR vous préviendra à la fin")).toBeVisible();
  await job.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ne plus me prévenir" }).click();

  await page.evaluate(() => ((window as unknown as { __mockCiEnd: string }).__mockCiEnd = "success"));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await page.clock.runFor(21_000);
  await expect(page.getByText("CI : Réussie — GitGR · main")).toBeVisible();
  const sent = await page.evaluate(() => (window as unknown as { __mockSystemNotifications: { title: string; body: string }[] }).__mockSystemNotifications);
  expect(sent.filter((n) => n.title.startsWith("CI"))).toEqual([{ title: "CI : Réussie", body: "GitGR · main" }]);
  await page.getByRole("button", { name: "Voir", exact: true }).click();
  await expect(view.getByRole("treeitem", { name: /build/ })).toBeVisible();
});
