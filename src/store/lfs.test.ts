import { describe, expect, it } from "vitest";
import { lfsPatternFor } from "./lfs";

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
