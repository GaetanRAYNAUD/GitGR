// Sélection de plusieurs commits dans la vraie app : fichiers et diff cumulés d'une plage,
// cherry-pick du lot sur la branche courante.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

test("plage de commits : fichiers cumulés, diff de la plage, puis cherry-pick sur main", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "checkout", "-q", "-b", "sujet");
  sandbox.commit(mine, "b.txt", "b\n", "ajout de b");
  sandbox.commit(mine, "b.txt", "b\nb2\n", "suite de b");
  sandbox.commit(mine, "c.txt", "c\n", "ajout de c");
  git(mine, "checkout", "-q", "main");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    const panel = page.getByRole("complementary", { name: "Commits sélectionnés" });
    await graph.getByRole("option", { name: /ajout de c/ }).click();
    await graph.getByRole("option", { name: /ajout de b/ }).click({ modifiers: ["Shift"] });
    await expect(panel).toContainText("3 commits sélectionnés");
    await expect(panel).toContainText("Plage contiguë");
    await expect(panel.locator(".file-row")).toHaveCount(2);

    // Diff cumulé de b.txt : ses deux lignes ajoutées, depuis le parent du plus ancien.
    await panel.locator(".file-row", { hasText: "b.txt" }).click();
    const diff = page.getByRole("region", { name: "Diff de b.txt" });
    await expect(diff.locator("tr.add")).toHaveCount(2);
    await page.keyboard.press("Escape");

    // « ajout de b » déjà sur main : sauté ; les deux autres appliqués.
    git(mine, "cherry-pick", git(mine, "rev-parse", "sujet~2"));
    await page.getByRole("button", { name: "Actualiser" }).click();
    await graph.getByRole("option", { name: /ajout de c/ }).click();
    await graph.getByRole("option", { name: /suite de b/ }).click({ modifiers: ["Control"] });
    await graph.getByRole("option", { name: /ajout de b/ }).last().click({ modifiers: ["Control"] });
    await panel.getByRole("button", { name: "Cherry-pick (3)" }).click();
    await expect(page.getByText("Cherry-pick de 3 commits sur main terminé.")).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "3", "main").split("\n")).toEqual(["ajout de c", "suite de b", "ajout de b"]);
    expect(readFileSync(join(mine, "b.txt"), "utf8")).toBe("b\nb2\n");
  } finally {
    await app.close();
  }
});

test("reset hard, puis le reflog retrouve le commit perdu et une branche le récupère", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "perdu.txt", "p\n", "commit à retrouver");
  const lost = git(mine, "rev-parse", "HEAD");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option").nth(1).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Reset de main ici…" }).click();
    const reset = page.getByRole("alertdialog", { name: /^Reset de main sur/ });
    await reset.getByRole("radio", { name: "Hard" }).check();
    await reset.getByRole("button", { name: "Reset hard : tout abandonner" }).click();
    await expect(graph).not.toContainText("commit à retrouver");
    expect(git(mine, "status", "--porcelain")).toBe("");

    await page.getByRole("button", { name: "Reflog" }).click();
    const list = page.getByRole("region", { name: "Reflog" }).getByRole("listbox", { name: "Où était HEAD" });
    await expect(list.getByRole("option").first()).toContainText("Reset");
    const entry = list.getByRole("option").filter({ hasText: "commit à retrouver" }).first();
    await expect(entry).toContainText("hors des branches");
    await entry.click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Nouvelle branche ici…" }).click();
    const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
    await dialog.getByLabel("Nom de la branche").fill("retrouvee");
    await dialog.getByLabel("Passer sur la nouvelle branche").uncheck();
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect(entry).not.toContainText("hors des branches");
    expect(git(mine, "rev-parse", "retrouvee")).toBe(lost);
  } finally {
    await app.close();
  }
});

