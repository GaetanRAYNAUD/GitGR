import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { FEEDBACK_REPO } from "../lib/feedback";
import { reportFeedback, useIssueDialog } from "../store/issues";
import { useProfiles } from "../store/profiles";
import { ContextMenuHost } from "./ContextMenu";
import { IssueDialogHost } from "./IssueDialog";

const account = (login: string) => ({ id: `github|https://github.com|${login}`, kind: "github", url: "https://github.com", login, name: null });

function withAccounts(...logins: string[]) {
  useProfiles.setState({
    profiles: [{ id: "p", name: "Perso", userName: "D", userEmail: "d@x.fr", sshKey: null, rules: [], color: 1, accounts: logins.map(account) }],
  } as never);
}

afterEach(() => useIssueDialog.getState().close());

describe("Signaler un bug / proposer une amélioration", () => {
  it("sans compte github.com : la fenêtre propose de continuer dans le navigateur, texte compris", async () => {
    const open = vi.spyOn(api, "openUrl").mockResolvedValue();
    const create = vi.spyOn(api, "createIssue");
    render(<IssueDialogHost />);
    reportFeedback("bug");
    await screen.findByRole("dialog", { name: "Signaler un bug" });
    expect(screen.getByRole("status")).toHaveTextContent("Aucun compte github.com connecté");
    expect(screen.getByRole("button", { name: "Gérer les comptes…" })).toBeInTheDocument();
    const body = screen.getByRole("textbox", { name: "Description (Markdown)" }) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("Windows 11 Pro"));
    await userEvent.type(screen.getByRole("textbox", { name: "Titre" }), "Plantage{Control>}{Enter}{/Control}");
    await waitFor(() => expect(open).toHaveBeenCalled());
    const url = new URL(open.mock.calls[0][0]);
    expect(url.pathname).toBe(`/${FEEDBACK_REPO}/issues/new`);
    expect(url.searchParams.get("title")).toBe("Plantage");
    expect(url.searchParams.get("body")).toContain("Windows 11 Pro");
    expect(create).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("le navigateur ne s'ouvre pas : la fenêtre reste, avec son texte", async () => {
    vi.spyOn(api, "openUrl").mockRejectedValue("oops");
    render(<IssueDialogHost />);
    reportFeedback("idea");
    await screen.findByRole("dialog", { name: "Proposer une amélioration" });
    await userEvent.type(screen.getByRole("textbox", { name: "Titre" }), "Idée");
    await userEvent.click(screen.getByRole("button", { name: "Continuer dans le navigateur" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("textbox", { name: "Titre" })).toHaveValue("Idée");
  });

  it("avec un compte : la fenêtre « Nouvelle issue » sur le dépôt de GitGR, modèle du type choisi", async () => {
    withAccounts("demo");
    const create = vi.spyOn(api, "createIssue");
    const options = vi.spyOn(api, "cachedPullOptions");
    render(<IssueDialogHost />);
    reportFeedback("bug");
    await screen.findByRole("dialog", { name: "Signaler un bug" });
    expect(screen.getByText(/en tant que demo/)).toBeInTheDocument();
    const body = screen.getByRole("textbox", { name: "Description (Markdown)" }) as HTMLTextAreaElement;
    await waitFor(() => expect(body.value).toContain("## Environnement"));
    // Ni assignés ni étiquettes : réservés aux membres du dépôt.
    expect(screen.queryByText("Assignés et étiquettes")).toBeNull();
    expect(options).not.toHaveBeenCalled();
    await userEvent.type(screen.getByRole("textbox", { name: "Titre" }), "Le graphe clignote");
    await userEvent.click(screen.getByRole("button", { name: "Créer l’issue" }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith("github", "https://github.com", "github|https://github.com|demo", FEEDBACK_REPO, expect.objectContaining({ title: "Le graphe clignote", assignees: [], labels: ["bug"] }));
    expect(create.mock.calls[0][4].body).toContain("## Étapes pour reproduire");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("type changé : titre de la fenêtre et modèle suivent ; plusieurs comptes au choix", async () => {
    withAccounts("demo", "boulot");
    const create = vi.spyOn(api, "createIssue");
    render(
      <>
        <IssueDialogHost />
        <ContextMenuHost />
      </>,
    );
    reportFeedback("bug");
    await screen.findByRole("dialog", { name: "Signaler un bug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Type/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Idée d’amélioration" }));
    await screen.findByRole("dialog", { name: "Proposer une amélioration" });
    expect((screen.getByRole("textbox", { name: "Description (Markdown)" }) as HTMLTextAreaElement).value).toContain("## Le besoin");
    await userEvent.click(screen.getByRole("button", { name: /^Compte GitHub/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "boulot" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Titre" }), "Thème sépia");
    await userEvent.click(screen.getByRole("button", { name: "Créer l’issue" }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][2]).toBe("github|https://github.com|boulot");
    expect(create.mock.calls[0][4].labels).toEqual(["enhancement"]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("« Continuer dans le navigateur » emporte le texte saisi", async () => {
    withAccounts("demo");
    const open = vi.spyOn(api, "openUrl").mockResolvedValue();
    render(<IssueDialogHost />);
    reportFeedback("idea");
    await screen.findByRole("dialog", { name: "Proposer une amélioration" });
    await userEvent.type(screen.getByRole("textbox", { name: "Titre" }), "Raccourci");
    await userEvent.click(screen.getByRole("button", { name: "Continuer dans le navigateur" }));
    const url = new URL(open.mock.calls[0][0]);
    expect(url.searchParams.get("title")).toBe("Raccourci");
    expect(url.searchParams.get("labels")).toBe("enhancement");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
