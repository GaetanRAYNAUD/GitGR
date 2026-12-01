import { beforeEach, describe, expect, it } from "vitest";
import type { ReleaseDetail, ReleaseSummary } from "../lib/types";
import { pullCtxKey, type PullContext } from "./pullList";
import { latestRelease, releaseKey, useReleases } from "./releases";

const ctx: PullContext = { remote: "origin", kind: "github", url: "https://github.com", repo: "o/r", account: "github|https://github.com|demo" };
const other: PullContext = { ...ctx, remote: "fork", repo: "o/fork" };
const summary = (id: string, state: ReleaseSummary["state"] = "published", at = 0): ReleaseSummary => ({ id, name: `v${id}`, tag: `v${id}`, url: "", state, at, author: null });
const detail = (id: string, patch: Partial<ReleaseDetail> = {}): ReleaseDetail => ({ id, name: `v${id}`, tag: `v${id}`, url: "", state: "published", at: 0, author: null, prerelease: false, body: "", commit: null, assets: [], ...patch });
const entry = (list: ReleaseSummary[]) => ({ list, loading: false, error: null, at: 0 });

describe("releases", () => {
  beforeEach(() => useReleases.setState({ lists: {}, details: {}, open: {} }));

  it("un détail relu met à jour la ligne de la liste (nom, état)", () => {
    useReleases.setState({ lists: { [pullCtxKey(ctx)]: entry([summary("1"), summary("2", "draft")]) } });
    useReleases.getState().setDetail(ctx, detail("2", { name: "Deux", state: "published", at: 50 }));
    const s = useReleases.getState();
    expect(s.lists[pullCtxKey(ctx)]?.list?.map((r) => [r.name, r.state, r.at])).toEqual([
      ["v1", "published", 0],
      ["Deux", "published", 50],
    ]);
    expect(s.details[releaseKey(ctx, "2")]?.detail?.name).toBe("Deux");
  });

  it("oublie une release supprimée : liste, détail et vue, pas celles d'un autre dépôt", () => {
    const listKey = pullCtxKey;
    useReleases.setState({
      lists: { [listKey(ctx)]: entry([summary("1"), summary("2")]), [listKey(other)]: entry([summary("2")]) },
      details: { [releaseKey(ctx, "2")]: { detail: detail("2"), error: null } },
      open: { "/r": { ctx, id: "2", name: "v2", tag: "v2" } },
    });
    useReleases.getState().forget("/r", ctx, "2");
    const s = useReleases.getState();
    expect(s.lists[listKey(ctx)]?.list?.map((r) => r.id)).toEqual(["1"]);
    expect(s.lists[listKey(other)]?.list?.map((r) => r.id)).toEqual(["2"]);
    expect(s.details[releaseKey(ctx, "2")]).toBeUndefined();
    expect(s.open["/r"]).toBeUndefined();
  });

  it("garde la vue d'une autre release ouverte", () => {
    useReleases.setState({ open: { "/r": { ctx, id: "1", name: "v1", tag: "v1" } } });
    useReleases.getState().forget("/r", ctx, "2");
    expect(useReleases.getState().open["/r"]?.id).toBe("1");
  });

  it("la dernière : la publiée la plus récente, ni brouillon ni pré-version", () => {
    expect(latestRelease([summary("3", "draft", 30), summary("2", "prerelease", 20), summary("1", "published", 10), summary("0", "published", 5)])?.id).toBe("1");
    expect(latestRelease([summary("1", "draft")])).toBeNull();
  });
});
