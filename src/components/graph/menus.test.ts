import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import type { GitRef } from "../../lib/types";
import { useApp } from "../../store/app";
import { useBranchColorPopover } from "../BranchColorPopover";
import { type MenuAction, type MenuItem, type MenuSub, useContextMenu } from "../ContextMenu";
import { useBisect } from "../../store/bisect";
import { useWork } from "../../store/worktree";
import { useDialogs } from "../../store/dialogs";
import { useGraphFind } from "../../store/graphFind";
import { useConflictView, useReflogView } from "../../store/range";
import { api } from "../../lib/api";
import { absolutePath, authorItem, branchColorItems, branchDropMenu, commitMenu, fileMenu, forecastHint, refMenu } from "./menus";

const t = ((key: string) => key) as unknown as TFunction;
const ref = (kind: GitRef["kind"], short: string): GitRef => ({
  name: kind === "remote" ? `refs/remotes/${short}` : `refs/heads/${short}`,
  short,
  kind,
  target: "abc",
  upstream: null,
  ahead: 0,
  behind: 0,
  gone: false,
});
const labels = (items: MenuItem[]) => items.filter((i): i is MenuAction => i !== "sep" && !("items" in i)).map((i) => i.label);

describe("absolutePath", () => {
  it("joins with the separator of the repository path", () => {
    expect(absolutePath("C:\\dev\\repo", "src/a.ts")).toBe("C:\\dev\\repo\\src\\a.ts");
    expect(absolutePath("C:\\dev\\repo\\", "a.ts")).toBe("C:\\dev\\repo\\a.ts");
    expect(absolutePath("/home/me/repo/", "src/a.ts")).toBe("/home/me/repo/src/a.ts");
  });
});

describe("conflits prévus", () => {
  const forecast = (f: object) => vi.spyOn(api, "forecast").mockResolvedValue({ state: "clean", files: [], step: 0, total: 0, ...f });

  it("dit le nombre de fichiers d'un merge, le commit d'un rebase, et cite les fichiers", async () => {
    const files = Array.from({ length: 12 }, (_, i) => `f${i}`);
    forecast({ state: "conflicts", files });
    const merge = await forecastHint(t, "/r", "merge", "a", "b")();
    expect(merge).toMatchObject({ text: "menu.forecast.conflicts", warn: true });
    expect(merge.title).toMatch(/f9\n\+2$/);
    forecast({ state: "conflicts", files: ["x"], step: 2, total: 3 });
    expect((await forecastHint(t, "/r", "rebase", "a", "b")()).text).toBe("menu.forecast.step");
    // Conflit sans fichier : signalé quand même, sans liste.
    forecast({ state: "conflicts" });
    expect(await forecastHint(t, "/r", "merge", "a", "b")()).toEqual({ text: "menu.forecast.conflicts", title: undefined, warn: true });
    forecast({ state: "unknown" });
    expect(await forecastHint(t, "/r", "rebase", "a", "b")()).toEqual({ text: "menu.forecast.unknown", title: "menu.forecast.unknownHint" });
  });

  it("demande la prévision dans le sens de chaque action du glisser-déposer", async () => {
    const spy = forecast({});
    spy.mockClear();
    const items = branchDropMenu(t, "/r", ref("local", "x"), ref("local", "main"), null) as MenuAction[];
    await items[0].hint!();
    await items[1].hint!();
    expect(spy.mock.calls).toEqual([
      ["/r", false, "refs/heads/main", "refs/heads/x"],
      ["/r", true, "refs/heads/x", "refs/heads/main"],
    ]);
  });
});

