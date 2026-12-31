// Serveur MCP des agents, dans la vraie app : un client MCP de test lance `gitgr mcp` (le relais
// stdio) avec le dossier de config du bac à sable, comme Claude Code le ferait.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, git, launchApp, test } from "./app";
import { McpClient } from "./mcp";

test("agent MCP : refusé avant le premier lancement, puis commit avec le profil, refus d'une suppression, annulation, push ; GitGR refermé, le relais continue", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const other = sandbox.clone("autre");
  const top = sandbox.top(mine);
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "s.txt", "s\n", "sujet non fusionné");
  git(mine, "switch", "-q", "main");

  const client = new McpClient(sandbox);
  try {
    const init = await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code", version: "1" }, capabilities: {} });
    expect((init.result?.serverInfo as { name: string }).name).toBe("gitgr");
    const tools = await client.request("tools/list");
    expect((tools.result?.tools as { name: string }[]).map((t) => t.name)).toContain("commit");
    // GitGR jamais lancé : aucun dépôt autorisé, l'agent est prié de l'ouvrir.
    expect((await client.call("status", { repo: mine })).error).toBe("app_not_running");

    const boulot = { id: "boulot", name: "Boulot", userName: "Camille Boulot", userEmail: "camille@boulot.fr", sshKey: null, rules: [], color: 1 };
    const app = await launchApp(sandbox, [mine], {
      profiles: [boulot],
      repoProfiles: { [top]: { active: "boulot", allowed: ["boulot"] } },
      settings: { agentsEnabled: true },
    });
    try {
      const { page } = app;
      sandbox.write(mine, "n.txt", "nouveau\n");
      // Premier appel : GitGR demande l'autorisation pour ce dépôt.
      const staged = client.call("stage", { repo: mine, paths: ["n.txt"] });
      const ask = page.getByRole("alertdialog", { name: "Autoriser Claude Code sur mine ?" });
      await expect(ask).toBeVisible();
      await ask.getByRole("radio", { name: "Toujours" }).check();
      await ask.getByRole("button", { name: "Autoriser", exact: true }).click();
      expect((await staged).error).toBeUndefined();

      // Commit : identité du profil du dépôt, pas la config git.
      const commit = await client.call("commit", { repo: mine, message: "ajout de n par l'agent", push: false });
      expect(commit.error).toBeUndefined();
      expect(git(mine, "log", "-1", "--format=%s|%ae")).toBe("ajout de n par l'agent|camille@boulot.fr");
      expect(commit.sha).toBe(git(mine, "rev-parse", "HEAD"));
      await expect(page.locator(".agent-banner")).toContainText("Dernière action de Claude Code dans ce dépôt");

      // Suppression d'une branche non fusionnée : confirmée dans GitGR, refusée ici.
      const del = client.call("delete_branch", { repo: mine, branch: "sujet" });
      const confirm = page.getByRole("alertdialog", { name: "Claude Code demande une action destructive dans mine" });
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText(/supprimer la branche sujet \(non (fusionnée|mergée), 1 commit\)/);
      await confirm.getByRole("button", { name: "Refuser" }).click();
      expect((await del).error).toBe("refused_by_user");
      expect(git(mine, "branch", "--list", "sujet")).toContain("sujet");

      // Annuler : le commit de l'agent (les modifications restent indexées), puis recommit et push.
      const before = git(mine, "rev-parse", "HEAD~1");
      expect((await client.call("undo", { repo: mine })).error).toBeUndefined();
      expect(git(mine, "rev-parse", "HEAD")).toBe(before);
      expect(git(mine, "diff", "--cached", "--name-only")).toBe("n.txt");
      expect((await client.call("commit", { repo: mine, message: "ajout de n, bis" })).error).toBeUndefined();
      expect((await client.call("push", { repo: mine })).error).toBeUndefined();
      expect(git(mine, "log", "-1", "--format=%s", "origin/main")).toBe("ajout de n, bis");

      // Tag : poussé seul, sans la branche ; déplacé ensuite, celui du remote n'est pas écrasé.
      const pushed = git(mine, "rev-parse", "HEAD");
      expect((await client.call("create_tag", { repo: mine, name: "v-agent" })).error).toBeUndefined();
      sandbox.commit(mine, "t.txt", "t\n", "pas encore poussé");
      expect(await client.call("push", { repo: mine, tag: "v-agent" })).toMatchObject({ pushedTag: "v-agent", remote: "origin" });
      expect(git(mine, "ls-remote", "origin", "refs/tags/v-agent")).toContain(pushed);
      expect(git(mine, "ls-remote", "origin", "refs/heads/main")).toContain(pushed);
      git(mine, "tag", "-f", "v-agent");
      expect((await client.call("push", { repo: mine, tag: "v-agent" })).error).toBe("remote_tag_differs");
      expect(git(mine, "ls-remote", "origin", "refs/tags/v-agent")).toContain(pushed);
      expect((await client.call("push", { repo: mine })).error).toBeUndefined();

      // Lecture : l'état, par GitGR.
      const status = await client.call("status", { repo: mine });
      expect(status.branch).toBe("main");
      expect(status.ahead).toBe(0);
    } finally {
      await app.close();
    }
    // GitGR refermé : le relais agit seul dans le dépôt autorisé « Toujours », avec son profil.
    await expect.poll(async () => (await client.call("status", { repo: mine })).branch).toBe("main");
    sandbox.write(mine, "ferme.txt", "sans GitGR\n");
    expect((await client.call("stage", { repo: mine, paths: ["ferme.txt"] })).staged).toEqual(["ferme.txt"]);
    expect(await client.call("commit", { repo: mine, message: "commit GitGR fermé" })).toMatchObject({ profile: { name: "Boulot" } });
    expect(git(mine, "log", "-1", "--format=%s|%ae")).toBe("commit GitGR fermé|camille@boulot.fr");
    expect((await client.call("push", { repo: mine })).error).toBeUndefined();
    expect(git(mine, "log", "-1", "--format=%s", "origin/main")).toBe("commit GitGR fermé");
    // Ce qui demande l'utilisateur ou l'interface est refusé, sans effet.
    expect((await client.call("delete_branch", { repo: mine, branch: "sujet" })).error).toBe("confirm_needs_app");
    expect(git(mine, "branch", "--list", "sujet")).toContain("sujet");
    expect((await client.call("undo", { repo: mine })).error).toBe("app_not_running");
    expect((await client.call("status", { repo: other })).error).toBe("repo_needs_app");
    // Tout est au journal que GitGR affiche ; aucun GitGR n'a été ouvert pour ça.
    const config = join(sandbox.root, "config");
    const log = readFileSync(join(config, "agents.log"), "utf8");
    expect(log).toContain("ferme.txt");
    expect(log).toContain("confirm_needs_app");
    expect(existsSync(join(config, "locks")) && readdirSync(join(config, "locks"))).toHaveLength(1);
  } finally {
    client.close();
  }
});

