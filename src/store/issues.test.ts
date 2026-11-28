import { beforeEach, describe, expect, it } from "vitest";
import type { IssueSummary } from "../lib/types";
import { detailKey, listKey, useIssueDialog, useIssues } from "./issues";
import type { PullContext } from "./pullList";

const ctx: PullContext = { remote: "origin", kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "g/p", account: "gitlab|https://gitlab.exemple.fr|camille" };
const other: PullContext = { ...ctx, remote: "fork", repo: "g/fork" };
const issue = (number: number): IssueSummary => ({ number, title: `#${number}`, state: "open", author: null, assignees: [], labels: [], comments: 0, url: "", updated: 0, milestone: null });
const entry = (list: IssueSummary[]) => ({ list, loading: false, error: null, at: 0 });

describe("issues", () => {
  beforeEach(() => useIssues.setState({ lists: {}, details: {}, open: {} }));

  it("oublie une issue supprimée : listes du même dépôt, détail et vue", () => {
    useIssues.setState({
      lists: { [listKey(ctx, "all")]: entry([issue(1), issue(2)]), [listKey(ctx, "mine")]: entry([issue(2)]), [listKey(other, "all")]: entry([issue(2)]) },
      details: { [detailKey(ctx, 2)]: { detail: null, error: null } },
      open: { "/r": { ctx, number: 2 } },
    });
    useIssues.getState().forget("/r", ctx, 2);
    const s = useIssues.getState();
    expect(s.lists[listKey(ctx, "all")]?.list?.map((i) => i.number)).toEqual([1]);
    expect(s.lists[listKey(ctx, "mine")]?.list).toEqual([]);
    // Un autre dépôt (même numéro) n'est pas touché.
    expect(s.lists[listKey(other, "all")]?.list?.map((i) => i.number)).toEqual([2]);
    expect(s.details[detailKey(ctx, 2)]).toBeUndefined();
    expect(s.open["/r"]).toBeUndefined();
  });

  it("garde la vue d'une autre issue ouverte", () => {
    useIssues.setState({ open: { "/r": { ctx, number: 1 } } });
    useIssues.getState().forget("/r", ctx, 2);
    expect(useIssues.getState().open["/r"]?.number).toBe(1);
  });

  it("ouvre la fenêtre « Nouvelle issue » avec le remote proposé", () => {
    useIssueDialog.getState().show("/r", "fork");
    expect(useIssueDialog.getState().open).toMatchObject({ path: "/r", remote: "fork" });
    useIssueDialog.getState().close();
    expect(useIssueDialog.getState().open).toBeNull();
  });
});
