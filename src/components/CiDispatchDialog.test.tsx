import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { useCiDispatch } from "../store/ciRuns";
import { useGraph } from "../store/graph";
import { useProfiles } from "../store/profiles";
import { REPO_A } from "../test/utils";
import { CiDispatchHost, parseList, parseVariables, typedInput } from "./CiDispatchDialog";
import { ContextMenuHost } from "./ContextMenu";

/** Dépôt simulé avec un remote GitHub et un compte pour lui. */
async function githubRepo() {
  await useGraph.getState().refresh(REPO_A);
  const graph = useGraph.getState().graphs[REPO_A];
  useGraph.setState({ graphs: { [REPO_A]: { ...graph, refs: { ...graph.refs!, remotes: [{ name: "origin", url: "git@github.com:demo/gitgr.git", pushUrl: null }] } } } });
  useProfiles.setState({
    profiles: [{ id: "p", name: "Perso", userName: "D", userEmail: "d@x.fr", sshKey: null, rules: ["github.com"], color: 1, accounts: [{ id: "github|https://github.com|demo", kind: "github", url: "https://github.com", login: "demo", name: null }] }],
  } as never);
}

describe("variables d'un pipeline", () => {
  it("une par ligne, NOM=valeur ; lignes vides ignorées", () => {
    expect(parseVariables("A=1\n\n B_2 = x=y \n")).toEqual({ vars: { A: "1", B_2: " x=y" } });
    expect(parseVariables("")).toEqual({ vars: {} });
    expect(parseVariables("A=1\nsans égal")).toEqual({ line: 2 });
    expect(parseVariables("1A=x")).toEqual({ line: 1 });
  });
});

describe("paramètres spec:inputs (GitLab)", () => {
  const input = (kind: string) => ({ name: "x", description: "", kind, required: false, default: null, options: [] });
  it("listes : virgules ou JSON ; valeurs typées", () => {
    expect(parseList("a, b,c ")).toEqual(["a", "b", "c"]);
    // Une valeur vide est une erreur de saisie.
    expect(parseList("a,,b")).toBeNull();
    expect(parseList("a,")).toBeNull();
    expect(parseList('["a", 2]')).toEqual(["a", 2]);
    expect(parseList("[pas du json")).toBeNull();
    expect(parseList("")).toEqual([]);
    expect(typedInput(input("boolean"), "true")).toBe(true);
    expect(typedInput(input("number"), "2,5")).toBe(2.5);
    expect(typedInput(input("array"), "a,b")).toEqual(["a", "b"]);
    expect(typedInput(input("choice"), "prod")).toBe("prod");
  });
});

describe("<CiDispatchDialog /> (GitLab)", () => {
  it("les spec:inputs du .gitlab-ci.yml, envoyés typés, seulement ceux qui changent, avec les variables", async () => {
    await useGraph.getState().refresh(REPO_A);
    const dispatch = vi.spyOn(api, "ciDispatch");
    useProfiles.setState({
      profiles: [{ id: "p", name: "Boulot", userName: "D", userEmail: "d@x.fr", sshKey: null, rules: ["gitlab.exemple.fr"], color: 1, accounts: [{ id: "gitlab|https://gitlab.exemple.fr|camille", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille", name: null }] }],
    } as never);
    render(<CiDispatchHost />);
    useCiDispatch.getState().show(REPO_A, "origin", "main");
    await screen.findByRole("dialog", { name: "Lancer un pipeline" });
    await screen.findByText("Environnement de déploiement");
    await userEvent.type(screen.getByRole("textbox", { name: /hosts/ }), "a, b");
    await userEvent.type(screen.getByRole("textbox", { name: /^Variables/ }), "LEVEL=minor");
    await userEvent.click(screen.getByRole("button", { name: "Lancer" }));
    await waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(dispatch.mock.calls[0].slice(4)).toEqual(["", "main", { hosts: ["a", "b"] }, { LEVEL: "minor" }]);
  });
});

describe("<CiDispatchDialog /> (GitHub)", () => {
  it("workflow de la branche, ses paramètres, puis le lancement avec leurs valeurs", async () => {
    await githubRepo();
    const dispatch = vi.spyOn(api, "ciDispatch");
    render(<CiDispatchHost />);
    useCiDispatch.getState().show(REPO_A, "origin", "main");
    const dialog = await screen.findByRole("dialog", { name: "Lancer un workflow" });
    expect(dialog).toHaveTextContent("main");
    await screen.findByText("Nouvelle version");
    expect(screen.getByText("Niveau de la version")).toBeInTheDocument();
    // Le choix par défaut, la case, puis un texte libre.
    expect(screen.getByRole("button", { name: /^level/ })).toHaveTextContent("patch");
    await userEvent.click(screen.getByRole("checkbox", { name: /dry/ }));
    await userEvent.type(screen.getByRole("textbox", { name: /note/ }), "Correctifs");
    await userEvent.click(screen.getByRole("button", { name: "Lancer" }));
    await waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(dispatch.mock.calls[0].slice(4)).toEqual(["release.yml", "main", { level: "patch", dry: "true", note: "Correctifs" }, undefined]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("un choix repris qui n'est plus parmi les options revient à la valeur par défaut", async () => {
    await githubRepo();
    const dispatch = vi.spyOn(api, "ciDispatch");
    render(
      <>
        <CiDispatchHost />
        <ContextMenuHost />
      </>,
    );
    // Premier lancement : level = major (repris à la prochaine ouverture).
    useCiDispatch.getState().show(REPO_A, "origin", "main");
    await screen.findByText("Nouvelle version");
    await userEvent.click(screen.getByRole("button", { name: /^level/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "major" }));
    await userEvent.click(screen.getByRole("button", { name: "Lancer" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Le workflow n'a plus « major » : la valeur reprise est écartée.
    const real = api.ciDispatchWorkflows;
    vi.spyOn(api, "ciDispatchWorkflows").mockImplementation(async (...a) => (await real(...a)).map((w) => ({ ...w, inputs: w.inputs.map((i) => (i.name === "level" ? { ...i, options: ["patch", "minor"] } : i)) })));
    useCiDispatch.getState().show(REPO_A, "origin", "main");
    await screen.findByText("Nouvelle version");
    expect(screen.getByRole("button", { name: /^level/ })).toHaveTextContent("patch");
    await userEvent.click(screen.getByRole("button", { name: "Lancer" }));
    await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    expect(dispatch.mock.calls[1][6]).toMatchObject({ level: "patch" });
  });

  it("sans workflow lançable sur la branche : bouton désactivé et la raison", async () => {
    await githubRepo();
    render(<CiDispatchHost />);
    useCiDispatch.getState().show(REPO_A, "origin", "feature/graph-rendering");
    await screen.findByRole("dialog", { name: "Lancer un workflow" });
    // Le workflow simulé ne se lance pas sur cette branche.
    await waitFor(() => expect(screen.getByRole("button", { name: "Lancer" })).toBeDisabled());
  });
});