test("agent MCP : progression, appels en parallèle, annulation, stage par lignes, ressources, montrer dans GitGR", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const top = sandbox.top(mine);
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "s.txt", "s\n", "sujet non fusionné");
  git(mine, "switch", "-q", "main");
  sandbox.write(mine, "lignes.txt", "a\nb\nc\n");
  git(mine, "add", "lignes.txt");
  git(mine, "commit", "-q", "-m", "lignes");

  const client = new McpClient(sandbox);
  const app = await launchApp(sandbox, [mine], { settings: { agentsEnabled: true, agentRepos: [top] } });
  try {
    const { page } = app;
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} });

    // Suppression confirmée dans GitGR : pendant qu'elle attend, un status répond (en parallèle),
    // et la progression dit à l'agent ce qu'on attend.
    const del = client.send("tools/call", { name: "delete_branch", arguments: { repo: mine, branch: "sujet" }, _meta: { progressToken: "del" } });
    const confirm = page.getByRole("alertdialog", { name: "Claude Code demande une action destructive dans mine" });
    await expect(confirm).toBeVisible();
    expect((await client.call("status", { repo: mine })).branch).toBe("main");
    await expect.poll(() => client.notifications.filter((n) => n.params.progressToken === "del").map((n) => n.params.message)).toContain("Waiting for the user to confirm this action in GitGR.");
    // L'agent annule : la fenêtre se ferme, pas de réponse, la branche reste.
    client.notify("notifications/cancelled", { requestId: del.id, reason: "test" });
    await expect(confirm).toHaveCount(0);
    expect(client.answered.has(del.id)).toBe(false);
    expect(git(mine, "branch", "--list", "sujet")).toContain("sujet");

    // Stage par lignes : seule la ligne ajoutée `+2` est indexée.
    sandbox.write(mine, "lignes.txt", "a\nx\nb\nc\ny\n");
    expect((await client.call("stage_lines", { repo: mine, path: "lignes.txt", lines: ["+2"] })).error).toBeUndefined();
    expect(git(mine, "diff", "--cached", "-U0", "--", "lignes.txt")).toContain("+x");
    expect(git(mine, "diff", "--cached", "-U0", "--", "lignes.txt")).not.toContain("+y");
    expect((await client.call("stage_lines", { repo: mine, path: "lignes.txt", lines: ["+9"] })).error).toBe("line_not_changed");

    // Montrer dans GitGR : le diff du fichier s'ouvre.
    expect((await client.call("show_in_gitgr", { repo: mine, path: "lignes.txt" })).error).toBeUndefined();
    await expect(page.locator('section.diff-view[aria-label*="lignes.txt"]')).toBeVisible();

    // Ressources : l'état du dépôt, et le journal (dépôts autorisés seulement).
    const list = await client.request("resources/list");
    expect((list.result?.resources as { uri: string }[])[0].uri).toBe("gitgr://activity");
    const st = await client.request("resources/read", { uri: `gitgr://status?repo=${encodeURIComponent(mine)}` });
    const text = (st.result?.contents as { text: string }[])[0].text;
    expect(JSON.parse(text).branch).toBe("main");
    const act = await client.request("resources/read", { uri: "gitgr://activity" });
    const entries = JSON.parse((act.result?.contents as { text: string }[])[0].text).entries as { tool: string }[];
    expect(entries.map((e) => e.tool)).toContain("stage_lines");
  } finally {
    await app.close();
    client.close();
  }
});

