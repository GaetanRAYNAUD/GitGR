import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { REPO_A } from "../test/utils";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { lfsMatches, lfsPatternFor, useLfs } from "./lfs";

describe("lfsPatternFor", () => {
  it("propose l'extension du fichier", () => {
    expect(lfsPatternFor("design/maquette.psd")).toBe("*.psd");
    expect(lfsPatternFor("a.b/archive.tar.gz")).toBe("*.gz");
  });
  it("rien sans extension", () => {
    expect(lfsPatternFor("Makefile")).toBeNull();
    expect(lfsPatternFor("src/.env")).toBeNull();
    expect(lfsPatternFor("fin.")).toBeNull();
  });
});

describe("lfsMatches", () => {
  it("motif sans / : le nom du fichier, où qu'il soit ; avec / : le chemin entier", () => {
    expect(lfsMatches(["*.psd"], "art/fond.psd")).toBe(true);
    expect(lfsMatches(["*.psd"], "art/fond.psd.txt")).toBe(false);
    expect(lfsMatches(["assets/*.bin"], "assets/a.bin")).toBe(true);
    expect(lfsMatches(["assets/*.bin"], "assets/x/a.bin")).toBe(false);
    expect(lfsMatches(["assets/**/*.bin"], "assets/x/y/a.bin")).toBe(true);
    expect(lfsMatches(["/video.mp4"], "video.mp4")).toBe(true);
    expect(lfsMatches([], "a.psd")).toBe(false);
  });
});

describe("verrous LFS", () => {
  const lock = (path: string, mine: boolean) => ({ id: "1", path, owner: mine ? "moi" : "camille", mine });
  afterEach(() => vi.restoreAllMocks());

  it("verrouiller relit les verrous ; un refus est dit", async () => {
    const run = vi.spyOn(api, "lfsLock").mockResolvedValue();
    vi.spyOn(api, "lfsLocks").mockResolvedValue([lock("a.psd", true)]);
    await useLfs.getState().lock(REPO_A, "a.psd");
    expect(useLfs.getState().locks[REPO_A]).toEqual([lock("a.psd", true)]);
    expect(useApp.getState().notice?.text).toBe("« a.psd » est verrouillé.");
    run.mockRejectedValue("lfs_lock_exists");
    await useLfs.getState().lock(REPO_A, "a.psd");
    expect(useApp.getState().error).toBe("lfs_lock_exists");
  });

  it("le verrou de quelqu'un d'autre n'est retiré qu'après confirmation ; le sien, tout de suite", async () => {
    const unlock = vi.spyOn(api, "lfsUnlock").mockResolvedValue();
    vi.spyOn(api, "lfsLocks").mockResolvedValue([]);
    useLfs.setState({ locks: { [REPO_A]: [lock("a.psd", false), lock("b.psd", true)] } });
    let run = useLfs.getState().unlock(REPO_A, "a.psd");
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer(null);
    await run;
    expect(unlock).not.toHaveBeenCalled();
    await useLfs.getState().unlock(REPO_A, "b.psd");
    expect(unlock.mock.calls).toEqual([[REPO_A, "b.psd", false]]);
    useLfs.setState({ locks: { [REPO_A]: [lock("a.psd", false)] } });
    run = useLfs.getState().unlock(REPO_A, "a.psd");
    await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer("force");
    await run;
    expect(unlock).toHaveBeenLastCalledWith(REPO_A, "a.psd", true);
  });

  it("serveur sans verrous : liste vide, pas d'erreur", async () => {
    vi.spyOn(api, "lfsLocks").mockRejectedValue("network_unreachable");
    await useLfs.getState().loadLocks(REPO_A);
    expect(useLfs.getState().locks[REPO_A]).toEqual([]);
    expect(useApp.getState().error).toBeNull();
  });
});
