import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";
import { changeSecretStorage, ensureSecretStorage, listenSecretPrompts, promptText } from "./secrets";

/** Répond à la prochaine fenêtre de choix. */
async function answer(id: string | null) {
  await vi.waitFor(() => expect(useDialogs.getState().current).not.toBeNull());
  useDialogs.getState().answer(id);
}

const radioIds = () => {
  const cur = useDialogs.getState().current;
  return cur?.request.kind === "choice" ? cur.request.radio?.options.map((o) => o.id) : undefined;
};

afterEach(() => {
  vi.restoreAllMocks();
  useApp.setState((s) => ({ settings: { ...s.settings, secretStorage: undefined } }));
});

describe("ensureSecretStorage", () => {
  it("déjà choisi : rien n'est demandé", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, secretStorage: "keyring" } }));
    const set = vi.spyOn(api, "setSecretStorage");
    expect(await ensureSecretStorage()).toBe(true);
    expect(useDialogs.getState().current).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });

  it("pas encore choisi : la question, puis le rangement retenu", async () => {
    vi.spyOn(api, "secretStorageInfo").mockResolvedValue({ storage: null, keyringAvailable: true });
    const set = vi.spyOn(api, "setSecretStorage").mockResolvedValue();
    const done = ensureSecretStorage();
    await vi.waitFor(() => expect(radioIds()).toEqual(["keyring", "memory"]));
    await answer("memory");
    expect(await done).toBe(true);
    expect(set).toHaveBeenCalledWith("memory");
    expect(useApp.getState().settings.secretStorage).toBe("memory");
  });

  it("annulé : `false`, rien d'enregistré ; sans trousseau, la mémoire seule", async () => {
    vi.spyOn(api, "secretStorageInfo").mockResolvedValue({ storage: null, keyringAvailable: false });
    const set = vi.spyOn(api, "setSecretStorage");
    const done = ensureSecretStorage();
    await vi.waitFor(() => expect(radioIds()).toEqual(["memory"]));
    await answer(null);
    expect(await done).toBe(false);
    expect(set).not.toHaveBeenCalled();
    expect(useApp.getState().settings.secretStorage).toBeUndefined();
  });

  it("refusé par le backend (trousseau indisponible) : l'erreur affichée, `false`", async () => {
    vi.spyOn(api, "secretStorageInfo").mockResolvedValue({ storage: null, keyringAvailable: true });
    vi.spyOn(api, "setSecretStorage").mockRejectedValue("keyring_unavailable");
    const done = ensureSecretStorage();
    await answer("keyring");
    expect(await done).toBe(false);
    expect(useApp.getState().error).toBe("keyring_unavailable");
    useApp.setState({ error: null });
  });
});

describe("changeSecretStorage", () => {
  it("vers la mémoire : confirmé d'abord ; vers le trousseau : tout de suite", async () => {
    useApp.setState((s) => ({ settings: { ...s.settings, secretStorage: "keyring" } }));
    const set = vi.spyOn(api, "setSecretStorage").mockResolvedValue();
    const refused = changeSecretStorage("memory");
    await answer(null);
    expect(await refused).toBe(false);
    expect(set).not.toHaveBeenCalled();
    const accepted = changeSecretStorage("memory");
    await answer("memory");
    expect(await accepted).toBe(true);
    expect(set).toHaveBeenCalledWith("memory");
    expect(await changeSecretStorage("keyring")).toBe(true);
    expect(set).toHaveBeenLastCalledWith("keyring");
    expect(useApp.getState().settings.secretStorage).toBe("keyring");
  });
});

describe("promptText", () => {
  it("phrase de passe : la clé ; token : le compte et son instance", () => {
    expect(promptText({ id: 1, kind: "passphrase", subject: "C:/k/id" })).toMatchObject({ title: "Phrase de passe de la clé SSH", subtitle: "C:/k/id" });
    expect(promptText({ id: 2, kind: "token", subject: "gitlab|https://git.exemple.fr:8443|camille" })).toMatchObject({
      title: "Token GitLab",
      subtitle: "Compte camille sur git.exemple.fr:8443",
    });
  });
});

describe("listenSecretPrompts", () => {
  const title = () => useDialogs.getState().current?.request.title;

  it("remplacée par une autre fenêtre : pas refusée, redemandée une fois celle-ci fermée", async () => {
    const stop = await listenSecretPrompts();
    const answered = vi.spyOn(api, "answerSecretPrompt");
    const ask = (window as unknown as { __mockSecretPrompt: (kind: string, subject: string) => Promise<string | null> }).__mockSecretPrompt;
    const value = ask("passphrase", "/k/id");
    await vi.waitFor(() => expect(title()).toBe("Phrase de passe de la clé SSH"));
    const other = useDialogs.getState().choose({ title: "Autre", body: "", choices: [] });
    await vi.waitFor(() => expect(title()).toBe("Autre"));
    expect(answered).not.toHaveBeenCalled();
    useDialogs.getState().answer(null);
    await other;
    await vi.waitFor(() => expect(title()).toBe("Phrase de passe de la clé SSH"));
    useDialogs.getState().answer({ value: "secret", checked: false });
    expect(await value).toBe("secret");
    stop();
  });
});