test("agent MCP : merge en conflit résolu, branche changée pendant la question, stash", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const top = sandbox.top(mine);
  sandbox.commit(mine, "a.txt", "base\n", "base");
  git(mine, "switch", "-q", "-c", "sujet");
  sandbox.commit(mine, "a.txt", "sujet\n", "sujet");
  git(mine, "switch", "-q", "main");
  sandbox.commit(mine, "a.txt", "main\n", "main");

  const client = new McpClient(sandbox);
  const app = await launchApp(sandbox, [mine], { settings: { agentsEnabled: true, agentRepos: [top] } });
  try {
    const { page } = app;
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} });

    expect(await client.call("merge", { repo: mine, branch: "sujet" })).toMatchObject({ merged: "sujet", operation: "merge", conflicts: ["a.txt"] });
    sandbox.write(mine, "a.txt", "les deux\n");
    expect((await client.call("mark_resolved", { repo: mine, paths: ["a.txt"] })).conflicts).toEqual([]);
    expect((await client.call("commit", { repo: mine, message: "merge de sujet", push: false })).branch).toBe("main");
    expect(git(mine, "rev-list", "--parents", "-1", "HEAD").split(" ")).toHaveLength(3);

    // Reset confirmé après un changement de branche : rien n'est touché.
    const head = git(mine, "rev-parse", "main");
    const reset = client.call("reset", { repo: mine, target: "HEAD~1", mode: "hard" });
    const confirm = page.getByRole("alertdialog", { name: "Claude Code demande une action destructive dans mine" });
    await expect(confirm).toContainText("ramener main sur HEAD~1");
    git(mine, "switch", "-q", "-c", "autre");
    await confirm.getByRole("button", { name: "Reset --hard" }).click();
    expect((await reset).error).toBe("branch_changed");
    expect([git(mine, "rev-parse", "main"), git(mine, "rev-parse", "autre")]).toEqual([head, head]);

    sandbox.write(mine, "a.txt", "en cours\n");
    expect((await client.call("stash", { repo: mine, message: "à part" })).stashed).toBe("all");
    expect(git(mine, "status", "--porcelain")).toBe("");
    expect((await client.call("stash_pop", { repo: mine })).popped).toBe(true);
    expect(git(mine, "diff", "--name-only")).toBe("a.txt");
  } finally {
    await app.close();
    client.close();
  }
});

