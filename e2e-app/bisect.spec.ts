// Bisect visuel dans la vraie app : vrai `git bisect` sur un dépôt temporaire.

import { expect, git, launchApp, test } from "./app";

test("bisect : mauvais puis bon au clic droit, verdicts dans le bandeau, premier mauvais commit trouvé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  // Huit commits ; le défaut arrive avec le sixième (« c5 »).
  for (let i = 0; i < 8; i++) sandbox.commit(mine, "v.txt", i >= 5 ? `bug ${i}\n` : `ok ${i}\n`, `c${i}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    const banner = page.locator(".bisect-banner");
    await graph.getByRole("option", { name: /^c7/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Bisect : marquer comme mauvais" }).click();
    await expect(banner).toContainText("marquez un commit bon");
    await graph.getByRole("option", { name: /^c0/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Bisect : marquer comme bon" }).click();
    await expect(banner).toContainText(/testez [0-9a-f]{7} \(extrait\)/);

    // On teste le fichier extrait, comme le ferait l'utilisateur.
    for (let i = 0; i < 6; i++) {
      if ((await banner.textContent())?.includes("terminé")) break;
      // Checkout du commit à tester fini (la touche est sans effet pendant une commande).
      await expect(banner.getByRole("button", { name: /^(Arrêter|Terminer)$/ })).toBeEnabled();
      const bug = git(mine, "show", "HEAD:v.txt").startsWith("bug");
      const before = (await banner.textContent()) ?? "";
      // Au clavier, comme le dit le bouton : Alt+B mauvais, Alt+G bon.
      await graph.focus();
      await page.keyboard.press(bug ? "Alt+b" : "Alt+g");
      // Le bandeau change (commit suivant, ou trouvé) une fois le checkout fait : pas avant,
      // sinon le fichier lu serait encore celui du commit précédent.
      await expect(banner).not.toHaveText(before);
      await expect(banner.getByRole("button", { name: /^(Arrêter|Terminer)$/ })).toBeEnabled();
    }
    const c5 = git(mine, "rev-parse", "main~2");
    await expect(banner).toContainText(`${c5.slice(0, 7)} est le premier mauvais commit`);
    await expect(graph.getByRole("option", { selected: true })).toContainText("c5");

    await banner.getByRole("button", { name: "Terminer" }).click();
    await expect(banner).toHaveCount(0);
    expect(git(mine, "branch", "--show-current")).toBe("main");
  } finally {
    await app.close();
  }
});

test("bisect avec vos termes : vrai git bisect --term-old / --term-new, puis l'automatique", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  // Une correction arrive avec le sixième commit (« c5 ») : on cherche un changement, pas un bug.
  for (let i = 0; i < 8; i++) sandbox.commit(mine, "v.txt", i >= 5 ? `corrige ${i}\n` : `casse ${i}\n`, `c${i}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    const banner = page.locator(".bisect-banner");
    await graph.getByRole("option", { name: /^c0/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Bisect avec vos termes" }).hover();
    await page.getByRole("menuitem", { name: "Ce commit est avant le changement…" }).click();
    const dialog = page.getByRole("dialog", { name: "Bisect avec vos termes" });
    await dialog.getByLabel("Avant le changement").fill("casse");
    await dialog.getByLabel("Après le changement").fill("corrige");
    await dialog.getByRole("button", { name: "Commencer" }).click();
    await expect(banner).toContainText("marquez un commit comme « corrige »");
    expect(git(mine, "bisect", "terms", "--term-new")).toBe("corrige");

    await graph.getByRole("option", { name: /^c7/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Bisect : marquer comme « corrige »" }).click();
    await expect(banner).toContainText(/testez [0-9a-f]{7} \(extrait\)/);

    // Un verdict à la main, puis l'automatique (code 0 : l'ancien terme).
    const fixed = git(mine, "show", "HEAD:v.txt").startsWith("corrige");
    const before = (await banner.textContent()) ?? "";
    await banner.getByRole("button", { name: fixed ? "Corrige" : "Casse", exact: true }).click();
    await expect(banner).not.toHaveText(before);
    await banner.getByRole("button", { name: "Automatique…" }).click();
    const run = page.getByRole("dialog", { name: "Bisect automatique" });
    await expect(run).toContainText("Code de sortie 0 : « casse »");
    await run.getByLabel("Commande de test").fill("grep -q casse v.txt");
    await run.getByRole("button", { name: "Lancer" }).click();
    const c5 = git(mine, "rev-parse", "main~2");
    await expect(banner).toContainText(`${c5.slice(0, 7)} est le premier commit « corrige »`, { timeout: 40_000 });

    await banner.getByRole("button", { name: "Terminer" }).click();
    await expect(banner).toHaveCount(0);
    expect(git(mine, "branch", "--show-current")).toBe("main");
  } finally {
    await app.close();
  }
});

test("bisect automatique : une commande de test trouve le premier mauvais commit", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (let i = 0; i < 8; i++) sandbox.commit(mine, "v.txt", i >= 5 ? `bug ${i}\n` : `ok ${i}\n`, `c${i}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    const banner = page.locator(".bisect-banner");
    await graph.getByRole("option", { name: /^c7/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Bisect : marquer comme mauvais" }).click();
    await expect(banner).toBeVisible();
    await graph.getByRole("option", { name: /^c0/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Bisect : marquer comme bon" }).click();
    await expect(banner).toContainText(/testez [0-9a-f]{7} \(extrait\)/);

    await banner.getByRole("button", { name: "Automatique…" }).click();
    const dialog = page.getByRole("dialog", { name: "Bisect automatique" });
    await dialog.getByLabel("Commande de test").fill("! grep -q bug v.txt");
    await dialog.getByRole("button", { name: "Lancer" }).click();
    const c5 = git(mine, "rev-parse", "main~2");
    await expect(banner).toContainText(`${c5.slice(0, 7)} est le premier mauvais commit`);

    await banner.getByRole("button", { name: "Terminer" }).click();
    await expect(banner).toHaveCount(0);
    expect(git(mine, "branch", "--show-current")).toBe("main");
  } finally {
    await app.close();
  }
});

test("bisect automatique : sortie en direct, puis commande interrompue", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  for (let i = 0; i < 4; i++) sandbox.commit(mine, "v.txt", `v ${i}\n`, `c${i}`);

  const app = await launchApp(sandbox, [mine]);
  try {
    const { page } = app;
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    const banner = page.locator(".bisect-banner");
    await graph.getByRole("option", { name: /^c3/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Bisect : marquer comme mauvais" }).click();
    await expect(banner).toBeVisible();
    await graph.getByRole("option", { name: /^c0/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Bisect : marquer comme bon" }).click();
    await expect(banner).toContainText(/testez [0-9a-f]{7} \(extrait\)/);

    await banner.getByRole("button", { name: "Automatique…" }).click();
    const dialog = page.getByRole("dialog", { name: "Bisect automatique" });
    await dialog.getByLabel("Commande de test").fill("echo test de $(cat v.txt); sleep 60");
    await dialog.getByRole("button", { name: "Lancer" }).click();
    // La ligne écrite par la commande arrive avant sa fin.
    await expect(banner.locator(".bisect-last")).toContainText("test de v");
    await banner.getByRole("button", { name: "Sortie" }).click();
    await expect(page.getByRole("log")).toContainText("test de v");
    const started = Date.now();
    await banner.getByRole("button", { name: "Interrompre" }).click();
    await expect(page.getByText("Bisect automatique interrompu.", { exact: false })).toBeVisible();
    expect(Date.now() - started).toBeLessThan(20_000);
    // Le bisect reste en cours, à continuer à la main.
    await expect(banner).toContainText(/testez [0-9a-f]{7} \(extrait\)/);
    expect(git(mine, "bisect", "log")).toContain("git bisect good");

    await banner.getByRole("button", { name: "Arrêter" }).click();
    await expect(banner).toHaveCount(0);
    expect(git(mine, "branch", "--show-current")).toBe("main");
  } finally {
    await app.close();
  }
});