test("travail perdu : une branche supprimée et un stash supprimé, retrouvés avec leurs fichiers puis récupérés", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "b.txt", "b\n", "premier du sujet");
  sandbox.commit(mine, "c.txt", "c\n", "dernier du sujet");
  const lost = git(mine, "rev-parse", "HEAD");
  git(mine, "switch", "-q", "main");
  git(mine, "branch", "-q", "-D", "sujet");
  sandbox.write(mine, "neuf.txt", "neuf\n");
  git(mine, "stash", "push", "-q", "-u", "-m", "essai en cours");
  git(mine, "stash", "drop", "-q");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByRole("button", { name: "Reflog" }).click();
    await page.getByRole("region", { name: "Reflog" }).getByRole("button", { name: "Travail perdu" }).click();
    const view = page.getByRole("region", { name: "Travail perdu" });
    const rows = view.getByRole("option");
    await expect(rows).toHaveCount(2);

    // Le stash : son fichier non suivi dans le panneau, puis de retour dans la pile.
    await view.getByRole("option", { name: "essai en cours" }).click();
    const panel = page.getByRole("complementary", { name: /essai en cours/ });
    await expect(panel).toContainText("Stash supprimé");
    await expect(panel).toContainText("neuf.txt");
    await view.getByRole("button", { name: "Remettre dans les stashes" }).click();
    await expect(rows).toHaveCount(1);
    expect(git(mine, "stash", "list", "--format=%gs")).toBe("On main: essai en cours");

    // La branche : une ligne pour ses deux commits, récupérée au clavier, sans checkout.
    await expect(rows.first()).toContainText("+ 1 commit avant");
    await view.getByRole("listbox").press("Shift+Enter");
    const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
    await expect(dialog.getByLabel("Passer sur la nouvelle branche")).not.toBeChecked();
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect(view).toContainText("Rien de perdu");
    expect(git(mine, "rev-parse", `recup-${lost.slice(0, 7)}`)).toBe(lost);
    expect(git(mine, "branch", "--show-current")).toBe("main");
  } finally {
    await app.close();
  }
});

test("chercher quand un texte a été ajouté puis retiré, limité à un fichier", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "aiguille\n", "ajout de l'aiguille");
  sandbox.commit(mine, "b.txt", "aiguille aussi\n", "aiguille dans b");
  sandbox.commit(mine, "a.txt", "rien\n", "retrait de l'aiguille");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByRole("button", { name: "Chercher", exact: true }).click();
    const view = page.getByRole("region", { name: "Recherche dans les modifications" });
    await view.getByLabel("Texte cherché").fill("aiguille");
    await view.getByLabel("Fichier ou dossier (facultatif)").fill("a.txt");
    await view.getByRole("button", { name: "Chercher" }).click();
    const results = view.getByRole("listbox", { name: /commits?/ }).getByRole("option");
    await expect(results).toHaveText([/retrait de l'aiguille/, /ajout de l'aiguille/]);
    await view.getByLabel("Fichier ou dossier (facultatif)").fill("");
    await view.getByRole("button", { name: "Chercher" }).click();
    await expect(results).toHaveCount(3);
    // À droite : seulement le fichier où le texte change, et le diff avec le texte surligné.
    await results.nth(1).click();
    await expect(view.locator(".search-detail .diff-path")).toContainText("b.txt");
    await expect(view.locator(".search-detail mark.diff-find").first()).toHaveText("aiguille");
    await results.nth(1).dblclick();
    await expect(view).toHaveCount(0);
    await expect(page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option", { selected: true })).toContainText("aiguille dans b");
  } finally {
    await app.close();
  }
});

test("historique d'un fichier renommé : ses commits avant et après le renommage", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "un\ndeux\ntrois\nquatre\n", "création de a");
  sandbox.commit(mine, "b.txt", "autre\n", "autre fichier");
  sandbox.commit(mine, "a.txt", "un\ndeux\ntrois\nquatre\ncinq\n", "a modifié");
  git(mine, "mv", "a.txt", "c.txt");
  git(mine, "commit", "-qm", "a renommé en c");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option").first().click();
    const panel = page.getByRole("complementary", { name: "Détails du commit" });
    await panel.locator(".file-row", { hasText: "c.txt" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Historique du fichier" }).click();
    const view = page.getByRole("region", { name: "Historique du fichier" });
    const rows = view.getByRole("listbox", { name: /commits?/ }).getByRole("option");
    await expect(rows).toHaveText([/a renommé en c.*renommé depuis a\.txt/, /a modifié/, /création de a/, /init/]);
    await rows.nth(1).dblclick();
    const diff = page.getByRole("region", { name: /^Diff de / });
    await expect(diff.locator("tr.add")).toContainText("cinq");
  } finally {
    await app.close();
  }
});

