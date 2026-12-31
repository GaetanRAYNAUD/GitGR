// Fenêtres de dialogue demandées par les actions (confirmation, saisie d'un nom) : une à la
// fois, affichée par <DialogHost />. Chaque demande renvoie une promesse résolue par la
// réponse de l'utilisateur (`null` : annulé).

import { create } from "zustand";

export interface Choice {
  id: string;
  label: string;
  /** Action destructive (bouton rouge). */
  danger?: boolean;
}

/** Option d'un choix exclusif (boutons radio), avec ce qu'elle fait. */
export interface RadioOption {
  id: string;
  label: string;
  /** Conséquence de l'option, sous son libellé. */
  hint: string;
  /** Libellé du bouton d'action quand elle est choisie. */
  submit: string;
  /** Action destructive : bouton rouge. */
  danger?: boolean;
}

/** Dépôt concerné par une demande : elle n'est affichée que sur son onglet. Si l'utilisateur est
 *  passé sur un autre entre-temps (pull, merge d'une PR…), elle l'attend. */
interface ForRepo {
  repo?: string;
  /** Proposée d'elle-même après une opération, pas demandée par l'utilisateur : elle attend que la
   *  place soit libre, et une autre demande la remet en attente au lieu de l'annuler. */
  patient?: boolean;
}

export interface ChoiceRequest extends ForRepo {
  kind: "choice";
  title: string;
  body: string;
  /** De la moins à la plus engageante (la dernière est mise en avant). */
  choices: Choice[];
  /** À la place de `choices` : un choix exclusif expliqué, puis un seul bouton d'action. */
  radio?: { label: string; options: RadioOption[]; initial: string };
  /** Cases facultatives sous le choix, décochées à l'ouverture sauf `checked` (rendues par `chooseWith`). */
  checks?: { id: string; label: string; hint: string; checked?: boolean }[];
  /** Sortie d'une commande, en bloc à chasse fixe sous le texte (fin d'un bisect automatique…). */
  output?: string;
  /** Nom de ce bloc pour les lecteurs d'écran (défaut : « Sortie »). */
  outputLabel?: string;
  /** Identifiant Git (chemin d'un dépôt…) sur une ligne à chasse fixe, sous le texte. */
  code?: string;
  /** Icône de la fenêtre (défaut : alerte) ; `agent` pour une demande d'un agent. */
  icon?: "alert" | "agent";
  /** Libellé du bouton qui ferme sans rien faire (« Refuser » d'une demande d'agent) ; défaut : « Retour ». */
  cancelLabel?: string;
}

export interface InputRequest extends ForRepo {
  kind: "input";
  title: string;
  /** Ligne d'explication sous le titre (point de départ d'une branche…). */
  subtitle?: string;
  label: string;
  initial: string;
  submit: string;
  /** Premier champ facultatif (raison d'un verrou…) : vide accepté. */
  optional?: boolean;
  /** Champ masqué (phrase de passe) : ni valeur initiale affichée, ni correction. */
  secret?: boolean;
  /** Nom Git (branche, tag, remote, URL) : champs en police à chasse fixe. */
  mono?: boolean;
  /** Second champ facultatif, sous le premier (URL d'un remote…) ; obligatoire lui aussi,
   *  sauf `optional` (message d'un tag annoté…). */
  second?: { label: string; initial: string; placeholder?: string; optional?: boolean; validate?: (value: string, first: string) => string | null };
  /** Case à cocher facultative sous le champ. */
  checkbox?: { label: string; checked: boolean };
  /** Sans champ de saisie : seulement la liste à cocher (branches à supprimer…). */
  noField?: boolean;
  /** Action destructive : bouton rouge. */
  danger?: boolean;
  /** Liste à cocher facultative (fichiers d'un stash partiel…) : au moins un élément. */
  picks?: {
    label: string;
    items: PickItem[];
    checked: string[];
    /** État d'un élément selon la saisie et la case : précision à droite (remplace `hint`),
     *  `disabled` : ni cochable ni rendu (« existe déjà » d'une branche…). */
    status?: (id: string, value: string, checked: boolean) => { hint?: string; ref?: string; disabled?: boolean };
  };
  /** Libellé du bouton selon le nombre d'éléments cochés (« Créer dans 3 dépôts »). */
  submitFor?: (count: number) => string;
  /** Message d'erreur pour une valeur refusée, `null` si elle convient. */
  validate?: (value: string) => string | null;
  /** Valeurs proposées d'un clic sous le champ (version patch / minor / major d'un tag…). */
  suggestions?: { label: string; items: { label: string; value: string }[] };
}

export interface ChoiceAnswer {
  id: string;
  /** Cases cochées (cf. `ChoiceRequest.checks`). */
  checks: string[];
}

export interface PickItem {
  id: string;
  label: string;
  /** Précision affichée à droite (dossier, « indexé »…). */
  hint?: string;
  /** Nom Git à la suite de la précision, en police à chasse fixe (« depuis `main` »). */
  ref?: string;
}

