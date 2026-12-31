import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

// Dépôt simulé « GitGR » : origin sur gitlab.exemple.fr. Backend simulé : src/lib/mockPulls.ts
// (!12 de camille.dupont, à relire par max ; !13 de max, à relire par camille.dupont, prête à
// fusionner ; !14 brouillon d'un fork).

const sidebar = (page: Page) => page.getByRole("navigation", { name: "Branches et tags" });
const pulls = (page: Page) => sidebar(page).locator(".pulls-group");
const item = (page: Page, ref: string) => pulls(page).locator(".pull-item", { hasText: ref });
const view = (page: Page) => page.locator(".pull-view");
const actions = (page: Page) => page.evaluate(() => (window as unknown as { __mockPullActions: { number: number; action: { type: string } }[] }).__mockPullActions);

async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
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
          accounts: [{ id: "gitlab|https://gitlab.exemple.fr|camille.dupont", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille.dupont", name: null }],
        },
      ],
    };
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await openNextRepo(page, "GitGR");
}

test("section Merge requests : filtres, étiquettes des branches, vue de suivi", async ({ page }) => {
  await seed(page);
  await expect(pulls(page).locator(".section-name")).toHaveText("Merge requests");
  await expect(pulls(page).locator(".pull-item")).toHaveCount(3);
  await pulls(page).getByRole("radio", { name: "Les miennes" }).click();
  await expect(pulls(page).locator(".pull-item")).toHaveCount(1);
  await expect(item(page, "!12")).toBeVisible();
  await pulls(page).getByRole("radio", { name: "À relire" }).click();
  await expect(pulls(page).locator(".pull-item")).toHaveCount(1);
  await expect(item(page, "!13")).toBeVisible();
  await pulls(page).getByRole("radio", { name: "Ouvertes" }).click();

  // La branche de la MR porte son numéro (barre latérale et graphe) ; un clic ouvre la vue.
  await expect(page.locator(".chip .chip-pull", { hasText: "!12" })).toBeVisible();
  await sidebar(page).locator(".side-pull", { hasText: "!12" }).first().click();
  await expect(view(page).locator(".pull-view-title")).toHaveText("Rendu du graphe sur canvas");
  await expect(view(page).getByText("Approbations requises manquantes.")).toBeVisible();
  await expect(view(page).getByRole("button", { name: /^Merger$/ }).last()).toBeDisabled();
  // Description en Markdown : commentaire du modèle masqué, titre, gras, code, cases, lien.
  const desc = view(page).locator(".pull-desc .md");
  await expect(desc).not.toContainText("Décrivez le changement");
  await expect(desc.getByRole("heading", { name: "Contexte" })).toBeVisible();
  await expect(desc.locator("strong")).toHaveText("canvas");
  await expect(desc.locator("p code")).toHaveText("drawVisible");
  await expect(desc.locator("pre code").first()).toHaveText("ctx.drawImage(lane, 0, y);");
  // Code coloré selon sa langue (```ts) ; section <details> repliée, ouverte au clic ou au clavier.
  await expect(desc.locator("pre .syn-fn").first()).toHaveText("drawImage");
  const fold = desc.locator("details.md-details");
  await expect(fold.locator("summary")).toHaveText("Mesures");
  await expect(fold.getByText("+16 ms par image")).toBeHidden();
  await fold.locator("summary").click();
  await expect(fold.locator(".syn-add")).toHaveText("+16 ms par image");
  await fold.locator("summary").press("Enter");
  await expect(fold.getByText("+16 ms par image")).toBeHidden();
  await expect(desc.getByRole("checkbox")).toHaveCount(2);
  await expect(desc.getByRole("checkbox").first()).toBeChecked();
  await expect(desc.getByRole("link", { name: "la doc" })).toHaveAttribute("href", "https://example.com/canvas");

  // Réponse à un fil sur le code, puis résolution.
  await view(page).getByRole("button", { name: "Répondre" }).click();
  await view(page).getByRole("textbox", { name: "Répondre" }).fill("Pour rester lisible.");
  // Échap pendant la saisie ferme la réponse (pas la vue) en gardant son texte ; le focus
  // revient au bouton, qui la rouvre.
  await view(page).getByRole("textbox", { name: "Répondre" }).press("Escape");
  await expect(view(page)).toBeVisible();
  const resume = view(page).getByRole("button", { name: "Reprendre la réponse" });
  await expect(resume).toBeFocused();
  await resume.press("Enter");
  await expect(view(page).getByRole("textbox", { name: "Répondre" })).toHaveValue("Pour rester lisible.");
  await view(page).locator(".pull-reply").getByRole("button", { name: "Répondre" }).click();
  await expect(view(page).locator(".pull-text").getByText("Pour rester lisible.")).toBeVisible();
  await view(page).getByRole("button", { name: "Résoudre le fil" }).click();
  await expect(view(page).getByText("résolu")).toBeVisible();

  // Fichiers : liste lue en local, diff avec le nombre de lignes ajoutées / supprimées.
  await view(page).getByRole("tab", { name: "Fichiers" }).click();
  await view(page).locator(".pull-file-list .file-row").first().click();
  await expect(view(page).locator(".pull-file-diff .diff-stats")).toHaveText(/\+\d+−\d+/);
  // Clic droit sur un fichier (liste ou en-tête du diff) : le menu des fichiers.
  await view(page).locator(".pull-file-list .file-row").first().click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Copier le chemin", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await view(page).locator(".pull-file-diff .diff-path").click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Montrer dans le dossier" })).toBeVisible();
  await page.keyboard.press("Escape");
  // Checks : 1 réussi sur 2, dans le titre de l'onglet.
  await expect(view(page).getByRole("tab", { name: /Checks/ })).toContainText("1/3");
  await view(page).getByRole("tab", { name: /Checks/ }).click();
  // Groupés par état : en cours ouvert, réussis repliés.
  await expect(view(page).locator(".checks-total")).toHaveText("1 / 3 réussis");
  const tree = view(page).getByRole("tree", { name: "Checks" });
  await expect(tree.locator(".ci-job")).toHaveCount(2);
  await expect(tree.locator(".check-spinner")).toHaveCount(1);
  // Le premier en échec choisi d'office : son journal à droite, comme dans l'écran CI.
  await expect(tree.getByRole("treeitem", { selected: true })).toHaveAttribute("aria-label", /^test, /);
  await expect(view(page).getByRole("region", { name: "Journal du job test" })).toContainText("npm test");
  await tree.getByRole("treeitem", { name: "Réussis (1)" }).click();
  await expect(tree.locator(".ci-job")).toHaveCount(3);
  // Au clavier : ↓ jusqu'à « lint », son journal suit.
  await tree.focus();
  await page.keyboard.press("End");
  await expect(tree.getByRole("treeitem", { selected: true })).toHaveAttribute("aria-label", /^lint, /);
  // Le groupe de l'élément choisi se replie quand même.
  await tree.getByRole("treeitem", { name: "Réussis (1)" }).click();
  await expect(tree.getByRole("treeitem", { name: "Réussis (1)" })).toHaveAttribute("aria-expanded", "false");
  // Relancer les jobs en échec : le check repasse en cours.
  await view(page).getByRole("button", { name: "Relancer le job en échec" }).click();
  await expect(tree.locator(".check-spinner")).toHaveCount(2);
  await expect(view(page).getByRole("button", { name: "Relancer le job en échec" })).toHaveCount(0);

  // Échap revient au graphe.
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
  expect((await actions(page)).map((a) => a.action.type)).toEqual(["reply", "resolve", "retryFailed"]);
});

