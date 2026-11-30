// Fenêtre « Lancer un workflow » (GitHub, `workflow_dispatch`) ou « Lancer un pipeline »
// (GitLab) : sur quelle forge, quelle branche (telle que sur le remote : c'est elle que la forge
// lance, d'où l'avertissement si la branche locale a des commits non poussés), quel workflow et
// ses paramètres (lus dans `.github/workflows` de cette branche), ou les variables du pipeline.
// Ouverte depuis l'écran des exécutions, la section « CI » ou la palette.
//
// Ctrl+Entrée lance ; Échap ferme, après confirmation si quelque chose a été saisi ; Tab reste
// dans la fenêtre. Les valeurs saisies sont reprises à la prochaine ouverture (même dépôt, le
// temps de la session).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, errorCode } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { trapTab } from "../lib/focusTrap";
import { PROVIDER_NAMES } from "../lib/providers";
import type { DispatchInput, DispatchWorkflow } from "../lib/types";
import { useDismiss } from "../lib/useDismiss";
import { useRestoreFocus } from "../lib/useRestoreFocus";
import { useApp } from "../store/app";
import { useCiDispatch } from "../store/ciRuns";
import { useGraph } from "../store/graph";
import { useOps } from "../store/ops";
import { accountLogin, pullCtxKey, usePullContexts, type PullContext } from "../store/pullList";
import { useProfiles } from "../store/profiles";
import { useCiView } from "../store/range";
import { Icon } from "./Icon";
import { Picker } from "./Picker";

export function CiDispatchHost() {
  const open = useCiDispatch((s) => s.open);
  return open ? <CiDispatchDialog key={open.id} path={open.path} remote={open.remote} branch={open.branch} /> : null;
}

/** Variables d'un pipeline GitLab, une par ligne (`NOM=valeur`) ; `line` : numéro (à partir de
 *  1) de la première ligne invalide. */
/** Liste d'un paramètre `array` (GitLab) : JSON (`["a","b"]`) ou valeurs séparées par des
 *  virgules ; `null` si le JSON n'est pas une liste. Vide : liste vide. */
export function parseList(text: string): unknown[] | null {
  const s = text.trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    try {
      const v: unknown = JSON.parse(s);
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }
  // Une valeur vide (« a,,b », virgule finale) est une erreur de saisie, pas un élément.
  const parts = s.split(",").map((x) => x.trim());
  return parts.some((x) => !x) ? null : parts;
}

/** Valeur d'un paramètre `spec:inputs` dans le type que GitLab attend. */
export function typedInput(i: DispatchInput, v: string): unknown {
  if (i.kind === "boolean") return v === "true";
  if (i.kind === "number") return Number(v.replace(",", "."));
  if (i.kind === "array") return parseList(v) ?? [];
  return v;
}

export function parseVariables(text: string): { vars: Record<string, string> } | { line: number } {
  const vars: Record<string, string> = {};
  const lines = text.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].trim();
    if (!line) continue;
    const at = line.indexOf("=");
    const key = at < 0 ? "" : line.slice(0, at).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return { line: n + 1 };
    vars[key] = line.slice(at + 1);
  }
  return { vars };
}

/** Saisies gardées par dépôt le temps de la session : relancer avec les mêmes valeurs. */
const remembered = new Map<string, { values: Record<string, string>; variables: string }>();

/** Refus de GitHub / GitLab dit dans la langue de l'app quand on le reconnaît ; sinon un
 *  message général, leur texte à part. */
function refusal(t: TFunction, raw: string, branch: string, ctx: PullContext): { text: string; detail: string | null } {
  if (/reference not found|no ref found|ref.*(does not exist|not found)/i.test(raw)) return { text: t("ci.dispatch.refNotFound", { branch, remote: ctx.remote, provider: PROVIDER_NAMES[ctx.kind] }), detail: raw };
  if (/workflow_dispatch/i.test(raw)) return { text: t("ci.dispatch.noTrigger", { branch }), detail: raw };
  return { text: t("ci.dispatch.refusedGeneric", { provider: PROVIDER_NAMES[ctx.kind] }), detail: raw || null };
}

