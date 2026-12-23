// Réglages › Agents (serveur MCP, cf. store/agents.ts) : activation, niveau d'accès, dépôts
// autorisés, installation dans un agent (repliable une fois un dépôt autorisé) et journal de
// leurs actions.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api";
import { actionText } from "../lib/agents";
import type { AgentLevel, AgentLogEntry } from "../lib/types";
import { useApp } from "../store/app";
import { allowedRepos, consumeActivityFocus, repoLabel, setAgentsLevel, useAgents } from "../store/agents";
import { useGraph } from "../store/graph";
import { Icon } from "./Icon";
import { agentLevelItems } from "./groupMenus";
import { Picker } from "./Picker";
import { Check, Row, Segmented } from "./SettingRows";

/** `"C:\…\GitGR.exe"` : entre guillemets si le chemin a des espaces. */
const quoted = (exe: string) => (/\s/.test(exe) ? `"${exe}"` : exe);

/** Texte à copier, avec « Copier ». `code` : commande ou configuration, à chasse fixe et sans
 *  retour à la ligne (le bloc défile) ; sinon de la prose (la consigne), qui revient à la ligne. */
function CopyBlock({ id, text, label, code }: { id: string; text: string; label: string; code?: boolean }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="ag-copy">
      <pre id={id} className={code ? "ag-code mono" : "ag-code ag-prose"} aria-label={label}>
        {text}
      </pre>
      <button
        className="btn sm ag-copy-btn"
        aria-label={t("agents.copyLabel", { what: label })}
        onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}
      >
        <Icon name={copied ? "check" : "copy"} size={14} />
        {copied ? t("agents.copied") : t("agents.copy")}
      </button>
      <span className="visually-hidden" role="status">
        {copied ? t("agents.copied") : ""}
      </span>
    </div>
  );
}

/** Ouvre le dépôt d'une entrée du journal et y montre son commit. */
async function reveal(entry: AgentLogEntry) {
  if (!entry.repo || !entry.sha) return;
  const opened = await useApp.getState().openPath(entry.repo);
  if (opened) await useGraph.getState().reveal(opened, entry.sha);
}

/** Journal des actions des agents, la plus récente en haut : liste à une tabulation (↑ ↓,
 *  Entrée révèle le commit). Ouvert depuis « Activité des agents » : la liste prend le focus. */
