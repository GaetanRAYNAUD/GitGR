import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activity, IDLE_SECONDS, LIVE_MAX_MS, livePollDelay, onWake, setLastInputForTests, useLivePoll } from "./activity";

beforeEach(() => {
  vi.useFakeTimers();
  setLastInputForTests(Date.now());
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("rythme des relectures en direct", () => {
  it("double à chaque relecture sans changement, plafonné à 5 min", () => {
    expect(livePollDelay(20_000, 0, "active")).toBe(20_000);
    expect(livePollDelay(20_000, 1, "active")).toBe(40_000);
    expect(livePollDelay(20_000, 3, "active")).toBe(160_000);
    expect(livePollDelay(20_000, 4, "active")).toBe(LIVE_MAX_MS);
    expect(livePollDelay(20_000, 500, "active")).toBe(LIVE_MAX_MS);
  });

  it("deux fois moins souvent au second plan, jamais en pause", () => {
    expect(livePollDelay(10_000, 0, "background")).toBe(20_000);
    expect(livePollDelay(10_000, 0, "paused")).toBeNull();
  });

  it("s'espace tant que rien ne change, repart quand ça bouge", () => {
    const onTick = vi.fn();
    const { rerender } = renderHook(({ sig }) => useLivePoll(true, 1000, sig, onTick), { initialProps: { sig: "a" } });
    act(() => void vi.advanceTimersByTime(1000));
    expect(onTick).toHaveBeenCalledTimes(1);
    // Rien de changé : 2 s, puis 4 s.
    act(() => void vi.advanceTimersByTime(1999));
    expect(onTick).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(1));
    expect(onTick).toHaveBeenCalledTimes(2);
    act(() => void vi.advanceTimersByTime(4000));
    expect(onTick).toHaveBeenCalledTimes(3);
    // Un état change : de nouveau toutes les secondes.
    rerender({ sig: "b" });
    act(() => void vi.advanceTimersByTime(1000));
    expect(onTick).toHaveBeenCalledTimes(4);
  });

  it("rien n'est relu fenêtre cachée ou inactive, ni quand plus rien ne tourne", () => {
    const onTick = vi.fn();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { rerender } = renderHook(({ on }) => useLivePoll(on, 1000, "a", onTick), { initialProps: { on: true } });
    act(() => void vi.advanceTimersByTime(10_000));
    expect(onTick).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    setLastInputForTests(Date.now() - (IDLE_SECONDS + 1) * 1000);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(onTick).not.toHaveBeenCalled();
    // De retour (clavier) : relu tout de suite, puis au rythme de base.
    act(() => void window.dispatchEvent(new Event("keydown")));
    expect(onTick).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(1000));
    expect(onTick).toHaveBeenCalledTimes(2);
    rerender({ on: false });
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onTick).toHaveBeenCalledTimes(2);
  });

  it("prévient au retour après une pause", () => {
    const wake = vi.fn();
    const off = onWake(wake);
    window.dispatchEvent(new Event("keydown"));
    expect(wake).not.toHaveBeenCalled();
    setLastInputForTests(Date.now() - (IDLE_SECONDS + 1) * 1000);
    expect(activity()).toBe("paused");
    window.dispatchEvent(new Event("keydown"));
    expect(wake).toHaveBeenCalledTimes(1);
    expect(activity()).toBe("active");
    off();
  });
});
