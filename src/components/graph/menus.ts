// Menus contextuels des branches, tags et commits (barre latérale et graphe).

import { copyPatch, filePatch, type PatchFile } from "../../lib/patch";
import type { TFunction } from "i18next";
import { remoteProfile } from "../../lib/profiles";
import { pullSource, pullTargetOf } from "../../lib/pulls";
import type { FileDiff, GitRef, RefsInfo, RemoteInfo } from "../../lib/types";
import { api, errorCode } from "../../lib/api";
import { useApp } from "../../store/app";
import { useGraph } from "../../store/graph";
import { leaveStack, pushStack } from "../../store/stack";
import { changedCount, useWork } from "../../store/worktree";
import { useDialogs } from "../../store/dialogs";
import { usePullList } from "../../store/pullList";
import { closeCenterViews, useCiView, useBlameView, useConflictView, useFileHistoryView, useRebaseView } from "../../store/range";
import { useGraphFind } from "../../store/graphFind";
import { defaultRemote, useOps } from "../../store/ops";
import { useBisect } from "../../store/bisect";
import { verdictMenu } from "../../lib/bisectWords";
import { goneBranches, splitRemoteBranch } from "../../lib/refs";
import { useWorktrees } from "../../store/worktrees";
import { useReleaseDialog } from "../ReleaseDialog";
import { useProfiles } from "../../store/profiles";
import { usePublishDialog } from "../../store/publish";
import { usePullDialog } from "../../store/pulls";
import { type MenuHint, type MenuItem, useContextMenu } from "../ContextMenu";
import { authorIdOf } from "./AuthorFilter";
import { startCommitDrag } from "./commitDrag";
import { onHead, squashable } from "../../lib/multiSelect";
import { startReword } from "../../store/reword";
import { remoteMarkOf } from "../RemoteMark";
import { useBranchColorPopover } from "../BranchColorPopover";
import { customColors, DEFAULT_BRANCH_COLORS, exactRule, fixedColor, laneCss, ruleName, withoutExactColor } from "../../lib/branchColors";
import { copyGitgrLink, linkContextOf } from "../../store/links";

const copy = (text: string) => navigator.clipboard?.writeText(text).catch(() => {});

/** Action par défaut d'un double-clic : checkout de la branche (locale ou distante). */
export function checkoutRef(path: string, r: GitRef, refs: RefsInfo | null) {
  const ops = useOps.getState();
  if (r.kind === "local") {
    if (r.short !== refs?.headBranch) ops.checkout(path, r.short);
  } else if (r.kind === "remote") {
    ops.checkoutRemote(path, r.short);
  }
}

/** « pr » / « mr » d'après le provider du remote ; `null` : ni GitHub ni GitLab. */
export function pullTermOf(path: string, refs: RefsInfo, remote: string | null): "pr" | "mr" | null {
  const info = refs.remotes.find((x) => x.name === remote);
  const store = useProfiles.getState();
  const provider = info && remoteMarkOf(store.profiles, store.repoProfiles[path], info)?.provider;
  return provider === "gitlab" ? "mr" : provider === "github" ? "pr" : null;
}

/** PR / MR depuis le menu d'une branche : sur la courante, vers la cible par défaut ; sur une
 *  autre (distante, ou locale qui suit une distante), de la courante vers celle-ci ; sur une
 *  autre locale, aussi depuis elle. `from` : la branche de départ (glisser-déposer d'une
 *  branche qui n'est pas la courante), la courante sinon. */
function pullItems(t: TFunction, path: string, r: GitRef, refs: RefsInfo | null, from?: string): MenuItem[] {
  const head = refs?.headBranch;
  const start = from ?? head;
  if (!refs || !start) return [];
  const show = usePullDialog.getState().show;
  const own = start === head ? undefined : start;
  if (r.kind === "local" && r.short === start) {
    const term = pullTermOf(path, refs, pullSource(refs, start)?.remote ?? null);
    return term ? [{ label: own ? t(`pr.menuCreateFrom_${term}`, { source: start }) : t(`pr.menuCreate_${term}`), onClick: () => show(path, undefined, own) }] : [];
  }
  const target = pullTargetOf(refs, r);
  const source = pullSource(refs, start);
  const term = target && pullTermOf(path, refs, target.remote);
  // Une autre branche locale : une PR / MR depuis elle aussi (vers la cible par défaut).
  const fromIt: MenuItem[] =
    !from && r.kind === "local" && r.short !== head && pullTermOf(path, refs, pullSource(refs, r.short)?.remote ?? null)
      ? [{ label: t(`pr.menuCreateFrom_${pullTermOf(path, refs, pullSource(refs, r.short)?.remote ?? null)}`, { source: r.short }), onClick: () => show(path, undefined, r.short) }]
      : [];
  // Pas vers la branche que suit la branche de départ : ce serait elle-même.
  if (!target || !term || (source && source.remote === target.remote && source.remoteBranch === target.branch)) return fromIt;
  return [
    {
      label: t(`pr.menuTo_${term}`, { source: start, target: `${target.remote}/${target.branch}` }),
      onClick: () => show(path, target, own),
    },
    ...fromIt,
  ];
}

/** Reset de la branche courante sur un commit : une fenêtre où choisir le mode, expliqué
 *  (soft / mixed / hard), comme depuis le menu d'un commit. */
function resetItem(t: TFunction, path: string, sha: string, refs: RefsInfo | null): MenuItem {
  const ops = useOps.getState();
  const head = refs?.headBranch ?? "HEAD";
  const same = !refs?.head || sha === refs.head;
  return {
    label: t("menu.resetHere", { branch: head }),
    // Un reset peut perdre des commits ou des modifications (hard) : marqué comme destructif.
    danger: true,
    disabled: same,
    title: !refs?.head ? t("menu.why.noHead") : same ? t("menu.why.sameCommit", { branch: head }) : undefined,
    onClick: () => void ops.resetTo(path, sha),
  };
}

/** Réécrire la branche courante d'après une autre : rebase interactif, reset. Rien pour elle-même. */
function rewriteItems(t: TFunction, path: string, r: GitRef, refs: RefsInfo | null): MenuItem[] {
  const head = refs?.headBranch ?? "HEAD";
  const isHead = r.kind === "local" && r.short === refs?.headBranch;
  return [
    ...(isHead || !refs?.headBranch ? [] : [{
      label: t("rebase.ontoMenu", { branch: head }),
      title: useWork.getState().repos[path]?.status?.operation ? t("menu.why.operation") : t("rebase.ontoHint", { branch: head, onto: r.short }),
      disabled: !!useWork.getState().repos[path]?.status?.operation,
      onClick: () => useRebaseView.getState().show(path, r.name, r.short, true),
    }]),
    ...(isHead ? [] : [resetItem(t, path, r.target, refs)]),
  ];
}

