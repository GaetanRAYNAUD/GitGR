import { describe, expect, it } from "vitest";
import { markHits, plainLog } from "./CiRunDetail";

describe("plainLog", () => {
  it("sans couleurs, heures GitHub ni marqueurs de section GitLab", () => {
    const gitlab = ["section_start:100:prepare_script\r\x1b[0K\x1b[36;1mPreparing environment\x1b[0;m", "Using docker", "section_end:112:prepare_script\r\x1b[0K"].join("\n");
    expect(plainLog(gitlab)).toBe("Preparing environment\nUsing docker\n");
    expect(plainLog("2026-11-28T08:00:05.1000000Z npm test")).toBe("npm test");
  });
});

describe("markHits", () => {
  it("découpe les segments autour du mot cherché, même à cheval sur deux couleurs", () => {
    const out = markHits([{ text: "npm run " }, { text: "Test now" }], "run te");
    expect(out.map((s) => s.parts)).toEqual([
      [
        { text: "npm ", hit: false },
        { text: "run ", hit: true },
      ],
      [
        { text: "Te", hit: true },
        { text: "st now", hit: false },
      ],
    ]);
  });

  it("sans recherche : un seul morceau par segment", () => {
    expect(markHits([{ text: "abc" }], "").map((s) => s.parts)).toEqual([[{ text: "abc", hit: false }]]);
  });
});
