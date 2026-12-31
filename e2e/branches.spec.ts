import { expect, test, type Page } from "@playwright/test";
import { openNextRepo, openRepos, tab } from "./fixtures";

// Branches simulées (src/lib/mockHistory.ts) : main (1 commit à pousser, suit origin/main),
// feature/graph-rendering, feature/profils (sans distante), fix/ssh-agent (1 commit à tirer).
// Les opérations simulées sont dans src/lib/mockBranches.ts.

const tools = (page: Page) => page.locator(".tools");
/** Bouton de la barre d'outils, avec son badge cliquable quand il en a un (enveloppe `.tool-badged`). */
const tool = (page: Page, name: string) =>
  page
    .locator(".tools")
    .getByRole("button", { name: new RegExp(`^${name}($|,)`) })
    .locator("xpath=(ancestor::*[contains(concat(' ', @class, ' '), ' tool-badged ')] | .)[1]");
const current = (page: Page) => page.locator(".branch-chip-label");
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Branches et tags" });
/** Section « Local » de la barre latérale (les distantes ont souvent le même nom). */
const locals = (page: Page) => sidebar(page).locator(".side-group").first();
/** Bouton d'une branche locale (son nom affiché est suivi des compteurs ↑ ↓). */
const branch = (page: Page, label: string) => locals(page).getByRole("treeitem", { name: new RegExp(`^${label}( |$)`) });
const graph = (page: Page) => page.getByRole("listbox", { name: "Historique des commits" });
/** Menu contextuel principal (un sous-menu ouvert est un second `menu`, imbriqué). */
const menu = (page: Page) => page.getByRole("menu").first();

