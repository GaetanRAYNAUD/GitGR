import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ContextMenuHost, filterMenu, type MenuItem } from "./ContextMenu";
import { Picker } from "./Picker";

const branches = ["main", "develop", "feature/écran-accueil", "feature/graph", "fix/ssh", "fix/push", "release/1.0", "release/1.1", "hotfix/a", "hotfix/b", "chore/deps", "docs/guide"];

function setup(onPick: (b: string) => void, list = branches) {
  render(
    <>
      <Picker label="Branche" mono items={() => list.map((b): MenuItem => ({ label: b, checked: b === "main", onClick: () => onPick(b) }))}>
        main
      </Picker>
      <ContextMenuHost />
    </>,
  );
  return screen.getByRole("button", { name: /^Branche/ });
}

describe("filtre des menus", () => {
  it("garde les éléments qui contiennent le texte, sans accents ni casse ; retire en-têtes et séparateurs", () => {
    const items: MenuItem[] = [{ header: "Branches" }, { label: "main", onClick: () => {} }, "sep", { label: "feature/Écran", onClick: () => {} }];
    expect(filterMenu(items, "").length).toBe(4);
    expect(filterMenu(items, "ecran").map((x) => x.index)).toEqual([3]);
    expect(filterMenu(items, "zzz")).toEqual([]);
  });
});

describe("<Picker /> à longue liste", () => {
  it("champ de filtre focalisé ; la frappe filtre, Entrée choisit le premier", async () => {
    const onPick = vi.fn();
    await userEvent.click(setup(onPick));
    const filter = screen.getByRole("searchbox", { name: "Filtrer" });
    expect(filter).toHaveFocus();
    await userEvent.keyboard("fix");
    expect(screen.getAllByRole("menuitemradio").map((b) => b.textContent)).toEqual(["fix/ssh", "fix/push", "hotfix/a", "hotfix/b"]);
    await userEvent.keyboard("/p{Enter}");
    expect(onPick).toHaveBeenCalledWith("fix/push");
  });

  it("↓ vers les éléments, ↑ sur le premier revient au champ ; une lettre sur un élément va au champ ; aucun résultat dit", async () => {
    await userEvent.click(setup(() => {}));
    const filter = screen.getByRole("searchbox", { name: "Filtrer" });
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("menuitemradio")[0]).toHaveFocus();
    expect(screen.getAllByRole("menuitemradio")[0]).toHaveClass("mono");
    await userEvent.keyboard("{ArrowUp}");
    expect(filter).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}r");
    expect(filter).toHaveFocus();
    expect(filter).toHaveValue("r");
    await userEvent.keyboard("zzz");
    expect(screen.getByText("Aucun résultat")).toBeInTheDocument();
  });

  it("Espace sur un choix l'active (ne va pas au filtre)", async () => {
    const onPick = vi.fn();
    await userEvent.click(setup(onPick));
    await userEvent.keyboard("{ArrowDown}{ArrowDown} ");
    expect(onPick).toHaveBeenCalledWith("develop");
  });

  it("liste courte : pas de champ, la lettre va à l'élément", async () => {
    await userEvent.click(setup(() => {}, ["main", "develop"]));
    expect(screen.queryByRole("searchbox")).toBeNull();
    await userEvent.keyboard("d");
    expect(screen.getByRole("menuitemradio", { name: "develop" })).toHaveFocus();
  });
});
