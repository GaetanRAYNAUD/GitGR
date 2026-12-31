// Branches et réseau dans la vraie app, sur de vrais dépôts (un remote nu et des clones).

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, git, launchApp, runTool, test, tool } from "./app";

const banner = (page: Page) => page.locator(".autostash-banner");

test("pull avec des modifications locales qui ne gênent pas : rien n'est stashé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const other = sandbox.clone("other");
  sandbox.commit(other, "b.txt", "distant\n", "distant: b");
  git(other, "push", "-q");
  git(mine, "fetch", "-q");
  sandbox.write(mine, "a.txt", "1\n2\n3\n4\nlocal\n");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await expect(tool(page, "Pull")).toContainText("1");
    await runTool(page, "Pull");
    await expect(tool(page, "Pull").locator(".badge")).toHaveCount(0);
    expect(git(mine, "log", "-1", "--format=%s")).toBe("distant: b");
    expect(git(mine, "status", "--porcelain")).toBe(" M a.txt");
    expect(git(mine, "stash", "list")).toBe("");
  } finally {
    await app.close();
  }
});

test("pull déjà à jour en mode rebase, copie sale : aucun stash", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.write(mine, "a.txt", "modifié\n");
  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByRole("button", { name: "Mode du pull" }).click();
    await page.getByRole("menuitemradio", { name: "Rebase" }).click();
    await runTool(page, "Pull");
    await expect(tool(page, "Pull").getByRole("button", { name: /^Pull/ })).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(git(mine, "stash", "list")).toBe("");
    expect(git(mine, "status", "--porcelain")).toBe(" M a.txt");
  } finally {
    await app.close();
  }
});

test("menu d'une branche : conflits prévus d'un merge et d'un rebase", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "feature");
  sandbox.commit(mine, "neuf.txt", "neuf\n", "feature: neuf");
  sandbox.commit(mine, "a.txt", "un\n2\n3\n4\n5\n", "feature: ligne 1");
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "a.txt", "UN\n2\n3\n4\n5\n", "main: ligne 1");
  git(mine, "switch", "-q", "feature");
  const head = git(mine, "rev-parse", "HEAD");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^main/ }).click({ button: "right" });
    const hint = (name: string) => page.getByRole("menuitem", { name }).locator(".menu-forecast");
    await expect(hint("Merge dans feature")).toHaveText("1 conflit");
    await expect(hint("Rebase de feature dessus")).toHaveText("conflit au commit 2/2");
    await expect(page.getByRole("menuitem", { name: "Merge dans feature" })).toHaveAttribute("title", /a\.txt/);
    expect(git(mine, "rev-parse", "HEAD")).toBe(head);
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});

test("branches empilées : le rebase déplace celles du dessous, un message changé fait suivre celles du dessus", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const b of ["bas", "haut"]) {
    git(mine, "switch", "-q", "-c", b);
    sandbox.commit(mine, `${b}.txt`, "1\n", `commit ${b}`);
  }
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "m.txt", "m\n", "commit main");
  git(mine, "switch", "-q", "haut");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^main/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rebase de haut dessus" }).click();
    const ask = page.getByRole("alertdialog", { name: "Rebaser haut sur main" });
    await expect(ask.getByRole("checkbox", { name: /Déplacer aussi bas/ })).toBeChecked();
    await ask.getByRole("button", { name: "Rebaser" }).click();
    await expect(page.getByText("haut rebasée sur main.")).toBeVisible();
    expect(git(mine, "rev-parse", "haut~1", "bas~1")).toBe(git(mine, "rev-parse", "bas", "main"));

    // Sur « bas » : son message change, « haut » est rejouée dessus.
    await locals.getByRole("treeitem", { name: /^bas/ }).dblclick();
    await expect(page.locator(".branch-chip-label")).toHaveText("bas");
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /commit bas/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Modifier le message…" }).click();
    const form = page.getByRole("form", { name: "Modifier le message du commit" });
    await form.getByRole("textbox", { name: /Message de commit/ }).fill("bas renommé");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    const restack = page.getByRole("dialog", { name: "Rejouer les branches du dessus ?" });
    await expect(restack.getByRole("checkbox", { name: /haut/ })).toBeChecked();
    await restack.getByRole("button", { name: "Rejouer" }).click();
    await expect(page.getByText("haut rejouée sur bas.")).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "3", "haut").split("\n")).toEqual(["commit haut", "bas renommé", "commit main"]);
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});

