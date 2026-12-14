import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Profile } from "../../lib/types";
import { useProfiles } from "../../store/profiles";
import type { PullContext } from "../../store/pullList";
import { REPO_A } from "../../test/utils";
import { AccountAlert, isAuthError } from "./AccountAlert";

const ctx = (account: string | null): PullContext => ({ remote: "origin", kind: "github", url: "https://github.com", repo: "o/r", account });

afterEach(() => useProfiles.setState({ pageOpen: false, pageSelect: null, pageSection: undefined, profiles: [], repoProfiles: {} }));

describe("<AccountAlert />", () => {
  it("token refusé : alerte rouge qui ouvre les comptes du profil du remote", () => {
    const profile = { id: "perso", name: "Perso", rules: [] } as unknown as Profile;
    useProfiles.setState({ profiles: [profile], repoProfiles: { [REPO_A]: { active: "perso", allowed: ["perso"] } as never } });
    render(<AccountAlert path={REPO_A} contexts={[ctx("github|https://github.com|moi")]} errors={["token_invalid"]} />);
    const button = screen.getByRole("button", { name: /Token refusé.*Reconnecter le compte GitHub du remote origin/ });
    expect(button).toHaveClass("danger-text");
    fireEvent.click(button);
    expect(useProfiles.getState()).toMatchObject({ pageOpen: true, pageSelect: "perso", pageSection: "accounts" });
  });

  it("aucun compte : invitation discrète ; sinon rien", () => {
    const { rerender } = render(<AccountAlert path={REPO_A} contexts={[ctx(null)]} errors={[]} />);
    expect(screen.getByRole("button", { name: "Connecter un compte GitHub" })).not.toHaveClass("danger-text");
    rerender(<AccountAlert path={REPO_A} contexts={[ctx("github|https://github.com|moi")]} errors={["network"]} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("erreurs de token qui demandent de reconnecter le compte", () => {
    expect(isAuthError("token_invalid")).toBe(true);
    expect(isAuthError("token_missing")).toBe(true);
    expect(isAuthError("token_unreadable")).toBe(true);
    expect(isAuthError("token_rejected:Bad credentials")).toBe(true);
    expect(isAuthError("token_other_account:camille")).toBe(true);
    expect(isAuthError("token_forbidden")).toBe(false);
    expect(isAuthError(undefined)).toBe(false);
  });
});