/** « Plus » d'une branche : le rare, puis ce qui ne change que l'affichage. */
function moreItem(t: TFunction, path: string, r: GitRef, refs: RefsInfo | null): MenuItem {
  const ops = useOps.getState();
  const head = refs?.headBranch ?? "HEAD";
  const merge = isMergeCommit(path, r.target);
  const noHead = !refs?.head;
  // La branche courante sur elle-même : « Cherry-pick du commit de main sur main » n'a pas de sens.
  const isHead = r.kind === "local" && r.short === refs?.headBranch;
  const items: MenuItem[] = [
    ...(r.kind === "local" ? [upstreamSub(t, path, r, refs)] : []),
    ...(r.kind !== "tag" && refs?.remotes.length
      ? [{ label: t("ci.branchMenu"), title: t("ci.branchMenuHint"), onClick: () => useCiView.getState().show(path, r.kind === "remote" ? r.short.slice(r.short.indexOf("/") + 1) : r.short) }]
      : []),
    // Branche locale : le worktree sur elle (sauf si elle est déjà extraite ici), ou sur une
    // nouvelle branche qui en part. Distante : toujours une nouvelle branche.
    r.kind === "local"
      ? {
          label: t("worktrees.newSub"),
          items: [
            {
              label: t("worktrees.onThisBranch", { branch: r.short }),
              title: isHead ? t("worktrees.headWhy") : t("worktrees.newHint"),
              disabled: isHead,
              onClick: () => void useWorktrees.getState().create(path, { branch: r.short }),
            },
            {
              label: t("worktrees.fromThisBranch", { branch: r.short }),
              title: t("worktrees.newHint"),
              onClick: () => void useWorktrees.getState().create(path, { start: r.name, startLabel: r.short }),
            },
          ],
        }
      : {
          label: t("worktrees.newMenu"),
          title: t("worktrees.newHint"),
          onClick: () => void useWorktrees.getState().create(path, { start: r.name, startLabel: r.short }),
        },
    {
      label: t("menu.short.detached"),
      disabled: r.target === refs?.head && !refs?.headBranch,
      onClick: () => ops.checkoutDetached(path, r.target),
    },
    "sep",
    ...(isHead ? [] : [{
      label: t("menu.short.cherryPick", { branch: head }),
      disabled: noHead || r.target === refs?.head || merge,
      title: noHead ? t("menu.why.noHead") : merge ? t("multi.cherryPickMerge") : r.target === refs?.head ? t("menu.why.sameCommit", { branch: head }) : undefined,
      onClick: () => void ops.cherryPick(path, [r.target]),
    }]),
    {
      label: t("menu.short.revert"),
      disabled: noHead || merge,
      title: noHead ? t("menu.why.noHead") : merge ? t("multi.revertMerge") : t("multi.revertHint"),
      onClick: () => void ops.revert(path, [r.target]),
    },
    "sep",
    highlightItem(t, path, r),
    ...branchColorItems(t, r),
  ];
  return { label: t("menu.more"), items };
}

/** Met en avant dans le graphe les commits de la branche ou du tag. */
function highlightItem(t: TFunction, path: string, r: GitRef): MenuItem {
  return { label: t("graphFind.refMenu"), title: t("graphFind.refMenuHint"), onClick: () => void showRefInGraph(path, r) };
}

/** Suppressions possibles : seule, à plat ; plusieurs, dans « Supprimer ». */
const deleteGroup = (t: TFunction, items: MenuItem[]): MenuItem => (items.length > 1 ? { label: t("menu.deleteGroup"), items } : items[0]);

/** Le commit est-il un merge (d'après l'historique chargé) ? */
function isMergeCommit(path: string, sha: string): boolean {
  return (useGraph.getState().graphs[path]?.commits.find((c) => c.sha === sha)?.parents.length ?? 0) > 1;
}

/** Merge de `source` dans la branche locale `target`, après y être passé si ce n'est pas la
 *  courante (auto-stash) : un merge se fait toujours dans la branche extraite. */
async function mergeInBranch(path: string, source: GitRef, target: string) {
  const ops = useOps.getState();
  const head = () => useGraph.getState().graphs[path]?.refs?.headBranch;
  if (target !== head() && (!(await ops.checkout(path, target)) || target !== head())) return;
  await ops.mergeInto(path, source);
}

/** Fichiers en conflit cités dans l'infobulle. */
const FORECAST_FILES = 10;

/** Conflits prévus du merge de `theirs` dans `ours`, ou du rebase de `ours` sur `theirs`, dits
 *  dans le menu (l'action reste directe). */
export const forecastHint = (t: TFunction, path: string, kind: "merge" | "rebase", ours: string, theirs: string) => async (): Promise<MenuHint> => {
  const f = await api.forecast(path, kind === "rebase", ours, theirs);
  if (f.state === "clean") return { text: t("menu.forecast.clean") };
  if (f.state === "upToDate") return { text: t("menu.forecast.upToDate") };
  if (f.state === "unknown") return { text: t("menu.forecast.unknown"), title: t("menu.forecast.unknownHint") };
  const more = f.files.length - FORECAST_FILES;
  return {
    text: f.step ? t("menu.forecast.step", { step: f.step, total: f.total }) : t("menu.forecast.conflicts", { count: f.files.length }),
    // Un conflit peut ne viser aucun fichier (dossier renommé vers deux endroits).
    title: f.files.length ? [t("menu.forecast.files"), ...f.files.slice(0, FORECAST_FILES), ...(more > 0 ? [`+${more}`] : [])].join("\n") : undefined,
    warn: true,
  };
};

/** Merge de la branche dans la courante et, pour une locale, de la courante dans elle ; rebase de
 *  la courante sur elle. */
function integrateItems(t: TFunction, path: string, r: GitRef, refs: RefsInfo | null): MenuItem[] {
  const ops = useOps.getState();
  const head = refs?.headBranch;
  const busy = !!useWork.getState().repos[path]?.status?.operation;
  const why = !head ? t("menu.why.detached") : busy ? t("menu.why.operation") : undefined;
  const label = head ?? "HEAD";
  const current = `refs/heads/${label}`;
  const own = refs?.refs.find((x) => x.kind === "local" && x.short === head);
  return [
    { label: t("menu.short.merge", { branch: label }), disabled: !!why, title: why, hint: forecastHint(t, path, "merge", current, r.name), onClick: () => void ops.mergeInto(path, r) },
    ...(r.kind === "local"
      ? [{ label: t("menu.short.mergeHead", { branch: label }), disabled: !!why || !own, title: why ?? t("menu.why.checkoutFirst", { branch: r.short }), hint: forecastHint(t, path, "merge", r.name, current), onClick: () => void (own && mergeInBranch(path, own, r.short)) }]
      : []),
    { label: t("menu.short.rebase", { branch: label }), disabled: !!why, title: why, hint: forecastHint(t, path, "rebase", current, r.name), onClick: () => void ops.rebaseOnto(path, r) },
  ];
}