test("pousser la pile : une confirmation, push forcé seulement pour les branches réécrites", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const b of ["bas", "milieu", "haut"]) {
    git(mine, "switch", "-q", "-c", b);
    sandbox.commit(mine, `${b}.txt`, "1\n", `commit ${b}`);
  }
  git(mine, "push", "-q", "-u", "origin", "bas", "milieu");
  git(mine, "switch", "-q", "milieu");
  git(mine, "commit", "-q", "--amend", "-m", "milieu réécrit");
  git(mine, "rebase", "-q", "--onto", "milieu", "haut~1", "haut");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^bas/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pile de branches", exact: true }).hover();
    const item = page.getByRole("menuitem", { name: "Pousser la pile…" });
    await expect(item).toContainText("3 branches");
    await item.click();
    const ask = page.getByRole("dialog", { name: "Pousser la pile" });
    await expect(ask.getByText("à jour")).toBeVisible();
    await expect(ask.getByText("push forcé", { exact: true })).toBeVisible();
    await expect(ask.getByText("nouvelle", { exact: true })).toBeVisible();
    await ask.getByRole("button", { name: "Pousser" }).click();
    await expect(page.getByText("2 branches poussées : milieu, haut.")).toBeVisible();
    for (const b of ["bas", "milieu", "haut"]) expect(git(sandbox.remote, "rev-parse", b)).toBe(git(mine, "rev-parse", b));
  } finally {
    await app.close();
  }
});

test("sortir de la pile une branche squashée sur le serveur : celles du dessus partent de main, sans ses commits", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (const b of ["bas", "milieu", "haut"]) {
    git(mine, "switch", "-q", "-c", b);
    sandbox.commit(mine, `${b}.txt`, "1\n", `commit ${b}`);
  }
  git(mine, "push", "-q", "-u", "origin", "bas", "milieu", "haut");
  git(mine, "switch", "-q", "milieu");
  // Le squash fait sur la forge, que ce clone ne connaît pas encore.
  const other = sandbox.clone("autre");
  git(other, "merge", "-q", "--squash", "origin/bas");
  git(other, "commit", "-q", "-m", "bas (#1)");
  git(other, "push", "-q");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^bas/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pile de branches", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Sortir de la pile…" }).click();
    const ask = page.getByRole("alertdialog", { name: "Sortir bas de la pile" });
    await expect(ask).toContainText("Le contenu de bas est déjà dans origin/main.");
    await ask.getByRole("button", { name: "Rejouer sur origin/main" }).click();
    await expect(page.getByText("2 branches rejouées sur origin/main : milieu, haut.")).toBeVisible();
    expect(git(mine, "log", "--format=%s", "-n", "3", "haut").split("\n")).toEqual(["commit haut", "commit milieu", "bas (#1)"]);
    expect(git(mine, "rev-parse", "haut~1")).toBe(git(mine, "rev-parse", "milieu"));
    expect(git(mine, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
  }
});

test("checkout qui exige un stash : réappliqué ; en conflit, gardé et signalé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "feature");
  sandbox.commit(mine, "a.txt", "un\n2\n3\n4\n5\n", "feature: ligne 1");
  git(mine, "switch", "-q", "main");
  sandbox.write(mine, "a.txt", "1\n2\n3\n4\ncinq\n");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^feature/ }).dblclick();
    await expect(page.locator(".branch-chip-label")).toHaveText("feature");
    // La pastille change dès le checkout ; le stash est réappliqué ensuite : attendre la fin
    // de la commande (annonce vide) avant de lire le dépôt.
    await expect(page.locator(".tools > [role=status]")).toHaveText("");
    // Modification gardée, combinée avec celle de la branche : pas de conflit, stash vidé.
    expect(git(mine, "diff")).toContain("+cinq");
    expect(git(mine, "stash", "list")).toBe("");

    // Retour sur main avec une modification en conflit sur la ligne 1.
    sandbox.write(mine, "a.txt", "UN\n2\n3\n4\ncinq\n");
    await locals.getByRole("treeitem", { name: /^main/ }).dblclick();
    await expect(page.locator(".branch-chip-label")).toHaveText("main");
    await expect(page.getByRole("status").filter({ hasText: "GitGR-autostash: feature" }).first()).toBeVisible();
    expect(git(mine, "stash", "list")).toContain("GitGR-autostash: feature");
  } finally {
    await app.close();
  }
});

