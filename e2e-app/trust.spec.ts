// Dossier reçu avec son `.git` (archive, partage) : sa configuration ne lance rien tant que
// l'utilisateur ne l'a pas acceptée.

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";

type Internals = { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } };

test("un dossier dont la configuration lance une commande n'est ouvert qu'avec accord", async ({ sandbox }) => {
  const known = sandbox.clone("connu");
  const received = sandbox.clone("recu");
  const mark = join(sandbox.root, "lance");
  git(received, "config", "core.fsmonitor", `touch '${mark.replace(/\\/g, "/")}' #`);
  rmSync(mark, { force: true });

  const app = await launchApp(sandbox, [known]);
  try {
    const { page } = app;
    // Le dossier glissé sur la fenêtre, comme le webview l'annonce.
    const drop = () =>
      page.evaluate(
        (path) =>
          (window as unknown as Internals).__TAURI_INTERNALS__.invoke("plugin:event|emit", {
            event: "tauri://drag-drop",
            payload: { paths: [path], position: { x: 10, y: 10 } },
          }),
        received,
      );
    const tabs = page.getByRole("tablist", { name: "Dépôts ouverts" }).getByRole("tab");
    await expect(tabs).toHaveCount(1);
    const dialog = page.getByRole("alertdialog", { name: /Faire confiance à « recu »/ });
    // L'app écoute les dépôts peu après son affichage : un dépôt trop tôt est perdu, on le refait.
    await expect(async () => {
      if (!(await dialog.isVisible())) await drop();
      await expect(dialog).toBeVisible({ timeout: 3000 });
    }).toPass();
    await expect(dialog).toContainText("core.fsmonitor = touch");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(tabs).toHaveCount(1);
    expect(existsSync(mark)).toBe(false);

    await drop();
    await dialog.getByRole("button", { name: "Faire confiance et ouvrir" }).click();
    await expect(tabs).toHaveCount(2);
    await expect.poll(() => existsSync(mark)).toBe(true);
  } finally {
    await app.close();
  }
});
