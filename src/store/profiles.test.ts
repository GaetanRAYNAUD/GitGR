import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { Profile } from "../lib/types";
import { REPO_A, REPO_B, REPO_C } from "../test/utils";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { useGraph } from "./graph";
import { useOps } from "./ops";
import { activeProfile, useProfiles } from "./profiles";

const s = () => useProfiles.getState();

function profile(id: string, rules: string[] = []): Profile {
  return { id, name: id.toUpperCase(), userName: `Nom ${id}`, userEmail: `${id}@exemple.fr`, sshKey: null, rules, color: 0 };
}

/** Répond à la prochaine fenêtre de choix. */
async function answer(id: string | null) {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  useDialogs.getState().answer(id);
}

describe("store : profils", () => {
  it("enregistre les profils et les recharge au démarrage", async () => {
    await useApp.getState().init();
    expect(await s().save([profile("perso"), profile("boulot")])).toBe(true);
    useProfiles.setState({ profiles: [] });
    await useApp.getState().init();
    expect(s().profiles.map((p) => p.id)).toEqual(["perso", "boulot"]);
    expect(s().home).toBe("C:/Users/demo");
  });

  it("choisit le profil d'après l'hôte du remote à l'ouverture, une seule fois", async () => {
    await useApp.getState().init();
    await s().save([profile("perso", ["github.com"]), profile("boulot", ["gitlab.exemple.fr"])]);
    await useApp.getState().openPath(REPO_A);
    await vi.waitFor(() => expect(activeProfile(REPO_A)?.id).toBe("boulot"));
    expect(s().repoProfiles[REPO_A]).toEqual({ active: "boulot", allowed: ["boulot"] });
    await vi.waitFor(() => expect(useApp.getState().notice?.text).toMatch(/BOULOT/));

    // Un choix explicite (aucun profil) est respecté ensuite.
    await s().setActive(REPO_A, null);
    await useApp.getState().refreshSummary(REPO_A);
    expect(activeProfile(REPO_A)).toBeNull();
    expect(s().repoProfiles[REPO_A].allowed).toEqual(["boulot"]);
  });

  it("une règle ajoutée après coup sert aux dépôts ouverts sans profil", async () => {
    await useApp.getState().init();
    await useApp.getState().openPath(REPO_B);
    await useApp.getState().refreshSummary(REPO_B);
    expect(s().repoProfiles[REPO_B]).toBeUndefined();
    await s().save([profile("boulot", ["~/work/*"])]);
    expect(activeProfile(REPO_B)?.id).toBe("boulot");
  });

  it("worktree : suit son dépôt principal, jusqu'à un choix à lui", async () => {
    const wt = `${REPO_A}-sujet`;
    const following = (id: string) => ({ active: id, allowed: [id], follows: REPO_A });
    useProfiles.setState({ profiles: [profile("perso"), profile("boulot")], repoProfiles: {} });
    vi.spyOn(api, "adoptRepo").mockResolvedValueOnce({ rule: false, profiles: { [wt]: following("perso") }, ui: null });
    const save = vi.spyOn(api, "setRepoProfiles");
    save.mockImplementationOnce(async (path, b) => ({ [path]: b, [wt]: following("boulot") }));
    useApp.setState({ notice: null });
    await s().adopt(wt);
    expect(activeProfile(wt)?.id).toBe("perso");
    // Repris du dépôt principal, pas d'une règle : rien à dire.
    expect(useApp.getState().notice).toBeNull();
    await s().setActive(REPO_A, "boulot");
    expect(activeProfile(wt)?.id).toBe("boulot");
    await s().setActive(wt, "perso");
    expect(save).toHaveBeenLastCalledWith(wt, { active: "perso", allowed: ["boulot", "perso"] });
    expect(s().repoProfiles[wt].follows).toBeUndefined();
  });

  it("worktree : suit les réglages de son dépôt principal, sans toucher à son affichage", async () => {
    const wt = `${REPO_A}-reglages`;
    const options = { autoStash: false, skipHooks: true, pushAfterCommit: true };
    useProfiles.setState({ profiles: [], repoProfiles: {} });
    useApp.setState({ repoUi: { [wt]: { collapsed: ["local"], hidden: ["ci"] } } });
    const adopt = vi.spyOn(api, "adoptRepo").mockResolvedValue({ rule: false, profiles: {}, ui: { collapsed: ["tags"], hidden: [], ...options } });
    await s().adopt(wt);
    await s().adopt(wt);
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(useApp.getState().repoUi[wt]).toEqual({ collapsed: ["local"], hidden: ["ci"], ...options });
    vi.spyOn(api, "setRepoUi").mockResolvedValueOnce({ [wt]: { collapsed: [], hidden: [], ...options, autoStash: true } });
    useApp.getState().setRepoUi(REPO_A, { collapsed: [], hidden: [], autoStash: true });
    await vi.waitFor(() => expect(useApp.getState().repoUi[wt].autoStash).toBe(true));
    expect(useApp.getState().repoUi[wt].collapsed).toEqual(["local"]);
    vi.spyOn(api, "setRepoUi").mockResolvedValueOnce({ [wt]: { collapsed: [], hidden: [], ...options, autoStash: false } });
    useApp.getState().setRepoHeight(REPO_A, "h:local", 120);
    await vi.waitFor(() => expect(useApp.getState().repoUi[wt].autoStash).toBe(false));
  });

  it("changer de profil l'associe au dépôt ; dissocier retire aussi le profil actif", async () => {
    await s().save([profile("perso"), profile("boulot")]);
    await s().setActive(REPO_A, "perso");
    await s().setActive(REPO_A, "boulot");
    expect(s().repoProfiles[REPO_A]).toEqual({ active: "boulot", allowed: ["perso", "boulot"] });
    await s().dissociate(REPO_A, "boulot");
    expect(s().repoProfiles[REPO_A]).toEqual({ active: null, allowed: ["perso"] });
    const saved = await api.getState();
    expect(saved.repoProfiles?.[REPO_A]).toEqual({ active: null, allowed: ["perso"] });
  });

  it("supprimer un profil le retire des dépôts", async () => {
    await s().save([profile("perso"), profile("boulot")]);
    await s().setActive(REPO_A, "perso");
    await s().save([profile("boulot")]);
    expect(s().repoProfiles[REPO_A]).toEqual({ active: null, allowed: [] });
  });

  it("profil d'un remote : choisi, aucun, puis de nouveau automatique", async () => {
    await s().save([profile("perso"), profile("boulot")]);
    await s().setActive(REPO_A, "perso");
    expect(await s().setRemoteProfile(REPO_A, "origin", "boulot")).toBe(true);
    await s().setRemoteProfile(REPO_A, "client", null);
    // Le profil du dépôt et ses profils associés ne changent pas.
    expect(s().repoProfiles[REPO_A]).toEqual({ active: "perso", allowed: ["perso"], remotes: { origin: "boulot", client: null } });
    expect((await api.getState()).repoProfiles?.[REPO_A].remotes).toEqual({ origin: "boulot", client: null });

    // Changer le profil du dépôt garde les choix des remotes.
    await s().setActive(REPO_A, "boulot");
    expect(s().repoProfiles[REPO_A].remotes).toEqual({ origin: "boulot", client: null });

    // Profil supprimé : son remote retrouve le choix automatique ; « aucun » reste.
    await s().save([profile("perso")]);
    expect(s().repoProfiles[REPO_A]).toEqual({ active: null, allowed: ["perso"], remotes: { client: null } });

    await s().setRemoteProfile(REPO_A, "client", undefined);
    expect(s().repoProfiles[REPO_A].remotes).toEqual({});
  });

  it("revenir à l'automatique sur un dépôt sans profil choisi n'enregistre rien", async () => {
    const spy = vi.spyOn(api, "setRepoProfiles");
    expect(await s().setRemoteProfile(REPO_A, "origin", undefined)).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    expect(s().repoProfiles[REPO_A]).toBeUndefined();
  });

  it("un choix de remote refusé par le backend est annulé", async () => {
    await s().save([profile("perso")]);
    await s().setActive(REPO_A, "perso");
    vi.spyOn(api, "setRepoProfiles").mockRejectedValueOnce("disque plein");
    expect(await s().setRemoteProfile(REPO_A, "origin", "perso")).toBe(false);
    expect(s().repoProfiles[REPO_A]).toEqual({ active: "perso", allowed: ["perso"] });
    expect(useApp.getState().error).toBe("disque plein");
  });

  it("garde-fou : propose le profil qui correspond au remote, et retient « garder »", async () => {
    await useApp.getState().openPath(REPO_A);
    await useApp.getState().refreshSummary(REPO_A);
    await s().save([profile("perso", ["github.com"]), profile("boulot", ["gitlab.exemple.fr"])]);
    await s().setActive(REPO_A, "perso");

    // Annuler : on ne fait rien.
    let ok = s().confirmIdentity(REPO_A);
    await answer(null);
    expect(await ok).toBe(false);

    // Passer au bon profil.
    ok = s().confirmIdentity(REPO_A);
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    expect(useDialogs.getState().current?.request.title).toBe("Profil inattendu pour ce remote");
    await answer("switch");
    expect(await ok).toBe(true);
    expect(activeProfile(REPO_A)?.id).toBe("boulot");
    expect(await s().confirmIdentity(REPO_A)).toBe(true);

    // Garder : plus de question pour ce profil pendant la session.
    await s().setActive(REPO_A, "perso");
    ok = s().confirmIdentity(REPO_A);
    await answer("keep");
    expect(await ok).toBe(true);
    expect(await s().confirmIdentity(REPO_A)).toBe(true);
    expect(useDialogs.getState().current).toBeNull();
  });

  it("garde-fou demandé par un agent : affiché même si un autre onglet est ouvert", async () => {
    await useApp.getState().openPath(REPO_A);
    await useApp.getState().refreshSummary(REPO_A);
    await s().save([profile("perso", ["github.com"]), profile("boulot", ["gitlab.exemple.fr"])]);
    await s().setActive(REPO_A, "perso");
    await useApp.getState().openPath(REPO_B);
    const found = (await s().mismatch(REPO_A))!;
    expect([found.active.id, found.other.id]).toEqual(["perso", "boulot"]);
    const own = s().askIdentity(REPO_A, found);
    expect(useDialogs.getState().current).toBeNull();
    const agent = s().askIdentity(REPO_A, found, true);
    expect(useDialogs.getState().current).not.toBeNull();
    useDialogs.getState().answer(null);
    expect(await agent).toBe(false);
    useApp.getState().activate(REPO_A);
    await answer(null);
    expect(await own).toBe(false);
  });

  it("garde-fou : pas de question si le profil du dépôt est celui d'un autre remote", async () => {
    // REPO_C : origin sur gitlab.exemple.fr, client sur gitlab.client.fr.
    await useApp.getState().openPath(REPO_C);
    await useApp.getState().refreshSummary(REPO_C);
    await useGraph.getState().refresh(REPO_C);
    await s().save([profile("entreprise", ["gitlab.exemple.fr"]), profile("client", ["gitlab.client.fr"]), profile("perso", ["github.com"])]);
    await s().setActive(REPO_C, "client");
    expect(await s().confirmIdentity(REPO_C)).toBe(true);
    expect(useDialogs.getState().current).toBeNull();

    // Un profil qui ne correspond à aucun remote est toujours signalé.
    await s().setActive(REPO_C, "perso");
    const ok = s().confirmIdentity(REPO_C);
    await answer("keep");
    expect(await ok).toBe(true);
  });

  it("le push demande confirmation d'abord ; annulé, rien n'est poussé", async () => {
    await useApp.getState().openPath(REPO_A);
    await useApp.getState().refreshSummary(REPO_A);
    await s().save([profile("perso", ["github.com"]), profile("boulot", ["gitlab.exemple.fr"])]);
    await s().setActive(REPO_A, "perso");
    const push = vi.spyOn(api, "push");
    const done = useOps.getState().push(REPO_A);
    await answer(null);
    expect(await done).toBe(false);
    expect(push).not.toHaveBeenCalled();
    push.mockRestore();
  });

  it("écrit l'identité du profil actif dans .git/config", async () => {
    await s().save([profile("perso")]);
    await s().setActive(REPO_A, "perso");
    const apply = vi.spyOn(api, "applyIdentity");
    await s().applyIdentity(REPO_A);
    expect(apply).toHaveBeenCalledWith(REPO_A);
    apply.mockRestore();
  });

  it("oublier un dépôt oublie ses profils", async () => {
    await useApp.getState().openPath(REPO_A);
    await s().save([profile("perso")]);
    await s().setActive(REPO_A, "perso");
    await useApp.getState().forget(REPO_A);
    expect(s().repoProfiles[REPO_A]).toBeUndefined();
    expect((await api.getState()).repoProfiles?.[REPO_A]).toBeUndefined();
  });

  it("la page se ferme en changeant d'onglet", async () => {
    await useApp.getState().openPath(REPO_A);
    s().openPage("perso");
    expect(s().pageOpen).toBe(true);
    useApp.getState().activate(REPO_A);
    expect(s().pageOpen).toBe(false);
  });
});