test("un auto-stash laissé en plan (app interrompue) est proposé au démarrage", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.write(mine, "a.txt", "travail en cours\n");
  git(mine, "stash", "push", "-q", "-u", "-m", "GitGR-autostash: main");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await expect(banner(page)).toContainText("GitGR-autostash: main");
    await banner(page).getByRole("button", { name: "Réappliquer" }).click();
    await expect(banner(page)).toHaveCount(0);
    expect(git(mine, "stash", "list")).toBe("");
    expect(git(mine, "status", "--porcelain")).toBe(" M a.txt");
    await expect(page.getByRole("complementary", { name: "Modifications en cours" })).toContainText("a.txt");
  } finally {
    await app.close();
  }
});

test("push d'une nouvelle branche : créée sur origin et suivie", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "nouvelle");
  sandbox.commit(mine, "n.txt", "n\n", "nouvelle branche");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await runTool(page, "Push");
    await expect(page.getByRole("status").filter({ hasText: "nouvelle poussée." })).toBeVisible();
    expect(git(mine, "rev-parse", "--abbrev-ref", "@{u}")).toBe("origin/nouvelle");
    await expect(page.locator(".statusbar").getByRole("button", { name: "0 commit à pousser" })).toHaveText("↑0");
  } finally {
    await app.close();
  }
});

test("push refusé par le serveur : la raison s'affiche", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  sandbox.commit(mine, "w.txt", "w\n", "workflow");
  // Le serveur refuse la ref, comme GitHub sans le droit `workflow` (« [remote rejected] »).
  writeFileSync(join(sandbox.remote, "hooks", "pre-receive"), "#!/bin/sh\necho refus du serveur >&2\nexit 1\n", { mode: 0o755 });

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await runTool(page, "Push");
    await expect(page.getByRole("alert")).toContainText("remote rejected");
  } finally {
    await app.close();
  }
});

test("push du groupe : la branche courante de chaque dépôt, ouvert ou non", async ({ sandbox }) => {
  const front = sandbox.clone("front");
  const back = sandbox.clone("back");
  sandbox.commit(front, "f.txt", "f\n", "front: f");
  // back n'est pas ouvert, sur une branche jamais poussée : créée sur origin et suivie.
  git(back, "switch", "-q", "-c", "feature");
  sandbox.commit(back, "b.txt", "b\n", "back: b");
  const [f, b] = [sandbox.top(front), sandbox.top(back)];
  const app = await launchApp(sandbox, [front], {
    groups: [{ id: "g1", name: "Client X", repos: [f, b] }],
    repos: [
      { path: f, name: "front", lastOpened: 2 },
      { path: b, name: "back", lastOpened: 1 },
    ],
  });
  try {
    const { page } = app;
    await page.getByRole("tablist", { name: "Dépôts ouverts" }).getByRole("tab", { name: /^Client X/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Push du groupe" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Push de Client X terminé." })).toBeVisible({ timeout: 20_000 });
    expect(git(sandbox.remote, "log", "-1", "--format=%s", "main")).toBe("front: f");
    expect(git(sandbox.remote, "log", "-1", "--format=%s", "feature")).toBe("back: b");
    expect(git(back, "rev-parse", "--abbrev-ref", "@{u}")).toBe("origin/feature");
  } finally {
    await app.close();
  }
});

