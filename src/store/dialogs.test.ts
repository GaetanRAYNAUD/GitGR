import { describe, expect, it } from "vitest";
import { REPO_A, REPO_B } from "../test/utils";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";

const dialogs = () => useDialogs.getState();
const ask = (title: string, repo?: string) => dialogs().choose({ repo, title, body: "", choices: [{ id: "ok", label: "OK" }] });
const shown = () => dialogs().current?.request.title ?? null;

describe("fenêtres et onglets", () => {
  it("une demande d'un dépôt qu'on a quitté attend son onglet, et un message le dit", async () => {
    useApp.setState({ tabs: [REPO_A, REPO_B], active: REPO_B });
    const answer = ask("A", REPO_A);
    expect(shown()).toBeNull();
    expect(useApp.getState().notice?.text).toContain("GitGR");
    useApp.getState().notice!.actions![0].onClick();
    expect(useApp.getState().active).toBe(REPO_A);
    expect(shown()).toBe("A");
    dialogs().answer("ok");
    expect(await answer).toBe("ok");
  });

  it("affichée tout de suite sur son onglet, sans dépôt, ou pour un dépôt sans onglet", () => {
    useApp.setState({ tabs: [REPO_A], active: REPO_A });
    void ask("A", REPO_A);
    expect(shown()).toBe("A");
    void ask("sans dépôt");
    expect(shown()).toBe("sans dépôt");
    void ask("B", REPO_B);
    expect(shown()).toBe("B");
  });

  it("plusieurs demandes en attente s'affichent l'une après l'autre", async () => {
    useApp.setState({ tabs: [REPO_A, REPO_B], active: REPO_B });
    void ask("1", REPO_A);
    void ask("2", REPO_A);
    useApp.setState({ active: REPO_A });
    expect(shown()).toBe("1");
    dialogs().answer(null);
    expect(shown()).toBe("2");
    dialogs().answer(null);
    expect(shown()).toBeNull();
  });

  it("changer d'onglet sous une fenêtre : elle attend le sien, et y revient", async () => {
    useApp.setState({ tabs: [REPO_A, REPO_B], active: REPO_A });
    const answer = ask("A", REPO_A);
    useApp.setState({ active: REPO_B });
    expect(shown()).toBeNull();
    expect(useApp.getState().notice?.text).toContain("GitGR");
    useApp.setState({ active: REPO_A });
    expect(shown()).toBe("A");
    useApp.setState({ tabs: [REPO_B], active: REPO_B });
    expect(shown()).toBeNull();
    expect(await answer).toBeNull();
  });

  it("demande `patient` : attend sous la fenêtre affichée, sans message pour son propre onglet", () => {
    useApp.setState({ tabs: [REPO_A], active: REPO_A, notice: null });
    void ask("A", REPO_A);
    void dialogs().choose({ repo: REPO_A, patient: true, title: "suite", body: "", choices: [] });
    expect(shown()).toBe("A");
    expect(useApp.getState().notice).toBeNull();
    dialogs().answer(null);
    expect(shown()).toBe("suite");
    dialogs().answer(null);
    expect(shown()).toBeNull();
  });

  it("onglet fermé : la demande est annulée", async () => {
    useApp.setState({ tabs: [REPO_A, REPO_B], active: REPO_B });
    const answer = ask("A", REPO_A);
    useApp.setState({ tabs: [REPO_B] });
    expect(await answer).toBeNull();
    expect(dialogs().waiting).toEqual([]);
  });
});
