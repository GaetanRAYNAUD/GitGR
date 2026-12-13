import { describe, expect, it } from "vitest";
import i18n from "../i18n";
import { FEEDBACK_REPO, feedbackAccounts, feedbackIssueUrl, feedbackTemplate } from "./feedback";
import type { Profile } from "./types";

const env = { version: "1.2.3", install: "nsis" as const, system: { os: "Windows 11 Pro (10.0.22631) [64-bit]", arch: "x86_64" }, git: "2.47.1" };

describe("modèles « Signaler un bug » / « Proposer une amélioration »", () => {
  it("bug : sections à remplir et environnement, rien d'autre", () => {
    const tpl = feedbackTemplate(i18n.t, "bug", env);
    expect(tpl.labels).toEqual(["bug"]);
    expect(tpl.title).toBe("");
    expect(tpl.body).toContain("## Étapes pour reproduire");
    expect(tpl.body).toContain("- GitGR : 1.2.3 (nsis)");
    expect(tpl.body).toContain("- Système : Windows 11 Pro (10.0.22631) [64-bit] (x86_64)");
    expect(tpl.body).toContain("- Git : 2.47.1");
  });

  it("bug : informations manquantes dites comme telles, build de développement nommé", () => {
    const tpl = feedbackTemplate(i18n.t, "bug", { version: "1.2.3", install: "none", system: null, git: null });
    expect(tpl.body).toContain("- GitGR : 1.2.3 (développement)");
    expect(tpl.body).toContain("- Système : inconnu");
    expect(tpl.body).toContain("- Git : inconnu");
  });

  it("idée : le besoin et la proposition, sans environnement", () => {
    const tpl = feedbackTemplate(i18n.t, "idea", env);
    expect(tpl.labels).toEqual(["enhancement"]);
    expect(tpl.body).toContain("## Le besoin");
    expect(tpl.body).not.toContain("GitGR :");
  });

  it("page de GitHub déjà remplie", () => {
    const url = new URL(feedbackIssueUrl({ title: "Crash & plus", body: "## A\n1. b", labels: ["bug"] }));
    expect(url.origin + url.pathname).toBe(`https://github.com/${FEEDBACK_REPO}/issues/new`);
    expect(url.searchParams.get("title")).toBe("Crash & plus");
    expect(url.searchParams.get("body")).toBe("## A\n1. b");
    expect(url.searchParams.get("labels")).toBe("bug");
  });

  it("seuls les comptes github.com peuvent créer l'issue, chacun une fois", () => {
    const gh = { id: "github|https://github.com|demo", kind: "github" as const, url: "https://github.com", login: "demo", name: null };
    const ghe = { id: "github|https://ghe.exemple.fr|demo", kind: "github" as const, url: "https://ghe.exemple.fr", login: "demo", name: null };
    const gl = { id: "gitlab|https://gitlab.com|demo", kind: "gitlab" as const, url: "https://gitlab.com", login: "demo", name: null };
    const profile = (id: string, accounts: Profile["accounts"]) => ({ id, name: id, userName: "D", userEmail: "d@x.fr", sshKey: null, rules: [], color: 1, accounts }) as Profile;
    expect(feedbackAccounts([profile("a", [gh, ghe, gl]), profile("b", [gh])])).toEqual([gh]);
  });
});
