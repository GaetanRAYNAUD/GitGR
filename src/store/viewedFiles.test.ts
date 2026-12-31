import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { useApp } from "./app";
import type { PullContext } from "./pullList";
import { setViewed, useViewedFiles, useViewedStore } from "./viewedFiles";

const gitlab: PullContext = { remote: "origin", kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "demo/gitgr", account: "gitlab|https://gitlab.exemple.fr|camille" };
const github: PullContext = { ...gitlab, kind: "github", url: "https://github.com", account: "github|https://github.com|camille" };

const open = async (ctx: PullContext, head: string) => {
  const { result, unmount } = renderHook(() => useViewedFiles("/r", ctx, 12, "origin/main", head, true, 0));
  await waitFor(() => expect(result.current.states ?? result.current.error).not.toBeNull());
  return { result, unmount };
};

beforeEach(() => {
  localStorage.clear();
  useViewedStore.setState({ entries: {} });
  useApp.setState({ error: null });
});
afterEach(() => vi.restoreAllMocks());

describe("GitLab : gardé en local", () => {
  it("la case tient à la réouverture, et saute quand le fichier change", async () => {
    const prints = vi.spyOn(api, "pullPrints").mockResolvedValue({ "a.ts": "1", "b.ts": "1" });
    const first = await open(gitlab, "h1");
    await setViewed(gitlab, 12, "h1", "a.ts", true);
    await setViewed(gitlab, 12, "h1", "b.ts", true);
    first.unmount();
    prints.mockResolvedValue({ "a.ts": "1", "b.ts": "2" });
    const { result } = await open(gitlab, "h2");
    expect(result.current.states).toEqual({ "a.ts": "viewed", "b.ts": "changed" });
    await setViewed(gitlab, 12, "h2", "b.ts", true);
    await setViewed(gitlab, 12, "h2", "a.ts", false);
    await waitFor(() => expect(result.current.states).toEqual({ "b.ts": "viewed" }));
  });

  it("MR mergée puis relue sur la même tête : les fichiers encore affichés gardent leur case", async () => {
    const prints = vi.spyOn(api, "pullPrints").mockResolvedValue({ "a.ts": "1", "b.ts": "1" });
    const first = await open(gitlab, "h1");
    await setViewed(gitlab, 12, "h1", "a.ts", true);
    first.unmount();
    // L'ancêtre commun a rejoint la tête : plus aucun fichier dans le diff.
    prints.mockResolvedValue({});
    const next = await open(gitlab, "h1");
    await new Promise((done) => setTimeout(done, 0));
    expect(next.result.current.states).toEqual({ "a.ts": "viewed" });
    await setViewed(gitlab, 12, "h1", "b.ts", true);
    next.unmount();
    useViewedStore.setState({ entries: {} });
    prints.mockResolvedValue({ "a.ts": "1", "b.ts": "1" });
    expect((await open(gitlab, "h1")).result.current.states).toEqual({ "a.ts": "viewed", "b.ts": "viewed" });
  });

  it("stockage d'une autre forme : ignoré", async () => {
    localStorage.setItem("gitgr.viewedFiles", '{"x":3,"y":{"at":1}}');
    vi.spyOn(api, "pullPrints").mockResolvedValue({ "a.ts": "1" });
    const { result } = await open(gitlab, "h1");
    expect(result.current.states).toEqual({});
  });
});