describe("store : comptes providers", () => {
  it("connecte un compte au profil, puis le recharge au démarrage", async () => {
    await useApp.getState().init();
    await s().save([profile("perso"), profile("boulot")]);
    const account = await s().connectAccount("boulot", "gitlab", "gitlab.exemple.fr", "glpat-demo");
    expect(account).toEqual({ id: "gitlab|https://gitlab.exemple.fr|camille.dupont", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille.dupont", name: null });
    expect(s().profiles.map((p) => p.accounts ?? [])).toEqual([[], [account]]);
    // Jamais de token dans l'état.
    expect(JSON.stringify(s().profiles)).not.toContain("glpat");

    useProfiles.setState({ profiles: [] });
    await useApp.getState().init();
    expect(s().profiles[1].accounts).toEqual([account]);
    await expect(api.checkAccount(account.id)).resolves.toEqual(account);
  });

  it("un second compte sur la même instance remplace le premier ; une autre instance s'ajoute", async () => {
    await useApp.getState().init();
    await s().save([profile("perso")]);
    await s().connectAccount("perso", "github", "", "ghp-demo");
    await s().connectAccount("perso", "gitlab", "", "glpat-demo");
    await s().connectAccount("perso", "github", "https://github.com/", "as:autre");
    expect(s().profiles[0].accounts?.map((a) => `${a.kind}:${a.login}`)).toEqual(["gitlab:camille.dupont", "github:autre"]);
  });

  it("un token ou une adresse refusés ne changent rien", async () => {
    await useApp.getState().init();
    await s().save([profile("perso")]);
    await expect(s().connectAccount("perso", "github", "", "bad-token")).rejects.toBe("token_invalid");
    await expect(s().connectAccount("perso", "gitlab", "ssh://gitlab.exemple.fr", "glpat-demo")).rejects.toBe("invalid_instance_url");
    await expect(s().connectAccount("perso", "gitlab", "gitlab.injoignable.fr", "glpat-demo")).rejects.toBe("provider_unreachable");
    await expect(s().connectAccount("absent", "github", "", "ghp-demo")).rejects.toBe("no_profile");
    expect(s().profiles[0].accounts ?? []).toEqual([]);
    expect(useApp.getState().error).toBeNull();
  });

  it("déconnecte un compte", async () => {
    await useApp.getState().init();
    await s().save([profile("perso")]);
    const account = await s().connectAccount("perso", "github", "", "ghp-demo");
    expect(await s().disconnectAccount("perso", account.id)).toBe(true);
    expect(s().profiles[0].accounts).toEqual([]);
    await expect(api.checkAccount(account.id)).rejects.toBe("account_not_found");
  });
});
