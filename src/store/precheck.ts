// Contrôle de l'indexé avant un commit (src-tauri/src/precheck.rs) : secret ou gros fichier. Rien
// n'est interdit : l'utilisateur voit ce qui a été trouvé, et choisit.

import i18n from "../i18n";
import { api } from "../lib/api";
import type { StagedFinding } from "../lib/types";
import { useDialogs } from "./dialogs";
import { useWork } from "./worktree";

const t = i18n.t.bind(i18n);

/** Lignes montrées dans la fenêtre (elle défile). */
const SHOWN = 50;

/** « conf/a.ts:12 : token GitHub ». */
export function findingText(f: StagedFinding): string {
  const what = t(`precheck.kind.${f.kind}`, { service: f.service, size: f.size === undefined ? "" : (f.size / 1024 / 1024).toLocaleString(i18n.language.slice(0, 2), { maximumFractionDigits: 1 }) });
  return t("precheck.line", { where: f.line === undefined ? f.file : `${f.file}:${f.line}`, what });
}

/** Vrai si le commit peut partir : rien trouvé, ou « Commiter quand même ». « Retirer » retire les
 *  fichiers de l'index et ne commite pas : le reste est à relire. */
export async function clearToCommit(path: string): Promise<boolean> {
  // Contrôle impossible (dépôt illisible…) : le commit dira lui-même ce qui ne va pas.
  const found = await api.stagedFindings(path).catch(() => []);
  if (found.length === 0) return true;
  const files = [...new Set(found.map((f) => f.file))];
  const lines = found.slice(0, SHOWN).map(findingText);
  const answer = await useDialogs.getState().choose({
    repo: path,
    title: t("precheck.title"),
    body: t(found.every((f) => f.kind === "large") ? "precheck.bodyLarge" : "precheck.body"),
    output: [...lines, ...(found.length > SHOWN ? [`+${found.length - SHOWN}`] : [])].join("\n"),
    outputLabel: t("precheck.found"),
    choices: [
      { id: "commit", label: t("precheck.commit"), danger: true },
      { id: "unstage", label: t("precheck.unstage", { count: files.length }) },
    ],
  });
  if (answer === "unstage") {
    const work = useWork.getState();
    const staged = work.repos[path]?.status?.staged ?? [];
    // Sans attendre la relecture : « Commiter » redevient cliquable dès que l'index est à jour.
    void work.unstage(path, files.map((file) => staged.find((s) => s.path === file) ?? { path: file, oldPath: null, status: "M" }));
  }
  return answer === "commit";
}