/** Push de toute la pile de la branche (la précision dit combien de branches elle compte), et sa
 *  sortie de la pile une fois mergée. Rien quand la branche est seule avec la principale. */
function stackItem(t: TFunction, path: string, r: GitRef, refs: RefsInfo | null): MenuItem[] {
  const trunk = (name: string) => name === "main" || name === "master";
  const others = (refs?.refs ?? []).some((x) => x.kind === "local" && x.short !== r.short && !trunk(x.short));
  if (!others || trunk(r.short)) return [];
  const hint = async (): Promise<MenuHint> => {
    const count = (await api.stack(path, r.short)).length;
    return { text: count > 1 ? t("stack.menuCount", { count }) : t("stack.menuAlone") };
  };
  const exit = async (): Promise<MenuHint> => {
    const e = await api.stackExit(path, r.short);
    return { text: e.above.length === 0 ? t("stack.leaveHintNone") : t(e.merged ? "stack.leaveHintMerged" : "stack.leaveHintUnmerged") };
  };
  const busy = !!useWork.getState().repos[path]?.status?.operation;
  const items: MenuItem[] = [
    ...(refs?.remotes.length ? [{ label: t("stack.menu"), title: t("stack.menuHint"), hint, onClick: () => void pushStack(path, r.short) }] : []),
    { label: t("stack.leave"), disabled: busy, title: busy ? t("menu.why.operation") : t("stack.leaveHint"), hint: exit, onClick: () => void leaveStack(path, r.short) },
  ];
  return [{ label: t("stack.group"), items }];
}

/** Branche suivie : les branches du même nom sur chaque remote, une autre au choix, aucune. */
function upstreamSub(t: TFunction, path: string, r: GitRef, refs: RefsInfo | null): MenuItem {
  const ops = useOps.getState();
  const remotes = (refs?.remotes ?? []).map((x) => x.name);
  const candidates = (refs?.refs ?? []).filter((x) => x.kind === "remote" && remotes.some((rm) => x.short === `${rm}/${r.short}`));
  const items: MenuItem[] = candidates.map((x) => ({
    label: x.short,
    checked: r.upstream === x.short,
    onClick: () => void ops.setUpstream(path, r.short, x.short),
  }));
  if (r.upstream && !candidates.some((x) => x.short === r.upstream)) {
    items.push({ label: r.upstream, checked: true, disabled: true, title: t("menu.why.upstreamGone"), onClick: () => {} });
  }
  items.push(
    { label: t("menu.upstreamOther"), onClick: () => void ops.chooseUpstream(path, r.short) },
    "sep",
    { label: t("menu.upstreamNone"), checked: !r.upstream, onClick: () => void ops.setUpstream(path, r.short, null) },
  );
  return {
    label: r.upstream ? t("menu.upstreamOf", { upstream: r.upstream }) : t("menu.upstream"),
    items,
  };
}

/** Couleur fixe pour le nom de la branche (sans le remote) : la choisir dans une petite
 *  fenêtre au point du clic, ou retirer la règle à ce nom exact. Pastille : la couleur fixe
 *  actuelle de ce nom, quelle que soit la règle qui la donne (cercle vide : aucune). Grisé si les couleurs fixes
 *  sont désactivées dans les réglages. */
export function branchColorItems(t: TFunction, r: GitRef): MenuItem[] {
  const { branchColors, branchColorsOff } = useApp.getState().settings;
  const rules = branchColors ?? DEFAULT_BRANCH_COLORS;
  const name = ruleName(r.kind, r.short);
  const why = branchColorsOff ? t("menu.why.branchColorsOff") : undefined;
  const current = branchColorsOff ? undefined : fixedColor(rules, name);
  // Focus rendu à la fermeture de la fenêtre : ce qui l'avait au moment du clic droit.
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const items: MenuItem[] = [
    {
      label: t("menu.branchColor"),
      disabled: !!branchColorsOff,
      title: why,
      // Cercle vide : aucune couleur fixe pour ce nom (ou couleurs fixes désactivées).
      swatch: current === undefined ? null : laneCss(current, customColors(rules)),
      onClick: () => {
        const { x, y } = useContextMenu.getState().at;
        useBranchColorPopover.getState().show(x, y, name, back);
      },
    },
  ];
  if (exactRule(rules, name)) {
    items.push({
      label: t("menu.branchColorRemove"),
      disabled: !!branchColorsOff,
      title: why,
      onClick: () => {
        const app = useApp.getState();
        app.updateSettings({ branchColors: withoutExactColor(app.settings.branchColors ?? DEFAULT_BRANCH_COLORS, name) });
      },
    });
  }
  return items;
}

/** Clic droit sur une branche (barre latérale ou étiquette du graphe), par groupes : checkout
 *  et réseau, merge / rebase, nouvelle branche et PR / MR, réécriture, gestion ; le rare dans « Plus ». */