export interface InputAnswer {
  value: string;
  checked: boolean;
  /** Éléments cochés de la liste, s'il y en a une (dans l'ordre de la liste). */
  picked?: string[];
  /** Valeur du second champ, s'il y en a un. */
  second?: string;
}

/** `id` : numéro de la demande (une nouvelle fenêtre repart d'un état neuf). */
/** `expiresAt` : heure (ms) où la fenêtre sera fermée sans réponse (demande d'un agent), dite
 *  par un décompte. */
type Pending =
  | { id: number; request: ChoiceRequest; resolve: (id: string | null, checks?: string[]) => void; expiresAt?: number }
  | { id: number; request: InputRequest; resolve: (answer: InputAnswer | null) => void; expiresAt?: number };

interface DialogStore {
  current: Pending | null;
  /** Demandes de dépôts ouverts dans un autre onglet, affichées en y revenant, et demandes
   *  `patient` qui attendent la fermeture de celle affichée. */
  waiting: Pending[];
  /** Onglet affiché et onglets ouverts (tenus par store/app.ts). */
  shown: { active: string | null; tabs: string[] };
  /** L'onglet affiché ou les onglets ouverts ont changé : la demande affichée d'un autre dépôt
   *  attend le sien, ce qui attendait ce dépôt s'affiche, et les demandes des onglets fermés sont
   *  annulées. */
  show(active: string | null, tabs: string[]): void;
  /** Propose des choix ; renvoie l'identifiant choisi, `null` si annulé. */
  choose(request: Omit<ChoiceRequest, "kind">): Promise<string | null>;
  /** Comme `choose`, avec les cases cochées. */
  chooseWith(request: Omit<ChoiceRequest, "kind">): Promise<ChoiceAnswer | null>;
  /** Demande une valeur (nom de branche…) ; `null` si annulé. */
  input(request: Omit<InputRequest, "kind">): Promise<InputAnswer | null>;
  /** Ferme la fenêtre affichée avec cette réponse. */
  answer(value: string | InputAnswer | null, checks?: string[]): void;
  /** La fenêtre `id` (si c'est encore elle) sera fermée sans réponse à `at` : décompte affiché. */
  expire(id: number, at: number): void;
}

let seq = 0;

export const useDialogs = create<DialogStore>((set, get) => {
  /** Le dépôt de la demande est ouvert, mais dans un autre onglet. */
  const away = ({ request }: Pending) => {
    const { active, tabs } = get().shown;
    return !!request.repo && request.repo !== active && tabs.includes(request.repo);
  };
  /** Affiche la plus ancienne demande en attente de l'onglet affiché, si la place est libre. */
  const showNext = () => {
    const { current, waiting } = get();
    const first = current ? undefined : waiting.find((w) => !away(w));
    if (first) set({ current: first, waiting: waiting.filter((w) => w !== first) });
  };
  /** Une nouvelle demande remplace (et annule) celle affichée, sauf `patient`. */
  const replace = (next: Pending) => {
    const { current, waiting } = get();
    if (away(next) || (current && next.request.patient)) {
      set({ waiting: [...waiting, next] });
      return;
    }
    if (current?.request.patient) set({ waiting: [...waiting, current] });
    else current?.resolve(null);
    set({ current: next });
  };
  return {
    current: null,
    waiting: [],
    shown: { active: null, tabs: [] },
    show(active, tabs) {
      const before = get().shown.tabs;
      const closed = (w: Pending) => !!w.request.repo && before.includes(w.request.repo) && !tabs.includes(w.request.repo);
      set({ shown: { active, tabs } });
      const { current, waiting } = get();
      const leaves = !!current && (closed(current) || away(current));
      const all = leaves ? [current, ...waiting] : waiting;
      const dropped = all.filter(closed);
      if (leaves || dropped.length) set({ current: leaves ? null : current, waiting: all.filter((w) => !closed(w)) });
      for (const w of dropped) w.resolve(null);
      showNext();
    },
    choose: (request) =>
      new Promise((resolve) => replace({ id: ++seq, request: { kind: "choice", ...request }, resolve: (id: string | null) => resolve(id) })),
    chooseWith: (request) =>
      new Promise((resolve) =>
        replace({ id: ++seq, request: { kind: "choice", ...request }, resolve: (id: string | null, checks: string[] = []) => resolve(id === null ? null : { id, checks }) }),
      ),
    input: (request) =>
      new Promise((resolve) => replace({ id: ++seq, request: { kind: "input", ...request }, resolve })),
    answer(value, checks) {
      const cur = get().current;
      if (!cur) return;
      set({ current: null });
      (cur.resolve as (v: typeof value, c?: string[]) => void)(value, checks);
      showNext();
    },
    expire(id, at) {
      const cur = get().current;
      if (cur?.id === id) set({ current: { ...cur, expiresAt: at } });
    },
  };
});
