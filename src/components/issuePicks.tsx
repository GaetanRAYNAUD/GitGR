// Personnes et étiquettes proposées pour une issue (création, modification) : les listes du
// dépôt en cache (cf. store/pullOptions), plus celles déjà sur l'issue ou déjà choisies (liste
// changée entre-temps). Les équipes (`@org/équipe`) ne s'assignent pas.

import { useEffect, useMemo, useState } from "react";
import { isTeam } from "../lib/pulls";
import type { Label, Person } from "../lib/types";
import { optionsKey, usePullOptions, type OptionsContext } from "../store/pullOptions";
import type { PickOption } from "./MultiPicker";
import { PersonAvatar } from "./PersonAvatar";

export const personKey = (x: Person) => x.login.toLowerCase();

const NO_PEOPLE: Person[] = [];
const NO_LABELS: Label[] = [];

export function useIssuePicks(ctx: OptionsContext | null, seedPeople: Person[] = NO_PEOPLE, seedLabels: Label[] = NO_LABELS) {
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
  return { entry, people, personOptions, labelOptions, keep, persons, refresh: () => ctx && void ensure(ctx, true) };
}