const isNumber = (v: string) => v.trim() === "" || Number.isFinite(Number(v.trim()));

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
  // La branche locale du même nom, qui suit celle-ci, a des commits que la forge ne verra pas.
  const unpushed = useMemo(() => {
    if (!ctx || !branch) return 0;
    const local = refs?.refs.find((r) => r.kind === "local" && r.short === branch && r.upstream === `${ctx.remote}/${branch}`);
    return local?.ahead ?? 0;
  }, [refs, ctx, branch]);
  // Une opération tourne sur le dépôt : pas de push en plus ; `pushing` : celui lancé d'ici.
  const repoBusy = useOps((s) => !!s.running[path]);
  const [pushing, setPushing] = useState(false);
  const pushFirst = async () => {
    setPushing(true);
    await useOps.getState().push(path);
    setPushing(false);
  };
  // Cible de la branche sur le remote : les workflows sont relus quand elle bouge (après un push).
  const remoteTarget = ctx && branch ? (refs?.refs.find((r) => r.kind === "remote" && r.short === `${ctx.remote}/${branch}`)?.target ?? null) : null;

  // Workflows (GitHub) de la branche choisie ; GitLab : les `spec:inputs` de son
  // `.gitlab-ci.yml`, en un seul « workflow » (aucun s'il n'en déclare pas).
  const [workflows, setWorkflows] = useState<DispatchWorkflow[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const ctxRemote = ctx?.remote ?? null;
  useEffect(() => {
    setWorkflows(null);
    setReadError(null);
    if (!ctxRemote || !branch) return;
    let live = true;
    api.ciDispatchWorkflows(path, ctxRemote, branch, gitlab ? "gitlab" : "github").then(
      (list) => live && setWorkflows(list),
      (e) => {
        if (!live) return;
        setWorkflows([]);
        setReadError(errorCode(e));
      },
    );
    return () => {
      live = false;
    };
  }, [path, ctxRemote, branch, gitlab, remoteTarget]);
  const workflow = workflows?.find((w) => w.file === file) ?? workflows?.[0] ?? null;

  const [values, setValues] = useState<Record<string, string>>(() => remembered.get(path)?.values ?? {});
  const fallbackOf = (i: DispatchInput) => i.default ?? (i.kind === "boolean" ? "false" : i.kind === "choice" ? (i.options[0] ?? null) : null);
  const valueOf = (i: DispatchInput) => {
    const v = values[`${workflow?.file}|${i.name}`];
    // Un choix repris qui n'est plus parmi les options (workflow modifié) : la valeur par défaut.
    const ok = v !== undefined && (i.kind !== "choice" || !i.options.length || i.options.includes(v));
    return (ok ? v : fallbackOf(i)) ?? "";
  };
  const setValue = (i: DispatchInput, v: string) => setValues((cur) => ({ ...cur, [`${workflow?.file}|${i.name}`]: v }));
  const [variables, setVariables] = useState(() => remembered.get(path)?.variables ?? "");
  const parsed = parseVariables(variables);
  const badLine = "line" in parsed ? parsed.line : null;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; detail: string | null } | null>(null);
  // Saisi depuis l'ouverture (les valeurs reprises de la fois précédente ne comptent pas).
  const initial = useRef(JSON.stringify([values, variables]));
  const touched = JSON.stringify([values, variables]) !== initial.current;
  const [leaving, setLeaving] = useState(false);
  const cancel = useCallback(() => {
    if (busy) return;
    if (!touched) return close();
    setLeaving((v) => !v);
  }, [busy, touched, close]);
  const outside = useCallback(() => !busy && !touched && close(), [busy, touched, close]);
  useDismiss(ref, true, cancel, outside);
  useRestoreFocus();
  // Le premier champ prend le focus (forge, branche, ou les variables d'un pipeline).
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button:not(:disabled), input, textarea")?.focus();
  }, []);
  const leaveRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const wasLeaving = useRef(false);
  useEffect(() => {
    if (leaving) leaveRef.current?.focus();
    else if (wasLeaving.current) backRef.current?.focus();
    wasLeaving.current = leaving;
  }, [leaving]);

  const missing = workflow?.inputs.find((i) => i.required && i.kind !== "boolean" && !valueOf(i).trim());
  const notNumber = workflow?.inputs.find((i) => i.kind === "number" && !isNumber(valueOf(i)));
  const notList = workflow?.inputs.find((i) => i.kind === "array" && parseList(valueOf(i)) === null);
  const blocker = !ctx
    ? t("ci.dispatch.noForge")
    : !ctx.account
      ? t("issues.noAccountFor", { forge: PROVIDER_NAMES[ctx.kind], remote: ctx.remote })
      : !branch
        ? t("ci.dispatch.noBranch", { remote: ctx.remote })
        : null;
  const why = busy || blocker
    ? null
    : workflows === null
      ? t("ci.dispatch.loading")
      : !gitlab && readError
        ? t("ci.dispatch.readError", { error: errorMessage(t, readError) })
        : !gitlab && !workflow
          ? t("ci.dispatch.noWorkflow")
          : missing
            ? t("ci.dispatch.required", { name: missing.name })
            : notNumber || notList
              ? t("ci.dispatch.fixInputs")
              : badLine !== null
                  ? t("ci.dispatch.fixVariables")
                  : null;
  const ready = !blocker && !why && !busy;

  /** Après un refus : l'élément qui avait le focus, une fois les champs réactivés. */
  const refocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy || !refocus.current) return;
    const back = refocus.current;
    refocus.current = null;
    (ref.current?.contains(back) && !(back as HTMLButtonElement).disabled ? back : ref.current?.querySelector<HTMLElement>("button:not(:disabled), input, textarea"))?.focus();
  }, [busy]);

  const submit = async () => {
    if (!ready || !ctx || !branch) return;
    // Rendu au même endroit si la forge refuse (les champs sont désactivés pendant l'envoi).
    const back = document.activeElement as HTMLElement | null;
    setBusy(true);
    setError(null);
    const vars: Record<string, string> = gitlab && "vars" in parsed ? parsed.vars : {};
    // GitHub : du texte ; GitLab : des valeurs typées (`spec:inputs`), seulement celles qui
    // changent de la valeur par défaut ou sont obligatoires.
    const inputs: Record<string, unknown> = {};
    if (workflow)
      for (const i of workflow.inputs) {
        const v = valueOf(i);
        if (gitlab) {
          if (!i.required && v === (i.default ?? "")) continue;
          inputs[i.name] = typedInput(i, v);
        } else if (v !== "" || i.required) inputs[i.name] = v;
      }
    try {
      await api.ciDispatch(ctx.kind, ctx.url, ctx.account, ctx.repo, gitlab ? "" : workflow!.file, branch, inputs, gitlab ? vars : undefined);
      remembered.set(path, { values, variables });
      close();
      useCiDispatch.getState().launched(path, ctx);
      const remoteName = ctx.remote;
      useApp.getState().notify(gitlab ? t("ci.dispatch.donePipeline", { branch }) : t("ci.dispatch.done", { name: workflow!.name, branch }), false, [
        { label: t("ci.dispatch.show"), onClick: () => useCiView.getState().show(path, null, { remote: remoteName }) },
      ]);
    } catch (e) {
      const code = errorCode(e);
      const raw = code.startsWith("ci_dispatch_refused:") ? code.slice("ci_dispatch_refused:".length) : code === "ci_dispatch_refused" ? "" : null;
      setError(raw === null ? { text: errorMessage(t, code), detail: null } : refusal(t, raw, branch, ctx));
      refocus.current = back;
      setBusy(false);
    }
  };

  const contextLabel = (c: PullContext) => [c.remote, PROVIDER_NAMES[c.kind], c.repo].join(" · ");
  const title = t(gitlab ? "ci.dispatch.titlePipeline" : "ci.dispatch.title");
  const required = (
    <>
      <span aria-hidden="true"> *</span>
      <span className="visually-hidden"> ({t("ci.dispatch.requiredMark")})</span>
    </>
  );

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
            <span>{t("ci.dispatch.forge")}</span>
            <Picker label={t("ci.dispatch.forge")} disabled={busy} items={() => contexts.map((c) => ({ label: contextLabel(c), checked: pullCtxKey(c) === pullCtxKey(ctx), onClick: () => setCtxKey(pullCtxKey(c)) }))}>
              <Icon name={ctx.kind} size={14} />
              <span className="picker-text">{contextLabel(ctx)}</span>
            </Picker>
          </div>
        )}
        {branch && ctx && (
          <div className="input-field">
            <span>{t("ci.dispatch.branch")}</span>
            <Picker label={t("ci.dispatch.branch")} disabled={busy} mono items={() => branches.map((b) => ({ label: b, checked: b === branch, onClick: () => setBranch(b) }))}>
              <Icon name="branch" size={14} />
              <span className="picker-text mono">{branch}</span>
            </Picker>
            {unpushed > 0 && (
              <p className="ci-dispatch-note" role="status">
                <Icon name="push" size={13} />
                <span>{t("ci.dispatch.unpushed", { count: unpushed, branch, remote: ctx.remote, provider: PROVIDER_NAMES[ctx.kind] })}</span>
                {branch === head && (
                  <button type="button" className="link" disabled={busy || repoBusy} onClick={() => void pushFirst()}>
                    {t(pushing ? "ci.dispatch.pushing" : "ci.dispatch.pushFirst")}
                  </button>
                )}
              </p>
            )}
          </div>
        )}
        {ctx?.account && branch && workflows === null && (
          <p className="muted ci-dispatch-loading" role="status">
            {t("ci.dispatch.loading")}
          </p>
        )}
        {!gitlab && workflows && workflows.length > 0 && workflow && (
          <div className="input-field">
            <span>{t("ci.dispatch.workflow")}</span>
            <Picker label={t("ci.dispatch.workflow")} disabled={busy} items={() => workflows.map((w) => ({ label: w.name, title: w.file, checked: w.file === workflow.file, onClick: () => setFile(w.file) }))}>
              <Icon name="ci" size={14} />
              <span className="picker-text">{workflow.name}</span>
            </Picker>
            <span className="ci-input-hint mono">.github/workflows/{workflow.file}</span>
          </div>
        )}
        {workflow && workflow.inputs.length > 0 && (
          <fieldset className="ci-dispatch-inputs" disabled={busy}>
            <legend className="ci-dispatch-legend">
              {t("ci.dispatch.inputs")}
              {gitlab && (
                <span className="ci-input-hint mono" title={t("ci.dispatch.specInputsHint")}>
                  {" "}
                  · {workflow.file}
                </span>
              )}
            </legend>
            {workflow.inputs.map((i) => {
              const id = `ci-input-${i.name}`;
              const hintId = i.description ? `${id}-hint` : undefined;
              const label = (
                <>
                  <span className="mono">{i.name}</span>
                  {i.required && required}
                </>
              );
              const hint = i.description ? (
                <span id={hintId} className="ci-input-hint">
                  {i.description}
                </span>
              ) : null;
              if (i.kind === "boolean")
                return (
                  <div key={i.name} className="ci-input-check">
                    <label className="menu-check">
                      <input type="checkbox" checked={valueOf(i) === "true"} aria-describedby={hintId} onChange={(e) => setValue(i, String(e.target.checked))} />
                      {label}
                    </label>
                    {hint}
                  </div>
                );
              if (i.kind === "choice" && i.options.length)
                return (
                  <div key={i.name} className="input-field">
                    <span>{label}</span>
                    <Picker label={i.name} items={() => i.options.map((o) => ({ label: o, checked: o === valueOf(i), onClick: () => setValue(i, o) }))}>
                      <span className="picker-text">{valueOf(i)}</span>
                    </Picker>
                    {hint}
                  </div>
                );
              const badNumber = i.kind === "number" && !isNumber(valueOf(i));
              const badList = i.kind === "array" && parseList(valueOf(i)) === null;
              const errId = `${id}-error`;
              return (
                <div key={i.name} className="input-field">
                  <label htmlFor={id}>{label}</label>
                  <input
                    id={id}
                    value={valueOf(i)}
                    inputMode={i.kind === "number" ? "decimal" : undefined}
                    autoComplete="off"
                    aria-required={i.required || undefined}
                    aria-invalid={badNumber || badList || undefined}
                    aria-describedby={badNumber || badList ? errId : hintId}
                    placeholder={i.kind === "array" ? t("ci.dispatch.listExample") : i.kind === "number" ? t("ci.dispatch.numberExample") : undefined}
                    onChange={(e) => setValue(i, e.target.value)}
                  />
                  {/* L'erreur sous son champ, à la place de l'aide. */}
                  {badNumber || badList ? (
                    <span id={errId} className="ci-input-error">
                      {t(badNumber ? "ci.dispatch.notNumber" : "ci.dispatch.notList", { name: i.name })}
                    </span>
                  ) : (
                    hint
                  )}
                </div>
              );
            })}
          </fieldset>
        )}
        {gitlab && ctx?.account && (
          <div className="input-field">
            <label htmlFor="ci-variables">{t("ci.dispatch.variables")}</label>
            <textarea
              id="ci-variables"
              className="ci-variables mono"
              rows={4}
              value={variables}
              disabled={busy}
              spellCheck={false}
              aria-invalid={badLine !== null || undefined}
              aria-describedby={badLine !== null ? "ci-variables-error" : "ci-variables-hint"}
              placeholder={t("ci.dispatch.variablesExample")}
              onChange={(e) => setVariables(e.target.value)}
            />
            {badLine !== null ? (
              <span id="ci-variables-error" className="ci-input-error">
                {t("ci.dispatch.badLine", { line: badLine })}
              </span>
            ) : (
              <span id="ci-variables-hint" className="ci-input-hint">
                {t("ci.dispatch.variablesHint")}
              </span>
            )}
          </div>
        )}
        {error && (
          <div className="input-error ci-dispatch-error" role="alert">
            <p>{error.text}</p>
            {error.detail && <p className="mono ci-dispatch-raw">{error.detail}</p>}
          </div>
        )}
        {busy && (
          <p className="visually-hidden" role="status">
            {t("ci.dispatch.running")}
          </p>
        )}
        {leaving ? (
          <div className="dialog-actions pull-leave" role="group" aria-labelledby="ci-dispatch-leave">
            <span id="ci-dispatch-leave" className="dialog-why">
              {t("ci.dispatch.leave")}
            </span>
            <button ref={leaveRef} type="button" className="btn" onClick={() => setLeaving(false)}>
              {t("pr.keepEditing")}
            </button>
            <button type="button" className="btn danger" onClick={close}>
              {t("pr.discard")}
            </button>
          </div>
        ) : (
          <div className="dialog-actions">
            {why && (
              <span id="ci-dispatch-why" className="dialog-why">
                {why}
              </span>
            )}
            <button ref={backRef} type="button" className="btn" onClick={cancel} disabled={busy}>
              {t("confirm.cancel")}
            </button>
            <button type="submit" className="btn primary" disabled={!ready} aria-describedby={why ? "ci-dispatch-why" : undefined} aria-keyshortcuts="Control+Enter" title={t("pr.submitKeys")}>
              {busy ? t("ci.dispatch.running") : t("ci.dispatch.submit")}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
