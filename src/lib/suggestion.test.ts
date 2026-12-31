import { describe, expect, it } from "vitest";
import type { Hunk } from "./types";
import { parseMarkdown } from "./markdown";
import { linePositions } from "./diffPos";
import { isSuggestion, linesOf, moveSuggestion, suggestionBlock } from "./suggestion";

const hunk = {
  header: "@@ -1,3 +1,4 @@",
  lines: [
    { old: 1, new: 1, text: "a" },
    { old: 2, new: null, text: "b" },
    { old: null, new: 2, text: "c\r" },
    { old: null, new: 3, text: "```d" },
    { old: 3, new: 4, text: "e" },
  ],
} as unknown as Hunk;

describe("suggestion", () => {
  it("takes the new lines of the range, without the removed ones", () => {
    const at = linePositions(hunk);
    expect(linesOf(hunk, at[3], at[0])).toEqual(["a", "c", "```d"]);
    expect(linesOf(hunk, at[2], null)).toEqual(["c"]);
  });

  it("writes the block of each forge, with a fence longer than those of the code", () => {
    expect(suggestionBlock("github", ["a"])).toBe("```suggestion\na\n```");
    expect(suggestionBlock("gitlab", ["a", "```d"])).toBe("````suggestion:-1+0\na\n```d\n````");
  });

  it("is read back by the Markdown parser", () => {
    const [block] = parseMarkdown(suggestionBlock("gitlab", ["a", "```d"]));
    expect(block).toEqual({ t: "code", lang: "suggestion:-1+0", v: "a\n```d" });
    expect(isSuggestion("suggestion:-1+0") && isSuggestion("suggestion")).toBe(true);
    expect(isSuggestion("suggestions") || isSuggestion("ts")).toBe(false);
  });

  it("keeps the tabs of the code, applied as is", () => {
    expect(parseMarkdown("a\tb\n\n```suggestion\n\tif x {\n```\n\n```go\n\ty\n```")).toEqual([
      { t: "p", c: [{ t: "text", v: "a    b" }] },
      { t: "code", lang: "suggestion", v: "\tif x {" },
      { t: "code", lang: "go", v: "    y" },
    ]);
  });

  it("follows the range: replaced when untouched, only its header once edited", () => {
    const [one, two] = [suggestionBlock("gitlab", ["b"]), suggestionBlock("gitlab", ["a", "b"])];
    expect(moveSuggestion(`Ici :\n${one}`, one, two)).toBe(`Ici :\n${two}`);
    expect(moveSuggestion("```suggestion:-0+0\nB\n```", one, two)).toBe("```suggestion:-1+0\nB\n```");
    expect(moveSuggestion("```suggestion:-4+0\nB\n```", one, two)).toBe("```suggestion:-4+0\nB\n```");
    expect(moveSuggestion("```suggestion\nB\n```", suggestionBlock("github", ["b"]), suggestionBlock("github", ["a", "b"]))).toBe("```suggestion\nB\n```");
  });

  it("tells no line from one empty line", () => {
    expect(parseMarkdown("```suggestion\n```")).toEqual([{ t: "code", lang: "suggestion", v: "", empty: true }]);
    expect(parseMarkdown("```suggestion\n\n```")).toEqual([{ t: "code", lang: "suggestion", v: "" }]);
  });
});