test("blame de la copie de travail : chaque ligne avec son commit, les nouvelles pas encore commitées", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "un\ndeux\n", "première version");
  sandbox.commit(mine, "a.txt", "un\ndeux\ntrois\n", "ajout de trois");
  writeFileSync(join(mine, "a.txt"), "un\ndeux\ntrois\nquatre\n");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const staging = page.getByRole("complementary", { name: "Modifications en cours" });
    await staging.locator(".file-row", { hasText: "a.txt" }).first().click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Blame", exact: true }).click();
    const view = page.getByRole("region", { name: "Blame" });
    await expect(view).toContainText("copie de travail");
    const rows = view.locator("tbody tr");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0).locator(".blame-commit")).toContainText("première version");
    await expect(rows.nth(2).locator(".blame-commit")).toContainText("ajout de trois");
    await expect(rows.nth(3).locator(".blame-commit")).toContainText("Pas encore commité");
    await expect(rows.nth(3).locator(".blame-text")).toHaveText("quatre");

    // Remonter avant « ajout de trois » : le fichier à « première version », deux lignes.
    const first = git(mine, "rev-parse", "HEAD~1");
    await rows.nth(2).locator(".blame-commit").click({ button: "right" });
    await page.getByRole("menu").first().getByRole("menuitem", { name: "Blame avant ce commit" }).click();
    await expect(view).toContainText(first.slice(0, 7));
    await expect(rows).toHaveCount(2);
  } finally {
    await app.close();
  }
});

test("tag annoté créé sur un commit et poussé, puis supprimé ici et sur le remote", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "1\n", "premier");
  const first = git(mine, "rev-parse", "HEAD");
  sandbox.commit(mine, "a.txt", "2\n", "second");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    const row = graph.getByRole("option").filter({ hasText: "premier" });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Créer ici", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Nouveau tag ici…" }).click();
    const dialog = page.getByRole("dialog", { name: "Nouveau tag" });
    await dialog.getByLabel("Nom du tag").fill("v1.0.0");
    await dialog.getByLabel(/^Message/).fill("Version 1");
    await dialog.getByLabel("Pousser le tag sur origin").check();
    await dialog.getByRole("button", { name: "Créer le tag" }).click();
    await expect(row).toContainText("v1.0.0");
    await expect(page.getByText("Tag v1.0.0 poussé sur origin.")).toBeVisible();
    expect(git(mine, "cat-file", "-t", "v1.0.0")).toBe("tag");
    expect(git(mine, "rev-parse", "v1.0.0^{commit}")).toBe(first);
    expect(git(sandbox.remote, "rev-parse", "v1.0.0^{commit}")).toBe(first);

    await row.locator(".chip.tag", { hasText: "v1.0.0" }).click({ button: "right" });
    await page.getByRole("menu").first().getByRole("menuitem", { name: "Supprimer…" }).click();
    await page.getByRole("alertdialog", { name: "Supprimer le tag v1.0.0 ?" }).getByRole("button", { name: "Ici et sur origin" }).click();
    await expect(row).not.toContainText("v1.0.0");
    expect(git(mine, "tag", "-l")).toBe("");
    expect(git(sandbox.remote, "tag", "-l")).toBe("");
  } finally {
    await app.close();
  }
});

test("conflit de merge résolu dans GitGR (3 panneaux) : fichier écrit avec le résultat composé et indexé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "c.txt", "a\nun\nb\nc\nd\n", "base");
  git(mine, "checkout", "-q", "-b", "sujet");
  sandbox.commit(mine, "c.txt", "a\ndeux\nb\nc\nD\n", "côté sujet");
  git(mine, "checkout", "-q", "main");
  sandbox.commit(mine, "c.txt", "a\ntrois\nb\nc\nd\n", "côté main");
  try {
    git(mine, "merge", "-q", "sujet");
  } catch {
    // conflit attendu
  }

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    // Un clic sur le fichier en conflit ouvre la résolution.
    await panel.getByRole("listbox", { name: "Conflits" }).getByRole("option").filter({ hasText: "c.txt" }).click();
    const view = page.getByRole("region", { name: "Résolution du conflit de c.txt" });
    // La modification sans conflit (d → D) est déjà appliquée ; le conflit part de la version commune.
    await expect(view.getByRole("group", { name: /Modification de l’autre côté/ }).getByRole("textbox")).toHaveValue("D");
    const conflict = view.getByRole("group", { name: /^Conflit 1 \/ 1/ });
    // Merge : les côtés s'appellent « notre branche » et « branche fusionnée ».
    await expect(view.locator(".mgrid-head")).toContainText("Notre branche · HEAD");
    await expect(view.locator(".mgrid-head")).toContainText("Branche fusionnée · sujet");
    await expect(conflict.getByRole("textbox")).toHaveValue("un");
    await conflict.getByRole("button", { name: "Mettre HEAD dans le résultat" }).click();
    await conflict.getByRole("button", { name: "Ajouter sujet à la suite dans le résultat" }).click();
    await view.getByRole("button", { name: "Enregistrer et marquer résolu" }).click();
    await expect(view).toHaveCount(0);
    expect(readFileSync(join(mine, "c.txt"), "utf8")).toBe("a\ntrois\ndeux\nb\nc\nD\n");
    expect(git(mine, "diff", "--name-only", "--diff-filter=U")).toBe("");
    expect(git(mine, "diff", "--cached", "--name-only")).toBe("c.txt");
  } finally {
    await app.close();
  }
});

