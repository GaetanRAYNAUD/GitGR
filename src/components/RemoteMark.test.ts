import { describe, expect, it } from "vitest";
import cases from "../lib/remoteForge.cases.json";
import type { Profile, RepoProfiles } from "../lib/types";
import { remoteMarkOf } from "./RemoteMark";

// Cas partagés avec le backend (remotes.rs) : mêmes résultats des deux côtés.
describe("remoteMarkOf", () => {
  it.each(cases.cases)("$name", (c) => {
    const binding = { active: "active" in c ? c.active : null, allowed: [], remotes: "choice" in c ? { origin: c.choice } : {} } as RepoProfiles;
    const mark = remoteMarkOf(cases.profiles as unknown as Profile[], binding, { name: "origin", url: c.url });
    expect(mark && { kind: mark.provider, url: mark.url, repo: mark.repo, account: mark.account }).toEqual(c.forge);
  });
});