test.describe("dépôt propre", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await openNextRepo(page, "GitGR");
    await expect(current(page)).toHaveText("main");
  });

  test("double-clic sur une branche : checkout", async ({ page }) => {
    await branch(page, "profils").dblclick();
    await expect(current(page)).toHaveText("feature/profils");
    await expect(branch(page, "profils")).toHaveClass(/current/);
  });

  test("branches récentes : chevron de la pastille, Ctrl+Maj+O, checkout", async ({ page }) => {
    const recent = page.getByRole("button", { name: "Branches récentes" });
    await recent.click();
    // Aucun checkout dans le reflog : les branches locales à la place d'un menu vide.
    await expect(menu(page)).toContainText("Branches locales");
    await expect(menu(page).getByRole("menuitem", { name: "feature/profils" })).toBeVisible();
    await page.keyboard.press("Escape");
    await branch(page, "profils").dblclick();
    await expect(current(page)).toHaveText("feature/profils");
    await branch(page, "ssh-agent").dblclick();
    await expect(current(page)).toHaveText("fix/ssh-agent");
    await page.keyboard.press("Control+Shift+O");
    await expect(recent).toHaveAttribute("aria-expanded", "true");
    const items = menu(page).getByRole("menuitem");
    await expect(items).toHaveText(["feature/profils", "main"]);
    await page.keyboard.press("Enter");
    await expect(current(page)).toHaveText("feature/profils");
    // Clic droit sur la pastille : le même menu.
    await page.locator(".branch-chip").click({ button: "right" });
    await expect(menu(page).getByRole("menuitem")).toHaveText(["fix/ssh-agent", "main"]);
  });

  test("créer une branche depuis la barre d'outils, puis la supprimer", async ({ page }) => {
    await tool(page, "Branche").click();
    const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
    await expect(dialog).toContainText("Depuis main");
    const input = dialog.getByLabel("Nom de la branche");
    await input.fill("mauvais nom");
    await expect(dialog.getByRole("alert")).toContainText("Nom invalide");
    await expect(dialog.getByRole("button", { name: "Créer" })).toBeDisabled();
    await input.fill("essai/neuve");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect(dialog).toBeHidden();
    await expect(current(page)).toHaveText("essai/neuve");

    // Retour sur main, puis suppression depuis le menu contextuel.
    await branch(page, "main").dblclick();
    await expect(current(page)).toHaveText("main");
    // Le menu nomme la branche en tête ; la suppression se fait sans confirmation (elle
    // s'annule) et le message propose « Annuler ».
    await branch(page, "neuve").click({ button: "right" });
    await expect(menu(page)).toHaveAccessibleName("essai/neuve");
    await expect(menu(page).locator(".menu-head")).toHaveText("essai/neuve");
    await menu(page).getByRole("menuitem", { name: "Supprimer…" }).click();
    await expect(branch(page, "neuve")).toHaveCount(0);
    const toast = page.locator(".toast", { hasText: "Branche essai/neuve supprimée." });
    await toast.getByRole("button", { name: "Annuler (Ctrl+Z)" }).click();
    await expect(branch(page, "neuve")).toHaveCount(1);
  });

  test("la branche courante ne peut pas être supprimée depuis son menu", async ({ page }) => {
    await branch(page, "main").click({ button: "right" });
    // Déjà dessus : ni checkout, ni reset sur elle-même.
    for (const name of ["Checkout", "Reset de main ici…"]) await expect(menu(page).getByRole("menuitem", { name })).toHaveCount(0);
    // Aussi sur le serveur : les suppressions possibles sont regroupées.
    await menu(page).getByRole("menuitem", { name: "Supprimer", exact: true }).hover();
    const del = page.getByRole("menuitem", { name: "Supprimer ici…" });
    await expect(del).toBeDisabled();
    await expect(del).toHaveAttribute("title", "Impossible de supprimer la branche courante.");
    // Pas de merge / rebase d'une branche sur elle-même.
    await expect(menu(page).getByRole("menuitem", { name: /^Merge de/ })).toHaveCount(0);
    await expect(menu(page).getByRole("menuitem", { name: "Push" })).toBeEnabled();
    // Au clavier : l'élément grisé reste atteignable, sa raison lue avec lui ; Début / Fin, une
    // lettre va à l'élément qui commence par elle, Tab ferme le menu.
    await expect(del).toHaveAttribute("aria-disabled", "true");
    await expect(del).toHaveAttribute("aria-description", "Impossible de supprimer la branche courante. · Action destructive");
    await page.keyboard.press("End");
    await expect(menu(page).locator(":scope > button").last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(menu(page).locator(":scope > button").first()).toBeFocused();
    await page.keyboard.press("s");
    const initial = () => page.evaluate(() => document.activeElement?.querySelector(".menu-label")?.textContent?.[0]?.toLowerCase());
    expect(await initial()).toBe("s");
    await del.focus();
    await page.keyboard.press("Enter");
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(menu(page)).toBeHidden();
    await expect(branch(page, "main")).toBeFocused();
  });

  test("push : le compteur de commits à pousser disparaît", async ({ page }) => {
    await expect(tool(page, "Push")).toContainText("1");
    await tool(page, "Push").click();
    await expect(page.getByRole("status").filter({ hasText: "main pushée." })).toBeVisible();
    await expect(tool(page, "Push").locator(".badge")).toHaveCount(0);
    await expect(page.locator(".statusbar").getByRole("button", { name: "0 commit à pusher" })).toHaveText("↑0");
    // F6 va au message ; tant qu'il a le focus il reste, Échap le ferme.
    const toast = page.locator(".toast", { hasText: "main pushée." });
    await page.keyboard.press("F6");
    await expect(toast.getByRole("button", { name: "Fermer" })).toBeFocused();
    await page.waitForTimeout(4500);
    await expect(toast).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(toast).toHaveCount(0);
  });

  test("barre d'état : date du dernier fetch", async ({ page }) => {
    // Fetch automatique à l'ouverture de l'onglet.
    await expect(page.locator(".statusbar")).toContainText("Fetch à l’instant");
    await expect(page.locator(".statusbar").getByText("Fetch à l’instant")).toHaveAttribute("title", /\d/);
  });

  test("pull en avance rapide sur une branche en retard", async ({ page }) => {
    await branch(page, "ssh-agent").dblclick();
    await expect(current(page)).toHaveText("fix/ssh-agent");
    await expect(tool(page, "Pull")).toContainText("1");
    await tool(page, "Pull").click();
    await expect(tool(page, "Pull").locator(".badge")).toHaveCount(0);
  });

  test("double-clic sur une distante dont la locale existe : checkout puis pull", async ({ page }) => {
    // Section « origin » : la distante origin/fix/ssh-agent, en avance d'un commit sur la locale.
    const origin = sidebar(page).locator(".side-group").filter({ has: page.locator(".section-name", { hasText: /^origin$/ }) });
    await origin.getByRole("treeitem", { name: /^ssh-agent/ }).dblclick();
    await expect(current(page)).toHaveText("fix/ssh-agent");
    await expect(tool(page, "Pull").locator(".badge")).toHaveCount(0);
    await expect(branch(page, "ssh-agent")).toHaveClass(/current/);
  });

  test("le mode du pull se choisit dans le menu du bouton", async ({ page }) => {
    await page.getByRole("button", { name: "Mode du pull" }).click();
    await menu(page).getByRole("menuitemradio", { name: "Rebase" }).click();
    await page.getByRole("button", { name: "Mode du pull" }).click();
    await expect(menu(page).getByRole("menuitemradio", { name: "Rebase" })).toHaveAttribute("aria-checked", "true");
  });

  test("menu d'une autre branche : pull sans checkout, merge, reset expliqué", async ({ page }) => {
    // fix/ssh-agent a un commit à tirer : mise à jour sans quitter main.
    await branch(page, "ssh-agent").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Pull (avance rapide)" }).click();
    await expect(page.getByRole("status").filter({ hasText: "fix/ssh-agent mise à jour." })).toBeVisible();
    await expect(current(page)).toHaveText("main");

    // Merge de feature/profils dans main.
    await branch(page, "profils").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Merge dans main" }).click();
    await expect(page.getByRole("status").filter({ hasText: "feature/profils mergée dans main." })).toBeVisible();

    // Reset : le mode se choisit dans la fenêtre (mixed proposé), chacun expliqué ; le bouton
    // dit ce qui va se passer, rouge pour hard.
    await branch(page, "profils").click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Reset de main ici…" }).click();
    const dialog = page.getByRole("alertdialog", { name: /^Reset de main sur / });
    await expect(dialog.getByRole("radio", { name: "Mixed" })).toBeChecked();
    await expect(dialog.getByRole("radio", { name: "Mixed" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(dialog.getByRole("radio", { name: "Hard" })).toBeChecked();
    const go = dialog.getByRole("button", { name: "Reset hard : tout abandonner" });
    await expect(go).toHaveClass(/danger/);
    await go.click();
    await expect(page.getByRole("status").filter({ hasText: /^main est maintenant sur / })).toBeVisible();
  });

  test("menu d'une autre branche : merge de la branche courante dans elle", async ({ page }) => {
    await branch(page, "profils").click({ button: "right" });
    const item = menu(page).getByRole("menuitem", { name: "Merge de main dedans" });
    await expect(item).toHaveAttribute("title", "Passe d’abord sur feature/profils (avec l’auto-stash)");
    await item.click();
    await expect(page.getByRole("status").filter({ hasText: "main mergée dans feature/profils." })).toBeVisible();
    await expect(current(page)).toHaveText("feature/profils");
  });

  test("le menu d'une branche prévoit les conflits, sans empêcher de lancer", async ({ page }) => {
    await branch(page, "ssh-agent").click({ button: "right" });
    const merge = menu(page).getByRole("menuitem", { name: "Merge dans main" });
    await expect(merge.locator(".menu-forecast")).toHaveText("2 conflits");
    await expect(merge).toHaveAttribute("title", /src\/ssh\/agent\.ts/);
    await expect(merge).toHaveAttribute("aria-description", /^2 conflits/);
    await expect(menu(page).getByRole("menuitem", { name: "Rebase de main dessus" }).locator(".menu-forecast")).toHaveText("conflit au commit 2/3");
    await page.keyboard.press("Escape");
    await branch(page, "profils").click({ button: "right" });
    await expect(merge.locator(".menu-forecast")).toHaveText("sans conflit");
  });

  test("un menu ouvert près du bord droit s'arrête au clic", async ({ page }) => {
    const x = page.viewportSize()!.width - 40;
    await graph(page).getByRole("option").nth(3).evaluate((el, clientX) => {
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY: 200 }));
    }, x);
    const box = (await menu(page).boundingBox())!;
    expect(Math.abs(box.x + box.width - x)).toBeLessThan(2);
  });

  test("une indication qui élargit le menu garde son bord droit et déplace le sous-menu ouvert", async ({ page }) => {
    // Menu dont l'indication n'arrive qu'à la demande (`window.reveal`).
    const open = (x: number) =>
      page.evaluate(async (at) => {
        const { useContextMenu } = await import("/src/components/ContextMenu.tsx");
        const hint = () => new Promise<{ text: string }>((done) => Object.assign(window, { reveal: () => done({ text: "conflit au commit 12/40, bien plus large" }) }));
        const nothing = () => {};
        useContextMenu.getState().open(at, 200, [
          { label: "Rebase de feature/profils dessus", onClick: nothing, hint },
          { label: "Extraire", items: [{ label: "Un", onClick: nothing }, { label: "Deux", onClick: nothing }] },
        ]);
      }, x);
    const reveal = async () => {
      const before = (await menu(page).boundingBox())!;
      await page.evaluate(() => (window as unknown as { reveal(): void }).reveal());
      await expect(menu(page).locator(".menu-forecast")).toHaveText(/12\/40/);
      const after = (await menu(page).boundingBox())!;
      expect(after.width).toBeGreaterThan(before.width);
      return after;
    };

    const first = page.getByRole("menuitem", { name: "Rebase de feature/profils dessus" });
    // Pointeur hors des menus : le survol déplacerait le focus.
    await page.mouse.move(5, 5);
    // Ouvert vers la gauche : il ne grandit pas sous le pointeur.
    const right = page.viewportSize()!.width - 40;
    await open(right);
    await expect(first).toBeFocused();
    const left = await reveal();
    expect(Math.abs(left.x + left.width - right)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(graph(page)).toBeFocused();

    // Sous-menu ouvert : il suit le bord du menu, sans perdre le focus.
    await open(300);
    await expect(first).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    const second = page.getByRole("menuitem", { name: "Deux" });
    await expect(second).toBeFocused();
    const parent = await reveal();
    const sub = (await page.getByRole("menu").nth(1).boundingBox())!;
    expect(sub.x).toBeGreaterThanOrEqual(parent.x + parent.width - 4);
    await expect(second).toBeFocused();
  });

  test("une indication qui élargit un sous-menu ne le fait pas passer sous le pointeur", async ({ page }) => {
    const open = (x: number) =>
      page.evaluate(async (at) => {
        const { useContextMenu } = await import("/src/components/ContextMenu.tsx");
        const hint = () => new Promise<{ text: string }>((done) => Object.assign(window, { reveal: () => done({ text: "12 branches, bien plus large que prévu" }) }));
        useContextMenu.getState().open(at, 200, [{ label: "Pile de branches", items: [{ label: "Pousser la pile de feature/profils…", onClick: () => {}, hint }] }]);
      }, x);
    const parent = page.getByRole("menuitem", { name: "Pile de branches" });
    const sub = page.getByRole("menu").nth(1);
    await page.mouse.move(5, 5);
    await open(300);
    await parent.hover();
    const box = (await sub.boundingBox())!;
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);

    // Juste la place à droite tant que l'indication n'est pas arrivée.
    await page.mouse.move(5, 5);
    await open(Math.floor(300 + page.viewportSize()!.width - 8 - (box.x + box.width)));
    await parent.hover();
    const above = (await menu(page).boundingBox())!;
    expect((await sub.boundingBox())!.x).toBeGreaterThan(above.x);
    await page.evaluate(() => (window as unknown as { reveal(): void }).reveal());
    await expect(sub.locator(".menu-forecast")).toHaveText(/bien plus large/);
    // Passé à gauche, comme à l'ouverture quand la place manque : le menu n'est pas couvert.
    const after = (await sub.boundingBox())!;
    expect(after.x + after.width).toBeLessThanOrEqual(above.x + 4);
  });

  test("l'infobulle d'un titre sans lien laisse cliquer la ligne qu'elle couvre", async ({ page }) => {
    const row = (n: number) => graph(page).getByRole("option").nth(n);
    await page.mouse.move(5, 5);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await row(2).locator(".commit-msg").hover();
    await expect(page.getByRole("tooltip")).toBeVisible();
    const under = (await row(3).locator(".commit-msg").boundingBox())!;
    await page.mouse.click(under.x + 20, under.y + under.height / 2);
    await expect(row(3)).toHaveAttribute("aria-selected", "true");
  });

  test("glisser un commit sur une branche : déplacer la branche, cherry-pick dessus", async ({ page }) => {
    const row = graph(page).getByRole("option").nth(3);
    const sha = (await row.getAttribute("id"))!.replace("commit-", "").slice(0, 7);
    const drag = async (target: ReturnType<typeof branch>) => {
      const to = (await target.boundingBox())!;
      // Saisi par le message : depuis une étiquette de branche locale, c'est la branche qu'on glisse.
      const msg = (await row.locator(".commit-msg").boundingBox())!;
      await page.mouse.move(msg.x + 20, msg.y + msg.height / 2);
      await page.mouse.down();
      await page.mouse.move(msg.x + 40, msg.y + msg.height / 2, { steps: 3 });
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 });
      await expect(target).toHaveClass(/drop-over/);
      await page.mouse.up();
    };

    // Sur une autre branche : la déplacer (sans confirmation, elle s'annule).
    await drag(branch(page, "profils"));
    await menu(page).getByRole("menuitem", { name: `Déplacer feature/profils sur ${sha}…` }).click();
    await expect(row).toContainText("feature/profils");
    await expect(page.locator(".toast").getByRole("button", { name: "Annuler (Ctrl+Z)" })).toBeVisible();
    await expect(current(page)).toHaveText("main");

    // Sur la branche courante : cherry-pick.
    await drag(branch(page, "main"));
    await expect(menu(page).getByRole("menuitem", { name: "Reset de main ici…" })).toBeVisible();
    await menu(page).getByRole("menuitem", { name: `Cherry-pick de ${sha} sur main` }).click();
    await expect(page.getByRole("status").filter({ hasText: "Cherry-pick sur main terminé." })).toBeVisible();
  });

  test("Ctrl+Z / Ctrl+Y : annuler puis rétablir la création d'une branche extraite", async ({ page }) => {
    await expect(tool(page, "Annuler")).toBeDisabled();
    await tool(page, "Branche").click();
    const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
    await dialog.getByLabel("Nom de la branche").fill("essai/annuler");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect(current(page)).toHaveText("essai/annuler");
    await expect(tool(page, "Annuler")).toHaveAttribute("title", "Annuler : création de branche (Ctrl+Z)\nClic droit : toutes les opérations");

    await page.locator("body").press("Control+z");
    await expect(page.getByRole("status").filter({ hasText: "Annulé : création de branche." })).toBeVisible();
    await expect(current(page)).toHaveText("main");
    await expect(branch(page, "annuler")).toHaveCount(0);

    await tool(page, "Rétablir").click();
    await expect(current(page)).toHaveText("essai/annuler");
    await expect(branch(page, "annuler")).toHaveCount(1);
    await expect(tool(page, "Rétablir")).toBeDisabled();
  });

  test("couleur de voie : la pastille d'une branche dans la barre latérale reprend celle de sa puce", async ({ page }) => {
    const chip = graph(page).locator(".chip", { hasText: /^main/ }).first();
    const want = await chip.evaluate((e) => getComputedStyle(e).getPropertyValue("--chip").trim());
    const dot = branch(page, "main").first().locator(".side-lane");
    await expect.poll(() => dot.evaluate((e) => getComputedStyle(e).getPropertyValue("--lane").trim())).toBe(want);
  });

  test("pile d'annulation : clic droit sur Annuler, annuler jusqu'à une opération plus ancienne", async ({ page }) => {
    for (const name of ["pile/un", "pile/deux"]) {
      await tool(page, "Branche").click();
      const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
      await dialog.getByLabel("Nom de la branche").fill(name);
      await dialog.getByRole("button", { name: "Créer" }).click();
      await expect(current(page)).toHaveText(name);
    }
    // Au clavier : Maj+F10 sur le bouton ouvre la pile, la plus récente en haut.
    await tool(page, "Annuler").focus();
    await page.keyboard.press("Shift+F10");
    const items = page.getByRole("menu").getByRole("menuitem");
    await expect(items).toHaveText(["création de branche", "création de branche"]);
    await expect(items.nth(1)).toHaveAttribute("title", "Annule les 2 dernières opérations, jusqu’à celle-ci");
    await items.nth(1).click();
    await expect(current(page)).toHaveText("main");
    await expect(tool(page, "Annuler")).toBeDisabled();
  });

  test("glisser une sélection de commits sur une branche : cherry-pick du lot, checkout d'abord", async ({ page }) => {
    const rows = graph(page).getByRole("option");
    await rows.nth(3).click();
    await rows.nth(5).click({ modifiers: ["Control"] });
    await expect(graph(page).getByRole("option", { selected: true })).toHaveCount(2);

    const msg = (await rows.nth(5).locator(".commit-msg").boundingBox())!;
    const target = branch(page, "ssh-agent");
    const to = (await target.boundingBox())!;
    await page.mouse.move(msg.x + 20, msg.y + msg.height / 2);
    await page.mouse.down();
    await page.mouse.move(msg.x + 40, msg.y + msg.height / 2, { steps: 3 });
    await expect(page.locator(".commit-drag-ghost")).toHaveText("2 commits");
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 });
    await page.mouse.up();
    await menu(page).getByRole("menuitem", { name: "Cherry-pick des 2 commits sur fix/ssh-agent" }).click();
    // Sans changer de branche : la copie de travail ne bouge pas.
    await expect(page.getByRole("status").filter({ hasText: "2 commits cherry-pickés sur fix/ssh-agent, sans quitter la branche courante." })).toBeVisible();
    await expect(current(page)).toHaveText("main");

    // Un simple clic sur un commit de la sélection ne garde que lui.
    await rows.nth(4).click();
    await rows.nth(6).click({ modifiers: ["Control"] });
    await rows.nth(6).click();
    await expect(graph(page).getByRole("option", { selected: true })).toHaveCount(1);
  });

  test("glisser une branche sur une autre : merge dans la courante, rebase avec checkout d'abord", async ({ page }) => {
    const drag = async (source: ReturnType<typeof branch>, target: ReturnType<typeof branch>) => {
      const from = (await source.boundingBox())!;
      const to = (await target.boundingBox())!;
      await page.mouse.move(from.x + 20, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y + from.height / 2, { steps: 3 });
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 });
      await expect(target).toHaveClass(/drop-over/);
      await page.mouse.up();
    };

    // Sur elle-même : rien.
    await drag(branch(page, "profils"), branch(page, "profils"));
    await expect(menu(page)).toHaveCount(0);

    await drag(branch(page, "profils"), branch(page, "main"));
    await expect(menu(page).getByRole("menuitem", { name: "Rebase de feature/profils sur main" })).toHaveAttribute("title", /Passe d’abord sur feature\/profils/);
    await menu(page).getByRole("menuitem", { name: "Merge de feature/profils dans main" }).click();
    await expect(page.getByRole("status").filter({ hasText: /feature\/profils.*main/ })).toBeVisible();
    await expect(current(page)).toHaveText("main");

    await drag(branch(page, "ssh-agent"), branch(page, "main"));
    await menu(page).getByRole("menuitem", { name: "Rebase de fix/ssh-agent sur main" }).click();
    await expect(current(page)).toHaveText("fix/ssh-agent");

    // Une distante glissée sur une locale : merge dans celle-ci, ou rebase de celle-ci dessus.
    const remoteMain = sidebar(page).locator(".side-group").nth(1).getByRole("treeitem", { name: /^main( |$)/ });
    await drag(remoteMain, branch(page, "ssh-agent"));
    await expect(menu(page).getByRole("menuitem", { name: "Merge de origin/main dans fix/ssh-agent" })).toBeVisible();
    await expect(menu(page).getByRole("menuitem", { name: "Rebase de fix/ssh-agent sur origin/main" })).toBeVisible();
    await page.keyboard.press("Escape");
    // Une locale sur une distante : rebase dessus (pas de merge dans une distante).
    await drag(branch(page, "ssh-agent"), remoteMain);
    await expect(menu(page).getByRole("menuitem", { name: "Rebase de fix/ssh-agent sur origin/main" })).toBeVisible();
    await expect(menu(page).getByRole("menuitem", { name: /^Merge/ })).toHaveCount(0);
  });

  test("clic droit sur un commit : nouvelle branche à cet endroit", async ({ page }) => {
    const row = graph(page).getByRole("option").nth(3);
    await row.click({ button: "right" });
    await expect(row).toHaveAttribute("aria-selected", "true");
    await menu(page).getByRole("menuitem", { name: "Nouvelle branche ici…" }).click();
    const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
    await expect(dialog).toContainText(/Depuis [0-9a-f]{7}/);
    await dialog.getByLabel("Nom de la branche").fill("ici");
    await dialog.getByLabel("Passer sur la nouvelle branche").uncheck();
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect(row).toContainText("ici");
    await expect(current(page)).toHaveText("main");
  });
});