test("agent MCP : tout le groupe et les worktrees à venir autorisés d'un coup", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const other = sandbox.clone("other");
  const client = new McpClient(sandbox);
  const app = await launchApp(sandbox, [mine, other], {
    settings: { agentsEnabled: true },
    groups: [{ id: "g1", name: "Client X", repos: [sandbox.top(mine), sandbox.top(other)] }],
  });
  try {
    const { page } = app;
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} });
    const first = client.call("status", { repo: mine });
    const ask = page.getByRole("alertdialog", { name: "Autoriser Claude Code sur mine ?" });
    await ask.getByRole("radio", { name: "Toujours" }).check();
    await ask.getByRole("checkbox", { name: "Autoriser aussi l’autre dépôt du groupe « Client X »" }).check();
    await ask.getByRole("checkbox", { name: "Autoriser aussi tous les worktrees, présents et à venir" }).check();
    await ask.getByRole("button", { name: "Autoriser", exact: true }).click();
    expect((await first).error).toBeUndefined();
    expect((await client.call("status", { repo: other })).error).toBeUndefined();

    // Worktrees créés après l'autorisation, dans les deux dépôts : aucune question.
    for (const repo of [mine, other]) {
      const dir = `${repo}-essai`;
      git(repo, "worktree", "add", "-q", "-b", "essai", dir);
      expect((await client.call("status", { repo: dir })).branch).toBe("essai");
    }
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  } finally {
    await app.close();
    client.close();
  }
});

test("agent MCP : demande d'un worktree, dépôt principal autorisé avec lui", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const dir = `${mine}-essai`;
  git(mine, "worktree", "add", "-q", "-b", "essai", dir);
  const client = new McpClient(sandbox);
  const app = await launchApp(sandbox, [mine], { settings: { agentsEnabled: true } });
  try {
    const { page } = app;
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} });
    const first = client.call("status", { repo: dir });
    const ask = page.getByRole("alertdialog", { name: "Autoriser Claude Code sur mine-essai ?" });
    const main = ask.getByRole("checkbox", { name: "Autoriser aussi le dépôt principal, mine" });
    await expect(main).not.toBeChecked();
    await main.check();
    await ask.getByRole("button", { name: "Autoriser", exact: true }).click();
    expect((await first).branch).toBe("essai");
    expect((await client.call("status", { repo: mine })).branch).toBe("main");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  } finally {
    await app.close();
    client.close();
  }
});

test("agent MCP : un worktree jamais ouvert a le profil et les réglages de son dépôt principal, GitGR ouvert ou fermé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const worktree = (name: string) => {
    const dir = join(sandbox.root, name);
    git(mine, "worktree", "add", "-q", "-b", name, dir);
    return dir;
  };
  const profile = (id: string, name: string) => ({ id, name, userName: name, userEmail: `${id}@exemple.fr`, sshKey: null, rules: [], color: 1 });
  const top = sandbox.top(mine);
  const client = new McpClient(sandbox);
  const commitIn = async (dir: string) => {
    sandbox.write(dir, "n.txt", "n\n");
    expect((await client.call("stage", { repo: dir, paths: ["n.txt"] })).error).toBeUndefined();
    const done = await client.call("commit", { repo: dir, message: "depuis le worktree" });
    return [(done.profile as { name: string } | null)?.name, git(dir, "log", "-1", "--format=%ae")];
  };
  try {
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} });
    const open = worktree("wt-ouvert");
    // Hook qui refuse tout, commun aux worktrees : « Ignorer les hooks » n'est coché que dans le principal.
    writeFileSync(join(mine, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const app = await launchApp(sandbox, [mine], {
      profiles: [profile("perso", "Perso"), profile("boulot", "Boulot")],
      repoProfiles: { [top]: { active: "boulot", allowed: ["boulot"] } },
      repoUi: { [top]: { collapsed: ["tags"], hidden: [], skipHooks: true } },
      settings: { agentsEnabled: true, agentRepos: [top], agentWorktrees: [top] },
    });
    try {
      expect(await commitIn(open)).toEqual(["Boulot", "boulot@exemple.fr"]);
      // Le profil du dépôt principal change : le worktree suit.
      await app.page.locator(".profile-pill").first().click();
      await app.page.getByRole("menu").getByText("Perso · perso@exemple.fr").click();
      await expect.poll(async () => ((await client.call("profile", { repo: open })).profile as { name: string }).name).toBe("Perso");
    } finally {
      await app.close();
    }
    await expect.poll(async () => (await client.call("status", { repo: mine })).branch).toBe("main");
    expect(await commitIn(worktree("wt-ferme"))).toEqual(["Perso", "perso@exemple.fr"]);
  } finally {
    client.close();
  }
});