test("groupe : créer une branche dans les dépôts cochés, puis basculer le groupe", async ({ sandbox }) => {
  const front = sandbox.clone("front");
  const back = sandbox.clone("back");
  const docs = sandbox.clone("docs");
  // back (pas ouvert) a déjà la branche : on y bascule seulement. docs est décoché.
  git(back, "branch", "feat/x");
  const [f, b, d] = [sandbox.top(front), sandbox.top(back), sandbox.top(docs)];
  const app = await launchApp(sandbox, [front], {
    groups: [{ id: "g1", name: "Client X", repos: [f, b, d] }],
    repos: [
      { path: f, name: "front", lastOpened: 3 },
      { path: b, name: "back", lastOpened: 2 },
      { path: d, name: "docs", lastOpened: 1 },
    ],
  });
  try {
    const { page } = app;
    const groupTab = page.getByRole("tablist", { name: "Dépôts ouverts" }).getByRole("tab", { name: /^Client X/ });
    await groupTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Créer une branche…" }).click();
    const dialog = page.getByRole("dialog", { name: "Créer une branche dans Client X" });
    await dialog.getByLabel("Nom de la branche").fill("feat/x");
    await expect(dialog.locator("li", { hasText: "back" })).toContainText("existe : bascule dessus");
    await expect(dialog.locator("li", { hasText: "front" })).toContainText("depuis main");
    await dialog.locator("li", { hasText: "docs" }).getByRole("checkbox").uncheck();
    await dialog.getByRole("button", { name: "Créer dans 2 dépôts" }).click();
    await expect(page.getByRole("status").filter({ hasText: "feat/x créée dans Client X (2 dépôts)." })).toBeVisible({ timeout: 20_000 });
    expect(git(front, "branch", "--show-current")).toBe("feat/x");
    expect(git(back, "branch", "--show-current")).toBe("feat/x");
    expect(git(docs, "branch", "--show-current")).toBe("main");

    // Basculer : front et back y sont déjà ; docs ne l'a que sur origin : locale créée et suivie.
    git(front, "push", "-q", "origin", "feat/x");
    git(docs, "fetch", "-q");
    await groupTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Basculer sur une branche…" }).click();
    const sw = page.getByRole("dialog", { name: "Basculer Client X sur une branche" });
    await sw.getByLabel("Nom de la branche").fill("feat/x");
    await expect(sw.locator("li", { hasText: "docs" })).toContainText("depuis origin/feat/x");
    await expect(sw.locator("li", { hasText: "front" })).toContainText("déjà dessus");
    await sw.getByRole("button", { name: "Basculer 1 dépôt" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Client X est sur feat/x (1 dépôt)." })).toBeVisible({ timeout: 20_000 });
    expect(git(docs, "branch", "--show-current")).toBe("feat/x");
    expect(git(docs, "rev-parse", "--abbrev-ref", "@{u}")).toBe("origin/feat/x");
  } finally {
    await app.close();
  }
});

test("groupe : tout indexer puis commiter le même message ; un dépôt en conflit est laissé", async ({ sandbox }) => {
  const front = sandbox.clone("front");
  const back = sandbox.clone("back");
  const docs = sandbox.clone("docs");
  sandbox.write(front, "a.txt", "front\n");
  sandbox.write(back, "neuf.txt", "neuf\n");
  // docs : un merge arrêté sur un conflit, à terminer dans le dépôt lui-même.
  git(docs, "switch", "-q", "-c", "autre");
  sandbox.commit(docs, "a.txt", "autre\n", "autre");
  git(docs, "switch", "-q", "main");
  sandbox.commit(docs, "a.txt", "main\n", "main");
  try {
    git(docs, "merge", "-q", "autre");
  } catch {
    // conflit attendu
  }
  const [f, b, d] = [sandbox.top(front), sandbox.top(back), sandbox.top(docs)];
  const app = await launchApp(sandbox, [front], {
    groups: [{ id: "g1", name: "Client X", repos: [f, b, d] }],
    repos: [
      { path: f, name: "front", lastOpened: 3 },
      { path: b, name: "back", lastOpened: 2 },
      { path: d, name: "docs", lastOpened: 1 },
    ],
  });
  try {
    const { page } = app;
    const groupTab = page.getByRole("tablist", { name: "Dépôts ouverts" }).getByRole("tab", { name: /^Client X/ });
    await groupTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Tout indexer dans le groupe" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Indexation dans Client X : 1 dépôt laissé." })).toBeVisible({ timeout: 20_000 });
    expect(git(front, "diff", "--cached", "--name-only")).toBe("a.txt");
    expect(git(back, "diff", "--cached", "--name-only")).toBe("neuf.txt");

    await groupTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Commiter dans le groupe…" }).click();
    const dialog = page.getByRole("dialog", { name: "Commiter dans Client X" });
    await expect(dialog.locator("li", { hasText: "front" })).toContainText("1 fichier indexé");
    await expect(dialog.locator("li", { hasText: "docs" })).toContainText("conflits à résoudre");
    await dialog.getByLabel("Résumé").fill("feat: même message");
    await dialog.getByRole("button", { name: "Commiter dans 2 dépôts" }).click();
    await expect(page.getByRole("status").filter({ hasText: "« feat: même message » commité dans Client X (2 dépôts)." })).toBeVisible({ timeout: 20_000 });
    expect(git(front, "log", "-1", "--format=%s")).toBe("feat: même message");
    expect(git(back, "log", "-1", "--format=%s")).toBe("feat: même message");
    expect(git(docs, "log", "-1", "--format=%s")).toBe("main");
  } finally {
    await app.close();
  }
});