test("conflit de rebase : côtés nommés « branche de base » / « vos commits », Alt+→ puis Ctrl+S", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "r.txt", "a\nun\nb\n", "base");
  git(mine, "checkout", "-q", "-b", "travail");
  sandbox.commit(mine, "r.txt", "a\nà moi\nb\n", "mon commit");
  git(mine, "checkout", "-q", "main");
  sandbox.commit(mine, "r.txt", "a\nde main\nb\n", "commit de main");
  git(mine, "checkout", "-q", "travail");
  try {
    git(mine, "rebase", "-q", "main");
  } catch {
    // conflit attendu
  }

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    await panel.getByRole("listbox", { name: "Conflits" }).getByRole("option").filter({ hasText: "r.txt" }).click();
    const view = page.getByRole("region", { name: "Résolution du conflit de r.txt" });
    // Pendant un rebase, « nous » est la branche de base, « eux » le commit rejoué.
    await expect(view.locator(".mgrid-head")).toContainText("Branche de base");
    await expect(view.locator(".mgrid-head")).toContainText("Vos commits");
    await expect(view.getByRole("button", { name: "Prendre vos commits" })).toBeVisible();
    // Le focus est dans le résultat du conflit ; Alt+→ y met le commit rejoué, Ctrl+S enregistre.
    await expect(view.getByRole("textbox", { name: "Résultat de la modification 1" })).toBeFocused();
    await page.keyboard.press("Alt+ArrowRight");
    await expect(view.locator(".conflict-status")).toHaveText("Tout est résolu");
    await page.keyboard.press("Control+s");
    await expect(view).toHaveCount(0);
    expect(readFileSync(join(mine, "r.txt"), "utf8")).toBe("a\nà moi\nb\n");
    expect(git(mine, "diff", "--name-only", "--diff-filter=U")).toBe("");
  } finally {
    await app.close();
  }
});

test("revert de deux commits sélectionnés : leurs fichiers retirés par deux nouveaux commits", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "x.txt", "x\n", "ajout de x");
  sandbox.commit(mine, "y.txt", "y\n", "ajout de y");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /ajout de y/ }).click();
    await graph.getByRole("option", { name: /ajout de x/ }).click({ modifiers: ["Shift"] });
    await graph.getByRole("option", { name: /ajout de x/ }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Revert des 2 commits" }).click();
    await expect(page.getByText("Revert de 2 commits sur main terminé.")).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(['Revert "ajout de x"', 'Revert "ajout de y"']);
    expect(git(mine, "ls-files").split("\n")).not.toContain("x.txt");
  } finally {
    await app.close();
  }
});

test("squash de deux commits au milieu de la branche : le suivant rejoué, un commit de moins", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "p.txt", "p\n", "partie 1");
  sandbox.commit(mine, "q.txt", "q\n", "partie 2");
  sandbox.commit(mine, "r.txt", "r\n", "suite");
  const before = Number(git(mine, "rev-list", "--count", "HEAD"));

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /partie 2/ }).click();
    await graph.getByRole("option", { name: /partie 1/ }).click({ modifiers: ["Control"] });
    await graph.getByRole("option", { name: /partie 1/ }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Squash des 2 commits…" }).click();
    const dialog = page.getByRole("dialog", { name: "Squash de 2 commits" });
    await expect(dialog.getByRole("textbox")).toHaveValue("partie 1");
    await dialog.getByRole("textbox").fill("les deux parties");
    await dialog.getByRole("button", { name: "Réunir" }).click();
    await expect(page.getByText("2 commits réunis en un seul.")).toBeVisible();
    expect(Number(git(mine, "rev-list", "--count", "HEAD"))).toBe(before - 1);
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(["suite", "les deux parties"]);
    expect(git(mine, "log", "-1", "--format=%b", "HEAD~1")).toContain("* partie 2");
  } finally {
    await app.close();
  }
});

