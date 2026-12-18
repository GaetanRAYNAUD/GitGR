// Branche sur plusieurs dépôts d'un groupe : ce que chaque dépôt fera d'un nom de branche,
// pour « Créer une branche » (même nom partout) et « Basculer sur une branche » (checkout du
// même nom partout). Logique pure : la fenêtre en tire ses précisions, l'exécution son plan.

import type { RefsInfo } from "./types";

/** Ce qu'on sait d'un dépôt du groupe, lu avant d'ouvrir la fenêtre. */
export interface RepoBranches {
  path: string;
  /** Dossier introuvable ou dépôt illisible. */
  missing?: boolean;
  /** Branche courante ; `null` : HEAD détachée (ou dépôt illisible). */
  head: string | null;
  locals: Set<string>;
  /** Branches distantes (`origin/x`). */
  remotes: Set<string>;
  /** Remotes du dépôt, `origin` d'abord. */
  remoteNames: string[];
}

export function repoBranches(path: string, refs: RefsInfo): RepoBranches {
  const names = refs.remotes.map((r) => r.name);
  return {
    path,
    head: refs.headBranch,
    locals: new Set(refs.refs.filter((r) => r.kind === "local").map((r) => r.short)),
    remotes: new Set(refs.refs.filter((r) => r.kind === "remote").map((r) => r.short)),
    remoteNames: names.includes("origin") ? ["origin", ...names.filter((n) => n !== "origin")] : names,
  };
}

export function missingRepo(path: string): RepoBranches {
  return { path, missing: true, head: null, locals: new Set(), remotes: new Set(), remoteNames: [] };
}

/** Pourquoi un dépôt est laissé de côté. */
export type SkipReason = "missing" | "busy" | "current" | "exists" | "absent";

export type BranchStep =
  /** Nouvelle branche depuis la branche courante (ou le commit, HEAD détachée). */
  | { kind: "create" }
  /** La branche locale existe : on y bascule. */
  | { kind: "switch" }
  /** Seulement sur un remote : branche locale créée, qui la suit. */
  | { kind: "track"; remote: string }
  | { kind: "skip"; why: SkipReason };

/** « Créer une branche » : `checkout` = case « Basculer sur la branche ». Une branche qui existe
 *  déjà n'est pas recréée : on y bascule si la case est cochée, sinon le dépôt est laissé. */
export function createStep(r: RepoBranches, name: string, checkout: boolean, busy: boolean): BranchStep {
  if (r.missing) return { kind: "skip", why: "missing" };
  if (busy) return { kind: "skip", why: "busy" };
  if (name && r.head === name) return { kind: "skip", why: "current" };
  if (name && r.locals.has(name)) return checkout ? { kind: "switch" } : { kind: "skip", why: "exists" };
  return { kind: "create" };
}

/** « Basculer sur une branche » : la locale, sinon celle d'un remote (`origin` d'abord), sinon
 *  le dépôt est laissé. */
export function switchStep(r: RepoBranches, name: string, busy: boolean): BranchStep {
  if (r.missing) return { kind: "skip", why: "missing" };
  if (busy) return { kind: "skip", why: "busy" };
  if (!name) return { kind: "skip", why: "absent" };
  if (r.head === name) return { kind: "skip", why: "current" };
  if (r.locals.has(name)) return { kind: "switch" };
  const remote = r.remoteNames.find((n) => r.remotes.has(`${n}/${name}`));
  return remote ? { kind: "track", remote } : { kind: "skip", why: "absent" };
}

/** Nom proposé pour « Basculer » : la branche courante du dépôt affiché si les autres ne sont
 *  pas tous dessus, sinon la branche la plus répandue qui n'est pas courante partout. */
export function suggestedSwitch(repos: RepoBranches[], active: string | null): string {
  const found = repos.filter((r) => !r.missing);
  const elsewhere = (name: string) => found.some((r) => r.head !== name);
  const own = found.find((r) => r.path === active)?.head;
  if (own && elsewhere(own)) return own;
  const counts = new Map<string, number>();
  for (const r of found) {
    const names = new Set([...r.locals, ...[...r.remotes].map((x) => x.slice(x.indexOf("/") + 1))]);
    for (const n of names) if (n !== "HEAD") counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  const best = [...counts].filter(([n, c]) => c > 1 && elsewhere(n)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best?.[0] ?? "";
}
