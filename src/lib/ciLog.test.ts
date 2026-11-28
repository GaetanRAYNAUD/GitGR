import { describe, expect, it } from "vitest";
import { ansiSegments, findInLog, formatDuration, githubSections, gitlabSections, isErrorLine, plainText, sectionFailed } from "./ciLog";
import type { CiStep } from "./types";

describe("ansiSegments", () => {
  it("couleurs normales, vives, gras, remise à zéro", () => {
    expect(ansiSegments("\x1b[31merreur\x1b[0m puis \x1b[1;92mok\x1b[39m fin")).toEqual([
      { text: "erreur", fg: 1 },
      { text: " puis " },
      { text: "ok", fg: 10, bold: true },
      { text: " fin", bold: true },
    ]);
  });
  it("ignore les couleurs étendues et les effacements", () => {
    expect(ansiSegments("\x1b[0K\x1b[38;5;196mrouge\x1b[0m")).toEqual([{ text: "rouge" }]);
    expect(plainText("\x1b[32;1mvert\x1b[0;m")).toBe("vert");
  });
});

const step = (number: number, name: string, started: number, finished: number, state = "success"): CiStep => ({ number, name, state, started, finished });

describe("githubSections", () => {
  it("range chaque ligne dans l'étape en cours à son heure", () => {
    const t0 = Date.parse("2026-11-28T08:00:00Z") / 1000;
    const text = [
      "2026-11-28T08:00:00.1000000Z Préparation",
      "2026-11-28T08:00:05.0000000Z ##[group]Run npm test",
      "2026-11-28T08:00:05.1000000Z npm test",
      "2026-11-28T08:00:05.2000000Z ##[endgroup]",
      "2026-11-28T08:00:09.0000000Z ##[error]1 test en échec",
    ].join("\n");
    const out = githubSections(text, [step(1, "Set up job", t0, t0 + 5), step(2, "Test", t0 + 5, t0 + 10, "failure")], "Journal");
    expect(out.map((s) => s.name)).toEqual(["Set up job", "Test"]);
    expect(out[0].lines.map((l) => l.text)).toEqual(["Préparation"]);
    expect(out[1].lines).toEqual([
      { n: 2, text: "Run npm test", kind: "group" },
      { n: 3, text: "npm test" },
      { n: 5, text: "1 test en échec", kind: "error" },
    ]);
    expect(out[1].duration).toBe(5);
  });
  it("sans étapes : une seule section", () => {
    expect(githubSections("a\nb\n", [], "Journal")).toEqual([{ name: "Journal", lines: [{ n: 1, text: "a" }, { n: 2, text: "b" }] }]);
  });
});

describe("gitlabSections", () => {
  it("découpe par sections, nommées par leur en-tête, avec leur durée", () => {
    const text = [
      "Running with gitlab-runner",
      "section_start:100:prepare_script\r\x1b[0K\x1b[36;1mPreparing environment\x1b[0;m",
      "Using docker",
      "section_end:112:prepare_script\r\x1b[0K",
      "section_start:112:step_script[collapsed=true]\r\x1b[0KExecuting step_script",
      "$ npm test",
      "progression 10%\rprogression 100%",
      "section_end:130:step_script\r\x1b[0K",
      "Job failed",
    ].join("\n");
    const out = gitlabSections(text, "Journal", "Début du job", "Fin du job");
    expect(out.map((s) => [s.name, s.duration])).toEqual([
      ["Début du job", undefined],
      ["Preparing environment", 12],
      ["Executing step_script", 18],
      ["Fin du job", undefined],
    ]);
    // Sans aucune section : une seule, nommée `whole`.
    expect(gitlabSections("a\nb", "Journal", "Début du job", "Fin du job").map((s) => s.name)).toEqual(["Journal"]);
    expect(out[2].lines.map((l) => plainText(l.text))).toEqual(["$ npm test", "progression 100%"]);
    expect(out[3].lines.map((l) => l.text)).toEqual(["Job failed"]);
  });
});

describe("lignes et étapes en échec", () => {
  it("##[error], rouge ANSI ou ERROR:, pas un groupe", () => {
    expect(isErrorLine({ n: 1, text: "x", kind: "error" })).toBe(true);
    expect(isErrorLine({ n: 1, text: "\x1b[31;1mJob failed\x1b[0m" })).toBe(true);
    expect(isErrorLine({ n: 1, text: "ERROR: Job failed: exit code 1" })).toBe(true);
    expect(isErrorLine({ n: 1, text: "ERRORS", kind: "group" })).toBe(false);
    expect(isErrorLine({ n: 1, text: "tout va bien" })).toBe(false);
  });
  it("état de l'étape d'abord, sinon ses lignes", () => {
    expect(sectionFailed({ name: "a", state: "success", lines: [{ n: 1, text: "ERROR: x" }] })).toBe(false);
    expect(sectionFailed({ name: "a", lines: [{ n: 1, text: "ERROR: x" }] })).toBe(true);
  });
});

describe("findInLog / formatDuration", () => {
  it("trouve sans casse, hors codes ANSI", () => {
    const sections = [{ name: "a", lines: [{ n: 1, text: "\x1b[31mErreur\x1b[0m ici" }, { n: 2, text: "rien" }] }];
    expect(findInLog(sections, "erreur")).toEqual([[0, 0]]);
    expect(findInLog(sections, " ")).toEqual([]);
  });
  it("durées", () => {
    expect([formatDuration(45), formatDuration(185), formatDuration(3720)]).toEqual(["45 s", "3 min 05 s", "1 h 02 min"]);
  });
});
