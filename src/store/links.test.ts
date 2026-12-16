import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { REPO_A, REPO_B, REPO_C } from "../test/utils";
import { useApp } from "./app";
import { useIssues } from "./issues";
import { findRepos, linkContextOf, openLink, useLinkClone } from "./links";
import { usePullList } from "./pullList";
import { useCiView } from "./range";
import { parseLink } from "../lib/links";

const s = () => useApp.getState();
const link = (path: string) => `gitgr://open/${path}`;

describe("liens GitGR reçus", () => {
  it("trouve le dépôt connu d'après son remote, même sans onglet ouvert", async () => {
    useApp.setState({ repos: [REPO_A, REPO_B, REPO_C].map((path) => ({ path, name: path.split("/").pop()! })) as never });
    const found = await findRepos(parseLink(link("gitlab/gitlab.client.fr/projet/dotfiles/-/pull/3"))!);
    expect(found.map((f) => [f.path, f.remote.name])).toEqual([[REPO_C, "client"]]);
  });

  it("lit les dépôts par lots et s'arrête au premier lot qui trouve", async () => {
    const others = Array.from({ length: 20 }, (_, i) => `C:/autres/depot-${i}`);
    useApp.setState({ repos: [REPO_C, ...others].map((path) => ({ path, name: path.split("/").pop()! })) as never });
    const spy = vi.spyOn(api, "repoRefs");
    try {
      const found = await findRepos(parseLink(link("gitlab/gitlab.client.fr/projet/dotfiles/-/pull/3"))!);
      expect(found.map((f) => f.path)).toEqual([REPO_C]);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(6);
    } finally {
      spy.mockRestore();
    }
  });

  it("ouvre le dépôt et la PR / MR, l'issue, l'exécution de CI", async () => {
    useApp.setState({ repos: [{ path: REPO_B, name: "api-backend" }] as never });
    await openLink(link("gitlab/gitlab.exemple.fr/demo/api-backend/-/pull/7"));
    expect(s().active).toBe(REPO_B);
    expect(usePullList.getState().open[REPO_B]).toMatchObject({ number: 7 });

    await openLink(link("gitlab/gitlab.exemple.fr/demo/api-backend/-/issue/4"));
    expect(useIssues.getState().open[REPO_B]).toMatchObject({ number: 4 });

    await openLink(link("gitlab/gitlab.exemple.fr/demo/api-backend/-/run/99"));
    expect(useCiView.getState().open[REPO_B]).toMatchObject({ remote: "origin", run: 99 });
  });

  it("dépôt absent : un message propose de le cloner, puis rouvre le lien", async () => {
    const url = link("github/github.com/quelquun/ailleurs/-/pull/1");
    await openLink(url);
    expect(s().notice?.text).toBe("Le dépôt github.com/quelquun/ailleurs n’est pas dans GitGR.");
    s().notice!.actions![0].onClick();
    expect(useLinkClone.getState()).toEqual({ url: "https://github.com/quelquun/ailleurs.git", link: url });
  });

  it("lien mal formé : un message, rien d'ouvert", async () => {
    await openLink("gitgr://open/n-importe-quoi");
    expect(s().notice?.text).toBe("Ce lien GitGR n’est pas valide.");
    expect(s().active).toBeNull();
  });

  it("lien d'un commit : origin d'abord, sinon le premier remote reconnu", () => {
    const origin = { name: "origin", url: "git@github.com:o/r.git", pushUrl: null };
    const other = { name: "client", url: "git@gitlab.com:c/r.git", pushUrl: null };
    expect(linkContextOf(REPO_A, [other, origin])).toMatchObject({ kind: "github", repo: "o/r" });
    expect(linkContextOf(REPO_A, [other])).toMatchObject({ kind: "gitlab", repo: "c/r" });
    expect(linkContextOf(REPO_A, [{ name: "local", url: "C:/x", pushUrl: null }])).toBeNull();
  });
});