export function refMenu(t: TFunction, path: string, r: GitRef, refs: RefsInfo | null): MenuItem[] {
  const ops = useOps.getState();
  const head = refs?.headBranch ?? null;
  const copyName: MenuItem = { label: t("menu.copyName"), onClick: () => copy(r.short) };
  const pulls = pullItems(t, path, r, refs);
  // Le nom une fois, en tête ; les actions dessous parlent de « elle ».
  const header: MenuItem = { header: r.short };
  const newBranch: MenuItem = { label: t("menu.newBranch"), onClick: () => ops.newBranch(path, r.name, r.short) };
  const rewrite = r.kind === "tag" ? [] : rewriteItems(t, path, r, refs);
  const rewriteGroup: MenuItem[] = rewrite.length ? ["sep", ...rewrite] : [];

  if (r.kind === "local") {
    const current = r.short === head;
    const upstream = r.upstream && !r.gone ? r.upstream : null;
    const noUpstream = r.gone ? t("menu.why.gone", { upstream: r.upstream }) : t("menu.why.noUpstream");
    const remoteOf = upstream ? (refs?.refs ?? []).find((x) => x.kind === "remote" && x.short === upstream) : undefined;
    const several = r.gone || !!remoteOf;
    return [
      header,
      ...(current ? [] : [{ label: t("menu.short.checkout"), onClick: () => ops.checkout(path, r.short) }]),
      {
        label: current ? t("menu.pull") : t("menu.short.pullFf"),
        disabled: !upstream,
        title: !upstream ? noUpstream : current ? undefined : t("menu.why.ffOnly"),
        onClick: () => void (current ? ops.pull(path) : ops.fastForward(path, r.short)),
      },
      {
        label: t("menu.push"),
        onClick: () => void (current ? ops.push(path) : ops.pushBranch(path, r.short)),
      },
      ...stackItem(t, path, r, refs),
      ...(current ? [] : (["sep", ...integrateItems(t, path, r, refs)] as MenuItem[])),
      "sep",
      newBranch,
      ...pulls,
      ...rewriteGroup,
      "sep",
      { label: t("menu.rename"), onClick: () => ops.renameBranch(path, r.short) },
      deleteGroup(t, [
        {
          label: several ? t("menu.short.deleteHere") : t("menu.short.delete"),
          danger: true,
          disabled: current,
          title: current ? t("menu.why.deleteCurrent") : undefined,
          onClick: () => ops.deleteBranch(path, r.short),
        },
        ...(r.gone
          ? ([{ label: t("branch.goneMenu", { count: goneBranches(refs).length }), danger: true, disabled: goneBranches(refs).length === 0, onClick: () => ops.deleteGoneBranches(path) }] as MenuItem[])
          : []),
        ...(remoteOf
          ? ([
              { label: t("menu.short.deleteOn", { remote: remoteOf.short }), danger: true, onClick: () => ops.deleteRemoteBranch(path, remoteOf.short) },
              {
                label: t("menu.short.deleteBoth", { remote: remoteOf.short }),
                danger: true,
                disabled: current,
                title: current ? t("menu.why.deleteCurrent") : undefined,
                onClick: () => ops.deleteBoth(path, r.short, remoteOf.short),
              },
            ] as MenuItem[])
          : []),
      ]),
      "sep",
      copyName,
      moreItem(t, path, r, refs),
    ];
  }
  if (r.kind === "remote") {
    // Branche locale qui suit celle-ci : le pull et la suppression des deux passent par elle.
    const local = (refs?.refs ?? []).find((x) => x.kind === "local" && x.upstream === r.short && !x.gone);
    const localCurrent = !!local && local.short === head;
    const split = splitRemoteBranch((refs?.remotes ?? []).map((x) => x.name), r.short);
    return [
      header,
      { label: t("menu.short.checkoutTracking", { branch: local?.short ?? r.short }), onClick: () => ops.checkoutRemote(path, r.short) },
      ...(local
        ? ([
            {
              label: t("menu.pullInto", { branch: local.short }),
              title: localCurrent ? undefined : t("menu.why.ffOnly"),
              onClick: () => void (localCurrent ? ops.pull(path) : ops.fastForward(path, local.short)),
            },
          ] as MenuItem[])
        : []),
      // Une autre branche distante que celle que suit la branche courante : la tirer dedans
      // (stratégie de pull habituelle), sans changer son suivi.
      ...(head && !localCurrent && split
        ? ([{ label: t("menu.pullFromOther", { source: r.short, branch: head }), onClick: () => void ops.pullFrom(path, split.remote, split.local) }] as MenuItem[])
        : []),
      "sep",
      ...integrateItems(t, path, r, refs),
      "sep",
      newBranch,
      ...pulls,
      ...rewriteGroup,
      "sep",
      deleteGroup(t, [
        { label: t("menu.short.deleteRemote"), danger: true, onClick: () => ops.deleteRemoteBranch(path, r.short) },
        ...(local
          ? ([
              {
                label: t("menu.short.deleteLocalOf", { branch: local.short }),
                danger: true,
                disabled: localCurrent,
                title: localCurrent ? t("menu.why.deleteCurrent") : undefined,
                onClick: () => ops.deleteBranch(path, local.short),
              },
              {
                label: t("menu.short.deleteBothRemote", { branch: local.short }),
                danger: true,
                disabled: localCurrent,
                title: localCurrent ? t("menu.why.deleteCurrent") : undefined,
                onClick: () => ops.deleteBoth(path, local.short, r.short),
              },
            ] as MenuItem[])
          : []),
      ]),
      "sep",
      copyName,
      moreItem(t, path, r, refs),
    ];
  }
  const remotes = (refs?.remotes ?? []).map((x) => x.name);
  const remote = defaultRemote(remotes);
  return [
    header,
    newBranch,
    { label: t("menu.checkoutDetached"), onClick: () => ops.checkoutDetached(path, r.target) },
    "sep",
    { label: t("release.menu"), title: t("release.menuHint"), onClick: () => useReleaseDialog.getState().show(path, r.short) },
    remotes.length > 1
      ? { label: t("tag.pushToMenu"), items: remotes.map((name): MenuItem => ({ label: name, onClick: () => void ops.pushTag(path, r.short, name) })) }
      : {
          label: remote ? t("tag.pushTo", { remote }) : t("tag.push"),
          disabled: !remote,
          title: remote ? undefined : t("tag.noRemote"),
          onClick: () => void ops.pushTag(path, r.short, remote ?? undefined),
        },
    { label: t("menu.short.delete"), danger: true, onClick: () => void ops.deleteTag(path, r.short) },
    "sep",
    highlightItem(t, path, r),
    copyName,
  ];
}

/** Branche locale déposée sur une autre (glisser-déposer) : merge de la première dans la
 *  seconde, rebase de la première sur la seconde (checkout d'abord si besoin, avec
 *  l'auto-stash) et, si la première est la courante, PR / MR vers la seconde. */
