// Rangement des secrets (phrases de passe des clés, tokens des comptes) : trousseau du système
// ou mémoire de GitGR (cf. secrets.rs). Choisi au premier secret saisi (`ensureSecretStorage`),
// modifiable dans Réglages › Sécurité (`changeSecretStorage`). En mémoire, un secret qui manque
// est demandé par le backend au premier usage : `listenSecretPrompts` affiche ces demandes, une
// à la fois, sans couper une fenêtre déjà ouverte.

import i18n from "../i18n";
import { api, errorCode } from "../lib/api";
import { PROVIDER_NAMES } from "../lib/providers";
import type { ProviderKind, SecretPrompt, SecretStorage } from "../lib/types";
import { useApp } from "./app";
import { useDialogs } from "./dialogs";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

const remember = (storage: SecretStorage) => useApp.setState((s) => ({ settings: { ...s.settings, secretStorage: storage } }));

/** Passe au rangement `storage` (les secrets y sont déplacés) ; `false` si refusé (trousseau
 *  indisponible…), l'erreur affichée. */
export async function applySecretStorage(storage: SecretStorage): Promise<boolean> {
  try {
    await api.setSecretStorage(storage);
  } catch (e) {
    useApp.setState({ error: errorCode(e) });
    return false;
  }
  remember(storage);
  return true;
}

/** Avant d'enregistrer un secret : le rangement est-il choisi ? Sinon, la question est posée
 *  (les deux options expliquées ; sans trousseau, la mémoire seule). `false` : annulé. */
export async function ensureSecretStorage(): Promise<boolean> {
  if (useApp.getState().settings.secretStorage) return true;
  const info = await api.secretStorageInfo().catch(() => ({ storage: null, keyringAvailable: true }));
  if (info.storage) {
    remember(info.storage);
    return true;
  }
  const options = [
    ...(info.keyringAvailable ? [{ id: "keyring", label: t("secrets.keyring"), hint: t("secrets.keyringHint"), submit: t("secrets.choose") }] : []),
    // Pas encore choisi, c'est le trousseau : ceux d'une version précédente en sont retirés.
    { id: "memory", label: t("secrets.memory"), hint: `${t("secrets.memoryHint")} ${t("secrets.memoryHintMove")}`, submit: t("secrets.choose") },
  ];
  const pick = await useDialogs.getState().choose({
    title: t("secrets.chooseTitle"),
    body: [t("secrets.chooseBody"), info.keyringAvailable ? "" : t("secrets.keyringMissing")].filter(Boolean).join(" "),
    choices: [],
    radio: { label: t("secrets.storage"), options, initial: options[0].id },
  });
  if (pick !== "keyring" && pick !== "memory") return false;
  return applySecretStorage(pick);
}

/** Changement depuis les réglages : vers la mémoire, confirmé (les secrets quittent le
 *  trousseau et seront oubliés à la fermeture) — pas encore choisi aussi : c'est le trousseau. */
export async function changeSecretStorage(storage: SecretStorage): Promise<boolean> {
  const current = useApp.getState().settings.secretStorage;
  if (current === storage) return true;
  if (storage === "memory") {
    const pick = await useDialogs.getState().choose({
      title: t("secrets.toMemoryTitle"),
      body: t("secrets.toMemoryBody"),
      choices: [{ id: "memory", label: t("secrets.toMemory") }],
    });
    if (pick !== "memory") return false;
  }
  const ok = await applySecretStorage(storage);
  if (ok) useApp.getState().notify(t(storage === "memory" ? "secrets.nowMemory" : "secrets.nowKeyring"));
  return ok;
}

/** Libellés de la fenêtre qui demande un secret. */
export function promptText(p: SecretPrompt) {
  if (p.kind === "passphrase") return { title: t("secrets.askPassphraseTitle"), subtitle: p.subject, label: t("secrets.askPassphraseLabel") };
  const [kind, url, login] = p.subject.split("|");
  const host = url?.replace(/^https?:\/\//, "") ?? "";
  const provider = PROVIDER_NAMES[kind as ProviderKind] ?? kind;
  return { title: t("secrets.askTokenTitle", { provider }), subtitle: t("secrets.askTokenSubtitle", { login, host }), label: t("secrets.askTokenLabel") };
}

/** Écoute les demandes du backend et les affiche l'une après l'autre, chacune une fois la
 *  fenêtre en cours fermée. Renvoie de quoi arrêter. */
export async function listenSecretPrompts(): Promise<() => void> {
  const queue: SecretPrompt[] = [];
  let shown: number | null = null;

  const next = () => {
    if (shown !== null || !queue.length || useDialogs.getState().current) return;
    const p = queue.shift()!;
    shown = p.id;
    const text = promptText(p);
    void useDialogs
      .getState()
      .input({ ...text, initial: "", submit: t("secrets.askSubmit"), secret: true })
      .then((answer) => {
        shown = null;
        // Remplacée par une autre fenêtre (pas refusée) : redemandée une fois celle-ci fermée.
        if (!answer && useDialogs.getState().current) {
          queue.unshift(p);
          return;
        }
        void api.answerSecretPrompt(p.id, answer?.value ?? null).catch(() => false);
        next();
      });
  };

  const stopDialogs = useDialogs.subscribe((s) => {
    if (!s.current) next();
  });
  const stopOpen = await api.onSecretPrompt((p) => {
    queue.push(p);
    next();
  });
  const stopClosed = await api.onSecretPromptClosed((id) => {
    const i = queue.findIndex((p) => p.id === id);
    if (i >= 0) queue.splice(i, 1);
    else if (shown === id) useDialogs.getState().answer(null);
  });
  return () => {
    stopDialogs();
    stopOpen();
    stopClosed();
  };
}
