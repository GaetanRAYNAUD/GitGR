import { describe, expect, it } from "vitest";
import { appLink, linkOf, parseLink, shareLink, webUrl } from "./links";

const sha = "0123456789abcdef0123456789abcdef01234567";

describe("liens GitGR", () => {
  it("aller-retour : lien de l'app et lien partagé", () => {
    const l = linkOf({ kind: "github", url: "https://github.com", repo: "Mon-Org/Depot" }, "pull", 12);
    expect(appLink(l)).toBe("gitgr://open/github/github.com/mon-org/depot/-/pull/12");
    expect(shareLink(l, "fr")).toBe("https://git.gaetanraynaud.fr/ouvrir/#github/github.com/mon-org/depot/-/pull/12");
    expect(shareLink(l, "en-US")).toBe("https://git.gaetanraynaud.fr/en/open/#github/github.com/mon-org/depot/-/pull/12");
    expect(parseLink(appLink(l))).toEqual(l);
    expect(parseLink(shareLink(l, "en"))).toEqual(l);
  });

  it("sous-groupes GitLab, port de l'instance ignoré, commit", () => {
    const l = linkOf({ kind: "gitlab", url: "https://gitlab.exemple.fr:8443", repo: "a/b/c" }, "commit", sha.toUpperCase());
    expect(l).toEqual({ provider: "gitlab", host: "gitlab.exemple.fr", repo: "a/b/c", kind: "commit", id: sha });
    expect(parseLink(appLink(l))).toEqual(l);
  });

  it("refuse ce qui est mal formé", () => {
    for (const bad of [
      "gitgr://open/bitbucket/x.org/o/r/-/pull/1",
      "gitgr://open/github/github.com/o/-/pull/1",
      "gitgr://open/github/github.com/o/r/-/pull/0",
      "gitgr://open/github/github.com/o/r/-/pull/abc",
      "gitgr://open/github/github.com/o/r/-/commit/abc123",
      "gitgr://open/github/github.com/o/r/-/branch/main",
      "gitgr://open/github/github.com/../r/-/pull/1",
      "gitgr://open/github/evil host/o/r/-/pull/1",
      "gitgr://open/github/github.com/o/r/-/pull/1/extra",
      "gitgr://open/github/github.com/o/%ZZ/-/pull/1",
      "https://exemple.fr/ouvrir/#github/github.com/o/r/-/pull/1",
      "",
    ])
      expect(parseLink(bad), bad).toBeNull();
  });

  it("adresse sur le site du provider", () => {
    const gh = { provider: "github", host: "github.com", repo: "o/r" } as const;
    expect(webUrl({ ...gh, kind: "pull", id: "3" })).toBe("https://github.com/o/r/pull/3");
    expect(webUrl({ ...gh, kind: "run", id: "9" })).toBe("https://github.com/o/r/actions/runs/9");
    const gl = { provider: "gitlab", host: "gitlab.com", repo: "g/s/r" } as const;
    expect(webUrl({ ...gl, kind: "pull", id: "3" })).toBe("https://gitlab.com/g/s/r/-/merge_requests/3");
    expect(webUrl({ ...gl, kind: "issue", id: "4" })).toBe("https://gitlab.com/g/s/r/-/issues/4");
  });
});