describe("branchColorItems", () => {
  const settings = useApp.getState().settings;
  beforeEach(() => {
    useApp.setState({ settings: { ...settings, branchColors: undefined, branchColorsOff: false } });
    useBranchColorPopover.setState({ open: null });
  });

  it("ouvre le choix de couleur au point du clic, pour le nom sans le remote", () => {
    useContextMenu.getState().open(40, 60, []);
    useContextMenu.getState().close();
    const [item] = branchColorItems(t, ref("remote", "origin/feature/x")) as MenuAction[];
    expect(item.label).toBe("menu.branchColor");
    expect(item.disabled).toBe(false);
    item.onClick();
    expect(useBranchColorPopover.getState().open).toMatchObject({ x: 40, y: 60, name: "feature/x" });
  });

  it("propose de retirer la règle quand elle porte le nom exact", () => {
    const none = branchColorItems(t, ref("local", "feature/x")) as MenuAction[];
    expect(none.map((i) => i.label)).toEqual(["menu.branchColor"]);
    expect(none[0].swatch).toBeNull();
    // « main » a une règle exacte dans les règles par défaut.
    const items = branchColorItems(t, ref("local", "main")) as MenuAction[];
    expect(items.map((i) => i.label)).toEqual(["menu.branchColor", "menu.branchColorRemove"]);
    expect(items[0].swatch).toBe("var(--g0)");
    items[1].onClick();
    const rules = useApp.getState().settings.branchColors ?? [];
    expect(rules.some((r) => r.pattern === "main")).toBe(false);
    expect(rules.some((r) => r.pattern === "master")).toBe(true);
  });

  it("grise les entrées, avec la raison, quand les couleurs fixes sont désactivées", () => {
    useApp.setState({ settings: { ...settings, branchColorsOff: true } });
    const items = branchColorItems(t, ref("local", "main")) as MenuAction[];
    expect(items.every((i) => i.disabled && i.title === "menu.why.branchColorsOff")).toBe(true);
    expect(items[0].swatch).toBeNull();
  });

  it("figure dans le menu des branches, pas dans celui des tags", () => {
    const more = (r: GitRef) => (refMenu(t, "/r", r, null).slice(-1)[0] as MenuSub).items;
    expect(labels(more(ref("local", "main")))).toContain("menu.branchColor");
    expect(labels(more(ref("remote", "origin/main")))).toContain("menu.branchColor");
    expect(labels(refMenu(t, "/r", ref("tag", "v1"), null))).not.toContain("menu.branchColor");
  });
});

describe("rebase interactif pendant une opération", () => {
  const refs = { head: "h", headBranch: "main", refs: [] } as unknown as Parameters<typeof commitMenu>[3];
  const entry = (items: MenuItem[], label: string) => items.find((i): i is MenuAction => i !== "sep" && !("items" in i) && "label" in i && i.label === label && "onClick" in i)!;
  it("grise « Rebase interactif à partir d'ici » avec la raison, puis le rend", () => {
    useWork.setState({ repos: { "/r": { status: { operation: "merge" } } } } as never);
    const busy = entry(commitMenu(t, "/r", "abc", refs), "rebase.fromHere");
    expect(busy.disabled).toBe(true);
    expect(busy.title).toBe("menu.why.operation");
    useWork.setState({ repos: { "/r": { status: { operation: null } } } } as never);
    const free = entry(commitMenu(t, "/r", "abc", refs), "rebase.fromHere");
    expect(free.disabled).toBe(false);
    expect(free.title).toBe("rebase.fromHereHint");
  });

  it("le rare dans « Créer ici » et « Plus », les verdicts à plat pendant un bisect", () => {
    const names = (items: MenuItem[]): unknown[] => items.map((i) => (i === "sep" ? "-" : "items" in i ? [i.label, names(i.items)] : "label" in i ? i.label : ""));
    const top = () => names(commitMenu(t, "/r", "abc", refs));
    const verdicts = ["bisect.markBad", "bisect.markGood"];
    const begin = ["menu.checkoutDetached", "menu.newBranch", ["menu.createHere", ["tag.newHere", "worktrees.newMenu"]], "-", "menu.cherryPick", "menu.revert", "-"];
    const rewrite = ["reword.menu", "fixup.menu", "rebase.fromHere", "menu.resetHere", "-"];
    const terms = ["bisect.terms.start", ["bisect.terms.markNew", "bisect.terms.markOld"]];
    expect(top()).toEqual([...begin, ...rewrite, "menu.copySha", ["menu.more", ["patchFile.export", "-", ...verdicts, terms]]]);
    useBisect.setState({ states: { "/r": { terms: null } } } as never);
    expect(top()).toEqual([...begin, ...rewrite, ...verdicts, "bisect.markSkip", "-", "menu.copySha", ["menu.more", ["patchFile.export"]]]);
    useBisect.setState({ states: {} });
  });
});