test("message d'un commit au milieu de la branche : fichiers en cours intacts, puis annulé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "p.txt", "p\n", "titre fautif");
  sandbox.commit(mine, "q.txt", "q\n", "suite");
  const head = git(mine, "rev-parse", "HEAD");
  sandbox.write(mine, "p.txt", "indexé\n");
  git(mine, "add", "p.txt");
  sandbox.write(mine, "q.txt", "en cours\n");
  const status = git(mine, "status", "--porcelain");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /titre fautif/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Modifier le message…" }).click();
    const form = page.getByRole("form", { name: "Modifier le message du commit" });
    await form.getByRole("textbox", { name: /Message de commit/ }).fill("titre juste");
    await form.getByRole("textbox", { name: /Description/ }).fill("# une description");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByText("Message du commit modifié.")).toBeVisible();
    await expect(graph.getByRole("option", { name: /titre juste/ })).toHaveAttribute("aria-selected", "true");
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(["suite", "titre juste"]);
    expect(git(mine, "log", "-1", "--format=%b", "HEAD~1")).toContain("# une description");
    expect(git(mine, "status", "--porcelain")).toBe(status);

    await graph.focus();
    await page.keyboard.press("Control+z");
    await expect.poll(() => git(mine, "rev-parse", "HEAD")).toBe(head);
    expect(git(mine, "status", "--porcelain")).toBe(status);
  } finally {
    await app.close();
  }
});

test("ajouter l'indexé à un commit plus ancien : fichiers intacts, annulé, puis en conflit : résolu ou rendu", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "p.txt", "p\n", "cible");
  sandbox.commit(mine, "q.txt", "q\n", "suite");
  const head = git(mine, "rev-parse", "HEAD");
  sandbox.write(mine, "p.txt", "p\najout\n");
  git(mine, "add", "p.txt");
  sandbox.write(mine, "q.txt", "en cours\n");
  const status = git(mine, "status", "--porcelain");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    const item = page.getByRole("menuitem", { name: "Ajouter l’indexé à ce commit" });
    const add = async (name: RegExp) => {
      // Le menu dit l'état à son ouverture : rouvert tant que la branche ou l'index n'est pas relu.
      await expect(async () => {
        await page.keyboard.press("Escape");
        await graph.getByRole("option", { name }).click({ button: "right", timeout: 2000 });
        await expect(item).toBeEnabled({ timeout: 500 });
      }).toPass();
      await item.click();
    };
    await add(/cible/);
    await expect(page.getByText(/^Ajouté au commit, devenu/)).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(["suite", "cible"]);
    expect(git(mine, "show", "HEAD~1:p.txt")).toBe("p\najout");
    expect(git(mine, "status", "--porcelain")).toBe(" M q.txt");

    await graph.focus();
    await page.keyboard.press("Control+z");
    await expect(page.getByText("Annulé : ajout à un commit.")).toBeVisible();
    await expect.poll(() => git(mine, "rev-parse", "HEAD")).toBe(head);
    expect(git(mine, "status", "--porcelain")).toBe(status);

    // q.txt n'existe pas encore dans « cible » : rien ne change sans accord.
    git(mine, "add", "q.txt");
    const staged = git(mine, "status", "--porcelain");
    const dialog = page.getByRole("alertdialog", { name: "L’ajout entre en conflit" });
    await add(/cible/);
    await expect(dialog).toContainText("q.txt");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(git(mine, "rev-parse", "HEAD")).toBe(head);
    expect(git(mine, "status", "--porcelain")).toBe(staged);

    // Commencé puis annulé : tout revient, l'ajout de nouveau indexé.
    const changes = page.getByRole("complementary", { name: "Modifications en cours" });
    await add(/cible/);
    await dialog.getByRole("button", { name: "Résoudre les conflits" }).click();
    await expect(page.getByRole("region", { name: "Résolution du conflit de q.txt" })).toBeVisible();
    await changes.getByRole("button", { name: "Annuler l’opération" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Annuler l’opération" }).click();
    await expect.poll(() => git(mine, "status", "--porcelain")).toBe(staged);
    expect(git(mine, "rev-parse", "HEAD")).toBe(head);

    // Résolu : l'ajout est dans « cible », et « suite » rejoué dessus.
    await add(/cible/);
    await dialog.getByRole("button", { name: "Résoudre les conflits" }).click();
    const next = changes.getByRole("button", { name: "Continuer" });
    await expect(next).toBeVisible();
    await expect.poll(() => git(mine, "diff", "--name-only", "--diff-filter=U")).toBe("q.txt");
    sandbox.write(mine, "q.txt", "début\n");
    git(mine, "add", "q.txt");
    await expect(changes.getByRole("listbox", { name: "Conflits" })).toHaveCount(0);
    await next.click();
    await expect.poll(() => git(mine, "diff", "--name-only", "--diff-filter=U")).toBe("q.txt");
    sandbox.write(mine, "q.txt", "en cours\n");
    git(mine, "add", "q.txt");
    await expect(changes.getByRole("listbox", { name: "Conflits" })).toHaveCount(0);
    await next.click();
    await expect.poll(() => git(mine, "status", "--porcelain", "--branch")).toMatch(/^## main[^\n]*$/);
    expect(git(mine, "log", "--format=%s", "-n", "2").split("\n")).toEqual(["suite", "cible"]);
    expect(git(mine, "show", "HEAD~1:q.txt")).toBe("début");
    expect(git(mine, "show", "HEAD~1:p.txt")).toBe("p\najout");
  } finally {
    await app.close();
  }
});

