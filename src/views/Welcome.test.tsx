import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useApp } from "../store/app";
import { REPO_A, REPO_B } from "../test/utils";
import { Welcome } from "./Welcome";

/** Ligne active de la liste (celle que désigne `aria-activedescendant`). */
function activeRow() {
  const tree = screen.getByRole("tree");
  return document.getElementById(tree.getAttribute("aria-activedescendant") ?? "");
}

describe("<Welcome />", () => {
  it("la version de GitGR, en bas, ouvre Réglages › À propos", async () => {
    render(<Welcome />);
    await userEvent.click(screen.getByRole("button", { name: `GitGR ${__APP_VERSION__}` }));
    expect(useApp.getState().settingsOpen).toBe(true);
    expect(useApp.getState().settingsSection).toBe("about");
  });

  it("sans dépôt : un message et les trois actions, Ouvrir en premier, sans recherche", () => {
    render(<Welcome />);
    expect(screen.getByText(/Aucun dépôt pour l’instant/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Rechercher un dépôt" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ouvrir" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Cloner" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Initialiser" })).toBeEnabled();
  });

  it("filtre les dépôts récents par nom ou chemin", async () => {
    await useApp.getState().openPath(REPO_A);
    await useApp.getState().openPath(REPO_B);
    render(<Welcome />);

    const search = screen.getByRole("textbox", { name: "Rechercher un dépôt" });
    await userEvent.type(search, "api");
    expect(screen.getByRole("treeitem", { name: "api-backend" })).toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: "GitGR" })).not.toBeInTheDocument();

    await userEvent.clear(search);
    await userEvent.type(search, "zzz");
    expect(screen.getByText(/Aucun dépôt ne correspond/)).toBeInTheDocument();
    // Échap vide la recherche.
    await userEvent.keyboard("{Escape}");
    expect(search).toHaveValue("");
  });

  it("ouvre un dépôt récent au clic", async () => {
    await useApp.getState().openPath(REPO_A);
    useApp.getState().activate(null);
    render(<Welcome />);

    await userEvent.click(screen.getByRole("treeitem", { name: "GitGR" }));
    expect(useApp.getState().active).toBe(REPO_A);
  });

  it("au clavier : la recherche a le focus, Entrée ouvre le premier résultat", async () => {
    await useApp.getState().openPath(REPO_A);
    await useApp.getState().openPath(REPO_B);
    useApp.getState().activate(null);
    render(<Welcome />);

    const search = screen.getByRole("textbox", { name: "Rechercher un dépôt" });
    expect(search).toHaveFocus();
    await userEvent.keyboard("gitg{Enter}");
    expect(useApp.getState().active).toBe(REPO_A);
  });

  it("la liste est un seul arrêt de tabulation, parcouru aux flèches", async () => {
    await useApp.getState().openPath(REPO_A);
    await useApp.getState().openPath(REPO_B);
    useApp.getState().activate(null);
    render(<Welcome />);

    // ↓ depuis la recherche entre dans la liste, sur la première ligne (le plus récent).
    await userEvent.keyboard("{ArrowDown}");
    const tree = screen.getByRole("tree");
    expect(tree).toHaveFocus();
    expect(activeRow()).toHaveAccessibleName("api-backend");
    await userEvent.keyboard("{ArrowDown}");
    expect(activeRow()).toHaveAccessibleName("GitGR");
    // Les boutons des lignes ne prennent pas de tabulation : Tab sort de la liste.
    await userEvent.tab();
    expect(tree).not.toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(tree).toHaveFocus();
    // ↑ depuis la première ligne retourne à la recherche ; une lettre aussi.
    await userEvent.keyboard("{Home}{ArrowUp}");
    expect(screen.getByRole("textbox", { name: "Rechercher un dépôt" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{End}{Enter}");
    expect(useApp.getState().active).toBe(REPO_A);
  });

  it("Suppr retire le dépôt de la liste, avec Annuler", async () => {
    await useApp.getState().openPath(REPO_A);
    await useApp.getState().openPath(REPO_B);
    render(<Welcome />);

    await userEvent.keyboard("{ArrowDown}{Delete}");
    expect(screen.queryByRole("treeitem", { name: "api-backend" })).not.toBeInTheDocument();
    expect(useApp.getState().notice?.text).toBe("api-backend retiré de la liste");
    // Annuler : il revient, rien n'est retiré.
    act(() => useApp.getState().notice?.actions?.[0].onClick());
    act(() => useApp.getState().dismissNotice());
    expect(screen.getByRole("treeitem", { name: "api-backend" })).toBeInTheDocument();
    expect(useApp.getState().repos).toHaveLength(2);

    // Sans annuler : retiré pour de bon quand le message s'en va.
    await userEvent.click(screen.getByRole("button", { name: "Retirer GitGR de la liste" }));
    expect(useApp.getState().repos).toHaveLength(2);
    act(() => useApp.getState().dismissNotice());
    await waitFor(() => expect(useApp.getState().repos.map((r) => r.path)).toEqual([REPO_B]));
  });

  it("Cloner et Initialiser ouvrent leur fenêtre ; Initialiser crée le dépôt et l'ouvre", async () => {
    await useApp.getState().openPath(REPO_A);
    render(<Welcome />);
    await userEvent.click(screen.getByRole("button", { name: "Cloner" }));
    expect(await screen.findByRole("dialog", { name: "Cloner un dépôt" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByRole("button", { name: "Initialiser" }));
    const dialog = await screen.findByRole("dialog", { name: "Initialiser un dépôt" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Branche initiale" })).toHaveValue("main");
    const folder = screen.getByRole("textbox", { name: "Dossier" });
    await userEvent.clear(folder);
    await userEvent.type(folder, "C:/Users/demo/Projects/nouveau");
    await userEvent.click(screen.getByRole("button", { name: "Créer le dépôt" }));
    await waitFor(() => expect(useApp.getState().active).toBe("C:/Users/demo/Projects/nouveau"));
  });

  it("Initialiser : erreur de branche affichée dans la fenêtre", async () => {
    await useApp.getState().openPath(REPO_A);
    render(<Welcome />);
    await userEvent.click(screen.getByRole("button", { name: "Initialiser" }));
    const folder = await screen.findByRole("textbox", { name: "Dossier" });
    await userEvent.clear(folder);
    await userEvent.type(folder, "C:/Users/demo/Projects/autre");
    const branch = screen.getByRole("textbox", { name: "Branche initiale" });
    await userEvent.clear(branch);
    await userEvent.type(branch, "pas bon");
    await userEvent.click(screen.getByRole("button", { name: "Créer le dépôt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/branche/i);
    expect(screen.getByRole("dialog", { name: "Initialiser un dépôt" })).toBeInTheDocument();
  });
});