export function branchDropMenu(t: TFunction, path: string, source: GitRef, target: GitRef, refs: RefsInfo | null): MenuItem[] {
  const ops = useOps.getState();
  const head = refs?.headBranch ?? null;
  const busy = !!useWork.getState().repos[path]?.status?.operation;
  const why = busy ? t("menu.why.operation") : undefined;
  const first = (branch: string) => (branch === head ? undefined : t("menu.why.checkoutFirst", { branch }));
  const merge = () => mergeInBranch(path, source, target.short);
  const rebase = async () => {
    if (source.short !== head && !(await ops.checkout(path, source.short))) return;
    await ops.rebaseOnto(path, target);
  };
  // Une branche distante ne se modifie pas ici : on fusionne une distante dans une locale, on
  // rebase une locale sur une distante (dans les deux sens du glisser).
  const rebaseLocal = async () => {
    if (target.short !== head && !(await ops.checkout(path, target.short))) return;
    await ops.rebaseOnto(path, source);
  };
  // Une branche locale glissée sur une autre : la PR / MR de l'une vers l'autre (courante ou non).
  const pulls = source.kind === "local" ? pullItems(t, path, target, refs, source.short) : [];
  const items: MenuItem[] = [];
  if (target.kind === "local")
    items.push({ label: t("menu.mergeInto", { source: source.short, branch: target.short }), disabled: !!why, title: why ?? first(target.short), hint: forecastHint(t, path, "merge", target.name, source.name), onClick: () => void merge() });
  if (source.kind === "local")
    items.push({ label: t("menu.rebaseOnto", { branch: source.short, onto: target.short }), disabled: !!why, title: why ?? first(source.short), hint: forecastHint(t, path, "rebase", source.name, target.name), onClick: () => void rebase() });
  else if (target.kind === "local")
    items.push({ label: t("menu.rebaseOnto", { branch: target.short, onto: source.short }), disabled: !!why, title: why ?? first(target.short), hint: forecastHint(t, path, "rebase", target.name, source.name), onClick: () => void rebaseLocal() });
  if (pulls.length) items.push(...(items.length ? (["sep"] as MenuItem[]) : []), ...pulls);
  return items;
}

/** Glisser une branche (locale ou distante : étiquette du graphe, barre latérale) sur une autre :
 *  menu merge / rebase / PR au dépôt (cf. `branchDropMenu`). */
export function startBranchDrag(e: React.MouseEvent, t: TFunction, path: string, source: GitRef) {
  startCommitDrag(e, source.short, (drop) => {
    if (drop.ref === source.name) return;
    const refs = useGraph.getState().graphs[path]?.refs ?? null;
    const target = refs?.refs.find((x) => x.name === drop.ref && x.kind !== "tag");
    // Deux distantes : rien à faire ici.
    if (!target || (target.kind === "remote" && source.kind === "remote")) return;
    const items = branchDropMenu(t, path, source, target, refs);
    if (items.length) useContextMenu.getState().open(drop.x, drop.y, items);
  });
}

/** Commit déposé sur une branche locale (glisser-déposer) : cherry-pick dessus, et reset de la
 *  courante ou déplacement d'une autre branche sur ce commit. */
export function commitDropMenu(t: TFunction, path: string, sha: string, target: GitRef, refs: RefsInfo | null): MenuItem[] {
  const ops = useOps.getState();
  const short = sha.slice(0, 7);
  const merge = isMergeCommit(path, sha);
  const there = sha === target.target;
  const current = target.short === refs?.headBranch;
  const pickWhy = merge ? t("multi.cherryPickMerge") : there ? t("menu.why.sameCommit", { branch: target.short }) : undefined;
  return [
    {
      label: current ? t("menu.cherryPickOnto", { sha: short, branch: target.short }) : t("menu.cherryPickOntoOther", { sha: short, branch: target.short }),
      disabled: merge || there || !refs?.head,
      title: pickWhy,
      onClick: () => void ops.cherryPickOnto(path, target.short, [sha]),
    },
    current
      ? resetItem(t, path, sha, refs)
      : {
          label: t("menu.moveBranch", { branch: target.short, sha: short }),
          danger: true,
          disabled: there,
          title: there ? t("menu.why.sameCommit", { branch: target.short }) : undefined,
          onClick: () => void ops.moveBranch(path, target.short, sha),
        },
  ];
}

/** Sélection de plusieurs commits déposée sur une branche locale : cherry-pick du lot dessus
 *  (`ordered` : du plus récent au plus ancien, comme le graphe). */
export function pickedDropMenu(t: TFunction, path: string, ordered: { sha: string; parents: string[] }[], target: GitRef, refs: RefsInfo | null): MenuItem[] {
  const merges = ordered.some((c) => c.parents.length > 1);
  const current = target.short === refs?.headBranch;
  return [
    {
      label: t(current ? "multi.cherryPick" : "multi.cherryPickOther", { count: ordered.length, branch: target.short }),
      title: merges ? t("multi.cherryPickMerge") : t("multi.cherryPickHint", { branch: target.short }),
      disabled: merges || !refs?.head,
      onClick: () => void useOps.getState().cherryPickOnto(path, target.short, ordered.map((c) => c.sha).reverse()),
    },
  ];
}

/** Clic droit sur un remote (en-tête de sa section) : pousser / tirer la branche courante,
 *  profil du remote — celui dont la clé SSH (et le compte) sert pour ce remote —, puis le
 *  gérer (renommer, changer l'URL, supprimer). */
export function remoteMenu(t: TFunction, path: string, remote: RemoteInfo, refs: RefsInfo | null): MenuItem[] {
  const ops = useOps.getState();
  const store = useProfiles.getState();
  const binding = store.repoProfiles[path];
  const choice = binding?.remotes?.[remote.name];
  // Ce que donnerait le choix automatique (règles sur l'URL, sinon profil du dépôt).
  const auto = remoteProfile(store.profiles, { active: binding?.active ?? null, allowed: [] }, remote).profile;
  const branch = refs?.headBranch;
  const set = (id: string | null | undefined) => () => void store.setRemoteProfile(path, remote.name, id);
  const items: MenuItem[] = [{ label: t("remotes.fetch", { remote: remote.name }), onClick: () => void ops.fetchRemote(path, remote.name) }];
  if (branch) {
    items.push(
      { label: t("remotes.push", { branch, remote: remote.name }), onClick: () => ops.push(path, false, remote.name) },
      { label: t("remotes.pull", { branch, remote: remote.name }), onClick: () => ops.pullFrom(path, remote.name) },
      "sep",
    );
  }
  if (store.profiles.length) {
    items.push(
      { label: auto ? t("remotes.auto", { name: auto.name }) : t("remotes.autoNone"), checked: choice === undefined, onClick: set(undefined) },
      ...store.profiles.map((p): MenuItem => ({ label: `${p.name} · ${p.userEmail}`, checked: choice === p.id, onClick: set(p.id) })),
      { label: t("remotes.none"), checked: choice === null, onClick: set(null) },
      "sep",
    );
  }
  items.push(
    { label: t("remotes.rename"), onClick: () => ops.renameRemote(path, remote.name) },
    { label: t("remotes.editUrl"), onClick: () => ops.editRemoteUrl(path, remote.name) },
    { label: t("remotes.remove"), danger: true, onClick: () => ops.removeRemote(path, remote.name) },
    "sep",
    { label: t("remotes.copyUrl"), disabled: !remote.url, onClick: () => copy(remote.url ?? "") },
    { label: t("remotes.addButton"), onClick: () => ops.addRemote(path) },
    { label: t("publish.menu"), onClick: () => usePublishDialog.getState().show(path) },
  );
  return items;
}

