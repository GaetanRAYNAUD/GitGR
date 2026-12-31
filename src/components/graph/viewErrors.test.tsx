import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { useApp } from "../../store/app";
import { useDialogs } from "../../store/dialogs";
import { useGraph } from "../../store/graph";
import { useIssues } from "../../store/issues";
import { useProfiles } from "../../store/profiles";
import type { PullContext } from "../../store/pullList";
import { useReleases } from "../../store/releases";
import { REPO_A } from "../../test/utils";
import { BlameView } from "./BlameView";
import { CiRunDetail } from "./CiRunDetail";
import { CiView } from "./CiView";
import { FileHistoryView } from "./FileHistoryView";
import { IssuesSection } from "./IssuesSection";
import { IssueView } from "./IssueView";
import { RangeView } from "./RangeView";
import { RebaseView } from "./RebaseView";
import { LostView } from "./LostView";
import { ReflogView } from "./ReflogView";
import { ReleaseView } from "./ReleaseView";
import { StashPanel } from "./StashPanel";
import { SubmoduleDiff } from "./SubmoduleDiff";

const ctx: PullContext = { remote: "origin", kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "demo/gitgr", account: "gitlab|https://gitlab.exemple.fr|camille" };
const sha = "a".repeat(40);

beforeEach(async () => {
  useIssues.setState({ lists: {}, details: {}, open: {} });
  useReleases.setState({ lists: {}, details: {}, open: {} } as never);
  useProfiles.setState({
    profiles: [{ id: "p", name: "Boulot", userName: "D", userEmail: "d@x.fr", sshKey: null, rules: ["gitlab.exemple.fr"], color: 1, accounts: [{ id: ctx.account, kind: "gitlab", url: ctx.url, login: "camille", name: null }] }],
  } as never);
  await useGraph.getState().refresh(REPO_A);
});
afterEach(() => vi.restoreAllMocks());

const retry = () => screen.getByRole("button", { name: "Réessayer" });
const run = { id: 300, name: "CI", title: "", number: 1, state: "success", branch: "main", sha, url: "", created: 0, started: 0, finished: 0 } as never;

describe("vues à la place du graphe : lecture en échec, puis « Réessayer »", () => {
  const views: [string, keyof typeof api, () => ReactElement][] = [
    ["historique d'un fichier", "fileHistory", () => <FileHistoryView path={REPO_A} file="src/App.tsx" />],
    ["blame", "blame", () => <BlameView path={REPO_A} target={{ file: "src/App.tsx", rev: null } as never} />],
    ["reflog", "reflog", () => <ReflogView path={REPO_A} refname="HEAD" />],
    ["travail perdu", "lostWork", () => <LostView path={REPO_A} />],
    ["commits à pousser", "rangeChanges", () => <RangeView path={REPO_A} direction="push" />],
    ["rebase interactif", "rebasePlan", () => <RebaseView path={REPO_A} base={sha} label="main" />],
    ["stash", "stashChanges", () => <StashPanel path={REPO_A} entry={{ sha, base: sha, message: "On main: essai", time: 0 }} />],
    ["submodule", "submoduleLog", () => <SubmoduleDiff path={REPO_A} sub="libs/x" change={{ from: sha, to: "b".repeat(40), dirty: false }} />],
    ["exécutions de CI", "ciRuns", () => <CiView path={REPO_A} branch={null} />],
    ["jobs d'une exécution", "ciJobs", () => <CiRunDetail {...({ path: REPO_A, ctx, run, onChanged: () => {} } as never as Parameters<typeof CiRunDetail>[0])} />],
  ];
  it.each(views)("%s", async (_name, method, view) => {
    const read = vi.spyOn(api, method as "blame").mockRejectedValue("fatal: lecture impossible");
    render(view());
    expect(await screen.findByRole("alert")).toHaveTextContent("fatal: lecture impossible");
    const before = read.mock.calls.length;
    read.mockRejectedValue("fatal: encore");
    await userEvent.click(retry());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("fatal: encore"));
    expect(read.mock.calls.length).toBe(before + 1);
  });

  it("une relecture en échec garde la liste affichée, et l'erreur part avec le succès suivant", async () => {
    render(<ReflogView path={REPO_A} refname="HEAD" />);
    const first = (await screen.findAllByRole("option"))[0];
    vi.spyOn(api, "reflog").mockRejectedValueOnce("fatal: lecture impossible");
    await useGraph.getState().refresh(REPO_A);
    await screen.findByRole("alert");
    expect(first).toBeInTheDocument();
    await userEvent.click(retry());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("issues", () => {
  const open = async () => {
    const [issue] = await api.listIssues(ctx.kind, ctx.url, ctx.account, ctx.repo, null, null, false);
    useIssues.getState().show(REPO_A, ctx, issue.number);
    render(<IssueView path={REPO_A} ctx={ctx} number={issue.number} />);
    await screen.findByRole("button", { name: "Modifier" });
    return issue;
  };

  it("section : la liste déjà lue reste sous l'erreur", async () => {
    await useIssues.getState().ensure(ctx, "all");
    render(<IssuesSection path={REPO_A} contexts={[ctx]} query="" ui={{ collapsed: [], hidden: [] }} />);
    await userEvent.click(screen.getByRole("radio", { name: "Toutes" }));
    const rows = (await screen.findAllByRole("treeitem")).length;
    expect(rows).toBeGreaterThan(1);
    vi.spyOn(api, "listIssues").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(screen.getByRole("button", { name: "Actualiser les issues" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Instance injoignable/);
    expect(screen.getAllByRole("treeitem")).toHaveLength(rows);
    await userEvent.click(retry());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("commentaire refusé : le texte reste", async () => {
    await open();
    vi.spyOn(api, "issueAction").mockRejectedValueOnce("provider_unreachable");
    const box = screen.getAllByRole("textbox").slice(-1)[0];
    await userEvent.type(box, "Reproduit ici aussi");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Instance injoignable/);
    expect(box).toHaveValue("Reproduit ici aussi");
  });

  it("modification refusée : le formulaire reste, avec l'erreur et la saisie", async () => {
    const issue = await open();
    vi.spyOn(api, "issueAction").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(screen.getByRole("button", { name: "Modifier" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Titre" }), " bis");
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Instance injoignable/);
    expect(screen.getByRole("textbox", { name: "Titre" })).toHaveValue(`${issue.title} bis`);
  });
});

describe("releases", () => {
  const open = async () => {
    const [r] = await api.listReleases(ctx.kind, ctx.url, ctx.account, ctx.repo);
    useReleases.getState().show(REPO_A, ctx, r);
    render(<ReleaseView path={REPO_A} open={useReleases.getState().open[REPO_A]!} />);
    return screen.findByRole("button", { name: "Supprimer" });
  };
  const confirm = async () => {
    await waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer("ok");
  };

  it("suppression refusée : la vue reste avec l'erreur ; déjà supprimée ailleurs : elle se ferme", async () => {
    const button = await open();
    const del = vi.spyOn(api, "deleteRelease").mockRejectedValueOnce("provider_unreachable");
    await userEvent.click(button);
    await confirm();
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Instance injoignable/);
    expect(useReleases.getState().open[REPO_A]).toBeTruthy();
    del.mockRejectedValueOnce("release_not_found");
    await userEvent.click(button);
    await confirm();
    await waitFor(() => expect(useReleases.getState().open[REPO_A]).toBeFalsy());
    expect(useApp.getState().error).toBeNull();
  });
});