describe("GitHub : les cases du site", () => {
  it("lues, puis cochées avec la tête affichée ; un refus remet la case", async () => {
    vi.spyOn(api, "pullViewed").mockResolvedValue({ viewed: ["a.ts"], changed: ["b.ts"] });
    const set = vi.spyOn(api, "setPullViewed").mockResolvedValueOnce(undefined).mockRejectedValueOnce("pull_head_changed");
    const { result } = await open(github, "h1");
    expect(result.current.states).toEqual({ "a.ts": "viewed", "b.ts": "changed" });
    await setViewed(github, 12, "h1", "c.ts", true);
    expect(set).toHaveBeenCalledWith(github.url, github.repo, 12, github.account, "h1", "c.ts", true);
    await setViewed(github, 12, "h1", "b.ts", true);
    await waitFor(() => expect(result.current.states).toEqual({ "a.ts": "viewed", "b.ts": "changed", "c.ts": "viewed" }));
    expect(useApp.getState().error).toBe("pull_head_changed");
    expect(localStorage.getItem("gitgr.viewedFiles")).toBeNull();
  });

  it("clics rapides : envoyés l'un après l'autre, le dernier état gagne", async () => {
    vi.spyOn(api, "pullViewed").mockResolvedValue({ viewed: [], changed: [] });
    const sent: boolean[] = [];
    let release = () => {};
    vi.spyOn(api, "setPullViewed").mockImplementation((_u, _r, _n, _a, _s, _f, viewed) => {
      sent.push(viewed);
      return sent.length === 1 ? new Promise<void>((done) => (release = done)) : Promise.resolve();
    });
    const { result } = await open(github, "h1");
    const one = setViewed(github, 12, "h1", "a.ts", true);
    await waitFor(() => expect(sent).toEqual([true]));
    const two = setViewed(github, 12, "h1", "a.ts", false);
    const three = setViewed(github, 12, "h1", "a.ts", true);
    const four = setViewed(github, 12, "h1", "a.ts", false);
    release();
    await Promise.all([one, two, three, four]);
    expect(sent).toEqual([true, false]);
    await waitFor(() => expect(result.current.states).toEqual({}));
  });

  it("clics rapides tous refusés : la case revient à l'état de GitHub", async () => {
    vi.spyOn(api, "pullViewed").mockResolvedValue({ viewed: [], changed: [] });
    vi.spyOn(api, "setPullViewed").mockImplementation(async () => {
      await new Promise((done) => setTimeout(done, 5));
      throw "network_unreachable";
    });
    const { result } = await open(github, "h1");
    const one = setViewed(github, 12, "h1", "a.ts", true);
    await new Promise((done) => setTimeout(done, 0));
    await Promise.all([one, setViewed(github, 12, "h1", "a.ts", false)]);
    await waitFor(() => expect(result.current.states).toEqual({}));
  });

  it("case cochée pendant une lecture : la réponse, partie avant, ne la décoche pas", async () => {
    const read = vi.spyOn(api, "pullViewed").mockResolvedValue({ viewed: [], changed: [] });
    vi.spyOn(api, "setPullViewed").mockResolvedValue(undefined);
    (await open(github, "h1")).unmount();
    let answer = (_: { viewed: string[]; changed: string[] }) => {};
    read.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const { result, unmount } = await open(github, "h1");
    await setViewed(github, 12, "h1", "a.ts", true);
    answer({ viewed: ["b.ts"], changed: [] });
    await waitFor(() => expect(result.current.states).toEqual({ "a.ts": "viewed", "b.ts": "viewed" }));
    unmount();
    // La lecture suivante, elle, fait foi.
    const next = await open(github, "h1");
    await waitFor(() => expect(next.result.current.states).toEqual({}));
  });

  it("case en attente sur l'ancienne version : pas reportée sur la nouvelle", async () => {
    vi.spyOn(api, "pullViewed").mockResolvedValue({ viewed: [], changed: [] });
    let refuse = (_: string) => {};
    vi.spyOn(api, "setPullViewed").mockReturnValue(new Promise((_, no) => (refuse = no)));
    (await open(github, "h1")).unmount();
    const pending = setViewed(github, 12, "h1", "a.ts", true);
    const { result } = await open(github, "h2");
    expect(result.current.states).toEqual({});
    await waitFor(() => expect(api.setPullViewed).toHaveBeenCalled());
    refuse("pull_head_changed");
    await pending;
    expect(result.current.states).toEqual({});
  });

  it("lecture refusée : l'erreur, pas de case", async () => {
    vi.spyOn(api, "pullViewed").mockRejectedValue("network_unreachable");
    const { result } = await open(github, "h1");
    expect(result.current).toMatchObject({ states: null, error: "network_unreachable" });
  });
});