test("job manuel d'une MR : lancé de l'onglet Checks, il quitte « À lancer »", async ({ page }) => {
  await seed(page);
  await item(page, "!14").click();
  await view(page).getByRole("tab", { name: /Checks/ }).click();
  const tree = view(page).getByRole("tree", { name: "Checks" });
  await expect(tree.getByRole("treeitem", { name: "À lancer (1)" })).toHaveAttribute("aria-expanded", "true");
  await tree.getByRole("treeitem", { name: /^deploy, / }).click();
  await view(page).getByRole("button", { name: "Lancer ce job" }).click();
  await expect(tree.getByRole("treeitem", { name: "En cours (1)" })).toBeVisible();
  await expect(tree.getByRole("treeitem", { name: /À lancer/ })).toHaveCount(0);
  // Il reste celui affiché.
  await expect(tree.getByRole("treeitem", { selected: true })).toHaveAttribute("aria-label", /^deploy, /);
});

test("relire puis fusionner après confirmation ; la MR quitte la liste", async ({ page }) => {
  await seed(page);
  await item(page, "!13").click();
  await expect(view(page).getByText("Prête à être mergée.")).toBeVisible();
  await view(page).getByRole("textbox", { name: "Commenter" }).fill("Bon pour moi");
  await view(page).getByRole("button", { name: "Approuver" }).click();
  await expect(view(page).locator(".pull-reviews")).toContainText("Camille Dupont");
  await expect(view(page).getByRole("button", { name: "Retirer mon approbation" })).toBeVisible();

  await view(page).getByLabel("Mode de merge").selectOption("squash");
  await view(page).getByRole("button", { name: "Squash et merger" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Merger la merge request !13 ?" });
  await expect(confirm).toBeVisible();
  // Retour : rien n'est envoyé.
  await confirm.getByRole("button", { name: "Retour" }).click();
  expect((await actions(page)).map((a) => a.action.type)).toEqual(["review"]);

  await view(page).getByRole("button", { name: "Squash et merger" }).click();
  await confirm.getByRole("button", { name: "Squash et merger" }).click();
  await expect(view(page).locator(".pull-state")).toHaveText("Mergée");
  await expect(pulls(page).locator(".pull-item")).toHaveCount(2);
  const merge = (await actions(page)).find((a) => a.action.type === "merge");
  expect(merge).toEqual({ number: 13, action: { type: "merge", method: "squash", deleteBranch: true, auto: false, sha: expect.stringMatching(/^[0-9a-f]{40}$/) } });
});

test("fermer une MR demande confirmation ; brouillon d'un fork sans droits", async ({ page }) => {
  await seed(page);
  await item(page, "!12").click();
  await view(page).getByRole("button", { name: "Fermer la merge request" }).click();
  await page.getByRole("alertdialog", { name: "Fermer la merge request !12 ?" }).getByRole("button", { name: "Fermer la merge request" }).click();
  await expect(view(page).locator(".pull-state")).toHaveText("Fermée");
  await expect(view(page).getByRole("button", { name: "Rouvrir la merge request" })).toBeVisible();

  await item(page, "!14").click();
  await expect(view(page).locator(".pull-view-meta")).toContainText("zoe/gitgr");
  await expect(view(page).getByText("C’est un brouillon : son auteur doit la marquer comme prête.")).toBeVisible();
  // Pas de droits : ni brouillon ni fermeture proposés.
  await expect(view(page).getByRole("button", { name: "Marquer comme prête" })).toHaveCount(0);
});

test("modifier la MR après sa création : titre, description, relecteurs, étiquettes", async ({ page }) => {
  await seed(page);
  await item(page, "!12").click();
  await view(page).getByRole("button", { name: "Modifier" }).click();
  await view(page).getByLabel("Titre").fill("Rendu du graphe (canvas)");
  await view(page).getByLabel("Description").fill("Nouvelle description");
  const reviewers = view(page).getByRole("combobox", { name: "Relecteurs" });
  await reviewers.fill("dev-007");
  // La recherche répond après un délai : Entrée choisit la première option une fois là.
  await expect(view(page).getByRole("option", { name: /dev-007/ }).first()).toBeVisible();
  await reviewers.press("Enter");
  await view(page).locator(".mpick-chip", { hasText: "enhancement" }).getByRole("button").click();
  await view(page).getByRole("button", { name: "Enregistrer" }).click();
  await expect(view(page).locator(".pull-view-title")).toHaveText("Rendu du graphe (canvas)");
  await expect(view(page).getByText("Nouvelle description")).toBeVisible();
  await expect(item(page, "!12")).toContainText("Rendu du graphe (canvas)");
  const edit = (await actions(page)).at(-1)?.action as unknown as { type: string; reviewers: { login: string }[]; labels: string[] };
  expect(edit.type).toBe("edit");
  expect(edit.reviewers.map((r) => r.login)).toEqual(["max", "dev-007"]);
  expect(edit.labels).toEqual([]);
});
test("section Merge requests décochée : rien n'est lu d'office, relu dès qu'elle est recochée", async ({ page }) => {
  await seed(page);
  await expect(pulls(page).locator(".pull-item")).toHaveCount(3);
  await sidebar(page).getByRole("button", { name: "Sections affichées" }).click();
  await page.getByRole("dialog", { name: "Sections affichées" }).getByRole("checkbox", { name: "Merge requests" }).uncheck();
  await page.keyboard.press("Escape");

  // Au redémarrage (préférence gardée), aucune liste lue : pas d'étiquette !12 sur la branche.
  await page.reload();
  await expect(page.locator(".commit-row").first()).toBeVisible();
  await expect(pulls(page)).toHaveCount(0);
  // Laisse au backend simulé le temps de répondre s'il avait été appelé.
  await page.waitForTimeout(500);
  await expect(page.locator(".chip .chip-pull")).toHaveCount(0);

  await sidebar(page).getByRole("button", { name: "Sections affichées" }).click();
  await page.getByRole("dialog", { name: "Sections affichées" }).getByRole("checkbox", { name: "Merge requests" }).check();
  await expect(pulls(page).locator(".pull-item")).toHaveCount(3);
  await expect(page.locator(".chip .chip-pull", { hasText: "!12" })).toBeVisible();
});

test("liens d'un message de commit : !12 ouvre la MR dans GitGR, un SHA sélectionne le commit", async ({ page }) => {
  await seed(page);
  const graph = page.getByRole("listbox", { name: "Historique des commits" });
  const details = page.getByRole("complementary", { name: "Détails du commit" });
  await graph.getByRole("option").nth(1).click();
  const body = details.locator(".details-body");
  // Le parent, cité par son SHA court : sélectionné au clic.
  const parent = body.locator(".commit-link").filter({ hasText: /^[0-9a-f]{8}$/ });
  const short = (await parent.textContent())!;
  await parent.click();
  await expect(details.locator(".sha-line .mono")).toHaveText(new RegExp(`^${short}`));
  // Le focus suit : titre du commit atteint.
  await expect(details.locator("h2.details-subject")).toBeFocused();

  await details.locator(".details-body .commit-link", { hasText: "!12" }).click();
  await expect(view(page).locator(".pull-view-title")).toHaveText("Rendu du graphe sur canvas");
  // Même chose dans la description d'une MR : !13 ouvre l'autre MR.
  await view(page).locator(".pull-text .commit-link", { hasText: "!13" }).click();
  await expect(view(page).locator(".pull-view-title")).toHaveText("Corriger la phrase de passe de l'agent SSH");
});

test("brouillon gardé (onglets, fermeture), Ctrl+Entrée, onglets au clavier, panneau des détails masqué", async ({ page }) => {
  await seed(page);
  await item(page, "!12").click();
  // La vue prend la place du panneau des détails du commit.
  await expect(page.locator("aside.commit-panel")).toHaveCount(0);
  await expect(view(page).getByText("En tant que camille.dupont")).toBeVisible();

  const box = view(page).getByRole("textbox", { name: "Commenter" });
  await box.fill("Brouillon en cours");
  // Onglets au clavier : une tabulation, flèches ; le brouillon survit au passage par Fichiers.
  const tabs = view(page).getByRole("tablist");
  await expect(tabs.locator('[tabindex="0"]')).toHaveCount(1);
  await view(page).getByRole("tab", { name: "Discussion" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(view(page).getByRole("tab", { name: "Fichiers" })).toBeFocused();
  await expect(view(page).getByRole("tab", { name: "Fichiers" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(box).toHaveValue("Brouillon en cours");

  // Fermer la vue puis la rouvrir : le brouillon est toujours là.
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
  await item(page, "!12").click();
  await expect(view(page).getByRole("textbox", { name: "Commenter" })).toHaveValue("Brouillon en cours");

  // Ctrl+Entrée envoie ; le champ se vide.
  await view(page).getByRole("textbox", { name: "Commenter" }).press("Control+Enter");
  await expect(view(page).getByRole("textbox", { name: "Commenter" })).toHaveValue("");
  expect((await actions(page)).map((a) => a.action.type)).toEqual(["comment"]);
});

test("confirmation du merge : suppression de la branche annoncée, focus rendu au bouton", async ({ page }) => {
  await seed(page);
  await item(page, "!13").click();
  const mergeBtn = view(page).getByRole("button", { name: /^Merger$/ }).last();
  await mergeBtn.click();
  const confirm = page.getByRole("alertdialog", { name: "Merger la merge request !13 ?" });
  await expect(confirm).toContainText("sera ensuite supprimée du serveur");
  await confirm.getByRole("button", { name: "Retour" }).click();
  await expect(mergeBtn).toBeFocused();
});

test("un fil sur le code mène à son fichier dans l'onglet Fichiers", async ({ page }) => {
  await seed(page);
  await item(page, "!12").click();
  const thread = view(page).locator(".pull-thread").filter({ has: page.locator(".pull-thread-path") }).first();
  const file = (await thread.locator(".pull-thread-file").innerText()).split(":")[0];
  await thread.getByRole("button", { name: "Voir dans le diff" }).click();
  await expect(view(page).getByRole("tab", { name: "Fichiers" })).toHaveAttribute("aria-selected", "true");
  await expect(view(page).locator(".pull-file-diff .diff-path")).toContainText(file.split("/").pop()!);
});

test("commenter une ligne du diff, puis répondre au fil depuis le diff", async ({ page }) => {
  await seed(page);
  await item(page, "!12").click();
  await view(page).getByRole("tab", { name: "Fichiers" }).click();
  await view(page).locator(".pull-file-list .file-row").first().click();
  const body = view(page).locator(".pull-file-diff .diff-body");
  // Clic droit sur le numéro d'une ligne de la nouvelle version : « Commenter la ligne N ».
  const ln = body.locator("td.ln2").filter({ hasText: /\d/ }).first();
  const n = (await ln.innerText()).trim();
  await ln.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: `Commenter la ligne ${n}` }).click();
  const box = body.getByRole("textbox", { name: `Commenter la ligne ${n}` });
  await expect(box).toBeFocused();
  // Échap ferme la saisie sans fermer la vue, et le texte revient à la réouverture.
  await box.fill("Pourquoi ce choix ?");
  await box.press("Escape");
  await expect(view(page)).toBeVisible();
  await expect(box).toHaveCount(0);
  await ln.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: `Commenter la ligne ${n}` }).click();
  await expect(box).toHaveValue("Pourquoi ce choix ?");
  await box.press("Control+Enter");
  await expect(box).toHaveCount(0);
  await expect(body.locator(".diff-thread", { hasText: "Pourquoi ce choix ?" })).toBeVisible();
  const sent = (await actions(page)).find((a) => a.action.type === "lineComment") as unknown as { action: { at: { new: number }; sha: string } };
  expect(sent.action.at.new).toBe(Number(n));
  // Le fil se répond et se résout depuis le diff.
  const thread = body.locator(".diff-thread", { hasText: "Pourquoi ce choix ?" });
  await thread.getByRole("button", { name: "Répondre" }).click();
  await thread.getByRole("textbox", { name: "Répondre" }).fill("Pour la lisibilité.");
  await thread.getByRole("textbox", { name: "Répondre" }).press("Control+Enter");
  await expect(thread).toContainText("Pour la lisibilité.");
  await thread.getByRole("button", { name: "Résoudre le fil" }).click();
  await expect(body.locator(".diff-thread.resolved", { hasText: "Pourquoi ce choix ?" })).toBeVisible();
});

test("suggestion de code : écrite depuis une ligne, appliquée depuis un fil", async ({ page }) => {
  await seed(page);
  await item(page, "!12").click();
  // Lignes actuelles et proposées, puis un commit ajouté par la forge : le fil est résolu.
  const block = view(page).locator(".suggestion").first();
  await expect(block).toContainText("Changement proposé, ligne 42");
  await expect(block.locator("del")).toHaveText("-const COLORS = 8;");
  await expect(block.locator("ins")).toHaveText("+const COLORS = 10;");
  await block.getByRole("button", { name: "Appliquer" }).click();
  await expect(page.locator(".toast", { hasText: "Suggestion appliquée" })).toBeVisible();
  const applied = (await actions(page)).find((a) => a.action.type === "applySuggestion");
  expect(applied?.action).toMatchObject({ suggestion: 7, thread: "t2", start: 42, line: 42, lines: ["const COLORS = 10;"] });

  await view(page).getByRole("tab", { name: "Fichiers" }).click();
  await view(page).locator(".pull-file-list .file-row").first().click();
  const body = view(page).locator(".pull-file-diff .diff-body");
  const ln = body.locator("td.ln2").filter({ hasText: /\d/ }).first();
  const n = (await ln.innerText()).trim();
  await ln.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: `Commenter la ligne ${n}` }).click();
  const box = body.getByRole("textbox", { name: `Commenter la ligne ${n}` });
  await box.fill("Plutôt :");
  const write = body.getByRole("button", { name: "Suggérer un changement" });
  await write.click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(/^Plutôt :\n\n```suggestion:-0\+0\n[^]*\n```$/);
  await expect(write).toBeDisabled();
  // Le curseur attend au bout du code.
  await page.keyboard.type(" // ici");
  await expect(box).toHaveValue(/ \/\/ ici\n```$/);
  await box.press("Control+Enter");
  await expect(body.locator(".diff-thread .suggestion ins").last()).toContainText("// ici");
});

test("barre d'outils : « MR » ouvre la création d'une merge request", async ({ page }) => {
  await seed(page);
  const tool = page.getByRole("toolbar", { name: "Actions du dépôt" }).getByRole("button", { name: "Créer une merge request…" });
  // Le libellé visible reste « MR » ; l'infobulle donne le raccourci.
  await expect(tool).toHaveText("MR");
  await expect(tool).toHaveAttribute("title", "Créer une merge request… (Ctrl+Maj+R)");
  await tool.click();
  await expect(page.getByRole("dialog").filter({ hasText: "merge request" }).first()).toBeVisible();
});

test("infobulle du titre dans le graphe : !12 cliquable ouvre la MR", async ({ page }) => {
  await seed(page);
  const msg = page.locator(".commit-msg", { hasText: "chore: mise à jour des dépendances (!12)" }).first();
  await msg.scrollIntoViewIfNeeded();
  await msg.hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveText("chore: mise à jour des dépendances (!12)");
  // La souris va dans l'infobulle sans la fermer, et le lien ouvre la MR dans GitGR.
  await tip.hover();
  await tip.getByRole("button", { name: "!12" }).click();
  await expect(view(page)).toContainText("Rendu du graphe sur canvas");
  await expect(tip).toHaveCount(0);
});

test("infobulle du titre : un défilement ferme celle d'avant, sans annuler la suivante", async ({ page }) => {
  await seed(page);
  const row = (text: string) => page.locator(".commit-msg", { hasText: text }).first();
  const tip = page.getByRole("tooltip");
  await row("(!12)").scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await expect(tip).toHaveCount(0);
  await row("fix(ui): d").hover();
  await expect(tip).toContainText("fix(ui)");
  // La liste défile d'un pixel dès l'entrée sur la ligne suivante, comme à la molette.
  await row("(!12)").evaluate((el) =>
    el.addEventListener("mouseover", () => setTimeout(() => (document.querySelector(".graph-scroll")!.scrollTop -= 1)), { once: true }),
  );
  await row("(!12)").hover();
  await expect(tip).toContainText("(!12)");
});

test("fichiers vus : Espace dans la liste, la case du diff, et le compte", async ({ page }) => {
  await seed(page);
  await item(page, "!12").click();
  await view(page).getByRole("tab", { name: "Fichiers" }).click();
  const list = view(page).locator(".pull-file-list");
  const rows = list.getByRole("option");
  await expect(rows.first()).toBeVisible();
  const total = await rows.count();
  expect(total).toBeGreaterThan(1);
  await expect(list).toContainText(`0 vu sur ${total}`);
  await rows.first().focus();
  await page.keyboard.press("Space");
  await expect(rows.first()).toHaveAccessibleDescription(/, vu$/);
  const box = view(page).getByRole("checkbox", { name: "Vu" });
  await expect(box).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(list).toContainText(`2 vus sur ${total}`);
  // À la souris, dans la liste : la ligne ouverte ne change pas.
  await list.locator("input").first().click();
  await expect(list).toContainText(`1 vu sur ${total}`);
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
});

test("ligne supprimée, plage de lignes, relecture en brouillon publiée d'un coup", async ({ page }) => {
  await seed(page);
  // !13 : de max, à relire par camille.dupont (on ne peut pas approuver sa propre MR).
  await item(page, "!13").click();
  await view(page).getByRole("tab", { name: "Fichiers" }).click();
  await view(page).locator(".pull-file-list .file-row").first().click();
  const body = view(page).locator(".pull-file-diff .diff-body");
  // Ligne supprimée : numéro de l'ancienne version, côté gauche.
  const deleted = body.locator("tr.del td.ln").first();
  const old = (await deleted.innerText()).trim();
  await deleted.click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: `Commenter la ligne ${old} (supprimée)` }).click();
  const box = body.getByRole("textbox", { name: `Commenter la ligne ${old} (supprimée)` });
  await box.fill("Pourquoi retirer ça ?");
  await body.getByRole("button", { name: "Ajouter à la relecture" }).click();
  await expect(body.locator(".diff-thread.draft", { hasText: "Pourquoi retirer ça ?" })).toContainText("En attente");
  await expect(view(page).locator(".pull-review-bar")).toContainText("1 commentaire en attente");

  // Plage : la deuxième ligne ajoutée, depuis la première.
  const added = body.locator("tr.add td.ln2");
  const first = (await added.nth(0).innerText()).trim();
  const second = (await added.nth(1).innerText()).trim();
  await added.nth(1).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: `Commenter la ligne ${second}` }).click();
  await body.getByRole("button", { name: /^Lignes commentées/ }).click();
  await page.getByRole("menuitemradio", { name: `Depuis la ligne ${first}` }).click();
  const range = body.getByRole("textbox", { name: `Commenter les lignes ${first} à ${second}` });
  // Échap puis réouverture : la plage revient avec le texte.
  await range.fill("Ce");
  await range.press("Escape");
  await expect(range).toHaveCount(0);
  await added.nth(1).click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: `Commenter la ligne ${second}` }).click();
  await expect(range).toHaveValue("Ce");
  await range.fill("Ce bloc");
  await body.getByRole("button", { name: "Ajouter à la relecture" }).click();
  await expect(view(page).locator(".pull-review-bar")).toContainText("2 commentaires en attente");

  // Le fichier et l'onglet disent qu'il y a des commentaires en attente.
  await expect(view(page).getByRole("tab", { name: /Fichiers/ })).toContainText("2");
  // Gardés au redémarrage de la fenêtre.
  await page.reload();
  await item(page, "!13").click();
  await view(page).getByRole("tab", { name: /Fichiers/ }).click();
  await expect(view(page).locator(".pull-review-bar")).toContainText("2 commentaires en attente");
  // « Terminer la relecture » ouvre la fenêtre : message, décision, envoi.
  await view(page).locator(".pull-review-bar").getByRole("button", { name: "Terminer la relecture (2)" }).click();
  let finish = page.getByRole("dialog", { name: "Terminer la relecture" });
  await expect(finish.getByRole("textbox", { name: "Message de la relecture" })).toBeFocused();
  // Abandonner demande confirmation (ici : on garde).
  await finish.getByRole("button", { name: "Abandonner les 2 commentaires" }).click();
  await page.getByRole("alertdialog", { name: "Abandonner les 2 commentaires en attente ?" }).getByRole("button", { name: "Retour" }).click();
  await expect(view(page).locator(".pull-review-bar")).toBeVisible();

  // Depuis la discussion : le même bouton remplace « Approuver » ; GitLab n'a pas de demande
  // de changements.
  await view(page).getByRole("tab", { name: "Discussion" }).click();
  await expect(view(page).locator(".pull-review-pending")).toContainText("2 commentaires en attente");
  await expect(view(page).getByRole("button", { name: "Approuver", exact: true })).toHaveCount(0);
  await view(page).getByRole("button", { name: "Terminer la relecture (2)" }).click();
  finish = page.getByRole("dialog", { name: "Terminer la relecture" });
  await expect(finish.getByRole("radio")).toHaveCount(2);
  await finish.getByRole("radio", { name: /^Approuver/ }).check();
  await finish.getByRole("textbox", { name: "Message de la relecture" }).fill("Bien vu, deux remarques.");
  await finish.getByRole("button", { name: "Envoyer la relecture" }).click();
  await expect(finish).toHaveCount(0);
  await expect(view(page).locator(".pull-review-pending")).toHaveCount(0);
  const review = (await actions(page)).find((a) => a.action.type === "review") as unknown as {
    action: { event: string; comments: { at: { old: number | null; new: number | null }; from: { new: number } | null; body: string }[] };
  };
  expect(review.action.event).toBe("approve");
  expect((review.action as unknown as { body: string }).body).toBe("Bien vu, deux remarques.");
  expect(review.action.comments.map((c) => [c.at.old, c.at.new, c.from?.new ?? null, c.body])).toEqual([
    [Number(old), null, null, "Pourquoi retirer ça ?"],
    [null, Number(second), Number(first), "Ce bloc"],
  ]);
  // Les fils publiés apparaissent sous leurs lignes.
  await view(page).getByRole("tab", { name: "Fichiers" }).click();
  await expect(body.locator(".diff-thread", { hasText: "Ce bloc" })).toContainText(`Lignes ${first} à ${second}`);
});

test("terminer la relecture : demander des changements exige un message (GitHub)", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const state = {
      repos: [],
      session: { openTabs: [], active: null },
      settings: { theme: "system", language: "system" },
      profiles: [{ id: "p", name: "Perso", userName: "Demo", userEmail: "d@x.fr", sshKey: null, rules: ["github.com"], color: 2, accounts: [{ id: "github|https://github.com|octo-demo", kind: "github", url: "https://github.com", login: "octo-demo", name: null }] }],
    };
    localStorage.setItem("gitgr.mock-state", JSON.stringify(state));
  });
  await page.reload();
  await page.evaluate(async () => {
    const { useApp } = await import("/src/store/app.ts");
    await useApp.getState().openPath("C:/Users/demo/Projects/site-web");
  });
  await item(page, "#13").click();
  await view(page).getByRole("tab", { name: "Fichiers" }).click();
  const body = view(page).locator(".pull-file-diff .diff-body");
  await body.locator("tr.add td.ln2").first().click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: /^Commenter la ligne/ }).click();
  await body.getByRole("textbox", { name: /^Commenter la ligne/ }).fill("À revoir");
  await body.getByRole("button", { name: "Ajouter à la relecture" }).click();
  await view(page).locator(".pull-review-bar").getByRole("button", { name: "Terminer la relecture (1)" }).click();
  const finish = page.getByRole("dialog", { name: "Terminer la relecture" });
  await expect(finish.getByRole("radio")).toHaveCount(3);
  await finish.getByRole("radio", { name: /^Demander des changements/ }).check();
  await expect(finish.getByText("Dites ce qui doit changer.")).toBeVisible();
  // Bouton seulement `aria-disabled` (il reste atteignable, avec sa raison) : rien ne part.
  await expect(finish.getByRole("button", { name: "Envoyer la relecture" })).toHaveAttribute("aria-disabled", "true");
  await finish.getByRole("button", { name: "Envoyer la relecture" }).click({ force: true });
  await expect(finish).toBeVisible();
  // Échap ferme sans rien envoyer ; le message tapé revient à la réouverture.
  await finish.getByRole("textbox", { name: "Message de la relecture" }).fill("Renommer la variable");
  await page.keyboard.press("Escape");
  await expect(finish).toHaveCount(0);
  await view(page).locator(".pull-review-bar").getByRole("button", { name: "Terminer la relecture (1)" }).click();
  await expect(finish.getByRole("textbox", { name: "Message de la relecture" })).toHaveValue("Renommer la variable");
  await finish.getByRole("radio", { name: /^Demander des changements/ }).check();
  await finish.getByRole("textbox", { name: "Message de la relecture" }).press("Control+Enter");
  await expect(finish).toHaveCount(0);
  const sent = (await actions(page)).filter((a) => a.action.type === "review").pop() as unknown as { action: { event: string; body: string; comments: unknown[] } };
  expect([sent.action.event, sent.action.body, sent.action.comments.length]).toEqual(["changes", "Renommer la variable", 1]);
});