test("ajouter l'indexé à un commit : GitGR propose celui d'où viennent les lignes", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "p.txt", "un\ndeux\n3\n4\n5\nsix\n", "crée p");
  sandbox.commit(mine, "q.txt", "q\n", "crée q");
  sandbox.commit(mine, "p.txt", "un\ndeux\n3\n4\n5\nSIX\n", "retouche p");
  sandbox.write(mine, "p.txt", "UN\nDEUX\n3\n4\n5\nSIX\n");
  git(mine, "add", "p.txt");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const staged = page.getByRole("complementary", { name: "Modifications en cours" }).getByRole("listbox", { name: "Indexés" });
    const item = page.getByRole("menuitem", { name: "Ajouter l’indexé à un commit…" });
    await expect(async () => {
      await page.keyboard.press("Escape");
      await staged.getByRole("option", { name: /p\.txt/ }).click({ button: "right", timeout: 2000 });
      await expect(item).toBeEnabled({ timeout: 500 });
    }).toPass();
    await item.click();
    const dialog = page.getByRole("alertdialog", { name: "Ajouter l’indexé à quel commit ?" });
    await expect(dialog.getByRole("radio")).toHaveCount(1);
    await expect(dialog.getByRole("radio", { name: "crée p" })).toBeChecked();
    await expect(dialog).toContainText("2 lignes touchées ou voisines (p.txt)");
    await dialog.getByRole("button", { name: "Ajouter à ce commit" }).click();
    await expect(page.getByText(/^Ajouté au commit, devenu/)).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "3").split("\n")).toEqual(["retouche p", "crée q", "crée p"]);
    expect(git(mine, "show", "HEAD~2:p.txt")).toBe("UN\nDEUX\n3\n4\n5\nsix");
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});

test("détails d'un commit : committer différent affiché, parent au clavier puis Alt+← pour revenir", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "un\n", "premier");
  sandbox.commit(mine, "b.txt", "deux\n", "second");
  // Le dernier commit repris par quelqu'un d'autre : auteur gardé, committer changé.
  git(mine, "-c", "user.name=Robot", "-c", "user.email=robot@exemple.fr", "commit", "--amend", "--no-edit", "-q");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option").first().click();
    const panel = page.getByRole("complementary", { name: "Détails du commit" });
    await expect(panel.getByRole("heading", { name: "second" })).toBeVisible();
    await expect(panel.locator(".person-email")).toHaveText("mine@exemple.fr");
    await expect(panel.locator(".person-committer")).toHaveText(/^Commité par Robot <robot@exemple\.fr> le /);

    await panel.getByRole("button", { name: /^Parent [0-9a-f]{7} : sélectionner ce commit$/ }).press("Enter");
    const first = panel.getByRole("heading", { name: "premier" });
    await expect(first).toBeFocused();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(panel.getByRole("heading", { name: "second" })).toBeFocused();
  } finally {
    await app.close();
  }
});

test("annoter les modifications en cours, fichier entier : la marge dit qui a écrit chaque ligne", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const lines = Array.from({ length: 20 }, (_, i) => `ligne ${i + 1}`);
  sandbox.commit(mine, "a.txt", lines.join("\n") + "\n", "vingt lignes");
  writeFileSync(join(mine, "a.txt"), [...lines.slice(0, 19), "modifiée"].join("\n") + "\n");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const staging = page.getByRole("complementary", { name: "Modifications en cours" });
    await staging.locator(".file-row", { hasText: "a.txt" }).first().click();
    const diff = page.getByRole("region", { name: "Diff de a.txt" });
    // Bloc seul : la dernière ligne et 3 lignes de contexte ; fichier entier : les 20 lignes.
    await expect(diff.locator("td.code")).toHaveCount(5);
    await diff.getByRole("button", { name: "Fichier entier" }).click();
    await expect(diff.locator("td.code")).toHaveCount(21);
    // Annoter : la marge porte l'auteur du commit, puis « Pas encore commité » sur la ligne modifiée.
    await diff.getByRole("button", { name: "Annoter (blame)" }).click();
    await expect(diff.locator(".ann.start").first()).toContainText("·");
    await expect(diff.locator(".ann.start").last()).toHaveText("Pas encore commité");
  } finally {
    await app.close();
  }
});

