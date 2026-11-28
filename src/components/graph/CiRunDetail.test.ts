import { describe, expect, it } from "vitest";
import { plainLog } from "./CiRunDetail";

describe("plainLog", () => {
  it("sans couleurs, heures GitHub ni marqueurs de section GitLab", () => {
    const gitlab = ["section_start:100:prepare_script\r\x1b[0K\x1b[36;1mPreparing environment\x1b[0;m", "Using docker", "section_end:112:prepare_script\r\x1b[0K"].join("\n");
    expect(plainLog(gitlab)).toBe("Preparing environment\nUsing docker\n");
    expect(plainLog("2026-11-28T08:00:05.1000000Z npm test")).toBe("npm test");
  });
});
