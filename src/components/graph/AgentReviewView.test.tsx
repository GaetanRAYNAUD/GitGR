import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import { mockHistory } from "../../lib/mockHistory";
import type { AgentBatch } from "../../lib/types";
import { useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { useAgentReview } from "../../store/range";
import { REPO_A } from "../../test/utils";
import { AgentReviewView } from "./AgentReviewView";

Element.prototype.scrollIntoView ??= () => {};

const commits = mockHistory(REPO_A).commits.filter((c) => c.parents.length === 1).slice(0, 3);
const batch = (more: Partial<AgentBatch> = {}): AgentBatch => ({ agent: "Claude Code", branch: "main", base: commits[1].parents[0], tip: commits[0].sha, commits: commits.slice(0, 2), last: true, pushed: false, ...more });
const other = batch({ agent: "Codex", branch: "feature/profils", tip: commits[2].sha, base: commits[2].parents[0], commits: [commits[2]] });

beforeEach(() => useGraph.getState().refresh(REPO_A));
afterEach(() => {
  vi.restoreAllMocks();
  useAgentReview.getState().close(REPO_A);
});

const button = (name: string) => screen.findByRole("button", { name });
/** Le bouton, une fois les fichiers du lot lus. */
const ready = async (name: string) => {
  const b = await button(name);
  await waitFor(() => expect(b).not.toHaveAttribute("aria-disabled"));
  return b;
};

it("« Garder » marque le lot comme relu, le suivant prend sa place", async () => {
  let list = [batch(), other];
  vi.spyOn(api, "agentReview").mockImplementation(async () => list);
  const mark = vi.spyOn(api, "agentReviewed").mockImplementation(async () => void (list = [other]));
  render(<AgentReviewView path={REPO_A} />);
  expect(await screen.findByText("2 commits de Claude Code sur main")).toBeInTheDocument();
  await userEvent.click(await ready("Garder"));
  expect(mark).toHaveBeenCalledWith(REPO_A, commits.slice(0, 2).map((c) => c.sha), true);
  expect(await screen.findByText("1 commit de Codex sur feature/profils")).toBeInTheDocument();
  // Un seul commit, sur une autre branche : ni réunir ni annuler d'ici.
  for (const name of ["Réunir…", "Retirer le commit"]) expect(await button(name)).toHaveAttribute("aria-disabled", "true");
});

it("« Annuler » recule la branche, ou ajoute des commits inverses s'ils sont déjà poussés", async () => {
  const drop = vi.spyOn(useOps.getState(), "dropCommits").mockResolvedValue(true);
  const revert = vi.spyOn(useOps.getState(), "revert").mockResolvedValue(true);
  const mark = vi.spyOn(api, "agentReviewed").mockResolvedValue();
  const read = vi.spyOn(api, "agentReview").mockResolvedValue([batch()]);
  const first = render(<AgentReviewView path={REPO_A} />);
  await userEvent.click(await ready("Retirer les 2 commits"));
  expect(drop).toHaveBeenCalledWith(REPO_A, "main", commits[0].sha, commits[1].parents[0], 2);
  // Ctrl+Z les ramène : toujours à relire.
  expect(mark).not.toHaveBeenCalled();
  first.unmount();

  read.mockResolvedValue([batch({ pushed: true })]);
  render(<AgentReviewView path={REPO_A} />);
  await userEvent.click(await ready("Revert des 2 commits"));
  expect(revert).toHaveBeenCalledWith(REPO_A, commits.slice(0, 2).map((c) => c.sha));
  await waitFor(() => expect(mark).toHaveBeenCalledWith(REPO_A, commits.slice(0, 2).map((c) => c.sha), true));
});

it("réunis, ils sont relus ; pas si la question est annulée", async () => {
  vi.spyOn(api, "agentReview").mockResolvedValue([batch()]);
  const mark = vi.spyOn(api, "agentReviewed").mockResolvedValue();
  const squash = vi.spyOn(useOps.getState(), "squash").mockResolvedValueOnce(false).mockResolvedValue(true);
  render(<AgentReviewView path={REPO_A} />);
  await userEvent.click(await ready("Réunir…"));
  expect(squash).toHaveBeenCalledTimes(1);
  expect(mark).not.toHaveBeenCalled();
  await userEvent.click(await ready("Réunir…"));
  await waitFor(() => expect(mark).toHaveBeenCalledTimes(1));
});

it("rien à relire : dit, sans boutons", async () => {
  vi.spyOn(api, "agentReview").mockResolvedValue([]);
  render(<AgentReviewView path={REPO_A} />);
  expect(await screen.findByText(/Rien à relire/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Garder" })).toBeNull();
});

it("↑ / ↓ passe d'un lot à l'autre sans perdre le focus", async () => {
  vi.spyOn(api, "agentReview").mockResolvedValue([batch(), other]);
  render(<AgentReviewView path={REPO_A} />);
  const list = await screen.findByRole("listbox", { name: "À relire (2)" });
  // L'ouverture donne le focus aux commits juste après l'affichage : pris plus tôt, il serait repris.
  await waitFor(() => expect(screen.getByRole("listbox", { name: "2 commits" })).toHaveFocus());
  list.focus();
  await userEvent.keyboard("{ArrowDown}");
  expect(await screen.findByText("1 commit de Codex sur feature/profils")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("option", { name: commits[2].subject })).toBeInTheDocument());
  expect(screen.getByRole("listbox", { name: "À relire (2)" })).toHaveFocus();
});

it("à l'ouverture, le focus va aux commits", async () => {
  vi.spyOn(api, "agentReview").mockResolvedValue([batch()]);
  render(<AgentReviewView path={REPO_A} />);
  await waitFor(() => expect(screen.getByRole("listbox", { name: "2 commits" })).toHaveFocus());
});

it("un autre agent commite : le lot et le diff affichés restent", async () => {
  let list = [batch()];
  vi.spyOn(api, "agentReview").mockImplementation(async () => list);
  const diff = vi.spyOn(api, "rangeDiff");
  render(<AgentReviewView path={REPO_A} />);
  await waitFor(() => expect(diff).toHaveBeenCalled());
  const calls = diff.mock.calls.length;
  list = [other, batch()];
  act(() => useAgentReview.setState((s) => ({ noted: s.noted + 1 })));
  expect(await screen.findByRole("listbox", { name: "À relire (2)" })).toBeInTheDocument();
  expect(screen.getByText("2 commits de Claude Code sur main")).toBeInTheDocument();
  expect(diff).toHaveBeenCalledTimes(calls);
});

it("fichiers d'un lot illisibles : l'erreur, et la liste pour passer à un autre", async () => {
  vi.spyOn(api, "agentReview").mockResolvedValue([batch(), other]);
  vi.spyOn(api, "compareFiles").mockRejectedValueOnce("git_failed");
  render(<AgentReviewView path={REPO_A} />);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("option", { name: "feature/profils" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByText("1 commit de Codex sur feature/profils")).toBeInTheDocument();
});

it("plus rien à relire pendant qu'on est ailleurs : le focus n'est pas pris", async () => {
  let list = [batch()];
  vi.spyOn(api, "agentReview").mockImplementation(async () => list);
  render(
    <>
      <input aria-label="ailleurs" />
      <AgentReviewView path={REPO_A} />
    </>,
  );
  await waitFor(() => expect(screen.getByRole("listbox", { name: "2 commits" })).toHaveFocus());
  screen.getByRole("textbox", { name: "ailleurs" }).focus();
  list = [];
  act(() => useAgentReview.setState((s) => ({ noted: s.noted + 1 })));
  expect(await screen.findByText(/Rien à relire/)).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "ailleurs" })).toHaveFocus();
});

it("HEAD détachée : ses commits s'annulent aussi", async () => {
  const tip = vi.spyOn(api, "setBranchTip").mockResolvedValue();
  vi.spyOn(api, "agentReview").mockResolvedValue([batch({ branch: "HEAD" })]);
  const refs = useGraph.getState().graphs[REPO_A]!.refs!;
  useGraph.setState((s) => ({ graphs: { ...s.graphs, [REPO_A]: { ...s.graphs[REPO_A]!, refs: { ...refs, headBranch: null } } } }));
  render(<AgentReviewView path={REPO_A} />);
  await userEvent.click(await ready("Retirer les 2 commits"));
  await waitFor(() => expect(tip).toHaveBeenCalledWith(REPO_A, null, commits[0].sha, commits[1].parents[0], "keep"));
});