test.describe("tags", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await openNextRepo(page, "GitGR");
  });

  test("clic droit sur un commit : tag annoté poussé, puis supprimé depuis la barre latérale", async ({ page }) => {
    const row = graph(page).getByRole("option").nth(3);
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Créer ici", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Nouveau tag ici…" }).click();
    const dialog = page.getByRole("dialog", { name: "Nouveau tag" });
    await expect(dialog).toContainText(/Sur [0-9a-f]{7}/);
    // Version suivante proposée (patch), minor et major d'un clic.
    const versions = dialog.getByRole("radiogroup", { name: "Version suivante" });
    await expect(versions.getByRole("radio", { name: /^Correctif/ })).toHaveAttribute("aria-checked", "true");
    // Une seule tabulation pour le groupe : les flèches passent d'une version à l'autre.
    await versions.getByRole("radio", { name: /^Correctif/ }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(versions.getByRole("radio", { name: /^Mineure/ })).toHaveAttribute("aria-checked", "true");
    await versions.getByRole("radio", { name: /^Majeure/ }).click();
    await expect(dialog.getByLabel("Nom du tag")).toHaveValue(/^v\d+\.0\.0$/);
    await expect(versions.getByRole("radio", { name: /^Majeure/ })).toHaveAttribute("aria-checked", "true");
    await dialog.getByLabel("Nom du tag").fill("v 9");
    await expect(dialog.getByRole("button", { name: "Créer le tag" })).toBeDisabled();
    await dialog.getByLabel("Nom du tag").fill("v9.0.0");
    await dialog.getByLabel(/^Message/).fill("Version 9");
    await dialog.getByLabel("Push du tag sur origin").check();
    await dialog.getByRole("button", { name: "Créer le tag" }).click();
    await expect(row).toContainText("v9.0.0");
    await expect(page.getByText("Tag v9.0.0 pushé sur origin.")).toBeVisible();

    await sidebar(page).getByRole("treeitem", { name: /^Tags/ }).click();
    await sidebar(page).getByRole("treeitem", { name: "v9.0.0" }).click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Supprimer…" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Supprimer le tag v9.0.0 ?" });
    await confirm.getByRole("button", { name: "Supprimer localement" }).click();
    await expect(row).not.toContainText("v9.0.0");
    await expect(sidebar(page).getByRole("treeitem", { name: "v9.0.0" })).toHaveCount(0);
  });
});