describe("commits d'un auteur", () => {
  const item = () => authorItem(t, "/r", "Zoé", "zoe@x.fr") as MenuAction;
  it("revient au graphe et le filtre", () => {
    useReflogView.getState().show("/r", "HEAD");
    expect(item().disabled).toBe(false);
    item().onClick();
    expect(useReflogView.getState().open["/r"]).toBeUndefined();
    expect(useGraphFind.getState().authors["/r"]).toEqual(["zoe@x.fr"]);
  });

  it("grisé, avec la raison, pendant une résolution de conflit", () => {
    useConflictView.getState().show("/r", "a.txt");
    expect(item()).toMatchObject({ disabled: true, title: "menu.why.conflict" });
    useConflictView.getState().close("/r");
  });
});

describe("menu d'une branche", () => {
  const main = { ...ref("local", "main"), target: "h" };
  const topic = { ...ref("local", "sujet"), upstream: "origin/sujet" };
  const remote = ref("remote", "origin/sujet");
  const refs = (list: GitRef[]) => ({ head: "h", headBranch: "main", refs: list, remotes: [] }) as unknown as Parameters<typeof refMenu>[3];
  const names = (items: MenuItem[]) => items.map((i) => (i === "sep" ? "-" : "items" in i ? `${i.label} >` : "header" in i ? "#" : i.label));
  const inside = (items: MenuItem[], label: string) => names((items.find((i) => i !== "sep" && "items" in i && i.label === label) as MenuSub).items);

  it("le courant à plat, checkout d'abord ; pile, suppressions et le rare en sous-menus", () => {
    const items = refMenu(t, "/r", topic, refs([main, topic, remote, ref("local", "autre")]));
    expect(names(items)).toEqual([
      ...["#", "menu.short.checkout", "menu.short.pullFf", "menu.push", "stack.group >", "-"],
      ...["menu.short.merge", "menu.short.mergeHead", "menu.short.rebase", "-", "menu.newBranch", "-"],
      ...["rebase.ontoMenu", "menu.resetHere", "-", "menu.rename", "menu.deleteGroup >", "-", "menu.copyName", "menu.more >"],
    ]);
    expect(inside(items, "menu.deleteGroup")).toEqual(["menu.short.deleteHere", "menu.short.deleteOn", "menu.short.deleteBoth"]);
    expect(inside(items, "menu.more").slice(0, 6)).toEqual(["menu.upstreamOf >", "worktrees.newSub >", "menu.short.detached", "-", "menu.short.cherryPick", "menu.short.revert"]);
  });

  it("branche courante : ni checkout, ni merge, ni reset sur elle-même ; une seule suppression reste à plat", () => {
    expect(names(refMenu(t, "/r", main, refs([main])))).toEqual(["#", "menu.pull", "menu.push", "-", "menu.newBranch", "-", "menu.rename", "menu.short.delete", "-", "menu.copyName", "menu.more >"]);
  });
});

describe("ouvrir un programme du dépôt", () => {
  it("est demandé : le dossier d'abord, le lancer seulement sur demande", async () => {
    const opened: { file: string; how: string }[] = [];
    (window as unknown as { __mockOpened: unknown[] }).__mockOpened = opened;
    const open = () => (fileMenu(t, "/r", "outils/installer.bat").find((i) => i !== "sep" && "label" in i && i.label === "menu.openFile") as MenuAction).onClick();
    const answer = async (id: string | null) => {
      await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
      useDialogs.getState().answer(id);
    };
    open();
    await answer(null);
    expect(opened).toEqual([]);
    open();
    await answer("reveal");
    await vi.waitFor(() => expect(opened.map((o) => o.how)).toEqual(["reveal"]));
    open();
    await answer("run");
    await vi.waitFor(() => expect(opened.map((o) => o.how)).toEqual(["reveal", "open"]));
  });
});
