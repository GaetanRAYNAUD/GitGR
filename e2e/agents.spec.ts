import { expect, test, type Page } from "@playwright/test";
import { openNextRepo } from "./fixtures";

// Agents (serveur MCP) : `__mockMcpCall` passe un appel d'outil à l'interface, comme le backend
// (cf. src/lib/api.ts) ; la promesse rend le résultat MCP.

const REPO = "C:/Users/demo/Projects/GitGR";

async function openAgents(page: Page) {
  await page.getByRole("button", { name: "Réglages" }).click();
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Agents" }).click();
}

/** Lance un appel d'agent sans l'attendre ; renvoie de quoi lire son résultat. */
async function agentCall(page: Page, tool: string, args: Record<string, unknown> = {}) {
  await page.evaluate(
    ([tool, args]) => {
      const w = window as unknown as { __mockMcpCall: (c: string, t: string, a: unknown) => Promise<unknown>; __lastAgentResult?: unknown };
      w.__lastAgentResult = undefined;
      void w.__mockMcpCall("Claude Code", tool as string, args).then((r) => (w.__lastAgentResult = r));
    },
    [tool, { repo: REPO, ...args }] as const,
  );
  return () => page.evaluate(() => (window as unknown as { __lastAgentResult?: { structuredContent?: { error?: string } } }).__lastAgentResult);
}

test("agents : activés dans les réglages, dépôt autorisé au premier appel, bandeau, journal", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");

  // Désactivés par défaut : l'appel est refusé.
  const off = await agentCall(page, "status");
  await expect.poll(async () => (await off())?.structuredContent?.error).toBe("disabled");

  await openAgents(page);
  await expect(page.getByText("Chaque dépôt est autorisé au premier appel d’un agent.")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Autoriser les agents (serveur MCP)" }).check();
  await expect(page.getByRole("radio", { name: "Actions courantes" })).toBeChecked();
  await expect(page.getByLabel("Consigne pour l’agent", { exact: true })).toContainText("utilise les outils du serveur MCP gitgr");
  await expect(page.getByLabel("Claude Code", { exact: true })).toHaveText('claude mcp add gitgr -- "C:\\Program Files\\GitGR\\GitGR.exe" mcp');
  await expect(page.getByText("Chaque dépôt est autorisé au premier appel d’un agent.")).toBeVisible();
  await page.getByRole("button", { name: "Réglages" }).click();
  await expect(page.getByRole("region", { name: "Réglages" })).toHaveCount(0);

  // Premier appel : GitGR demande ; focus sur « Refuser ».
  const read = await agentCall(page, "create_branch", { name: "agent/essai", checkout: false });
  const ask = page.getByRole("alertdialog", { name: "Autoriser Claude Code sur GitGR ?" });
  await expect(ask).toBeVisible();
  await expect(ask.getByRole("button", { name: "Refuser" })).toBeFocused();
  await ask.getByRole("button", { name: "Toujours autoriser" }).click();
  await expect.poll(async () => (await read())?.structuredContent?.error ?? "ok").toBe("ok");

  // Écriture faite : bandeau, branche dans la barre latérale, message regroupé avec « Annuler ».
  const banner = page.locator(".agent-banner");
  await expect(banner).toContainText("Claude Code travaille dans ce dépôt");
  await expect(page.getByRole("treeitem", { name: /agent\/essai|essai/ }).first()).toBeVisible();
  await expect(page.getByText(/Claude Code \(GitGR\) : branche agent\/essai créée/)).toBeVisible();

  // Action destructive : confirmée ; Échap refuse.
  const del = await agentCall(page, "delete_branch", { branch: "feature/graph-rendering" });
  const confirm = page.getByRole("alertdialog", { name: /Claude Code veut supprimer la branche feature\/graph-rendering/ });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Refuser" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await del())?.structuredContent?.error).toBe("refused_by_user");

  // Journal : l'activité, la plus récente en haut.
  await banner.getByRole("button", { name: "Activité des agents" }).click();
  const log = page.getByRole("listbox", { name: "Activité des agents" });
  await expect(log.getByRole("option").first()).toContainText("delete_branch feature/graph-rendering");
  await expect(log.getByRole("option").first()).toContainText("refusé");
  await expect(log.getByRole("option").nth(1)).toContainText("create_branch agent/essai");
  // Dépôt autorisé, accès coupé d'ici.
  await page.getByRole("button", { name: "Couper l’accès des agents à GitGR" }).click();
  await expect(page.getByText("Chaque dépôt est autorisé au premier appel d’un agent.")).toBeVisible();
});

test("agents : niveau propre au dépôt (menu de l'onglet), annulation par l'agent", async ({ page }) => {
  await page.goto("/");
  await openNextRepo(page, "GitGR");
  await openAgents(page);
  await page.getByRole("checkbox", { name: "Autoriser les agents (serveur MCP)" }).check();
  await page.getByRole("button", { name: "Réglages" }).click();

  // Menu de l'onglet › Agents › Lecture seule : l'écriture est refusée dans ce dépôt.
  await page.getByRole("tab", { name: /GitGR/ }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Agents" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Niveau général (Actions courantes)" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Lecture seule" }).click();
  const fetch = await agentCall(page, "fetch");
  await page.getByRole("alertdialog", { name: "Autoriser Claude Code sur GitGR ?" }).getByRole("button", { name: "Toujours autoriser" }).click();
  await expect.poll(async () => (await fetch())?.structuredContent?.error).toBe("not_allowed");

  // Réglages › Agents : le niveau du dépôt, modifiable dans la liste des dépôts autorisés.
  await openAgents(page);
  const picker = page.getByRole("button", { name: /Niveau d’accès des agents dans GitGR/ });
  await expect(picker).toContainText("Lecture seule");
  await picker.click();
  await page.getByRole("menuitemradio", { name: /Niveau général/ }).click();
  await expect(picker).toContainText("Niveau général (Actions courantes)");
  await page.getByRole("button", { name: "Réglages" }).click();

  // Confirmation en cours : l'agent annule, la fenêtre se ferme d'elle-même.
  const del = await agentCall(page, "delete_branch", { branch: "feature/graph-rendering" });
  const confirm = page.getByRole("alertdialog", { name: /Claude Code veut supprimer la branche/ });
  await expect(confirm).toBeVisible();
  await page.evaluate(() => (window as unknown as { __mockMcpCancelLast: () => number }).__mockMcpCancelLast());
  await expect(confirm).toHaveCount(0);
  await expect.poll(async () => (await del())?.structuredContent?.error).toBe("cancelled");
  await expect(page.getByRole("treeitem", { name: /graph-rendering/ }).first()).toBeVisible();
});
