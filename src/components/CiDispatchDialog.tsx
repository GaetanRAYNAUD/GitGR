// Fenêtre « Lancer un workflow » (GitHub, `workflow_dispatch`) ou « Lancer un pipeline »
// (GitLab) : sur quelle forge, quelle branche (telle que sur le remote : c'est elle que la forge
// lance), quel workflow et ses paramètres (lus dans `.github/workflows` de cette branche), ou
// les variables du pipeline. Ouverte depuis l'écran des exécutions, la section « CI » ou la
// palette. Ctrl+Entrée lance ; Échap ferme ; Tab reste dans la fenêtre.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { trapTab } from "../lib/focusTrap";
import { PROVIDER_NAMES } from "../lib/providers";
import type { DispatchWorkflow } from "../lib/types";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { useApp } from "../store/app";
import { useCiDispatch } from "../store/ciRuns";
import { useGraph } from "../store/graph";
import { accountLogin, pullCtxKey, usePullContexts, type PullContext } from "../store/pullList";
import { useProfiles } from "../store/profiles";
import { Icon } from "./Icon";
import { Picker } from "./Picker";

export function CiDispatchHost() {
  const open = useCiDispatch((s) => s.open);
  return open ? <CiDispatchDialog key={open.id} path={open.path} remote={open.remote} branch={open.branch} /> : null;
}

/** Variables d'un pipeline GitLab, une par ligne (`NOM=valeur`) ; `null` : une ligne invalide. */
export function parseVariables(text: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.indexOf("=");
    const key = at < 0 ? "" : line.slice(0, at).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;
    out[key] = line.slice(at + 1);
  }
  return out;
}