/** « Exporter en .patch… » : ces commits (du plus ancien au plus récent) dans un fichier. */
function exportItem(t: TFunction, path: string, shas: string[], merges: boolean): MenuItem {
  const subject = (sha: string) => useGraph.getState().graphs[path]?.commits.find((c) => c.sha === sha)?.subject ?? "";
  return {
    label: t("patchFile.export"),
    title: merges ? t("patchFile.exportMerge") : t("patchFile.exportHint"),
    disabled: merges,
    onClick: () => void useOps.getState().exportPatch(path, shas.map((sha) => ({ sha, subject: subject(sha) }))),
  };
}

/** Clic droit sur une sélection de plusieurs commits (`ordered` : dans l'ordre du graphe,
 *  du plus récent au plus ancien). */
export function pickedMenu(t: TFunction, path: string, ordered: { sha: string; parents: string[]; subject: string }[], refs: RefsInfo | null): MenuItem[] {
  const merges = ordered.some((c) => c.parents.length > 1);
  const canSquash = squashable(ordered);
  const branch = refs?.headBranch ?? "HEAD";
  return [
    {
      label: t("multi.cherryPick", { count: ordered.length, branch }),
      title: merges ? t("multi.cherryPickMerge") : undefined,
      disabled: merges || !refs?.head,
      onClick: () => void useOps.getState().cherryPick(path, ordered.map((c) => c.sha).reverse()),
    },
    {
      label: t("multi.revert", { count: ordered.length }),
      title: merges ? t("multi.revertMerge") : t("multi.revertHint"),
      disabled: merges || !refs?.head,
      onClick: () => void useOps.getState().revert(path, ordered.map((c) => c.sha)),
    },
    {
      label: t("multi.squash", { count: ordered.length }),
      title: canSquash ? t("multi.squashHint") : t("multi.squashNot"),
      disabled: !canSquash || !refs?.head,
      onClick: () => void useOps.getState().squash(path, ordered),
    },
    "sep",
    exportItem(t, path, ordered.map((c) => c.sha).reverse(), merges),
    { label: t("multi.copyShas"), onClick: () => copy(ordered.map((c) => c.sha).join("\n")) },
  ];
}

/** « Tout abandonner » : confirmation, avec « Stasher à la place » pour ne rien perdre. */
export async function askDiscardAll(t: TFunction, path: string, total: number, branch: string | null) {
  const pick = await useDialogs.getState().choose({
    repo: path,
    title: t("staging.discardAllTitle"),
    body: t("staging.discardAllBody", { count: total }),
    choices: [
      { id: "stash", label: t("staging.stashInstead") },
      { id: "discard", label: t("staging.discardAll"), danger: true },
    ],
  });
  const w = useWork.getState();
  if (pick === "stash") void w.stashAll(path, t("staging.stashMessage", { branch: branch ?? "HEAD" }));
  else if (pick === "discard") void w.discardAll(path);
}

/** Clic droit sur la ligne « Modifications en cours » du graphe. */
export function wipMenu(t: TFunction, path: string, branch: string | null, changes: number, hasHead: boolean): MenuItem[] {
  const w = useWork.getState();
  const work = w.repos[path];
  const busy = !!work?.busy;
  // État pas encore lu : le nombre de la ligne fait foi.
  const total = work?.status ? changedCount(work.status) : changes;
  const unstaged = work?.status ? work.status.unstaged.length : changes;
  return [
    { label: t("staging.stageAll"), disabled: busy || unstaged === 0, onClick: () => void w.stageAll(path) },
    {
      label: t("wip.stash"),
      // Sans commit initial, git refuse de stasher.
      title: hasHead ? undefined : t("wip.stashNoCommit"),
      disabled: busy || total === 0 || !hasHead,
      onClick: () => void w.stashAll(path, t("staging.stashMessage", { branch: branch ?? "HEAD" })),
    },
    findFixupItem(t, path),
    "sep",
    { label: t("wip.discardAll"), danger: true, disabled: busy || total === 0, onClick: () => void askDiscardAll(t, path, total, branch) },
  ];
}

/** Clic droit sur un commit du graphe : le courant à plat, le rare dans « Créer ici » et « Plus ». */
export function commitMenu(t: TFunction, path: string, sha: string, refs: RefsInfo | null): MenuItem[] {
  const ops = useOps.getState();
  const here = (refs?.refs ?? []).filter((r) => r.target === sha && r.kind === "local" && r.short !== refs?.headBranch);
  const bisecting = !!useBisect.getState().states[path];
  const link = linkContextOf(path, refs?.remotes);
  return [
    ...here.map((r): MenuItem => ({ label: t("menu.checkoutBranch", { branch: r.short }), onClick: () => ops.checkout(path, r.short) })),
    { label: t("menu.checkoutDetached"), disabled: sha === refs?.head && !refs?.headBranch, onClick: () => ops.checkoutDetached(path, sha) },
    { label: t("menu.newBranch"), onClick: () => ops.newBranch(path, sha, sha.slice(0, 7)) },
    {
      label: t("menu.createHere"),
      items: [
        { label: t("tag.newHere"), onClick: () => void ops.newTag(path, sha, sha.slice(0, 7)) },
        { label: t("worktrees.newMenu"), title: t("worktrees.newHint"), onClick: () => void useWorktrees.getState().create(path, { start: sha, startLabel: sha.slice(0, 7) }) },
      ],
    },
    "sep",
    {
      label: t("menu.cherryPick", { branch: refs?.headBranch ?? "HEAD" }),
      disabled: !refs?.head || sha === refs.head,
      onClick: () => void ops.cherryPick(path, [sha]),
    },
    { label: t("menu.revert"), title: t("multi.revertHint"), disabled: !refs?.head, onClick: () => void ops.revert(path, [sha]) },
    "sep",
    (() => {
      const why = rewordWhy(t, path, sha, refs);
      return { label: t("reword.menu"), title: why ?? t("reword.hint"), disabled: !!why, onClick: () => void startReword(path, sha) };
    })(),
    (() => {
      const why = fixupWhy(t, path, sha, refs);
      return { label: t("fixup.menu"), title: why ?? t("fixup.hint"), disabled: !!why, onClick: () => void ops.fixup(path, sha) };
    })(),
    (() => {
      // Grisée pendant une opération (merge, rebase, cherry-pick… en cours), la raison dite.
      const inOp = !!useWork.getState().repos[path]?.status?.operation;
      return {
        label: t("rebase.fromHere"),
        title: !refs?.headBranch ? t("errors.detached_head") : inOp ? t("menu.why.operation") : t("rebase.fromHereHint", { branch: refs.headBranch }),
        disabled: !refs?.headBranch || inOp,
        onClick: () => openRebaseFrom(path, sha),
      };
    })(),
    {
      label: t("menu.resetHere", { branch: refs?.headBranch ?? "HEAD" }),
      danger: true,
      disabled: !refs?.head || sha === refs.head,
      onClick: () => void ops.resetTo(path, sha),
    },
    "sep",
    // Bisect en cours : ses verdicts servent à chaque commit, ils sortent de « Plus ».
    ...(bisecting ? [...bisectItems(t, path, sha), "sep" as const] : []),
    { label: t("menu.copySha"), onClick: () => copy(sha) },
    {
      label: t("menu.more"),
      items: [
        ...(link ? [{ label: t("links.copy"), title: t("links.copyHint"), onClick: () => copyGitgrLink(link, "commit", sha) }] : []),
        exportItem(t, path, [sha], (useGraph.getState().graphs[path]?.commits.find((c) => c.sha === sha)?.parents.length ?? 0) > 1),
        ...(bisecting ? [] : ["sep" as const, ...bisectItems(t, path, sha)]),
      ],
    },
  ];
}

