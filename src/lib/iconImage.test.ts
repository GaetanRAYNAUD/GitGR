import { describe, expect, it } from "vitest";
import { fitSquare } from "./iconImage";

describe("fitSquare", () => {
  it("garde le format de l'image, centrée dans le carré", () => {
    expect(fitSquare(200, 100)).toEqual({ x: 0, y: 16, w: 64, h: 32 });
    expect(fitSquare(30, 60)).toEqual({ x: 16, y: 0, w: 32, h: 64 });
    expect(fitSquare(16, 16)).toEqual({ x: 0, y: 0, w: 64, h: 64 });
  });

  it("une taille inconnue remplit le carré", () => {
    expect(fitSquare(0, 0)).toEqual({ x: 0, y: 0, w: 64, h: 64 });
  });
});
