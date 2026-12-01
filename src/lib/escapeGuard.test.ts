import { afterEach, describe, expect, it } from "vitest";
import { installEscapeGuard } from "./escapeGuard";

describe("garde d'Échap", () => {
  let remove: () => void = () => {};
  afterEach(() => {
    remove();
    document.body.innerHTML = "";
  });

  const press = (key = "Escape") => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e;
  };

  it("consomme Échap quand une fenêtre, un menu ou une liste ouverte flotte", () => {
    remove = installEscapeGuard();
    for (const html of ['<div role="dialog"></div>', '<div role="alertdialog"></div>', '<ul role="menu"></ul>', '<input role="combobox" aria-expanded="true">']) {
      document.body.innerHTML = html;
      expect(press().defaultPrevented, html).toBe(true);
    }
  });

  it("laisse passer Échap sans rien d'ouvert (sortie du plein écran) et les autres touches", () => {
    remove = installEscapeGuard();
    document.body.innerHTML = '<input role="combobox" aria-expanded="false">';
    expect(press().defaultPrevented).toBe(false);
    document.body.innerHTML = '<div role="dialog"></div>';
    expect(press("Enter").defaultPrevented).toBe(false);
  });

  it("les gestionnaires de la fenêtre reçoivent toujours la touche", () => {
    remove = installEscapeGuard();
    document.body.innerHTML = '<div role="dialog"></div>';
    let seen = false;
    document.body.addEventListener("keydown", () => (seen = true), { once: true });
    press();
    expect(seen).toBe(true);
  });
});