/** « Commits de … » : filtre le graphe par cet auteur (clic droit sur son nom). */
export function authorItem(t: TFunction, path: string, name: string, email: string): MenuItem {
  // Une résolution de conflit a sa propre sortie (confirmation) : on ne la ferme pas, et le graphe
  // qu'elle cache ne montrerait rien.
  const resolving = !!useConflictView.getState().open[path];
  return {
    label: t("authorFilter.byAuthor", { name: name || email }),
    disabled: resolving,
    title: resolving ? t("menu.why.conflict") : undefined,
    onClick: () => {
      // Depuis les détails, un diff ou une autre vue peut cacher le graphe : retour au graphe.
      closeCenterViews(path);
      usePullList.getState().close(path);
      useGraph.getState().closeDiff(path);
      useWork.getState().closeDiff(path);
      useGraphFind.getState().showAuthors(path, [authorIdOf(name, email)]);
    },
  };
}

/** Pourquoi le message d'un commit ne se modifie pas (`null` : il se modifie). */
export function rewordWhy(t: TFunction, path: string, sha: string, refs: RefsInfo | null): string | null {
  if (!refs?.headBranch) return t("errors.detached_head");
  if (useWork.getState().repos[path]?.status?.operation) return t("menu.why.operation");
  if (!onHead(useGraph.getState().graphs[path]?.commits ?? [], refs.head, sha)) return t("reword.notOnBranch", { branch: refs.headBranch });
  return null;
}

/** « Ajouter l'indexé à un commit… » : GitGR propose lequel. */
export function findFixupItem(t: TFunction, path: string): MenuItem {
  const why = findFixupWhy(t, path);
  return { label: t("fixup.findMenu"), title: why ?? t("fixup.findHint"), disabled: !!why, onClick: () => void useOps.getState().findFixup(path) };
}

/** Pourquoi aucun commit n'est cherché pour l'indexé (`null` : il l'est). */
export function findFixupWhy(t: TFunction, path: string): string | null {
  const refs = useGraph.getState().graphs[path]?.refs;
  const work = useWork.getState().repos[path];
  if (!work?.status?.staged.length) return t("fixup.findNothing");
  if (!refs?.head) return t("fixup.findNoCommit");
  if (work.busy || useOps.getState().running[path]) return t("repo.busy");
  return fixupWhy(t, path, refs.head, refs);
}

/** Pourquoi l'indexé ne s'ajoute pas à ce commit (`null` : il s'ajoute). */
function fixupWhy(t: TFunction, path: string, sha: string, refs: RefsInfo | null): string | null {
  return rewordWhy(t, path, sha, refs) ?? (useWork.getState().repos[path]?.status?.staged.length ? null : t("fixup.nothingStaged"));
}

/** Marques de bisect d'un commit (commencent le bisect au besoin). */
function bisectItems(t: TFunction, path: string, sha: string): MenuItem[] {
  const state = useBisect.getState().states[path];
  const ops = useOps.getState();
  const terms = state?.terms ?? null;
  const items: MenuItem[] = [
    { label: verdictMenu(t, terms, "bad"), title: t("bisect.markHint"), onClick: () => void ops.bisect(path, "bad", sha) },
    { label: verdictMenu(t, terms, "good"), title: t("bisect.markHint"), onClick: () => void ops.bisect(path, "good", sha) },
  ];
  if (state) items.push({ label: t("bisect.markSkip"), title: t("bisect.skipHint"), onClick: () => void ops.bisect(path, "skip", sha) });
  // Pas encore de bisect : le commencer avec d'autres termes que bon / mauvais.
  else
    items.push({
      label: t("bisect.terms.start"),
      title: t("bisect.terms.startHint"),
      items: [
        { label: t("bisect.terms.markNew"), onClick: () => void ops.bisectWithTerms(path, "bad", sha) },
        { label: t("bisect.terms.markOld"), onClick: () => void ops.bisectWithTerms(path, "good", sha) },
      ],
    });
  return items;
}

/** Chemin absolu d'un fichier du dépôt, avec le séparateur du chemin du dépôt. */
export function absolutePath(repo: string, file: string): string {
  const sep = repo.includes("\\") ? "\\" : "/";
  return `${repo.replace(/[\\/]+$/, "")}${sep}${file.split("/").join(sep)}`;
}

/** Ouvre ou montre un fichier. Un programme (ou un script) serait lancé, pas affiché : la question
 *  est posée, le dossier d'abord. */
async function openFile(t: TFunction, repo: string, file: string, how: "open" | "reveal"): Promise<void> {
  try {
    await api.openRepoFile(repo, file, how).catch(async (e) => {
      if (errorCode(e) !== "file_runs") throw e;
      const pick = await useDialogs.getState().choose({
        title: t("runFile.title", { name: file.split("/").pop() ?? file }),
        body: t("runFile.body"),
        code: file,
        choices: [
          { id: "reveal", label: t("menu.revealFile") },
          { id: "run", label: t("runFile.run"), danger: true },
        ],
      });
      if (pick === "reveal") await api.openRepoFile(repo, file, "reveal");
      if (pick === "run") await api.openRepoFile(repo, file, "open", true);
    });
  } catch (e) {
    useApp.setState({ error: errorCode(e) });
  }
}