test("image modifiée : avant / après lus dans git, puis dans la copie de travail", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  // PNG 2×1 puis 1×1 (vrais fichiers, décodés par la WebView).
  const png2 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwHwQZGAAm8gP9CtIkSQAAAABJRU5ErkJggg==", "base64");
  const png1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  writeFileSync(join(mine, "logo.png"), png2);
  git(mine, "add", "logo.png");
  git(mine, "commit", "-qm", "logo");
  writeFileSync(join(mine, "logo.png"), png1);
  git(mine, "commit", "-qam", "logo plus petit");
  writeFileSync(join(mine, "logo.png"), png2);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /logo plus petit/ }).click();
    await page.getByRole("complementary", { name: "Détails du commit" }).locator(".file-row", { hasText: "logo.png" }).click();
    const diff = page.getByRole("region", { name: "Diff de logo.png" });
    await expect(diff).toContainText("2 × 1 px");
    await expect(diff).toContainText("1 × 1 px");
    await page.keyboard.press("Escape");

    // Copie de travail : index (1×1) → disque (2×1).
    await graph.getByRole("option").first().click();
    await page.locator(".file-row", { hasText: "logo.png" }).first().dblclick();
    const work = page.getByRole("region", { name: /logo\.png/ });
    await expect(work.getByRole("img", { name: "Image après la modification" })).toBeVisible();
    await expect(work).toContainText("1 × 1 px");
    await expect(work).toContainText("2 × 1 px");
  } finally {
    await app.close();
  }
});

test("filtre par auteur : commits lus dans git, sur toutes les branches", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const as = (name: string, email: string, file: string, msg: string) => {
    writeFileSync(join(mine, file), msg);
    git(mine, "add", file);
    git(mine, "-c", `user.name=${name}`, "-c", `user.email=${email}`, "commit", "-qm", msg);
  };
  as("Zoé", "zoe@exemple.fr", "z1.txt", "zoé : un");
  as("Yann", "yann@exemple.fr", "y1.txt", "yann : un");
  git(mine, "switch", "-q", "-c", "autre");
  as("Zoé", "ZOE@exemple.fr", "z2.txt", "zoé : sur autre");
  git(mine, "switch", "-q", "main");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /zoé : un/ }).locator(".commit-author-name").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Commits de Zoé" }).click();
    const found = graph.locator(".commit-row.found");
    await expect(found).toHaveCount(2);
    await expect(found.filter({ hasText: "zoé : sur autre" })).toHaveCount(1);
    await expect(graph.locator(".commit-row.dim", { hasText: "yann : un" })).toHaveCount(1);
    // La liste des auteurs : l'identité du dépôt en tête ; Zoé compte 2 commits (deux casses
    // d'e-mail regroupées).
    const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
    await bar.getByRole("combobox").click();
    await expect(bar.getByRole("option").first()).toContainText("mine@exemple.fr");
    await expect(bar.getByRole("option", { name: /Zoé/ })).toContainText("2 commits");
  } finally {
    await app.close();
  }
});

test("blame avant un commit : la même ligne, dans la version d'avant", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "f.txt", "L1\nL2\nL3\nL4\nL5\nL6\n", "version 1");
  // Trois lignes ajoutées en tête, L5 modifiée (ligne 8 maintenant).
  sandbox.commit(mine, "f.txt", "n1\nn2\nn3\nL1\nL2\nL3\nL4\nL5 modifiée\nL6\n", "version 2");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option", { name: /^version 2/ }).click();
    await page.getByRole("complementary", { name: "Détails du commit" }).locator(".file-row", { hasText: "f.txt" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Blame", exact: true }).click();
    const view = page.getByRole("region", { name: "Blame" });
    const rows = view.locator("tbody tr");
    await expect(rows).toHaveCount(9);
    await rows.nth(7).locator(".blame-commit").click({ button: "right" });
    await page.getByRole("menu").first().getByRole("menuitem", { name: "Blame avant ce commit" }).click();
    await expect(rows).toHaveCount(6);
    await expect(view.locator("tbody tr.active .blame-text")).toHaveText("L5");
  } finally {
    await app.close();
  }
});

