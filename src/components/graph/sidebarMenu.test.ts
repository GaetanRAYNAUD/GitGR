import { beforeEach, describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { useApp } from "../../store/app";
import { applyToGroupItem, withSections } from "./sidebarMenu";

const t = ((k: string) => k) as unknown as TFunction;
const run = (path: string) => {
  const item = applyToGroupItem(t, path);
  if (!item || !("onClick" in item) || !item.onClick) throw new Error("pas d'entrée");
  item.onClick();
};

describe("panneau de gauche appliqué au groupe", () => {
  beforeEach(() => {
    useApp.setState({
      groups: [
        { id: "g", name: "Projet", repos: ["/a", "/b", "/c"] },
        { id: "seul", name: "Seul", repos: ["/d"] },
      ],
      repoUi: {
        "/a": { hidden: ["ci", "issues"], collapsed: ["tags", "local/feature"], pushAfterCommit: true },
        "/b": { hidden: ["pulls"], collapsed: ["local/fix"], skipHooks: true },
      },
      notice: null,
    });
  });

  it("reprend les sections, pas les dossiers repliés ni les options du dépôt", () => {
    expect(withSections({ hidden: [], collapsed: ["pulls", "local/fix"], autoStash: false }, { hidden: ["ci"], collapsed: ["tags", "local/feature"], autoStash: true })).toEqual({
      hidden: ["ci"],
      collapsed: ["tags", "local/fix"],
      autoStash: false,
    });
  });

  it("tous les autres dépôts du groupe, et « Annuler » les remet comme avant", () => {
    run("/a");
    const { repoUi, notice } = useApp.getState();
    expect(repoUi["/b"]).toEqual({ hidden: ["ci", "issues"], collapsed: ["tags", "local/fix"], skipHooks: true });
    expect(repoUi["/c"]).toEqual({ hidden: ["ci", "issues"], collapsed: ["tags"] });
    expect(repoUi["/a"].pushAfterCommit).toBe(true);
    notice!.actions![0].onClick();
    expect(useApp.getState().repoUi["/b"]).toEqual({ hidden: ["pulls"], collapsed: ["local/fix"], skipHooks: true });
    expect(useApp.getState().repoUi["/c"]).toEqual({ hidden: [], collapsed: ["tags"] });
  });

  it("reprend les hauteurs des sections ; sans hauteurs propres, l'autre dépôt n'en garde pas", () => {
    expect(withSections({ hidden: [], collapsed: [], heights: { "h:local": 90 } }, { hidden: [], collapsed: [], heights: { "h:pulls": 150 } }).heights).toEqual({ "h:pulls": 150 });
    expect(withSections({ hidden: [], collapsed: [], heights: { "h:local": 90 } }, { hidden: [], collapsed: [] })).not.toHaveProperty("heights");
  });

  it("« Annuler » rend aussi les hauteurs d'avant", () => {
    useApp.setState({ repoUi: { "/a": { hidden: [], collapsed: [], heights: { "h:ci": 200 } }, "/b": { hidden: [], collapsed: [], heights: { "h:ci": 60 } } } });
    run("/a");
    expect(useApp.getState().repoUi["/b"].heights).toEqual({ "h:ci": 200 });
    expect(useApp.getState().repoUi["/c"].heights).toEqual({ "h:ci": 200 });
    useApp.getState().notice!.actions![0].onClick();
    expect(useApp.getState().repoUi["/b"].heights).toEqual({ "h:ci": 60 });
    expect(useApp.getState().repoUi["/c"]).not.toHaveProperty("heights");
  });

  it("rien hors d'un groupe, ou seul dans le sien", () => {
    expect(applyToGroupItem(t, "/x")).toBeNull();
    expect(applyToGroupItem(t, "/d")).toBeNull();
  });
});