test("agent MCP : ce qu'un agent a fait GitGR fermé s'annule à l'ouverture, si le dépôt n'a pas bougé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const moved = sandbox.clone("moved");
  const settings = { agentsEnabled: true, agentRepos: [sandbox.top(mine), sandbox.top(moved)] };
  // GitGR réglé, mais pas lancé.
  mkdirSync(join(sandbox.root, "config"), { recursive: true });
  writeFileSync(join(sandbox.root, "config", "state.json"), JSON.stringify({ settings }));
  const client = new McpClient(sandbox);
  try {
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} });
    for (const repo of [mine, moved]) {
      sandbox.write(repo, "ferme.txt", "sans GitGR\n");
      expect((await client.call("stage", { repo, paths: ["ferme.txt"] })).error).toBeUndefined();
      expect((await client.call("commit", { repo, message: "commit GitGR fermé" })).error).toBeUndefined();
    }
  } finally {
    client.close();
  }
  sandbox.commit(moved, "apres.txt", "x\n", "fait à la main ensuite");
  const before = git(mine, "rev-parse", "HEAD~1");
  const { page, close } = await launchApp(sandbox, [moved, mine], { settings });
  try {
    const undo = page.locator(".toolbar").getByRole("button", { name: "Annuler", exact: true }).first();
    await expect(undo).toHaveAttribute("title", /commit de Claude Code/);
    await undo.click();
    await expect.poll(() => git(mine, "rev-parse", "HEAD")).toBe(before);
    // Rien de perdu : le fichier est de nouveau indexé.
    expect(git(mine, "diff", "--cached", "--name-only")).toBe("ferme.txt");
    await page.getByRole("tab", { name: /moved/ }).click();
    await expect(page.getByRole("tab", { name: /moved/ })).toHaveAttribute("aria-selected", "true");
    await expect(undo).toHaveAttribute("title", "Rien à annuler");
  } finally {
    await close();
  }
});

test("agent MCP : relire le travail d'un agent, réuni en un commit ou annulé", async ({ sandbox }) => {
  const mine = sandbox.clone("mine");
  const settings = { agentsEnabled: true, agentRepos: [sandbox.top(mine)] };
  mkdirSync(join(sandbox.root, "config"), { recursive: true });
  writeFileSync(join(sandbox.root, "config", "state.json"), JSON.stringify({ settings }));
  const start = git(mine, "rev-parse", "HEAD");
  const client = new McpClient(sandbox);
  const commit = async (n: number) => {
    sandbox.write(mine, `etape-${n}.ts`, `export const etape = ${n};\n`);
    expect((await client.call("stage", { repo: mine, paths: [`etape-${n}.ts`] })).error).toBeUndefined();
    expect((await client.call("commit", { repo: mine, message: `Étape ${n} de l'agent` })).error).toBeUndefined();
  };
  try {
    await client.request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" }, capabilities: {} });
    // Une partie GitGR fermé, le reste GitGR ouvert.
    await commit(1);
    const { page, close } = await launchApp(sandbox, [mine], { settings });
    try {
      await commit(2);
      await page.getByRole("button", { name: "Relire" }).click();
      const view = page.getByRole("region", { name: "Travail des agents à relire" });
      await expect(view).toContainText("2 commits de Claude Code sur main");
      await expect(view.getByText("etape-1.ts").first()).toBeVisible();
      await expect(view.getByText("etape-2.ts").first()).toBeVisible();
      if (process.env.CAPTURE) await page.screenshot({ path: `${process.env.CAPTURE}-1.png` });

      await view.getByRole("button", { name: "Réunir…" }).click();
      await page.getByRole("dialog").getByRole("textbox").fill("Deux étapes");
      await page.keyboard.press("Enter");
      await expect(view).toContainText("Rien à relire");
      expect(git(mine, "log", "-1", "--format=%s|%P")).toBe(`Deux étapes|${start}`);

      // Le suivant, annulé : la branche recule, le commit réuni reste.
      await commit(3);
      await expect(view).toContainText("1 commit de Claude Code sur main");
      await view.getByRole("button", { name: "Retirer le commit" }).click();
      await expect(view).toContainText("Rien à relire");
      expect(git(mine, "log", "-1", "--format=%s")).toBe("Deux étapes");
    } finally {
      await close();
    }
  } finally {
    client.close();
  }
});