test("commits d'un fichier mis en avant dans le graphe, toutes branches", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "f.txt", "1\n", "f : un");
  sandbox.commit(mine, "g.txt", "1\n", "g : un");
  git(mine, "switch", "-q", "-c", "autre");
  sandbox.commit(mine, "f.txt", "2\n", "f : sur autre");
  git(mine, "switch", "-q", "main");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /^f : un/ }).click();
    await page.getByRole("complementary", { name: "Détails du commit" }).locator(".file-row", { hasText: "f.txt" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mettre en avant ses commits dans le graphe" }).click();
    const found = graph.locator(".commit-row.found");
    await expect(found).toHaveCount(2);
    await expect(found.filter({ hasText: "f : sur autre" })).toHaveCount(1);
    await expect(graph.locator(".commit-row.dim", { hasText: "g : un" })).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test("filtre par auteur : un auteur sans e-mail, retrouvé par son nom", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const as = (name: string, file: string, msg: string) => {
    writeFileSync(join(mine, file), msg);
    git(mine, "add", file);
    git(mine, "-c", `user.name=${name}`, "-c", "user.email=", "commit", "-qm", msg);
  };
  as("Lou", "l1.txt", "lou : un");
  as("Max", "m1.txt", "max : un");
  as("Lou", "l2.txt", "lou : deux");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /lou : un/ }).locator(".commit-author-name").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Commits de Lou" }).click();
    const found = graph.locator(".commit-row.found");
    await expect(found).toHaveCount(2);
    await expect(graph.locator(".commit-row.dim", { hasText: "max : un" })).toHaveCount(1);
    // Deux auteurs distincts sans e-mail, pas un seul.
    const bar = page.getByRole("search", { name: "Chercher dans le graphe" });
    await bar.getByRole("combobox").click();
    await expect(bar.getByRole("option", { name: /Lou/ })).toContainText("sans e-mail · 2 commits");
    await expect(bar.getByRole("option", { name: /Max/ })).toContainText("sans e-mail · 1 commit");
  } finally {
    await app.close();
  }
});

test("branche mise en avant dans le graphe : ses commits, les autres estompés", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "a.txt", "1\n", "a : sur main");
  git(mine, "switch", "-q", "-c", "autre");
  sandbox.commit(mine, "b.txt", "1\n", "b : sur autre");
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "c.txt", "1\n", "c : après, sur main");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await page.getByRole("tree", { name: "Branches, tags et stashes" }).getByRole("treeitem", { name: "autre", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Mettre en avant ses commits dans le graphe" }).click();
    await expect(page.getByRole("search", { name: "Chercher dans le graphe" })).toContainText("Commits de « autre »");
    await expect(graph.locator(".commit-row.found", { hasText: "b : sur autre" })).toHaveCount(1);
    await expect(graph.locator(".commit-row.found", { hasText: "a : sur main" })).toHaveCount(1);
    await expect(graph.locator(".commit-row.dim", { hasText: "c : après, sur main" })).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test("très long diff : affiché d'office et virtualisé, Fin va à la dernière ligne", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "long.txt", Array.from({ length: 4000 }, (_, i) => `ligne ${i + 1}`).join("\n") + "\n", "fichier long");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByRole("listbox", { name: "Historique des commits" }).getByRole("option", { name: /fichier long/ }).click();
    await page.getByRole("complementary", { name: "Détails du commit" }).locator(".file-row", { hasText: "long.txt" }).click();
    const grid = page.getByRole("region", { name: "Diff de long.txt" }).getByRole("grid");
    await expect(grid).toBeVisible();
    expect(await grid.locator("tr[data-item]").count()).toBeLessThan(300);
    await grid.focus();
    await page.keyboard.press("End");
    await expect(grid.locator("tr.active")).toContainText("ligne 4000");
    await expect(grid.locator("tr.active")).toBeInViewport();

    // Blame du même fichier : lui aussi ne rend que les lignes proches de la vue.
    await page.getByRole("complementary", { name: "Détails du commit" }).locator(".file-row", { hasText: "long.txt" }).click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Blame", exact: true }).click();
    const blame = page.getByRole("region", { name: "Blame" }).getByRole("grid");
    await expect(blame).toBeFocused();
    await expect(blame).toHaveAttribute("aria-rowcount", "4000");
    expect(await blame.locator("tr[data-row]").count()).toBeLessThan(200);
    await page.keyboard.press("End");
    await expect(blame.locator("tr.active .blame-text")).toHaveText("ligne 4000");
    await expect(blame.locator("tr.active")).toBeInViewport();
  } finally {
    await app.close();
  }
});