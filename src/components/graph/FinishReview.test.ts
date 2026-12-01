import { describe, expect, it } from "vitest";
import { reviewBlocker, reviewEvents } from "./FinishReview";

describe("terminer la relecture", () => {
  it("décisions selon la forge et l'auteur", () => {
    expect(reviewEvents("github", false)).toEqual(["comment", "approve", "changes"]);
    expect(reviewEvents("gitlab", false)).toEqual(["comment", "approve"]);
    // Sa propre PR : GitHub refuse l'approbation et la demande de changements.
    expect(reviewEvents("github", true)).toEqual(["comment"]);
  });

  it("ce qui empêche d'envoyer", () => {
    expect(reviewBlocker("comment", "", 2, false)).toBeNull();
    expect(reviewBlocker("approve", "", 0, false)).toBeNull();
    expect(reviewBlocker("changes", "  ", 2, false)).toBe("message");
    expect(reviewBlocker("changes", "À revoir", 0, false)).toBeNull();
    expect(reviewBlocker("comment", "", 0, false)).toBe("empty");
    // Brouillons d'une autre version : refusé quelle que soit la décision.
    expect(reviewBlocker("approve", "ok", 2, true)).toBe("stale");
  });
});