/** Clic droit sur un dossier : l'ouvrir dans l'explorateur, copier son chemin. */
export function dirMenu(t: TFunction, repo: string, dir: string): MenuItem[] {
  const run = (how: "open" | "reveal") => () =>
    void api.openRepoFile(repo, dir, how).catch((e) => useApp.setState({ error: errorCode(e) }));
  return [
    { label: t("menu.openDir"), onClick: run("open") },
    { label: t("menu.revealFile"), onClick: run("reveal") },
    { label: t("graphFind.fileMenu"), title: t("graphFind.fileMenuHint"), onClick: () => void showFileInGraph(repo, dir) },
    "sep",
    { label: t("menu.copyPath"), onClick: () => copy(dir) },
    { label: t("menu.copyAbsolutePath"), onClick: () => copy(absolutePath(repo, dir)) },
  ];
}

/** Ouvre l'historique d'un fichier à la place du graphe (et ferme ce qui le cacherait). */
export function showFileHistory(repo: string, file: string) {
  usePullList.getState().close(repo);
  useGraph.getState().closeDiff(repo);
  useWork.getState().closeDiff(repo);
  useFileHistoryView.getState().show(repo, file);
}

/** Ouvre la résolution d'un fichier en conflit à la place du graphe. */
export function showConflict(repo: string, file: string) {
  usePullList.getState().close(repo);
  useGraph.getState().closeDiff(repo);
  useWork.getState().closeDiff(repo);
  useConflictView.getState().show(repo, file);
}

/** Ouvre le blame d'un fichier à la place du graphe (au commit `rev`, ou copie de travail). */
export function showBlame(repo: string, file: string, rev: string | null) {
  usePullList.getState().close(repo);
  useGraph.getState().closeDiff(repo);
  useWork.getState().closeDiff(repo);
  useBlameView.getState().show(repo, { file, rev });
}

/** Clic droit sur un fichier (fichiers d'un commit, modifications en cours). `at` : le
 *  commit où le fichier est montré (blame à ce commit ; sinon sur la copie de travail),
 *  `deleted` s'il n'y existe plus (pas de blame). */
export function fileMenu(
  t: TFunction,
  repo: string,
  file: string,
  at?: {
    /** Version du fichier (blame, diff d'un commit) ; `null` : la copie de travail. */
    rev?: string | null;
    deleted?: boolean;
    /** Le fichier dans le diff affiché : « Copier le diff du fichier ». */
    change?: PatchFile;
    /** Lit son diff (plage, stash, PR / MR, modifications en cours) ; par défaut : celui du
     *  commit `rev`. */
    load?: () => Promise<FileDiff>;
    /** Chemin dont montrer l'historique, quand `file` est un ancien nom (blame d'avant un
     *  renommage). */
    historyFile?: string;
  },
): MenuItem[] {
  const change = at?.change;
  const load = at?.load ?? (change && at?.rev ? () => api.commitDiff(repo, at.rev!, change.path, change.oldPath) : null);
  const copyDiff: MenuItem[] =
    change && load
    ? [
        {
          label: t("patch.copyFile"),
          title: t("patch.copyFileHint"),
          onClick: () =>
            void load().then(
              (d) =>
                d.binary || !d.hunks.length
                  ? useApp.getState().notify(t("details.nothing"))
                  : copyPatch(t, filePatch(change, d), t("patch.fileCopied", { file: change.path })),
              (e) => useApp.setState({ error: errorCode(e) }),
            ),
        },
      ]
    : [];
  const run = (how: "open" | "reveal") => () => void openFile(t, repo, file, how);
  // Éditeur des réglages : en premier, le programme du système reste à côté.
  const editor = useApp.getState().settings.editor?.trim();
  const inEditor: MenuItem[] = editor
    ? [
        {
          label: t("menu.openInEditor"),
          title: editor,
          onClick: () => void api.openInEditor(repo, file, editor).catch((e) => useApp.setState({ error: errorCode(e) })),
        },
      ]
    : [];
  return [
    ...inEditor,
    { label: t("menu.openFile"), onClick: run("open") },
    { label: t("menu.revealFile"), onClick: run("reveal") },
    { label: t("fileHistory.menu"), onClick: () => showFileHistory(repo, at?.historyFile ?? file) },
    { label: t("graphFind.fileMenu"), title: t("graphFind.fileMenuHint"), onClick: () => void showFileInGraph(repo, file) },
    {
      label: t("blame.menu"),
      disabled: at?.deleted,
      title: at?.deleted ? t("blame.deleted") : undefined,
      onClick: () => showBlame(repo, file, at?.rev ?? null),
    },
    "sep",
    ...copyDiff,
    { label: t("menu.copyPath"), onClick: () => copy(file) },
    { label: t("menu.copyAbsolutePath"), onClick: () => copy(absolutePath(repo, file)) },
  ];
}

/** Rebase interactif depuis un commit (compris) : base = son parent, ou tout l'historique pour
 *  le premier commit. */
export function openRebaseFrom(path: string, sha: string) {
  const c = useGraph.getState().graphs[path]?.commits.find((x) => x.sha === sha);
  const parent = c?.parents[0] ?? null;
  useRebaseView.getState().show(path, c ? parent : `${sha}^`, sha.slice(0, 7));
}

/** Met en avant dans le graphe les commits d'une branche ou d'un tag (tous ceux qu'elle
 *  contient) ; les autres sont estompés, rien n'est masqué. */
export async function showRefInGraph(repo: string, r: GitRef) {
  try {
    const shas = await api.refCommits(repo, r.name);
    closeCenterViews(repo);
    usePullList.getState().close(repo);
    useGraph.getState().closeDiff(repo);
    useWork.getState().closeDiff(repo);
    useGraphFind.getState().showSet(repo, { label: r.short, shas, kind: "ref" });
  } catch (e) {
    useApp.setState({ error: errorCode(e) });
  }
}

/** Met en avant dans le graphe les commits (toutes branches) qui touchent ce fichier ou ce
 *  dossier ; les autres sont estompés (barre de recherche, Entrée pour passer de l'un à l'autre). */
export async function showFileInGraph(repo: string, file: string) {
  try {
    const shas = await api.fileCommits(repo, file);
    closeCenterViews(repo);
    usePullList.getState().close(repo);
    useGraph.getState().closeDiff(repo);
    useWork.getState().closeDiff(repo);
    useGraphFind.getState().showSet(repo, { label: file, shas });
  } catch (e) {
    useApp.setState({ error: errorCode(e) });
  }
}
