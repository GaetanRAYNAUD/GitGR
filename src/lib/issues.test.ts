import { describe, expect, it } from "vitest";
import { closesIssue, issueOfBranch, withCloses } from "./issues";

describe("issueOfBranch", () => {
  it("lit le numéro en tête du dernier segment", () => {
    expect(issueOfBranch("12-ecran-lent")).toBe(12);
    expect(issueOfBranch("feature/12-ecran-lent")).toBe(12);
    expect(issueOfBranch("7")).toBe(7);
  });
  it("ignore les autres noms", () => {
    expect(issueOfBranch("main")).toBeNull();
    expect(issueOfBranch("v12-x")).toBeNull();
    expect(issueOfBranch("12a-x")).toBeNull();
    expect(issueOfBranch("12-x/suite")).toBeNull();
    expect(issueOfBranch("0-x")).toBeNull();
  });
});

describe("withCloses", () => {
  it("ajoute « Closes #n » à la fin", () => {
    expect(withCloses("- Un commit\n", 12)).toBe("- Un commit\n\nCloses #12");
    expect(withCloses("", 12)).toBe("Closes #12");
  });
  it("ne le répète pas s'il y est déjà, sous une autre forme", () => {
    expect(withCloses("Fixes #12", 12)).toBe("Fixes #12");
    expect(closesIssue("resolved: #12.", 12)).toBe(true);
    expect(closesIssue("Closes #123", 12)).toBe(false);
    expect(closesIssue("Voir #12", 12)).toBe(false);
  });
});
