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
import { markReviewed, reviewedHead } from "../../store/reviewed";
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

describe("depuis ma relecture", () => {
  const file = (path: string) => ({ path, oldPath: null, status: "M" as const });
  const group = () => screen.findByRole("group", { name: "Changements à montrer" });
  const names = () => screen.getAllByRole("option").map((o) => o.getAttribute("aria-label"));
  beforeEach(() => localStorage.clear());
  /** Onglet Fichiers d'une MR relue à une version d'avant ; seul b.ts a changé depuis. */
  const open = async () => {
    markReviewed(ctx, 12, "a".repeat(40));
    vi.spyOn(api, "pullFiles").mockResolvedValue([file("a.ts"), file("b.ts")]);
    vi.spyOn(api, "compareFiles").mockResolvedValue([file("b.ts"), file("revenu.ts")]);
    await show(12);
    await userEvent.click(screen.getByRole("tab", { name: /Fichiers/ }));
    return within(await group());
  };

  it("montre ce qui a changé depuis la version relue, puis revient à tout", async () => {
    const diff = vi.spyOn(api, "rangeDiff");
    const choice = await open();
    await waitFor(() => expect(names()).toEqual(["a.ts", "b.ts"]));
    await userEvent.click(choice.getByRole("button", { name: "Depuis ma relecture" }));
    await waitFor(() => expect(names()).toEqual(["b.ts", "revenu.ts"]));
    await waitFor(() => expect(diff).toHaveBeenCalledWith(REPO_A, "a".repeat(40), expect.any(String), "b.ts", null, expect.anything()));
    // Un fichier qui n'est plus dans la MR n'a pas de case.
    expect(await screen.findByText(/0 vu sur 1/)).toBeInTheDocument();
    await userEvent.click(choice.getByRole("button", { name: "Tout" }));
    await waitFor(() => expect(names()).toEqual(["a.ts", "b.ts"]));
  });

  it("revenir à « Tout » : un fichier de sa liste s'ouvre, même après une liste vide", async () => {
    const choice = await open();
    await userEvent.click(choice.getByRole("button", { name: "Depuis ma relecture" }));
    await userEvent.click(await screen.findByRole("option", { name: "revenu.ts" }));
    await userEvent.click(choice.getByRole("button", { name: "Tout" }));
    await waitFor(() => expect(screen.getByRole("option", { selected: true })).toHaveAccessibleName("a.ts"));
  });

  it("commenter : à la place de la ligne dans la MR, avec son ancien nom ; sinon refusé", async () => {
    const lines = (list: [number | null, number | null][]) => ({
      binary: false,
      truncated: false,
      hunks: [{ header: "@@ -1,2 +1,2 @@", lines: list.map(([old, now]) => ({ kind: old === null ? "+" : " ", old, new: now, text: `l${now}` })) }],
    });
    markReviewed(ctx, 12, "a".repeat(40));
    vi.spyOn(api, "pullFiles").mockResolvedValue([{ path: "b.ts", oldPath: "avant.ts", status: "R" }]);
    vi.spyOn(api, "compareFiles").mockResolvedValue([file("b.ts")]);
    // Ligne 1 rétablie depuis la relecture : hors du diff de la MR. Ligne 2 : du contexte pour elle.
    vi.spyOn(api, "rangeDiff").mockResolvedValue(lines([[null, 1], [null, 2]]) as never);
    vi.spyOn(api, "pullFileDiff").mockResolvedValue(lines([[7, 2], [null, 3]]) as never);
    const act = vi.spyOn(api, "pullAct").mockResolvedValue(undefined);
    await show(12);
    await userEvent.click(screen.getByRole("tab", { name: /Fichiers/ }));
    await userEvent.click(within(await group()).getByRole("button", { name: "Depuis ma relecture" }));
    const add = () => [...document.querySelectorAll<HTMLElement>(".pull-file-diff .ln-add")];
    await waitFor(() => expect(add().length).toBeGreaterThanOrEqual(2));
    await userEvent.click(add()[0]);
    await waitFor(() => expect(useApp.getState().notice?.text ?? "").toMatch(/^Depuis votre relecture/));
    expect(screen.queryByRole("textbox", { name: /^Commenter la ligne/ })).toBeNull();
    await userEvent.click(add()[add().length - 1]);
    const box = await screen.findByRole("textbox", { name: "Commenter la ligne 2" });
    await userEvent.type(box, "Ici");
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(act.mock.calls[0][5]).toMatchObject({ type: "lineComment", path: "b.ts", oldPath: "avant.ts", at: { old: 7, new: 2 } });
  });

  it("cible changée : ce qui a changé depuis la relecture est recalculé", async () => {
    const since = vi.spyOn(api, "pullSince");
    const choice = await open();
    await userEvent.click(choice.getByRole("button", { name: "Depuis ma relecture" }));
    await waitFor(() => expect(names()).toEqual(["b.ts", "revenu.ts"]));
    const detail = Object.values(usePullList.getState().details)[0].detail!;
    vi.spyOn(api, "pullDetail").mockResolvedValue({ ...detail, targetBranch: "autre" });
    await userEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await waitFor(() => expect(since).toHaveBeenLastCalledWith(REPO_A, expect.any(String), expect.stringMatching(/\/autre$/), "a".repeat(40), expect.any(String)));
  });

  it("version relue introuvable : l'erreur, puis « Réessayer »", async () => {
    const since = vi.spyOn(api, "pullSince").mockRejectedValueOnce("pull_reviewed_missing");
    const choice = await open();
    await userEvent.click(choice.getByRole("button", { name: "Depuis ma relecture" }));
    await alert(/^La version relue n’est plus disponible/);
    expect(since).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(names()).toEqual(["b.ts", "revenu.ts"]));
  });

  it("jamais relue : pas de choix ; une relecture envoyée retient la version affichée", async () => {
    await show(12);
    await userEvent.click(screen.getByRole("tab", { name: /Fichiers/ }));
    await screen.findAllByRole("option");
    expect(screen.queryByRole("group", { name: "Changements à montrer" })).toBeNull();
    const sha = Object.values(usePullList.getState().details)[0].detail!.headSha!;
    vi.spyOn(api, "pullAct").mockResolvedValue(undefined);
    await usePullList.getState().act(ctx, 12, { type: "review", event: "comment", body: "ok", sha, comments: [] });
    expect(reviewedHead(ctx, 12)).toBe(sha);
  });
});

describe("suggestion de code", () => {
  it("relecture en attente : appliquer demande d'abord confirmation", async () => {
    await show(12);
    const sha = Object.values(usePullList.getState().details)[0].detail!.headSha!;
    useReviewDrafts.getState().add(ctx, 12, { path: "src/lib/graph.ts", oldPath: null, at: { old: null, new: 1 } as never, from: null, body: "À revoir", sha });
    const act = vi.spyOn(api, "pullAct").mockResolvedValue(undefined);
    const apply = () => userEvent.click(screen.getByRole("button", { name: "Appliquer" }));
    await apply();
    await waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer(null);
    await waitFor(() => expect(useDialogs.getState().current).toBeNull());
    expect(act).not.toHaveBeenCalled();
    await apply();
    await waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer("ok");
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(act.mock.calls[0][5]).toMatchObject({ type: "applySuggestion", suggestion: 7 });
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
