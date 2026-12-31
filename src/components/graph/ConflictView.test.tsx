import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { mockAddConflict } from "../../lib/mockWorktree";
import { useApp } from "../../store/app";
import { useConflictView } from "../../store/range";
import { useGraph } from "../../store/graph";
import { useWork } from "../../store/worktree";
import { REPO_B } from "../../test/utils";
import { ContextMenuHost } from "../ContextMenu";
import { ConflictView } from "./ConflictView";

const FILE = "src/config.ts";
const TEXT = "avant\n<<<<<<< HEAD\nnous\n=======\neux\n>>>>>>> feature\naprès\n";

async function show(file: string, text = TEXT) {
  mockAddConflict(REPO_B, file, text);
  await useGraph.getState().refresh(REPO_B);
  await useWork.getState().refresh(REPO_B);
  useConflictView.getState().show(REPO_B, file);
  render(<ConflictView path={REPO_B} file={file} />);
}
const opened = () => useConflictView.getState().open[REPO_B];

// Absent de jsdom.
Element.prototype.scrollIntoView ??= () => {};

afterEach(() => vi.restoreAllMocks());

describe("conflits : ce que l'écran fait d'un échec", () => {
  it("enregistrement refusé : l'erreur en bandeau, les choix restent, un second essai passe", async () => {
    const save = vi.spyOn(api, "resolveConflict").mockRejectedValueOnce("fatal: Unable to create index.lock");
    await show(FILE);
    const button = await screen.findByRole("button", { name: /^Enregistrer/ });
    expect(button).toBeDisabled();
    // Alt+← : prendre notre côté du conflit courant.
    await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("fatal: Unable to create index.lock");
    expect(opened()).toBeTruthy();
    expect(button).toBeEnabled();
    await userEvent.click(button);
    await waitFor(() => expect(opened()).toBeFalsy());
    // Le choix fait avant l'échec est bien celui qui est écrit.
    expect(save).toHaveBeenLastCalledWith(REPO_B, FILE, "avant\nnous\naprès\n");
  });

  it("versions illisibles : l'erreur à la place de la grille, rien à enregistrer", async () => {
    vi.spyOn(api, "conflictVersions").mockRejectedValue("fatal: bad object");
    await show(FILE);
    expect(await screen.findByRole("alert")).toHaveTextContent("fatal: bad object");
    expect(document.querySelector(".mgrid-head")).toBeNull();
  });

  it("fichier binaire : garder une version, refusé, rend les boutons et dit pourquoi", async () => {
    const choose = vi.spyOn(api, "resolveConflictWith").mockRejectedValueOnce("fatal: index.lock");
    await show("logo.png");
    const [ours] = await screen.findAllByRole("button", { name: /^Garder/ });
    await userEvent.click(ours);
    expect(await screen.findByRole("alert")).toHaveTextContent("fatal: index.lock");
    expect(ours).toBeEnabled();
    expect(choose).toHaveBeenCalledWith(REPO_B, "logo.png", "ours");
    expect(opened()).toBeTruthy();
  });

  it("versions d'un fichier supprimé d'un côté illisibles : l'erreur, sans bouton de choix", async () => {
    vi.spyOn(api, "conflictSides").mockRejectedValue("fatal: bad object");
    await show("supprime.txt");
    expect(await screen.findByRole("alert")).toHaveTextContent("fatal: bad object");
    expect(document.querySelector(".whole-conflict-actions")).toBeNull();
  });

  it("copier une version sans presse-papiers : un message, pas un silence", async () => {
    await show(FILE);
    await screen.findByRole("button", { name: /^Enregistrer/ });
    render(<ContextMenuHost />);
    await userEvent.click(screen.getByRole("button", { name: /^Copier/ }));
    // jsdom n'a pas de presse-papiers, comme une fenêtre à qui il est refusé.
    expect(navigator.clipboard).toBeUndefined();
    await userEvent.click((await screen.findAllByRole("menuitem"))[0]);
    await waitFor(() => expect(useApp.getState().notice).not.toBeNull());
    expect(useApp.getState().notice?.text).toMatch(/^Copie impossible/);
  });
});

describe("conflit déjà réglé une fois (rerere)", () => {
  const versions = { base: "avant\nbase\naprès\n", ours: "avant\nnous\naprès\n", theirs: "avant\neux\naprès\n", reused: true };
  const open = async () => {
    mockAddConflict(REPO_B, FILE, "avant\nnous et eux\naprès\n", versions);
    await useGraph.getState().refresh(REPO_B);
    await useWork.getState().refresh(REPO_B);
    useConflictView.getState().show(REPO_B, FILE);
    render(<ConflictView path={REPO_B} file={FILE} />);
  };

  it("s'ouvre avec le résultat de la dernière fois, prêt à enregistrer", async () => {
    const save = vi.spyOn(api, "resolveConflict");
    await open();
    expect(await screen.findByText(/Résolu comme la dernière fois/)).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("nous et eux");
    // Pas le message des marqueurs retirés à la main.
    expect(screen.queryByRole("button", { name: "Le marquer résolu tel quel" })).toBeNull();
    const button = screen.getByRole("button", { name: /^Enregistrer/ });
    expect(button).toBeEnabled();
    await userEvent.click(button);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(REPO_B, FILE, "avant\nnous et eux\naprès\n"));
    // Jusqu'au bout : la fin de l'enregistrement retirerait le conflit posé par le test suivant.
    await waitFor(() => expect(opened()).not.toBe(FILE));
  });

  it("résolution qui change aussi le reste du fichier : pas annoncée comme affichée, mais oubliable", async () => {
    mockAddConflict(REPO_B, FILE, "ailleurs\nnous et eux\naprès\n", versions);
    await useGraph.getState().refresh(REPO_B);
    await useWork.getState().refresh(REPO_B);
    useConflictView.getState().show(REPO_B, FILE);
    render(<ConflictView path={REPO_B} file={FILE} />);
    expect(await screen.findByRole("button", { name: "Le marquer résolu tel quel" })).toBeInTheDocument();
    expect(screen.queryByText(/Résolu comme la dernière fois/)).toBeNull();
    expect(screen.getByRole("button", { name: "Oublier cette résolution" })).toBeEnabled();
  });

  it("oubliée : le conflit revient, à régler", async () => {
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "Oublier cette résolution" }));
    await waitFor(() => expect(screen.queryByText(/Résolu comme la dernière fois/)).toBeNull());
    expect(screen.getByRole("textbox")).toHaveValue("base");
    expect(screen.getByRole("button", { name: /^Enregistrer/ })).toBeDisabled();
  });
});
