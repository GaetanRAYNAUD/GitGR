import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { useApp } from "../store/app";
import { useGraph } from "../store/graph";
import { useNotifications } from "../store/notifications";
import { useProfiles } from "../store/profiles";
import { usePullDialog } from "../store/pulls";
import { useWork } from "../store/worktree";
import { REPO_A, REPO_B } from "../test/utils";
import { CommitPanel } from "./graph/CommitPanel";
import { StagingPanel } from "./graph/StagingPanel";
import { NotificationsBell } from "./NotificationsBell";
import { PullDialogHost } from "./PullDialog";
import { ReleaseDialogHost, useReleaseDialog } from "./ReleaseDialog";

// Une action refusée ne ferme pas la fenêtre et ne perd rien de ce qui a été saisi.
const ACCOUNT = "gitlab|https://gitlab.exemple.fr|camille";
const UNREACHABLE = /^Instance injoignable/;

beforeEach(async () => {
  useProfiles.setState({
    profiles: [{ id: "p", name: "Boulot", userName: "D", userEmail: "d@x.fr", sshKey: null, rules: ["gitlab.exemple.fr"], color: 1, accounts: [{ id: ACCOUNT, kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille", name: null }] }],
  } as never);
  await useGraph.getState().refresh(REPO_A);
});
afterEach(() => {
  vi.restoreAllMocks();
  usePullDialog.getState().close();
  useReleaseDialog.getState().hide();
});

describe("fenêtre « Créer une MR »", () => {
  it("création refusée : la fenêtre reste avec sa saisie, et un second essai passe", async () => {
    const create = vi.spyOn(api, "createPull").mockRejectedValueOnce("provider_unreachable");
    render(<PullDialogHost />);
    usePullDialog.getState().show(REPO_A, undefined, "feature/graph-rendering");
    const title = await screen.findByRole("textbox", { name: /^Titre/ });
    await userEvent.clear(title);
    await userEvent.type(title, "Rendu canvas");
    const submit = screen.getByRole("button", { name: "Créer la merge request" });
    await waitFor(() => expect(submit).toBeEnabled());
    await userEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(UNREACHABLE);
    expect(title).toHaveValue("Rendu canvas");
    await waitFor(() => expect(submit).toBeEnabled());
    await userEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });
});

describe("fenêtre « Créer une release »", () => {
  const show = async () => {
    const tag = useGraph.getState().graphs[REPO_A].refs!.refs.find((r) => r.kind === "tag")!.short;
    vi.spyOn(api, "listReleases").mockResolvedValue([]);
    render(<ReleaseDialogHost />);
    useReleaseDialog.getState().show(REPO_A, tag);
    const submit = await screen.findByRole("button", { name: /^(Publier|Créer) la release/ });
    await waitFor(() => expect(submit).toBeEnabled());
    return submit;
  };

  it("tag refusé par le serveur : aucune release n'est créée, et c'est dit", async () => {
    vi.spyOn(api, "remoteTag").mockResolvedValue("absent");
    vi.spyOn(api, "pushTag").mockRejectedValue("push_rejected");
    const create = vi.spyOn(api, "createRelease");
    await userEvent.click(await show());
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Le tag n’a pas pu être poussé/);
    expect(create).not.toHaveBeenCalled();
  });

  it("création refusée : la fenêtre reste, prête à réessayer", async () => {
    vi.spyOn(api, "remoteTag").mockResolvedValue("same");
    vi.spyOn(api, "createRelease").mockRejectedValueOnce("provider_unreachable");
    const submit = await show();
    await userEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(UNREACHABLE);
    expect(submit).toBeEnabled();
  });
});

describe("panneaux du dépôt", () => {
  it("modifications illisibles : l'erreur, et « Réessayer » rend les listes", async () => {
    vi.spyOn(api, "workStatus").mockRejectedValueOnce("fatal: index illisible");
    await useWork.getState().refresh(REPO_B);
    render(<StagingPanel path={REPO_B} />);
    expect(screen.getByRole("alert")).toHaveTextContent("fatal: index illisible");
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(useWork.getState().repos[REPO_B]?.status?.unstaged.length).toBeGreaterThan(0);
  });

  it("commit refusé par un hook : le message saisi reste", async () => {
    await useGraph.getState().refresh(REPO_B);
    await useWork.getState().refresh(REPO_B);
    await useWork.getState().stageAll(REPO_B);
    vi.spyOn(api, "commit").mockRejectedValueOnce("pre-commit: lint en échec");
    render(<StagingPanel path={REPO_B} />);
    const summary = screen.getByPlaceholderText("Résumé");
    await userEvent.type(summary, "Corriger l'API{Control>}{Enter}{/Control}");
    await waitFor(() => expect(useApp.getState().error).toBe("pre-commit: lint en échec"));
    expect(summary).toHaveValue("Corriger l'API");
  });

  it("détails d'un commit illisibles : l'erreur, et « Réessayer » les affiche", async () => {
    vi.spyOn(api, "commitDetails").mockRejectedValueOnce("fatal: bad object");
    useGraph.getState().select(REPO_A, useGraph.getState().graphs[REPO_A].commits[0].sha);
    render(<CommitPanel path={REPO_A} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("fatal: bad object");
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getAllByText(useGraph.getState().graphs[REPO_A].commits[0].subject).length).toBeGreaterThan(0);
  });
});

describe("cloche des notifications", () => {
  it("un compte en échec est nommé, sans cacher les notifications des autres ; « lu » refusé : elle reste", async () => {
    const other = "github|https://github.com|demo";
    const item = { id: "7", account: other, kind: "github", repo: "demo/site", subject: "issue", number: 3, title: "Lien cassé", reason: "mention", url: "https://github.com/demo/site/issues/3", updatedAt: 1 };
    const state = { polledAt: Date.now(), minInterval: 60, primed: true };
    useNotifications.setState({ accounts: { [ACCOUNT]: { ...state, items: [], error: "token_invalid" }, [other]: { ...state, items: [item], error: null } } as never, panelOpen: true });
    vi.spyOn(api, "markNotificationRead").mockRejectedValue("provider_unreachable");
    render(<NotificationsBell />);
    expect(await screen.findByRole("alert")).toHaveTextContent("GitLab (gitlab.exemple.fr) · camille : Token refusé");
    expect(screen.getByText(/Lien cassé/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Tout marquer|^Tout lu/ }));
    await waitFor(() => expect(useApp.getState().error).toBe("provider_unreachable"));
    expect(screen.getByText(/Lien cassé/)).toBeInTheDocument();
  });
});
