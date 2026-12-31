import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { useApp } from "../../store/app";
import { useDialogs } from "../../store/dialogs";
import { useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { resetPullList, usePullList, type PullContext } from "../../store/pullList";
import { useReviewDrafts } from "../../store/reviewDrafts";
import { REPO_A } from "../../test/utils";
import { PullsSection } from "./PullsSection";
import { PullView } from "./PullView";

// Ce que l'écran d'une PR / MR montre quand le serveur refuse ou ne répond pas : rien de ce qui
// est affiché ou saisi ne disparaît, et l'erreur est dite là où l'on a cliqué.
const ctx: PullContext = { remote: "origin", kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "demo/gitgr", account: "gitlab|https://gitlab.exemple.fr|camille" };
const UNREACHABLE = /^Instance injoignable/;
const REFUSED = /^Le serveur refuse la fusion/;

const alert = (text: RegExp) => screen.findByText(text, { selector: "[role=alert], [role=alert] *" });

/** Ouvre la vue ; `number` 12 : checks en échec, relecture attendue ; 13 : prête à fusionner. */
async function show(number: number) {
  usePullList.getState().show(REPO_A, ctx, number);
  render(<PullView path={REPO_A} ctx={ctx} number={number} />);
  await screen.findByRole("tab", { name: /Conversation|Discussion/ });
}

beforeEach(async () => {
  resetPullList();
  useReviewDrafts.setState({ drafts: {} });
  await useGraph.getState().refresh(REPO_A);
});
afterEach(() => vi.restoreAllMocks());

describe("lecture d'une PR / MR", () => {
  it("première lecture en échec : l'erreur, et « Réessayer » qui l'ouvre", async () => {
    vi.spyOn(api, "pullDetail").mockRejectedValueOnce("provider_unreachable");
    usePullList.getState().show(REPO_A, ctx, 12);
    render(<PullView path={REPO_A} ctx={ctx} number={12} />);
    await alert(UNREACHABLE);
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText("Rendu du graphe sur canvas")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("« Actualiser » en échec : dit au-dessus de ce qui était affiché, qui reste", async () => {
    await show(12);
    vi.spyOn(api, "pullDetail").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await alert(UNREACHABLE);
    expect(screen.getByText("Rendu du graphe sur canvas")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("section de la barre latérale : la liste déjà lue reste sous l'erreur", async () => {
    await usePullList.getState().ensure(ctx);
    render(<PullsSection path={REPO_A} contexts={[ctx]} query="" ui={{ collapsed: [], hidden: [] }} />);
    const list = vi.spyOn(api, "listPulls").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await alert(UNREACHABLE);
    expect(screen.getByText("Rendu du graphe sur canvas")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe("actions refusées", () => {
  it("commentaire : le texte saisi reste, et l'erreur s'efface à l'envoi suivant", async () => {
    await show(12);
    const act = vi.spyOn(api, "pullAct").mockRejectedValueOnce("provider_unreachable");
    const box = screen.getByRole("textbox", { name: "Commenter" });
    await userEvent.type(box, "Bien vu");
    await userEvent.click(screen.getByRole("button", { name: "Commenter" }));
    await alert(UNREACHABLE);
    expect(box).toHaveValue("Bien vu");
    expect(box).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Commenter" }));
    await waitFor(() => expect(box).toHaveValue(""));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(act).toHaveBeenCalledTimes(2);
  });

  it("réponse à un fil : elle reste ouverte avec son texte", async () => {
    await show(12);
    vi.spyOn(api, "pullAct").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(screen.getAllByRole("button", { name: "Répondre" })[0]);
    const reply = screen.getByRole("textbox", { name: "Répondre" });
    await userEvent.type(reply, "Pour le contraste");
    fireEvent.keyDown(reply, { key: "Enter", ctrlKey: true });
    await alert(UNREACHABLE);
    expect(reply).toBeInTheDocument();
    expect(reply).toHaveValue("Pour le contraste");
  });

  it("fusion refusée : dite sur place, sans fetch ni proposition de changer de branche", async () => {
    await show(13);
    vi.spyOn(api, "pullAct").mockRejectedValueOnce("pull_not_mergeable");
    const fetch = vi.spyOn(useOps.getState(), "fetch");
    await userEvent.click(screen.getByRole("button", { name: /^(Fusionner|Merger|Merge)/ }));
    await waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer("ok");
    await alert(REFUSED);
    expect(fetch).not.toHaveBeenCalled();
    expect(useDialogs.getState().current).toBeNull();
    expect(screen.getByRole("button", { name: /^(Fusionner|Merger|Merge)/ })).toBeEnabled();
  });

  it("modification refusée : le formulaire reste ouvert avec la saisie", async () => {
    await show(12);
    vi.spyOn(api, "pullAct").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(screen.getByRole("button", { name: "Modifier" }));
    const title = screen.getByRole("textbox", { name: "Titre" });
    await userEvent.type(title, " bis");
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await alert(UNREACHABLE);
    expect(screen.getByRole("textbox", { name: "Titre" })).toHaveValue("Rendu du graphe sur canvas bis");
  });

  it("onglet Checks : relancer les jobs en échec, refusé, est dit dans l'onglet", async () => {
    await show(12);
    vi.spyOn(api, "pullAct").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(screen.getByRole("tab", { name: /Checks/ }));
    const panel = screen.getByRole("tabpanel", { name: /Checks/ });
    await userEvent.click(within(panel).getByRole("button", { name: "Relancer le job en échec" }));
    expect(await within(panel).findByText(UNREACHABLE)).toHaveAttribute("role", "alert");
  });
});

describe("onglet Fichiers", () => {
  const files = () => userEvent.click(screen.getByRole("tab", { name: /Fichiers/ }));

  it("tête de la PR / MR introuvable : l'erreur, et « Réessayer » relit les fichiers", async () => {
    await show(12);
    vi.spyOn(api, "ensurePullHead").mockRejectedValueOnce("network_unreachable");
    await files();
    await alert(/^Serveur injoignable/);
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await waitFor(() => expect(document.querySelector(".pull-file-list")).not.toBeNull());
  });

  it("fichier ouvert retiré par un push : plus de case « Vu » au-dessus de son diff", async () => {
    await show(12);
    await files();
    expect(await screen.findByRole("checkbox", { name: "Vu" })).toBeInTheDocument();
    const detail = Object.values(usePullList.getState().details)[0].detail!;
    const list = await api.pullFiles(REPO_A, "origin/main", detail.headSha!);
    vi.spyOn(api, "pullDetail").mockResolvedValue({ ...detail, headSha: "f".repeat(40) });
    vi.spyOn(api, "pullFiles").mockResolvedValue(list.slice(1));
    vi.spyOn(api, "pullPrints").mockResolvedValue(Object.fromEntries(list.slice(1).map((f) => [f.path, "1"])));
    await userEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await screen.findByText(new RegExp(`^0 vu sur ${list.length - 1}`));
    expect(screen.queryByRole("checkbox", { name: "Vu" })).toBeNull();
  });

  it("diff d'un fichier en échec : la liste reste, « Réessayer » relit ce diff", async () => {
    await show(12);
    const diff = vi.spyOn(api, "pullFileDiff").mockRejectedValueOnce("network_unreachable");
    await files();
    await alert(/^Serveur injoignable/);
    expect(document.querySelector(".pull-file-list")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(diff).toHaveBeenCalledTimes(2);
  });
});

describe("terminer la relecture", () => {
  const draft = async () => {
    await show(12);
    const sha = Object.values(usePullList.getState().details)[0].detail!.headSha!;
    useReviewDrafts.getState().add(ctx, 12, { path: "src/lib/graph.ts", oldPath: null, at: { old: null, new: 1 } as never, from: null, body: "À revoir", sha });
    await userEvent.click((await screen.findAllByRole("button", { name: /^Terminer la relecture/ }))[0]);
    return screen.findByRole("dialog", { name: "Terminer la relecture" });
  };
  const drafts = () => Object.values(useReviewDrafts.getState().drafts).flat().length;
  const send = (dialog: HTMLElement) => userEvent.click(within(dialog).getAllByRole("button").slice(-1)[0]);

  it("rien n'est parti : la fenêtre et les commentaires en attente restent", async () => {
    const dialog = await draft();
    vi.spyOn(api, "pullAct").mockRejectedValueOnce("provider_unreachable");
    await send(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(UNREACHABLE);
    expect(drafts()).toBe(1);
  });

  it("commentaires publiés mais la suite refusée : ils ne sont plus en attente (pas de doublon)", async () => {
    const dialog = await draft();
    vi.spyOn(api, "pullAct").mockRejectedValueOnce("review_comments_published:provider_unreachable");
    await send(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/^Les commentaires de la relecture sont publiés, mais la suite a échoué : Instance injoignable/);
    expect(drafts()).toBe(0);
    expect(useApp.getState().error).toBeNull();
  });
});