test.describe("dépôt avec des modifications", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await openRepos(page, 2);
    await expect(tab(page, "api-backend")).toHaveAttribute("aria-selected", "true");
  });

  test("stash puis pop", async ({ page }) => {
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    await expect(panel).toBeVisible();
    await tool(page, "Stash").click();
    await expect(panel).toBeHidden();
    await expect(tool(page, "Pop")).toContainText("1");
    await tool(page, "Pop").click();
    await expect(panel).toContainText("render.ts");
    await expect(tool(page, "Pop")).toBeDisabled();
  });

  test("stash : un fichier restauré seul, conflit annoncé avant le pop", async ({ page }) => {
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    const stashes = sidebar(page).getByRole("group", { name: "Stashes" });
    await tool(page, "Stash").click();
    await expect(panel).toBeHidden();
    await stashes.getByRole("treeitem").first().click();
    const details = page.getByRole("complementary", { name: /^Stash « / });
    await details.locator(".file-row", { hasText: "notes.txt" }).click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Restaurer ce fichier depuis le stash" }).click();
    await expect(page.getByText("notes.txt remis dans sa version du stash.")).toBeVisible();
    await expect(stashes.getByRole("treeitem")).toHaveCount(1);

    // Stash qui touche des fichiers modifiés depuis (simulé par son nom) : demandé avant.
    await stashes.getByRole("treeitem").first().click({ button: "right" });
    await menu(page).getByRole("menuitem", { name: "Renommer…" }).click();
    const rename = page.getByRole("dialog", { name: "Renommer le stash" });
    await rename.getByRole("textbox").fill("conflit à venir");
    await rename.getByRole("button", { name: "Renommer" }).click();
    await tool(page, "Pop").click();
    const warn = page.getByRole("alertdialog", { name: "Le stash entrera en conflit" });
    await expect(warn).toContainText("render.ts");
    await page.keyboard.press("Escape");
    await expect(warn).toHaveCount(0);
    await expect(stashes.getByRole("treeitem")).toHaveCount(1);
  });

  test("section Stashes : toute la pile, appliquer sans retirer, supprimer après confirmation", async ({ page }) => {
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    const stashes = sidebar(page).getByRole("group", { name: "Stashes" });
    await expect(sidebar(page).getByRole("treeitem", { name: /^Stashes/ })).toHaveCount(0);
    await tool(page, "Stash").click();
    await expect(stashes.getByRole("treeitem")).toHaveCount(1);
    await expect(stashes).toContainText("main");

    // Clic : comme un commit, le graphe reste et le stash va dans le panneau de droite (ses
    // fichiers, non suivis compris) ; un fichier ouvre son diff, Échap revient au graphe.
    await stashes.getByRole("treeitem").first().click();
    const details = page.getByRole("complementary", { name: /^Stash « / });
    const graphList = page.getByRole("listbox", { name: "Historique des commits" });
    await expect(graphList).toBeVisible();
    await expect(graphList.getByRole("option", { selected: true })).toHaveClass(/stash/);
    await expect(details.locator(".file-row")).toHaveCount(4);
    await expect(details.locator(".file-item", { hasText: "notes.txt" })).toContainText("non suivi");
    // « non suivi » visible sans survol, et lu.
    await expect(details.locator(".file-item", { hasText: "notes.txt" }).locator(".file-tag")).toBeVisible();
    await expect(details.locator(".file-row", { hasText: "notes.txt" })).toHaveAttribute("aria-description", /non suivi/);
    await details.locator(".file-row", { hasText: "notes.txt" }).click();
    const diff = page.getByRole("region", { name: "Diff de notes.txt" });
    await expect(diff.locator("tr.add").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(diff).toHaveCount(0);
    await expect(graphList).toBeVisible();

    const menu = page.getByRole("menu");
    await stashes.getByRole("treeitem").first().click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Appliquer (le garder)" }).click();
    await expect(panel).toContainText("render.ts");
    await expect(stashes.getByRole("treeitem")).toHaveCount(1);

    await stashes.getByRole("treeitem").first().click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Renommer…" }).click();
    const rename = page.getByRole("dialog", { name: "Renommer le stash" });
    await rename.getByRole("textbox").fill("mis de côté pour plus tard");
    await rename.getByRole("button", { name: "Renommer" }).click();
    await expect(stashes).toContainText("mis de côté pour plus tard");

    await stashes.getByRole("treeitem").first().click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Supprimer…" }).click();
    await page.getByRole("alertdialog", { name: "Supprimer ce stash ?" }).getByRole("button", { name: "Supprimer" }).click();
    await expect(sidebar(page).getByRole("treeitem", { name: /^Stashes/ })).toHaveCount(0);
    await expect(tool(page, "Pop")).toBeDisabled();
  });

  test("créer une branche depuis un stash : extraite, le stash réappliqué et retiré", async ({ page }) => {
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    const stashes = sidebar(page).getByRole("group", { name: "Stashes" });
    await tool(page, "Stash").click();
    await stashes.getByRole("treeitem").first().click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Créer une branche depuis ce stash…" }).click();
    const dialog = page.getByRole("dialog", { name: "Nouvelle branche" });
    await dialog.getByRole("textbox").fill("reprise");
    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect(current(page)).toHaveText("reprise");
    await expect(panel).toContainText("render.ts");
    await expect(sidebar(page).getByRole("treeitem", { name: /^Stashes/ })).toHaveCount(0);
  });

  test("« pousser après le commit » est mémorisé et pousse", async ({ page }) => {
    const panel = page.getByRole("complementary", { name: "Modifications en cours" });
    await panel.getByLabel("Push après le commit").check();
    await panel.getByLabel("Message de commit").fill("feat: avec push");
    await panel.getByRole("button", { name: /^Commiter/ }).click();
    await expect(page.getByRole("status").filter({ hasText: "main pushée." })).toBeVisible();
    await expect(tool(page, "Push").locator(".badge")).toHaveCount(0);

    // Mémorisé pour ce dépôt.
    await page.reload();
    await expect(tab(page, "api-backend")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel("Push après le commit")).toBeChecked();
  });
});
