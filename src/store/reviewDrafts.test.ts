import { describe, expect, it } from "vitest";
import type { PullContext } from "./pullList";
import { draftsText, loadDrafts, useReviewDrafts } from "./reviewDrafts";

const ctx = { remote: "origin", kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "demo/gitgr", account: null } as PullContext;
const at = (n: number) => ({ old: null, new: n, oldPos: n, newPos: n });

describe("relecture en brouillon", () => {
  it("brouillons gardés illisibles ou d'une autre forme : ignorés, sans bloquer le démarrage", () => {
    localStorage.setItem("gitgr.reviewDrafts", "pas du json");
    expect(loadDrafts()).toEqual({});
    localStorage.setItem("gitgr.reviewDrafts", JSON.stringify({ a: 1, b: [{ id: "x" }], c: [{ id: 3, path: "f", body: "ok", sha: "s", at: at(2), from: null, oldPath: null }] }));
    expect(Object.keys(loadDrafts())).toEqual(["c"]);
    localStorage.removeItem("gitgr.reviewDrafts");
  });

  it("« Annuler » après « Retirer » remet le brouillon, sauf si la relecture a été publiée depuis", () => {
    const s = useReviewDrafts.getState();
    s.add(ctx, 7, { path: "a.ts", oldPath: null, at: at(3), from: null, body: "Un", sha: "h" });
    s.add(ctx, 7, { path: "a.ts", oldPath: null, at: at(9), from: at(7), body: "Deux", sha: "h" });
    const [first] = useReviewDrafts.getState().drafts[Object.keys(useReviewDrafts.getState().drafts)[0]];
    s.remove(ctx, 7, first.id);
    s.restore(ctx, 7, first);
    const list = () => Object.values(useReviewDrafts.getState().drafts).flat();
    expect(list().map((c) => c.body)).toEqual(["Un", "Deux"]);
    expect(draftsText(list())).toBe("a.ts:3\nUn\n\na.ts:7-9\nDeux");
    s.remove(ctx, 7, first.id);
    s.clear(ctx, 7);
    s.restore(ctx, 7, first);
    expect(list()).toEqual([]);
  });
});
