import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import type { LostEntry } from "../../lib/types";
import { useGraph } from "../../store/graph";
import { useOps } from "../../store/ops";
import { useLostView } from "../../store/range";
import { REPO_A } from "../../test/utils";
import { LostView } from "./LostView";
import { openLost } from "./StashesSection";

Element.prototype.scrollIntoView ??= () => {};

const entry = (c: string, message: string, more: Partial<LostEntry> = {}): LostEntry => ({ sha: c.repeat(40), base: "0".repeat(40), message, author: "Camille", time: 0, stash: false, commits: 1, rewritten: false, ...more });

beforeEach(() => useGraph.getState().refresh(REPO_A));
afterEach(() => {
  vi.restoreAllMocks();
  useLostView.getState().close(REPO_A);
  useGraph.getState().select(REPO_A, null);
});

it("au retour d'un diff, « Récupérer » porte toujours sur la ligne montrée à droite", async () => {
  vi.spyOn(api, "lostWork").mockResolvedValue([entry("a", "premier"), entry("b", "On main: essai", { stash: true }), entry("c", "ancien", { rewritten: true })]);
  const recover = vi.spyOn(useOps.getState(), "recoverStash").mockResolvedValue(true);
  const first = render(<LostView path={REPO_A} />);
  await userEvent.click(await screen.findByRole("option", { name: "essai" }));
  first.unmount();
  const again = render(<LostView path={REPO_A} />);
  expect(await screen.findByRole("option", { name: "essai" })).toHaveAttribute("aria-selected", "true");
  await userEvent.click(screen.getByRole("button", { name: "Remettre dans les stashes" }));
  expect(recover).toHaveBeenCalledWith(REPO_A, "b".repeat(40), "essai");

  // De même pour un commit réécrit, masqué d'office.
  await userEvent.click(screen.getByRole("button", { name: "Montrer" }));
  await userEvent.click(screen.getByRole("option", { name: "ancien" }));
  again.unmount();
  render(<LostView path={REPO_A} />);
  expect(await screen.findByRole("option", { name: "ancien" })).toHaveAttribute("aria-selected", "true");
});

it("n'est pas relue quand les refs n'ont pas changé", async () => {
  const read = vi.spyOn(api, "lostWork").mockResolvedValue([entry("a", "premier")]);
  render(<LostView path={REPO_A} />);
  await screen.findByRole("option", { name: "premier" });
  const refs = useGraph.getState().graphs[REPO_A]!.refs!;
  const set = (next: typeof refs) => useGraph.setState((s) => ({ graphs: { ...s.graphs, [REPO_A]: { ...s.graphs[REPO_A]!, refs: next } } }));
  set({ ...refs });
  set({ ...refs, stashes: refs.stashes + 1 });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  set(refs);
});

it("s'ouvre par-dessus un diff ouvert, qui se ferme", () => {
  useGraph.setState((s) => ({ diffs: { ...s.diffs, [REPO_A]: { sha: "a".repeat(40), file: { status: "M", path: "x", oldPath: null } } } }));
  openLost(REPO_A);
  expect(useGraph.getState().diffs[REPO_A]).toBeUndefined();
  expect(useLostView.getState().open[REPO_A]).toBe(true);
});

it("à l'ouverture puis après une récupération, le panneau montre la ligne active", async () => {
  const read = vi.spyOn(api, "lostWork").mockResolvedValue([entry("a", "premier"), entry("b", "second")]);
  const selected = () => useGraph.getState().graphs[REPO_A]?.selected;
  render(<LostView path={REPO_A} />);
  await screen.findByRole("option", { name: "premier" });
  await waitFor(() => expect(selected()).toBe("a".repeat(40)));
  // « premier » récupéré : il quitte la liste, « second » prend sa place.
  read.mockResolvedValue([entry("b", "second")]);
  const refs = useGraph.getState().graphs[REPO_A]!.refs!;
  useGraph.setState((s) => ({ graphs: { ...s.graphs, [REPO_A]: { ...s.graphs[REPO_A]!, refs: { ...refs, stashes: refs.stashes + 1 } } } }));
  await waitFor(() => expect(selected()).toBe("b".repeat(40)));
  // Plus rien : le focus va au bouton de retour.
  read.mockResolvedValue([]);
  useGraph.setState((s) => ({ graphs: { ...s.graphs, [REPO_A]: { ...s.graphs[REPO_A]!, refs } } }));
  await screen.findByText(/^Rien de perdu/);
  // Donné juste après l'affichage.
  await waitFor(() => expect(document.activeElement?.tagName).toBe("BUTTON"));
});
