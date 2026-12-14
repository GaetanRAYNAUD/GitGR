import { describe, expect, it } from "vitest";
import { lfsMatches, lfsPatternFor } from "./lfs";

describe("lfsPatternFor", () => {
  it("propose l'extension du fichier", () => {
    expect(lfsPatternFor("design/maquette.psd")).toBe("*.psd");
    expect(lfsPatternFor("a.b/archive.tar.gz")).toBe("*.gz");
  });
  it("rien sans extension", () => {
    expect(lfsPatternFor("Makefile")).toBeNull();
    expect(lfsPatternFor("src/.env")).toBeNull();
    expect(lfsPatternFor("fin.")).toBeNull();
  });
});

describe("lfsMatches", () => {
  it("motif sans / : le nom du fichier, où qu'il soit ; avec / : le chemin entier", () => {
    expect(lfsMatches(["*.psd"], "art/fond.psd")).toBe(true);
    expect(lfsMatches(["*.psd"], "art/fond.psd.txt")).toBe(false);
    expect(lfsMatches(["assets/*.bin"], "assets/a.bin")).toBe(true);
    expect(lfsMatches(["assets/*.bin"], "assets/x/a.bin")).toBe(false);
    expect(lfsMatches(["assets/**/*.bin"], "assets/x/y/a.bin")).toBe(true);
    expect(lfsMatches(["/video.mp4"], "video.mp4")).toBe(true);
    expect(lfsMatches([], "a.psd")).toBe(false);
  });
});
