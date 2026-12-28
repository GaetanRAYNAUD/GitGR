import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { Profile } from "../lib/types";
import { useApp } from "../store/app";
import { useDialogs } from "../store/dialogs";
import { useProfiles } from "../store/profiles";
import { ProfilesPage } from "./ProfilesPage";

const profile = (over: Partial<Profile> = {}) =>
  ({
    id: "p",
    name: "Boulot",
    userName: "Camille",
    userEmail: "camille@boulot.fr",
    sshKey: null,
    image: null,
    signing: "",
    signingKey: null,
    accounts: [{ id: "github|https://github.com|camille", kind: "github", url: "https://github.com", login: "camille", name: null }],
    rules: [],
    color: 1,
    ...over,
  }) as Profile;

function show(section: string, over: Partial<Profile> = {}) {
  useProfiles.setState({ profiles: [profile(over)], pageOpen: true, pageSelect: "p", pageSection: section as never });
  render(<ProfilesPage />);
}

afterEach(() => {
  vi.restoreAllMocks();
  useProfiles.setState({ pageOpen: false, pageSelect: null, pageSection: undefined });
});

describe("page Profils : ce que l'écran fait d'un échec", () => {
  it("enregistrement impossible : l'état le dit, la saisie reste, la modification suivante réessaie", async () => {
    show("identity");
    const save = vi.spyOn(useProfiles.getState(), "save").mockResolvedValueOnce(false);
    useProfiles.setState({ save });
    const name = screen.getByLabelText("Nom (user.name)");
    await userEvent.type(name, " D");
    await waitFor(() => expect(document.querySelector(".pf-status.bad")).not.toBeNull(), { timeout: 3000 });
    expect(name).toHaveValue("Camille D");
    await userEvent.type(name, "upont");
    await waitFor(() => expect(document.querySelector(".pf-status.ok")).not.toBeNull(), { timeout: 3000 });
    expect(useProfiles.getState().profiles[0].userName).toBe("Camille Dupont");
  });

  it("compte dont le token est refusé : dit sur sa ligne, avec « Reconnecter… » ; ses clés ne sont pas lues", async () => {
    vi.spyOn(api, "checkAccount").mockRejectedValue("token_invalid");
    const keys = vi.spyOn(api, "accountKeys");
    show("accounts");
    expect(await screen.findByRole("alert")).toHaveTextContent("Token refusé : il est incorrect, expiré ou révoqué.");
    expect(screen.getByRole("button", { name: "Reconnecter…" })).toBeInTheDocument();
    expect(keys).not.toHaveBeenCalled();
  });

  it("clés du compte illisibles : le compte reste valide, l'erreur est sous lui", async () => {
    vi.spyOn(api, "checkAccount").mockResolvedValue({ missingScopes: [] } as never);
    vi.spyOn(api, "accountKeys").mockRejectedValue("provider_unreachable");
    show("accounts");
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Instance injoignable/);
    expect(screen.queryByRole("button", { name: "Reconnecter…" })).toBeNull();
  });

  it("ajout d'une clé refusé : dit sur la ligne de cette clé, qu'on peut ajouter à nouveau", async () => {
    vi.spyOn(api, "checkAccount").mockResolvedValue({ missingScopes: [] } as never);
    vi.spyOn(api, "accountKeys").mockResolvedValue([
      { kind: "ssh", label: "id_ed25519", present: false, error: null },
      { kind: "gpg", label: "ABCD", present: true, error: null },
    ] as never);
    const add = vi.spyOn(api, "addAccountKey").mockRejectedValueOnce("key_in_use").mockResolvedValue(undefined as never);
    show("accounts");
    const button = await screen.findByRole("button", { name: "Ajouter au compte" });
    await userEvent.click(button);
    const error = await screen.findByRole("alert");
    expect(within(error.closest("li")!).getByText("id_ed25519")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ajouter au compte" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Ajouter au compte" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(add).toHaveBeenCalledTimes(2);
  });

  it("clés GPG illisibles : l'erreur à la place de la liste", async () => {
    vi.spyOn(api, "gpgKeys").mockRejectedValue("gpg: introuvable");
    show("signing", { signing: "gpg" });
    expect(await screen.findByText("gpg: introuvable")).toHaveAttribute("role", "alert");
    expect(document.getElementById("pf-gpg")).toBeNull();
  });

  it("génération d'une clé SSH refusée : l'erreur, et la clé du profil ne change pas", async () => {
    vi.spyOn(api, "generateSshKey").mockRejectedValue("key_exists");
    show("ssh");
    await userEvent.click(screen.getByRole("button", { name: /^Générer une clé/ }));
    await waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
    useDialogs.getState().answer({ value: "C:/Users/demo/.ssh/id_boulot", checked: false });
    await waitFor(() => expect(useApp.getState().error).toBe("key_exists"));
    expect(screen.getByLabelText("Fichier de clé privée")).toHaveValue("");
  });
});
