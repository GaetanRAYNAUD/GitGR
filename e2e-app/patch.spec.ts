// Patchs dans la vraie app : exporter des commits, les appliquer dans un autre dépôt, s'arrêter
// sur un conflit et le régler.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

test("patch : un commit exporté depuis le graphe, appliqué ailleurs, puis en conflit", async ({ sandbox }) => {
  const from = sandbox.clone("origine");
  sandbox.commit(from, "a.txt", "été\n2\n3\n4\n5\n", "L'été : première ligne");
  const to = sandbox.clone("cible");
  const file = join(from, "..", "export.patch");

  const app = await launchApp(sandbox, [from, to]);
  try {
    const { page } = app;
    // Les fenêtres « Ouvrir » et « Enregistrer » du système ne se pilotent pas.
    await page.evaluate((f) => void ((window as unknown as { __gitgrPickPatch: string }).__gitgrPickPatch = f), file);
    const tab = (name: string) => page.getByRole("tab", { name: new RegExp(name) });
    await tab("origine").click();
    const graph = page.getByRole("listbox", { name: "Historique des commits" });
    await graph.getByRole("option", { name: /L'été : première ligne/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Plus", exact: true }).hover();
    await page.getByRole("menuitem", { name: "Exporter en .patch…" }).click();
    await expect(page.getByText("Commit exporté dans export.patch.")).toBeVisible();
    expect(readFileSync(file, "utf8")).toContain("+été");

    const apply = async () => {
      await tab("cible").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Appliquer un patch…" }).click();
      const dialog = page.getByRole("alertdialog", { name: "Appliquer export.patch ?" });
      await expect(dialog.getByRole("region", { name: "Contenu du patch" })).toContainText("L'été : première ligne");
      return dialog;
    };
    // Fichiers seulement : rien n'est commité.
    await tab("cible").click();
    const before = git(to, "rev-parse", "HEAD").trim();
    await (await apply()).getByRole("button", { name: "Fichiers seulement" }).click();
    await expect(page.getByText("Patch appliqué : 1 fichier à commiter.")).toBeVisible();
    expect(git(to, "rev-parse", "HEAD").trim()).toBe(before);
    expect(readFileSync(join(to, "a.txt"), "utf8")).toMatch(/^été\r?\n/);
    git(to, "checkout", "-q", "--", "a.txt");

    // Le commit recréé, avec son message.
    await (await apply()).getByRole("button", { name: "Créer le commit" }).click();
    await expect(page.getByText("Commit du patch ajouté sur main.")).toBeVisible();
    expect(git(to, "log", "-1", "--format=%s").trim()).toBe("L'été : première ligne");

    // Conflit : la résolution s'ouvre, puis « Continuer » termine le patch.
    git(to, "reset", "-q", "--hard", before);
    writeFileSync(join(to, "a.txt"), "hiver\n2\n3\n4\n5\n");
    git(to, "commit", "-qam", "Hiver");
    await page.keyboard.press("F5");
    await expect(graph.getByRole("option", { name: /Hiver/ })).toBeVisible();
    await (await apply()).getByRole("button", { name: "Créer le commit" }).click();
    const view = page.getByRole("region", { name: "Résolution du conflit de a.txt" });
    await expect(view.getByRole("button", { name: "Prendre le commit du patch" })).toBeVisible();
    await view.getByRole("group", { name: /^Conflit 1/ }).getByRole("textbox").fill("été et hiver");
    await expect(view.getByRole("button", { name: /^Enregistrer/ })).toBeEnabled();
    await page.keyboard.press("Control+s");
    await expect(view).toHaveCount(0);
    await page.getByRole("button", { name: "Patch en cours" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByRole("button", { name: "Patch en cours" })).toHaveCount(0);
    expect(git(to, "log", "-2", "--format=%s").trim().split(/\r?\n/)).toEqual(["L'été : première ligne", "Hiver"]);
  } finally {
    await app.close();
  }
});