test("double-clic sur une distante dont la locale existe : checkout puis pull", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const other = sandbox.clone("other");
  // `feature` existe en local, suivie, et la distante a un commit de plus.
  git(other, "switch", "-q", "-c", "feature");
  git(other, "push", "-q", "-u", "origin", "feature");
  git(mine, "fetch", "-q");
  git(mine, "branch", "-q", "--track", "feature", "origin/feature");
  sandbox.commit(other, "f.txt", "f\n", "distant: feature");
  git(other, "push", "-q");
  git(mine, "fetch", "-q");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const origin = page
      .getByRole("navigation", { name: "Branches et tags" })
      .locator(".side-group")
      .filter({ has: page.locator(".section-name", { hasText: /^origin$/ }) });
    await origin.getByRole("treeitem", { name: /^feature/ }).dblclick();
    await expect(page.locator(".branch-chip-label")).toHaveText("feature");
    await expect(tool(page, "Pull").locator(".badge")).toHaveCount(0);
    expect(git(mine, "log", "-1", "--format=%s")).toBe("distant: feature");
    expect(git(mine, "rev-parse", "--abbrev-ref", "@{u}")).toBe("origin/feature");
  } finally {
    await app.close();
  }
});

test("badges ↑ / ↓ : ce qui part au push et ce qui arrive au pull, avec le diff cumulé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const other = sandbox.clone("other");
  sandbox.commit(other, "b.txt", "distant\n", "distant: b");
  git(other, "push", "-q");
  git(mine, "fetch", "-q");
  sandbox.commit(mine, "c.txt", "local\n", "local: c");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.locator('[data-tool="pull"] + .badge').hover();
    await page.getByRole("button", { name: "Voir le commit qui arrive au pull" }).click();
    const pull = page.getByRole("region", { name: "Ce qui arrive au pull" });
    await expect(pull.locator(".pull-view-title")).toHaveText("1 commit à tirer de origin/main");
    await expect(pull.locator(".range-commit:not(.range-all)")).toContainText("distant: b");
    await expect(pull.locator(".file-row")).toHaveText([/b\.txt/]);
    await page.keyboard.press("Escape");

    await page.locator('[data-tool="push"] + .badge').hover();
    await page.getByRole("button", { name: "Voir le commit qui part au push" }).click();
    const push = page.getByRole("region", { name: "Ce qui part au push" });
    await expect(push.locator(".range-commit:not(.range-all)")).toContainText("local: c");
    await expect(push.locator(".file-row")).toHaveText([/c\.txt/]);
    await push.locator(".file-row").click();
    await expect(push.locator(".diff-body tr.add")).toHaveCount(1);
    // Le commit choisi : ses propres fichiers et son diff.
    await push.locator(".range-commit:not(.range-all)").click();
    await expect(push.locator(".section-h").nth(1)).toContainText(/1 fichier dans [0-9a-f]{7}/);
    await expect(push.locator(".diff-body tr.add")).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test("menu d'une autre branche : pull sans checkout, push, merge et rebase", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const other = sandbox.clone("other");
  // Le distant avance sur main ; ici, on travaille sur une autre branche.
  sandbox.commit(other, "b.txt", "distant\n", "distant: b");
  git(other, "push", "-q");
  git(mine, "fetch", "-q");
  git(mine, "switch", "-q", "-c", "travail");
  sandbox.commit(mine, "t.txt", "t\n", "travail: t");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    const menu = page.getByRole("menu").first();

    await locals.getByRole("treeitem", { name: /^main/ }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Pull (avance rapide)" }).click();
    await expect(page.getByRole("status").filter({ hasText: "main mise à jour." })).toBeVisible();
    expect(git(mine, "log", "-1", "--format=%s", "main")).toBe("distant: b");
    expect(git(mine, "branch", "--show-current")).toBe("travail");

    // Rebase de la courante sur main : t.txt rejoué après « distant: b ».
    await locals.getByRole("treeitem", { name: /^main/ }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Rebase de travail dessus" }).click();
    await expect(page.getByRole("status").filter({ hasText: "travail rebasée sur main." })).toBeVisible();
    expect(git(mine, "log", "-1", "--format=%s", "HEAD~1")).toBe("distant: b");

    // Push de travail sans y être : suivie sur origin.
    git(mine, "switch", "-q", "main");
    // Le menu lit les refs de la barre latérale : attendre qu'elle soit relue.
    await expect(locals.getByRole("treeitem", { name: /^main/ })).toHaveClass(/current/);
    await locals.getByRole("treeitem", { name: /^travail/ }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Push", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "travail poussée." })).toBeVisible();
    expect(git(mine, "rev-parse", "--abbrev-ref", "travail@{u}")).toBe("origin/travail");

    // Merge de travail dans main : avance rapide.
    await locals.getByRole("treeitem", { name: /^travail/ }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Merge dans main" }).click();
    await expect(page.getByRole("status").filter({ hasText: "travail fusionnée dans main." })).toBeVisible();
    expect(git(mine, "rev-parse", "main")).toBe(git(mine, "rev-parse", "travail"));

    // L'inverse : la courante (main, en avance) mergée dans travail, en y passant.
    sandbox.commit(mine, "apres.txt", "x\n", "après le merge");
    await expect(page.getByRole("option", { name: /après le merge/ })).toBeVisible();
    await locals.getByRole("treeitem", { name: /^travail/ }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Merge de main dedans" }).click();
    await expect(page.getByRole("status").filter({ hasText: "main fusionnée dans travail." })).toBeVisible();
    expect(git(mine, "branch", "--show-current")).toBe("travail");
    expect(git(mine, "rev-parse", "travail")).toBe(git(mine, "rev-parse", "main"));
  } finally {
    await app.close();
  }
});

test("glisser un commit sur une autre branche : cherry-pick sans la checkout, copie de travail intacte", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "branch", "cible");
  sandbox.commit(mine, "c.txt", "c\n", "à reprendre");
  const sha = git(mine, "rev-parse", "HEAD");
  sandbox.write(mine, "a.txt", "modifié ici\n");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    const target = locals.getByRole("treeitem", { name: /^cible/ });
    const row = page.locator(`#commit-${sha}`);
    const from = (await row.locator(".commit-msg").boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.getByRole("menu").first().getByRole("menuitem", { name: `Cherry-pick de ${sha.slice(0, 7)} sur cible` }).click();
    await expect(page.getByRole("status").filter({ hasText: "1 commit cherry-pické sur cible, sans quitter la branche courante." })).toBeVisible();
    expect(git(mine, "branch", "--show-current")).toBe("main");
    expect(git(mine, "log", "-1", "--format=%s", "cible")).toBe("à reprendre");
    expect(git(mine, "status", "--porcelain")).toBe(" M a.txt");
    expect(git(mine, "stash", "list")).toBe("");
  } finally {
    await app.close();
  }
});

test("Ctrl+Z annule un commit (modifications indexées) puis un merge ; Ctrl+Y rétablit", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "feature");
  sandbox.commit(mine, "f.txt", "f\n", "feature: f");
  git(mine, "switch", "-q", "main");
  const start = git(mine, "rev-parse", "HEAD");
  sandbox.write(mine, "n.txt", "nouveau\n");
  git(mine, "add", "n.txt");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await page.getByPlaceholder("Résumé").fill("ajout de n");
    await page.getByRole("button", { name: /^Commiter/ }).click();
    await expect.poll(() => git(mine, "log", "-1", "--format=%s")).toBe("ajout de n");
    const committed = git(mine, "rev-parse", "HEAD");

    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^feature/ }).click({ button: "right" });
    await page.getByRole("menu").first().getByRole("menuitem", { name: "Merge dans main" }).click();
    await expect(page.getByRole("status").filter({ hasText: "feature fusionnée dans main." })).toBeVisible();

    // Annuler le merge, puis le commit : n.txt revient indexé.
    await page.locator("body").press("Control+z");
    await expect(page.getByRole("status").filter({ hasText: "Annulé : merge." })).toBeVisible();
    expect(git(mine, "rev-parse", "HEAD")).toBe(committed);
    await page.locator("body").press("Control+z");
    await expect(page.getByRole("status").filter({ hasText: "Annulé : commit." })).toBeVisible();
    expect(git(mine, "rev-parse", "HEAD")).toBe(start);
    expect(git(mine, "status", "--porcelain")).toBe("A  n.txt");

    // Rétablir le commit.
    await page.locator("body").press("Control+y");
    await expect(page.getByRole("status").filter({ hasText: "Rétabli : commit." })).toBeVisible();
    expect(git(mine, "rev-parse", "HEAD")).toBe(committed);
    expect(git(mine, "status", "--porcelain")).toBe("");

    // Le dépôt change hors de GitGR : plus rien à rétablir de fiable.
    sandbox.commit(mine, "x.txt", "x\n", "ailleurs");
    await page.locator("body").press("Control+y");
    await expect(page.getByRole("alert")).toContainText("Le dépôt a changé depuis cette opération");
    expect(git(mine, "log", "-1", "--format=%s")).toBe("ailleurs");
  } finally {
    await app.close();
  }
});

