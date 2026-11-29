import { describe, expect, it } from "vitest";
import i18n from "../i18n";
import { bisectAmbiguous, bisectFound, markLabel, needText, verdictHint, verdictLabel, verdictMenu } from "./bisectWords";

const t = i18n.t;
const terms = { old: "lent", new: "rapide" };

describe("libellés du bisect", () => {
  it("bon / mauvais sans termes choisis", () => {
    expect(verdictLabel(t, null, "good")).toBe("Bon");
    expect(verdictMenu(t, null, "bad")).toBe("Bisect : marquer comme mauvais");
    expect(markLabel(t, null, "firstBad")).toBe("premier mauvais");
    expect(needText(t, null, true)).toContain("marquez un commit bon");
  });

  it("les termes choisis à la place de bon / mauvais", () => {
    expect(verdictLabel(t, terms, "good")).toBe("lent");
    expect(verdictLabel(t, terms, "bad")).toBe("rapide");
    expect(verdictHint(t, terms, "bad", "abc1234")).toBe("Marquer abc1234 comme « rapide »");
    expect(verdictMenu(t, terms, "good")).toBe("Bisect : marquer comme « lent »");
    expect(markLabel(t, terms, "good")).toBe("lent");
    expect(markLabel(t, terms, "firstBad")).toBe("premier « rapide »");
    // « à tester » et « passé » ne dépendent pas des termes.
    expect(markLabel(t, terms, "current")).toBe("à tester");
    expect(needText(t, terms, true)).toContain("« lent »");
    expect(needText(t, terms, false)).toContain("« rapide »");
    expect(bisectFound(t, terms, "0123456789abcdef")).toBe("Bisect terminé : 0123456 est le premier commit « rapide ».");
    expect(bisectAmbiguous(t, terms, ["0123456789", "abcdef0123"])).toContain("0123456, abcdef0");
  });
});
