import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { api } from "../lib/api";
import type { Submodule } from "../lib/types";
import { submoduleState } from "../components/graph/SubmodulesSection";
import { useApp } from "./app";
import { outdated, subDir, useSubmodules } from "./submodules";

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
    expect(submoduleState(t, sub({ state: "moved", ahead: 2, behind: 0 }))).toBe("2 commits en avance sur le parent");
    expect(submoduleState(t, sub({ state: "moved", ahead: 0, behind: 1 }))).toBe("1 commit en retard sur le parent");
    expect(submoduleState(t, sub({ state: "moved", ahead: 1, behind: 1, dirty: true }))).toBe("sur un autre commit que celui du parent, modifications en cours");
    expect(submoduleState(t, sub({ dirty: true }))).toBe("modifications en cours");
  });

  it("dossier d'un submodule", () => {
    expect(subDir("C:/p/GitGR/", "libs/x")).toBe("C:/p/GitGR/libs/x");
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
