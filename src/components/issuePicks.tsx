// Personnes, étiquettes et jalons proposés pour une issue (création, modification) : les listes du
// dépôt en cache (cf. store/pullOptions), plus celles déjà sur l'issue ou déjà choisies (liste
// changée entre-temps). Les équipes (`@org/équipe`) ne s'assignent pas.

import { useEffect, useMemo, useState } from "react";
import { isTeam } from "../lib/pulls";
import type { Label, Milestone, Person } from "../lib/types";
import { optionsKey, usePullOptions, type OptionsContext } from "../store/pullOptions";
import type { PickOption } from "./MultiPicker";
import { Picker } from "./Picker";
import { PersonAvatar } from "./PersonAvatar";

export const personKey = (x: Person) => x.login.toLowerCase();

const NO_PEOPLE: Person[] = [];
const NO_LABELS: Label[] = [];

export function useIssuePicks(ctx: OptionsContext | null, seedPeople: Person[] = NO_PEOPLE, seedLabels: Label[] = NO_LABELS, seedMilestone: Milestone | null = null) {
  const key = ctx ? `${optionsKey(ctx)}|${ctx.account ?? ""}` : "";
  const ensure = usePullOptions((s) => s.ensure);
  useEffect(() => {
    if (ctx) void ensure(ctx);
    // `ctx` est rendu par sa clé.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ensure]);
  const entry = usePullOptions((s) => (ctx ? s.entries[optionsKey(ctx)] : undefined));
  const options = entry?.options ?? null;
  const [chosen, setChosen] = useState<Record<string, Person>>({});
  const people = useMemo(() => {
    const m = new Map<string, Person>();
    for (const x of [...seedPeople, ...(options?.people ?? []), ...Object.values(chosen)]) if (!m.has(personKey(x)) && !isTeam(x.login)) m.set(personKey(x), x);
    return m;
  }, [seedPeople, options, chosen]);
  const avatarCtx = ctx ? { kind: ctx.kind, url: ctx.url, account: ctx.account } : null;
  const personOptions = useMemo(
    (): PickOption[] =>
      [...people.values()].map((x) => ({ id: personKey(x), label: x.login, detail: x.name && x.name !== x.login ? x.name : null, icon: <PersonAvatar ctx={avatarCtx} person={x} size={18} /> })),
    // `avatarCtx` est rendu par `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, key],
  );
  const labelOptions = useMemo((): PickOption[] => {
    const m = new Map<string, Label>();
    for (const l of [...seedLabels, ...(options?.labels ?? [])]) if (!m.has(l.name)) m.set(l.name, l);
    return [...m.values()].map((l) => ({ id: l.name, label: l.name, detail: l.description, color: l.color }));
  }, [seedLabels, options]);
  /** Personnes choisies gardées (même si la liste du dépôt change ensuite). */
  const keep = (ids: string[]) =>
    setChosen((c) => {
      const next = { ...c };
      for (const id of ids) {
        const x = people.get(id);
        if (x) next[id] = x;
      }
      return next;
    });
  const persons = (ids: string[]) => ids.map((id) => people.get(id)).filter((x): x is Person => !!x);
  /** Jalons ouverts du dépôt, plus celui de l'issue s'il n'y est plus (fermé depuis). */
  const milestones = useMemo((): Milestone[] => {
    const list = options?.milestones ?? [];
    return seedMilestone && !list.some((m) => m.id === seedMilestone.id) ? [seedMilestone, ...list] : list;
  }, [options, seedMilestone]);
  return { entry, people, personOptions, labelOptions, milestones, keep, persons, refresh: () => ctx && void ensure(ctx, true) };
}

/** Choix du jalon d'une issue : « Aucun » ou un des jalons ouverts. */
export function MilestonePicker({ label, none, milestones, value, onChange, disabled }: { label: string; none: string; milestones: Milestone[]; value: number | null; onChange: (id: number | null) => void; disabled?: boolean }) {
  const chosen = milestones.find((m) => m.id === value) ?? null;
  return (
    <div className="input-field">
      <span aria-hidden="true">{label}</span>
      <Picker
        label={label}
        disabled={disabled}
        items={() => [{ label: none, checked: value === null, onClick: () => onChange(null) }, ...(milestones.length ? (["sep"] as const) : []), ...milestones.map((m) => ({ label: m.title, checked: m.id === value, onClick: () => onChange(m.id) }))]}
      >
        <span className="picker-text">{chosen?.title ?? none}</span>
      </Picker>
    </div>
  );
}
