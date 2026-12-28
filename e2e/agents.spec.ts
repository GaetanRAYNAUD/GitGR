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
  await expect(page.getByLabel("Commande pour Claude Code", { exact: true })).toHaveText('claude mcp add gitgr -- "C:\\Program Files\\GitGR\\GitGR.exe" mcp');
  await expect(page.getByText("Chaque dépôt est autorisé au premier appel d’un agent.")).toBeVisible();
  await page.getByRole("button", { name: "Réglages" }).click();
  await expect(page.getByRole("region", { name: "Réglages" })).toHaveCount(0);

  // Premier appel : GitGR demande ce qu'il autorise ; « Jusqu'à la fermeture » proposé, focus dessus.
  const read = await agentCall(page, "create_branch", { name: "agent/essai", checkout: false });
  const ask = page.getByRole("alertdialog", { name: "Autoriser Claude Code sur GitGR ?" });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText("Première demande : créer une branche.");
  await expect(ask.locator(".dialog-output")).toHaveText("agent/essai");
  await expect(ask.getByRole("radio", { name: "Jusqu’à la fermeture de GitGR" })).toBeFocused();
  const worktrees = ask.getByRole("checkbox", { name: "Autoriser aussi tous les worktrees, présents et à venir" });
  await expect(worktrees).not.toBeChecked();
  await expect(ask.getByRole("checkbox")).toHaveCount(1);
  await ask.getByRole("radio", { name: "Toujours" }).check();
  await worktrees.press("Space");
  await ask.getByRole("button", { name: "Autoriser", exact: true }).click();
  await expect.poll(async () => (await read())?.structuredContent?.error ?? "ok").toBe("ok");

  // Écriture faite : bandeau, branche dans la barre latérale, message regroupé avec « Annuler ».
  const banner = page.locator(".agent-banner");
  await expect(banner).toContainText("Dernière action de Claude Code dans ce dépôt : à l’instant");
  await expect(page.getByRole("treeitem", { name: /agent\/essai|essai/ }).first()).toBeVisible();
  await expect(page.getByText(/Claude Code \(GitGR\) : branche agent\/essai créée/)).toBeVisible();

  // Action destructive : confirmée ; Échap refuse.
  const del = await agentCall(page, "delete_branch", { branch: "feature/graph-rendering" });
  const confirm = page.getByRole("alertdialog", { name: "Claude Code demande une action destructive dans GitGR" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("supprimer la branche feature/graph-rendering");
  await expect(confirm.getByRole("button", { name: "Supprimer la branche" })).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Refuser" })).toBeFocused();
  // Décompte avant le refus automatique (2 min), qui avance.
  const left = confirm.locator(".dialog-countdown");
  await expect(left).toHaveText(/^Sans réponse : « Refuser » dans [12]:\d\d$/);
  const first = await left.textContent();
  await expect(left).not.toHaveText(first ?? "");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await del())?.structuredContent?.error).toBe("refused_by_user");

  // Journal : l'activité, la plus récente en haut, avec le focus ; les outils en mots.
  await banner.getByRole("button", { name: "Activité des agents" }).click();
  const log = page.getByRole("listbox", { name: "Activité des agents" });
  await expect(log).toBeFocused();
  await expect(log.getByRole("option").first()).toContainText("supprimer une branche feature/graph-rendering");
  await expect(log.getByRole("option").first()).toContainText("refusé");
  await expect(log.getByRole("option").nth(1)).toContainText("créer une branche agent/essai");
  await expect(page.getByText("avec ses worktrees", { exact: true })).toBeVisible();
  expect(await page.locator(".ag-repos").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Dépôt autorisé, accès coupé d'ici ; « Annuler » le rend.
  await page.getByRole("button", { name: "Couper l’accès des agents à GitGR" }).click();
  await expect(page.getByText("Chaque dépôt est autorisé au premier appel d’un agent.")).toBeVisible();
  await page.getByRole("button", { name: "Annuler" }).click();
  await expect(page.getByRole("button", { name: "Couper l’accès des agents à GitGR" })).toBeVisible();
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
  await expect(page.getByRole("menuitemradio", { name: "Comme le réglage général (Actions courantes)" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Lecture seule" }).click();
  const fetch = await agentCall(page, "fetch");
  const ask = page.getByRole("alertdialog", { name: "Autoriser Claude Code sur GitGR ?" });
  await ask.getByRole("radio", { name: "Toujours" }).check();
  await ask.getByRole("button", { name: "Autoriser", exact: true }).click();
  await expect.poll(async () => (await fetch())?.structuredContent?.error).toBe("not_allowed");

  // Réglages › Agents : le niveau du dépôt, modifiable dans la liste des dépôts autorisés.
  await openAgents(page);
  const picker = page.getByRole("button", { name: /Niveau d’accès des agents dans GitGR/ });
  await expect(picker).toContainText("Lecture seule");
  await picker.click();
  await page.getByRole("menuitemradio", { name: /Comme le réglage général/ }).click();
  await expect(picker).toContainText("Comme le réglage général (Actions courantes)");
  await page.getByRole("button", { name: "Réglages" }).click();

  // Confirmation en cours : l'agent annule, la fenêtre se ferme d'elle-même.
  const del = await agentCall(page, "delete_branch", { branch: "feature/graph-rendering" });
  const confirm = page.getByRole("alertdialog", { name: "Claude Code demande une action destructive dans GitGR" });
  await expect(confirm).toBeVisible();
  await page.evaluate(() => (window as unknown as { __mockMcpCancelLast: () => number }).__mockMcpCancelLast());
  await expect(confirm).toHaveCount(0);
  await expect.poll(async () => (await del())?.structuredContent?.error).toBe("cancelled");
  await expect(page.getByRole("treeitem", { name: /graph-rendering/ }).first()).toBeVisible();
});
