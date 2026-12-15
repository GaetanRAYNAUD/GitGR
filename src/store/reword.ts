// Messages de commit en cours de modification dans le panneau de détails, gardés par commit :
// regarder un autre commit ne perd pas ce qui est écrit.

import { create } from "zustand";
import { jumpTo } from "../components/graph/CommitText";
import { detailsKey, useGraph } from "./graph";

export interface RewordDraft {
  summary: string;
  body: string;
}

interface RewordStore {
  /** Par `detailsKey(dépôt, commit)`. */
  drafts: Record<string, RewordDraft | undefined>;
  set(path: string, sha: string, draft: RewordDraft | undefined): void;
}

export const useReword = create<RewordStore>((set) => ({
  drafts: {},
  set: (path, sha, draft) => set((s) => ({ drafts: { ...s.drafts, [detailsKey(path, sha)]: draft } })),
}));

/** Sélectionne le commit et ouvre son message dans le panneau de détails. */
export async function startReword(path: string, sha: string) {
  if (!(await jumpTo(path, null, sha, { focus: false }))) return;
  await useGraph.getState().loadDetails(path, sha);
  const key = detailsKey(path, sha);
  const d = useGraph.getState().details[key]?.data;
  if (d && !useReword.getState().drafts[key]) useReword.getState().set(path, sha, { summary: d.subject, body: d.body });
}