test("branches récentes : lues dans le reflog de HEAD, checkout depuis le menu", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  git(mine, "switch", "-q", "-c", "a");
  git(mine, "switch", "-q", "-c", "b");
  git(mine, "switch", "-q", "main");
  git(mine, "branch", "-q", "-D", "a");
  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    await expect(page.locator(".branch-chip-label")).toHaveText("main");
    await page.keyboard.press("Control+Shift+O");
    const menu = page.getByRole("menu");
    // `a` supprimée n'est plus proposée ; `main` (courante) non plus.
    await expect(menu.getByRole("menuitem")).toHaveText(["b"]);
    await page.keyboard.press("Enter");
    await expect(page.locator(".branch-chip-label")).toHaveText("b");
    expect(git(mine, "branch", "--show-current")).toBe("b");
  } finally {
    await app.close();
  }
});

test("glisser une branche distante sur la locale : merge de la distante", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const other = sandbox.clone("other");
  sandbox.commit(other, "o.txt", "o\n", "venu d'ailleurs");
  git(other, "push", "-q");
  git(mine, "fetch", "-q");
  sandbox.commit(mine, "m.txt", "m\n", "local");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const sidebar = page.getByRole("navigation", { name: "Branches et tags" });
    const source = sidebar.locator(".side-group").nth(1).getByRole("treeitem", { name: /^main( |$)/ });
    const target = sidebar.locator(".side-group").first().getByRole("treeitem", { name: /^main( |$)/ });
    const from = (await source.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + from.height / 2, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.getByRole("menu").first().getByRole("menuitem", { name: "Merge de origin/main dans main" }).click();
    await expect.poll(() => git(mine, "log", "-1", "--format=%P").split(" ").length).toBe(2);
    expect(git(mine, "log", "--format=%s", "-n", "3")).toContain("venu d'ailleurs");
  } finally {
    await app.close();
  }
});

