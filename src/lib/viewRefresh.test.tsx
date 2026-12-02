import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { refreshOpenView, useViewRefresh } from "./viewRefresh";

function Page({ onReload }: { onReload: () => void }) {
  useViewRefresh(onReload);
  return null;
}

describe("viewRefresh", () => {
  it("relit la page affichée, et rien une fois fermée", () => {
    const reload = vi.fn();
    const { unmount } = render(<Page onReload={reload} />);
    expect(refreshOpenView()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    unmount();
    expect(refreshOpenView()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("prend la dernière page ouverte et sa fonction à jour", () => {
    const first = vi.fn();
    const second = vi.fn();
    const later = vi.fn();
    render(<Page onReload={first} />);
    const { rerender, unmount } = render(<Page onReload={second} />);
    rerender(<Page onReload={later} />);
    refreshOpenView();
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledTimes(1);
    unmount();
    refreshOpenView();
    expect(first).toHaveBeenCalledTimes(1);
  });
});