function ActivityList() {
  const { t, i18n } = useTranslation();
  const log = useAgents((s) => s.log);
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    void useAgents.getState().loadLog();
  }, []);
  const entries = [...(log ?? [])].reverse();
  const at = Math.min(cursor, Math.max(0, entries.length - 1));
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [at]);
  useEffect(() => {
    if (log === null || !consumeActivityFocus()) return;
    // Après la page, qui met d'abord le focus sur sa barre latérale.
    requestAnimationFrame(() => {
      headingRef.current?.scrollIntoView?.({ block: "start" });
      listRef.current?.focus({ preventScroll: true });
    });
  }, [log]);
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" });
  return (
    <>
      <h3 className="ag-heading" id="st-agents-activity" ref={headingRef}>
        {t("agents.activity")}
      </h3>
      {log === null ? null : entries.length === 0 ? (
        <p className="st-status">{t("agents.activityEmpty")}</p>
      ) : (
        <ul
          ref={listRef}
          className="ag-log"
          role="listbox"
          tabIndex={0}
          aria-labelledby="st-agents-activity"
          aria-activedescendant={`ag-log-${at}`}
          onKeyDown={(e) => {
            const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: entries.length - 1 }[e.key];
            if (next !== undefined) {
              e.preventDefault();
              setCursor(Math.max(0, Math.min(entries.length - 1, next)));
            } else if (e.key === "Enter" && entries[at]?.sha) {
              e.preventDefault();
              void reveal(entries[at]);
            }
          }}
        >
          {entries.map((e, i) => {
            const action = actionText(e.tool, e.summary);
            const result = `${t(`agents.result.${e.result}`)}${e.error && e.result === "error" ? ` (${e.error})` : ""}`;
            return (
              <li
                key={`${e.at}-${i}`}
                id={`ag-log-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === at}
                className={i === at ? "ag-log-row on" : "ag-log-row"}
                onClick={() => setCursor(i)}
                onDoubleClick={() => void reveal(e)}
              >
                <span className={`ag-dot ${e.result}`} aria-hidden="true" />
                <span className="ag-log-main">
                  <span className="ag-log-summary" title={e.summary}>
                    {action.label}
                    {action.rest && <span className="mono"> {action.rest}</span>}
                  </span>
                  <span className="ag-log-meta">
                    {[date.format(new Date(e.at)), e.client, e.repo ? repoLabel(e.repo) : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {e.sha && e.repo && (
                  // Atteint au clavier par Entrée sur la ligne (la liste n'a qu'un arrêt de tabulation).
                  <button className="link ag-log-reveal" tabIndex={-1} onClick={() => void reveal(e)}>
                    {t("agents.reveal")}
                  </button>
                )}
                {/* Après « Afficher » : les états restent alignés à droite. */}
                <span className={`ag-log-result ${e.result}`} title={result}>
                  {result}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export function AgentsSection() {
  const { t } = useTranslation();
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  // Relus quand une autorisation de session change (celles des réglages : `settings`).
  useAgents((s) => s.session);
  useAgents((s) => s.sessionWorktrees);
  const [exe, setExe] = useState<string | null>(null);
  useEffect(() => {
    void api.mcpCommand().then(setExe, () => setExe(null));
  }, []);
  const enabled = !!settings.agentsEnabled;
  const level: AgentLevel = settings.agentsLevel ?? "common";
  const repos = allowedRepos();
  const command = exe ? `claude mcp add gitgr -- ${quoted(exe)} mcp` : "";
  const json = exe ? JSON.stringify({ mcpServers: { gitgr: { command: exe, args: ["mcp"] } } }, null, 2) : "";
  return (
    <>
      <Check id="st-agents" title={t("agents.enable")} help={t("agents.enableHint")} checked={enabled} onChange={(v) => update({ agentsEnabled: v })} />
      {!enabled && <p className="st-status">{t("agents.offHint")}</p>}
      {enabled && (
        <>
          <Row id="st-agents-level" title={t("agents.levelTitle")}>
            <Segmented<AgentLevel>
              labelledBy="st-agents-level"
              value={level}
              onChange={(l) => setAgentsLevel(l)}
              options={(["read", "common", "all"] as const).map((l) => ({ value: l, label: t(`agents.levels.${l}`), hint: t(`agents.levelHint.${l}`) }))}
            />
          </Row>
          <Check
            id="st-agents-notify"
            title={t("agents.notify")}
            help={t("agents.notifyHint")}
            checked={!settings.agentsNotifyOff}
            onChange={(v) => update({ agentsNotifyOff: !v })}
          />
          {/* Servi une fois : ouvert tant qu'aucun dépôt n'est autorisé, replié ensuite. */}
          <details className="ag-setup" open={repos.length === 0 || undefined}>
            <summary className="ag-heading">{t("agents.setupTitle")}</summary>
            {exe && (
              <>
                <Row id="st-agents-claude" title={t("agents.claudeCommand")} help={t("agents.claudeCommandHint")}>
                  <CopyBlock id="st-agents-claude-cmd" text={command} label={t("agents.claudeCommand")} code />
                </Row>
                <Row id="st-agents-json" title={t("agents.otherClients")} help={t("agents.otherClientsHint")}>
                  <CopyBlock id="st-agents-json-cmd" text={json} label={t("agents.otherClients")} code />
                </Row>
              </>
            )}
            <Row id="st-agents-rule" title={t("agents.ruleTitle")} help={t("agents.ruleHint")}>
              <CopyBlock id="st-agents-rule-text" text={t("agents.rule")} label={t("agents.ruleTitle")} />
            </Row>
          </details>
          <h3 className="ag-heading" id="st-agents-repos">
            {t("agents.repos")}
          </h3>
          {repos.length === 0 ? (
            <p className="st-status">{t("agents.reposEmpty")}</p>
          ) : (
            <ul className="ag-repos" aria-labelledby="st-agents-repos">
              {repos.map(({ path: r, repo, worktrees }) => (
                <li key={r} className="ag-repo">
                  <span className="ag-repo-main">
                    <span className="ag-repo-name" title={repoLabel(r)}>
                      {repoLabel(r)}
                    </span>
                    {/* Coupé par le début : la fin du chemin distingue deux dépôts du même nom. */}
                    <span className="ag-repo-path mono" title={r}>
                      <bdi>{r}</bdi>
                    </span>
                    {worktrees && (
                      <span className="ag-repo-once">
                        {t(!repo ? "agents.onlyWorktrees" : worktrees === "session" && repo === "always" ? "agents.withWorktreesSession" : "agents.withWorktrees")}
                      </span>
                    )}
                    {(repo ?? worktrees) === "session" && <span className="ag-repo-once">{t("agents.thisSession")}</span>}
                  </span>
                  <Picker label={t("agents.repoLevel", { repo: repoLabel(r) })} items={() => agentLevelItems(t, r)}>
                    {settings.agentRepoLevels?.[r] ? t(`agents.levels.${settings.agentRepoLevels[r]}`) : t("agents.levelDefault", { level: t(`agents.levels.${level}`) })}
                  </Picker>
                  <button className="btn sm ag-repo-revoke" aria-label={t("agents.revokeRepo", { repo: repoLabel(r) })} onClick={() => useAgents.getState().revoke(r)}>
                    {t("agents.cutAccess")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <ActivityList />
    </>
  );
}