test("branches disparues du serveur : supprimées ensemble, la non fusionnée sur confirmation", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  // « fini » : fusionnée (même commit que main) ; « brouillon » : un commit à elle.
  git(mine, "switch", "-q", "-c", "fini");
  git(mine, "push", "-q", "-u", "origin", "fini");
  git(mine, "switch", "-q", "-c", "brouillon");
  sandbox.commit(mine, "c.txt", "c\n", "brouillon");
  git(mine, "push", "-q", "-u", "origin", "brouillon");
  git(mine, "switch", "-q", "main");
  git(mine, "push", "-q", "origin", "--delete", "fini", "brouillon");
  git(mine, "fetch", "-q", "--prune");

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const locals = page.getByRole("navigation", { name: "Branches et tags" }).locator(".side-group").first();
    await locals.getByRole("treeitem", { name: /^Local/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Supprimer les 2 branches disparues du serveur…" }).click();
    const dialog = page.getByRole("dialog", { name: "Supprimer les branches disparues du serveur" });
    await expect(dialog.getByRole("checkbox", { name: "brouillon" })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "fini" })).toBeChecked();
    await dialog.getByRole("button", { name: "Supprimer" }).click();
    // « fini » part tout de suite ; « brouillon » a des commits à elle : confirmation.
    await page.getByRole("button", { name: "Supprimer quand même" }).click();
    await expect(page.getByRole("status").filter({ hasText: "2 branches supprimées." }).first()).toBeVisible();
    expect(git(mine, "branch", "--format=%(refname:short)")).toBe("main");
  } finally {
    await app.close();
  }
});
