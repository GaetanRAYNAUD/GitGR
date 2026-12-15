import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { api } from "../lib/api";
import type { CiStatus } from "../lib/types";
import { useApp } from "./app";
import { isWatched, useCiWatch, watchItem, watchOf } from "./ciWatch";
import type { PullContext } from "./pullList";
import { useCiView } from "./range";

const REPO = "C:/Users/demo/Projects/GitGR";
const ctx: PullContext = { remote: "origin", kind: "gitlab", url: "https://gitlab.exemple.fr", repo: "g/p", account: "gitlab|https://gitlab.exemple.fr|camille" };
const run = { id: 77, name: "", number: null, branch: "main" };
const status = (state: CiStatus["state"]): CiStatus => ({ state, name: "", url: null });

describe("me prévenir à la fin", () => {
  let read: MockInstance<typeof api.ciState>;
  let system: MockInstance<typeof api.systemNotify>;
  beforeEach(() => {
    vi.useFakeTimers();
    useCiWatch.setState({ watches: {} });
    useApp.setState({ notice: null, tabs: [REPO], active: null, repos: [], settings: { ...useApp.getState().settings, systemNotificationsOff: false } });
    read = vi.spyOn(api, "ciState").mockResolvedValue(status("running"));
    system = vi.spyOn(api, "systemNotify").mockResolvedValue();
    vi.spyOn(api, "ciRuns").mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const watch = watchOf(REPO, ctx, run);
  const on = () => isWatched(useCiWatch.getState().watches, watch);

  it("relit toutes les 20 s, prévient une fois, et le clic ouvre l'exécution", async () => {
    useCiWatch.getState().toggle(watch);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith("gitlab", ctx.url, ctx.account, "g/p", { run: 77 });
    expect(on()).toBe(true);
    expect(system).not.toHaveBeenCalled();
    read.mockResolvedValue(status("failure"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(4);
    expect(on()).toBe(false);
    expect(system).toHaveBeenCalledExactlyOnceWith("Pipeline #77 : En échec", "GitGR · main", expect.any(Function));
    system.mock.calls[0][2]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(useApp.getState().active).toBe(REPO);
    expect(useCiView.getState().open[REPO]).toMatchObject({ remote: "origin", run: 77 });
  });

  it("arrêté à la demande : plus rien n'est lu ni annoncé", async () => {
    useCiWatch.getState().toggle(watch);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(watchItem(watch, "running").label).toBe("Ne plus me prévenir");
    useCiWatch.getState().toggle(watch);
    read.mockResolvedValue(status("success"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(system).not.toHaveBeenCalled();
    expect(on()).toBe(false);
  });

  it("réseau coupé un moment : continue ; cinq échecs de suite : le dit", async () => {
    read.mockRejectedValueOnce("network").mockRejectedValueOnce("network");
    useCiWatch.getState().toggle(watch);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(on()).toBe(true);
    read.mockRejectedValue("network");
    await vi.advanceTimersByTimeAsync(100_000);
    expect(on()).toBe(false);
    expect(system).toHaveBeenCalledTimes(1);
    expect(system.mock.calls[0][0]).toBe("Pipeline #77 : suivi arrêté");
  });

  it("notifications du système désactivées : le message de GitGR seulement", async () => {
    useApp.setState({ settings: { ...useApp.getState().settings, systemNotificationsOff: true } });
    read.mockResolvedValue(status("success"));
    useCiWatch.getState().toggle(watchOf(REPO, ctx, run, { id: 5, name: "deploy" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(system).not.toHaveBeenCalled();
    expect(useApp.getState().notice?.text).toBe("deploy : Réussi — GitGR · Pipeline #77 · main");
  });

  it("exécution finie : rien à suivre", () => {
    expect(watchItem(watch, "success").disabled).toBe(true);
    expect(watchItem(watch, "pending").disabled).toBe(false);
  });
});