function CiDispatchDialog({ path, remote, branch: initialBranch }: { path: string; remote: string | null; branch: string | null }) {
  const { t } = useTranslation();
  const close = useCiDispatch((s) => s.close);
  const contexts = usePullContexts(path);
  const ref = useRef<HTMLFormElement>(null);
  const [ctxKey, setCtxKey] = useState<string | null>(null);
  const ctx: PullContext | null = contexts.find((c) => pullCtxKey(c) === ctxKey) ?? contexts.find((c) => c.remote === remote && c.account) ?? contexts.find((c) => c.account) ?? contexts[0] ?? null;
  const me = accountLogin(ctx?.account ?? null);
  const gitlab = ctx?.kind === "gitlab";

  // Branches du remote (sans leur préfixe), celle de départ d'abord.
  const refs = useGraph((s) => s.graphs[path]?.refs);
  const branches = useMemo(() => {
    if (!ctx) return [];
    const prefix = `${ctx.remote}/`;
    return (refs?.refs ?? []).filter((r) => r.kind === "remote" && r.short.startsWith(prefix) && r.short !== `${prefix}HEAD`).map((r) => r.short.slice(prefix.length));
  }, [refs, ctx]);
  const head = refs?.headBranch ?? null;
  const pick = (list: string[]) => [initialBranch, head, "main", "master"].find((b): b is string => !!b && list.includes(b)) ?? list[0] ?? null;
  const [branchChoice, setBranch] = useState<string | null>(null);
  const branch = branchChoice !== null && branches.includes(branchChoice) ? branchChoice : pick(branches);

  // Workflows (GitHub) de la branche choisie.
  const [workflows, setWorkflows] = useState<DispatchWorkflow[] | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const ctxRemote = ctx?.remote ?? null;
  useEffect(() => {
    setWorkflows(null);
    if (gitlab || !ctxRemote || !branch) return;
    let live = true;
    api.ciDispatchWorkflows(path, ctxRemote, branch).then(
      (list) => live && setWorkflows(list),
      () => live && setWorkflows([]),
    );
    return () => {
      live = false;
    };
  }, [path, ctxRemote, branch, gitlab]);
  const workflow = workflows?.find((w) => w.file === file) ?? workflows?.[0] ?? null;

  const [values, setValues] = useState<Record<string, string>>({});
  const valueOf = (name: string, fallback: string | null) => values[`${workflow?.file}|${name}`] ?? fallback ?? "";
  const setValue = (name: string, v: string) => setValues((cur) => ({ ...cur, [`${workflow?.file}|${name}`]: v }));
  const [variables, setVariables] = useState("");
  const parsed = parseVariables(variables);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const touched = Object.keys(values).length > 0 || variables.trim() !== "";
  const cancel = useCallback(() => !busy && close(), [busy, close]);
  const outside = useCallback(() => !busy && !touched && close(), [busy, touched, close]);
  useDismiss(ref, true, cancel, outside);
  useRestoreFocus();
  // Le premier champ prend le focus (forge, branche, ou les variables d'un pipeline).
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button:not(:disabled), input, textarea")?.focus();
  }, []);

  const missing = workflow?.inputs.find((i) => i.required && i.kind !== "boolean" && !valueOf(i.name, i.default).trim());
  const blocker = !ctx
    ? t("ci.dispatch.noForge")
    : !ctx.account
      ? t("issues.noAccountFor", { forge: PROVIDER_NAMES[ctx.kind], remote: ctx.remote })
      : !branch
        ? t("ci.dispatch.noBranch", { remote: ctx.remote })
        : null;
  const why = busy || blocker
    ? null
    : !gitlab && workflows === null
      ? t("ci.dispatch.loading")
      : !gitlab && !workflow
        ? t("ci.dispatch.noWorkflow")
        : missing
          ? t("ci.dispatch.required", { name: missing.name })
          : gitlab && parsed === null
            ? t("ci.dispatch.badVariables")
            : null;
  const ready = !blocker && !why && !busy;

  const submit = async () => {
    if (!ready || !ctx || !branch) return;
    setBusy(true);
    setError(null);
    const inputs: Record<string, string> = gitlab ? (parsed ?? {}) : {};
    if (!gitlab && workflow)
      for (const i of workflow.inputs) {
        // Comme affiché : la première option d'un choix sans valeur par défaut, une case décochée.
        const v = valueOf(i.name, i.default ?? (i.kind === "boolean" ? "false" : i.kind === "choice" ? (i.options[0] ?? null) : null));
        if (v !== "" || i.required) inputs[i.name] = v;
      }
    try {
      await api.ciDispatch(ctx.kind, ctx.url, ctx.account, ctx.repo, gitlab ? "" : workflow!.file, branch, inputs);
      close();
      useCiDispatch.getState().launched(ctx);
      useApp.getState().notify(gitlab ? t("ci.dispatch.donePipeline", { branch }) : t("ci.dispatch.done", { name: workflow!.name, branch }));
    } catch (e) {
      setError(errorCode(e));
      setBusy(false);
    }
  };

  const contextLabel = (c: PullContext) => [c.remote, PROVIDER_NAMES[c.kind], c.repo].join(" · ");
  const title = t(gitlab ? "ci.dispatch.titlePipeline" : "ci.dispatch.title");
  const refused = error?.startsWith("ci_dispatch_refused:") ? error.slice("ci_dispatch_refused:".length) : null;

  return (
    <div className="overlay">
      <form
        className="dialog input-dialog ci-dispatch-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ci-dispatch-title"
        ref={ref}
        onKeyDown={(e) => {
          trapTab(e, ref.current);
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.defaultPrevented) {
            e.preventDefault();
            void submit();
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="ci-dispatch-title">{title}</h2>
        {ctx && (
          <p className="account-hint dialog-as">
            <Icon name={ctx.kind} size={14} /> {t("issues.on", { forge: PROVIDER_NAMES[ctx.kind], repo: ctx.repo })}
            {me && <span className="muted"> · {t("release.as", { login: me })}</span>}
          </p>
        )}
        {blocker && (
          <div className="pull-blocker" role="status">
            <p>{blocker}</p>
            {ctx && !ctx.account && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  close();
                  useProfiles.getState().openPage();
                }}
              >
                {t("pr.manageAccounts")}
              </button>
            )}
          </div>
        )}
        {contexts.length > 1 && ctx && (
          <div className="input-field">
            <span>{t("issues.forge")}</span>
            <Picker label={t("issues.forge")} disabled={busy} items={() => contexts.map((c) => ({ label: contextLabel(c), checked: pullCtxKey(c) === pullCtxKey(ctx), onClick: () => setCtxKey(pullCtxKey(c)) }))}>
              <Icon name={ctx.kind} size={14} />
              <span className="picker-text">{contextLabel(ctx)}</span>
            </Picker>
          </div>
        )}
        {branch && (
          <div className="input-field">
            <span>{t("ci.dispatch.branch")}</span>
            <Picker label={t("ci.dispatch.branch")} disabled={busy} items={() => branches.map((b) => ({ label: b, checked: b === branch, onClick: () => setBranch(b) }))}>
              <Icon name="branch" size={14} />
              <span className="picker-text mono">{branch}</span>
            </Picker>
          </div>
        )}
        {!gitlab && workflows && workflows.length > 0 && workflow && (
          <div className="input-field">
            <span>{t("ci.dispatch.workflow")}</span>
            <Picker label={t("ci.dispatch.workflow")} disabled={busy} items={() => workflows.map((w) => ({ label: w.name, title: w.file, checked: w.file === workflow.file, onClick: () => setFile(w.file) }))}>
              <Icon name="ci" size={14} />
              <span className="picker-text">{workflow.name}</span>
            </Picker>
          </div>
        )}
        {!gitlab && workflow && workflow.inputs.length > 0 && (
          <fieldset className="ci-dispatch-inputs" disabled={busy}>
            <legend className="eyebrow">{t("ci.dispatch.inputs")}</legend>
            {workflow.inputs.map((i) => {
              const id = `ci-input-${i.name}`;
              const label = (
                <>
                  <span className="mono">{i.name}</span>
                  {i.required && <span aria-label={t("ci.dispatch.requiredMark")}> *</span>}
                </>
              );
              const hint = i.description ? <span className="ci-input-hint">{i.description}</span> : null;
              if (i.kind === "boolean")
                return (
                  <label key={i.name} className="menu-check ci-input-check">
                    <input type="checkbox" checked={valueOf(i.name, i.default) === "true"} onChange={(e) => setValue(i.name, String(e.target.checked))} />
                    {label}
                    {hint}
                  </label>
                );
              if (i.kind === "choice" && i.options.length)
                return (
                  <div key={i.name} className="input-field">
                    <span>{label}</span>
                    {hint}
                    <Picker label={i.name} items={() => i.options.map((o) => ({ label: o, checked: o === valueOf(i.name, i.default ?? i.options[0]), onClick: () => setValue(i.name, o) }))}>
                      <span className="picker-text">{valueOf(i.name, i.default ?? i.options[0])}</span>
                    </Picker>
                  </div>
                );
              return (
                <label key={i.name} className="input-field" htmlFor={id}>
                  <span>{label}</span>
                  {hint}
                  <input id={id} value={valueOf(i.name, i.default)} inputMode={i.kind === "number" ? "decimal" : undefined} autoComplete="off" onChange={(e) => setValue(i.name, e.target.value)} />
                </label>
              );
            })}
          </fieldset>
        )}
        {gitlab && ctx?.account && (
          <label className="input-field">
            <span>{t("ci.dispatch.variables")}</span>
            <span className="ci-input-hint">{t("ci.dispatch.variablesHint")}</span>
            <textarea className="pf-input mono ci-variables" rows={4} value={variables} disabled={busy} aria-invalid={parsed === null || undefined} placeholder="DEPLOY=staging" onChange={(e) => setVariables(e.target.value)} />
          </label>
        )}
        {error && (
          <p className="input-error" role="alert">
            {refused ? t("ci.dispatch.refused", { message: refused }) : errorMessage(t, error)}
          </p>
        )}
        <div className="dialog-actions">
          {why && (
            <span id="ci-dispatch-why" className="dialog-why">
              {why}
            </span>
          )}
          <button type="button" className="btn" onClick={cancel} disabled={busy}>
            {t("confirm.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={!ready} aria-describedby={why ? "ci-dispatch-why" : undefined} aria-keyshortcuts="Control+Enter" title={t("pr.submitKeys")}>
            {busy ? t("ci.dispatch.running") : t("ci.dispatch.submit")}
          </button>
        </div>
      </form>
    </div>
  );
}
