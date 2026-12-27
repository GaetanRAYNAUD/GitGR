import { describe, expect, it } from "vitest";
import { actionText, safeRelative, toolLabel } from "./agents";

// Règles, messages et journal : tests de src-tauri/src/agent_rules.rs.
describe("outils des agents", () => {
  it("refuse les chemins qui sortent du dépôt", () => {
    expect(safeRelative("src/a.ts")).toBe(true);
    expect(safeRelative("../a")).toBe(false);
    expect(safeRelative("a/../../b")).toBe(false);
    expect(safeRelative("/etc/passwd")).toBe(false);
    expect(safeRelative("C:\\Windows")).toBe(false);
  });

  it("une entrée du journal en mots : l'outil traduit, ses arguments à part", () => {
    expect(actionText("create_branch", "create_branch agent/x").rest).toBe("agent/x");
    expect(actionText("fetch", "fetch").rest).toBe("");
    expect(actionText("create_branch", "create_branch agent/x").label).not.toBe("create_branch");
    expect(toolLabel("outil_inconnu")).toBe("outil_inconnu");
  });
});
