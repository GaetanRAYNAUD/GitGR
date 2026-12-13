import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { api } from "../lib/api";
import type { Submodule } from "../lib/types";
import { submoduleState } from "../components/graph/SubmodulesSection";
import { useApp } from "./app";
import { ancestors, outdated, relativeTo, subDir, useSubmodules } from "./submodules";
import { useProfiles } from "./profiles";

const sub = (over: Partial<Submodule>): Submodule => ({
  path: "libs/x",
  name: "libs/x",
  url: "https://exemple.fr/x.git",
  recorded: "a".repeat(40),
  head: "a".repeat(40),
  state: "ok",
  dirty: false,
  ahead: null,
  behind: null,
  depth: 0,
  parent: null,
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
  useSubmodules.setState({ lists: {}, seen: {}, stale: {}, dismissed: {}, parents: {} });
});

describe("submodules", () => {
  it("état en toutes lettres", () => {
    const t = i18n.getFixedT("fr");
    expect(submoduleState(t, sub({}))).toBe("à jour");
    expect(submoduleState(t, sub({ state: "uninit", head: null }))).toBe("pas initialisé");
    expect(submoduleState(t, sub({ state: "moved", ahead: 2, behind: 0 }))).toBe("2 commits de plus que le commit enregistré par le parent");
    expect(submoduleState(t, sub({ state: "moved", ahead: 0, behind: 1 }))).toBe("1 commit de moins que le commit enregistré par le parent");
    expect(submoduleState(t, sub({ state: "moved", ahead: 1, behind: 1, dirty: true }))).toBe("sur un autre commit que celui enregistré par le parent, modifications en cours");
    expect(submoduleState(t, sub({ dirty: true }))).toBe("modifications en cours");
  });

  it("dossier d'un submodule", () => {
    expect(subDir("C:/p/GitGR/", "libs/x")).toBe("C:/p/GitGR/libs/x");
  });

  it("fil d'Ariane : dépôts parents du plus haut au plus proche, noms relatifs", () => {
    const parents = { "/g/a/b/c": "/g/a/b", "/g/a/b": "/g", "/g": null };
    expect(ancestors(parents, "/g/a/b/c")).toEqual(["/g", "/g/a/b"]);
    expect(ancestors(parents, "/g")).toEqual([]);
    // Boucle (ne devrait pas arriver) : coupée.
    expect(ancestors({ x: "y", y: "x" }, "x")).toEqual(["y"]);
    expect(relativeTo("C:\\p\\GitGR", "C:/p/GitGR/libs/moteur")).toBe("libs/moteur");
    expect(relativeTo("/ailleurs", "/p/x")).toBe("x");
  });

  it("première ouverture d'un submodule : couleur et profil du parent, onglet juste après lui", async () => {
    const parent = "/p/GitGR";
    const dir = "/p/GitGR/libs/x";
    useApp.setState({ repos: [{ path: parent, name: "GitGR", lastOpened: 0, color: "teal" }], tabs: [parent, "/autre"], groups: [] });
    useProfiles.setState({ repoProfiles: { [parent]: { active: "client", allowed: ["client"] } } });
    vi.spyOn(api, "openRepo").mockResolvedValue({ path: dir, name: "x", lastOpened: 1 });
    vi.spyOn(api, "setRepoColor").mockResolvedValue(undefined as never);
    const active = vi.spyOn(useProfiles.getState(), "setActive").mockResolvedValue(true);
    vi.spyOn(useApp.getState(), "refreshSummary").mockResolvedValue();
    await useSubmodules.getState().open(parent, "libs/x");
    expect(useApp.getState().tabs).toEqual([parent, dir, "/autre"]);
    expect(useApp.getState().repos.find((r) => r.path === dir)?.color).toBe("teal");
    expect(active).toHaveBeenCalledWith(dir, "client");
    expect(useSubmodules.getState().parents[dir]).toBe(parent);
    // Déjà connu (rouvert) : rien n'est imposé.
    active.mockClear();
    useApp.setState({ tabs: [parent] });
    await useSubmodules.getState().open(parent, "libs/x");
    expect(active).not.toHaveBeenCalled();
  });

  it("bandeau : pas initialisés, et décalés par une opération du dépôt (pas par l'utilisateur)", async () => {
    const path = "/r";
    const before = [sub({ path: "a" }), sub({ path: "b", state: "uninit", head: null }), sub({ path: "c", state: "moved", head: "c".repeat(40) })];
    const spy = vi.spyOn(api, "listSubmodules").mockResolvedValue(before);
    await useSubmodules.getState().load(path);
    // Décalé dès le départ (par l'utilisateur) : pas signalé.
    expect(outdated(useSubmodules.getState().lists[path]!, useSubmodules.getState().stale[path]!).map((s) => s.path)).toEqual(["b"]);
    // Un pull change le commit enregistré de « a » ; le submodule reste où il était.
    spy.mockResolvedValue([sub({ path: "a", recorded: "d".repeat(40), state: "moved" }), before[1], before[2]]);
    useSubmodules.getState().dismiss(path);
    await useSubmodules.getState().load(path);
    const s = useSubmodules.getState();
    expect(outdated(s.lists[path]!, s.stale[path]!).map((x) => x.path)).toEqual(["a", "b"]);
    expect(s.dismissed[path]).toBe(false);
  });

  it("réglage : mise à jour d'office des submodules laissés en retard", async () => {
    const path = "/r2";
    useApp.setState({ settings: { ...useApp.getState().settings, autoUpdateSubmodules: true } });
    const spy = vi.spyOn(api, "listSubmodules").mockResolvedValue([sub({ path: "a" })]);
    const update = vi.spyOn(api, "updateSubmodules").mockResolvedValue();
    await useSubmodules.getState().load(path);
    spy.mockResolvedValue([sub({ path: "a", recorded: "d".repeat(40), state: "moved" })]);
    await useSubmodules.getState().load(path);
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(path, ["a"], false));
    useApp.setState({ settings: { ...useApp.getState().settings, autoUpdateSubmodules: false } });
  });
});
