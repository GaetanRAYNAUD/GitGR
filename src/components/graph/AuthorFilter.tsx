// Filtre du graphe par auteurs (dans la barre de recherche) : liste des auteurs de
// l'historique, l'identité du dépôt en tête ; les commits des auteurs choisis sont mis en avant,
// les autres estompés (y compris au-delà des commits chargés, cf. `author_commits`).

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import type { Author } from "../../lib/types";
import { useGraphFind } from "../../store/graphFind";
import { MultiPicker, type PickOption } from "../MultiPicker";

/** Identifiant d'un auteur pour le filtre (cf. `Author.id`) : son e-mail, ou `<>` suivi de son
 *  nom quand il n'en a pas. */
export const authorIdOf = (name: string, email: string) => (email.trim() ? email : `<>${name}`);

/** Auteurs, avec l'e-mail de l'identité du dépôt (s'il y en a une) en tête ; un auteur sans
 *  e-mail est repéré par son nom (`id`). */
export function authorOptions(authors: Author[], me: string | null, commits: (n: number) => string, you = "vous", noEmail = "sans e-mail"): PickOption[] {
  const mine = me?.toLowerCase() || undefined;
  const isMe = (a: Author) => !!mine && a.email.toLowerCase() === mine;
  const sorted = mine ? [...authors.filter(isMe), ...authors.filter((a) => !isMe(a))] : authors;
  return sorted.map((a) => ({ id: a.id, label: a.name || a.email, detail: `${a.email || noEmail}${isMe(a) ? ` (${you})` : ""} · ${commits(a.count)}` }));
}

export function AuthorFilter({ path, selected }: { path: string; selected: string[] }) {
  const { t } = useTranslation();
  const [data, setData] = useState<{ authors: Author[]; me: string | null } | { error: string } | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([api.repoAuthors(path), api.commitIdentity(path).catch(() => null)]).then(
      ([authors, me]) => live && setData({ authors, me: me?.email ?? null }),
      (e) => live && setData({ error: errorCode(e) }),
    );
    return () => {
      live = false;
    };
  }, [path]);

  // Ouvert sans auteur choisi : le curseur dans le champ, dès que la liste est lue.
  const boxRef = useRef<HTMLDivElement>(null);
  const loaded = !!data && "authors" in data;
  useEffect(() => {
    if (loaded && !selected.length) boxRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    // Une fois, à la lecture de la liste.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const options = useMemo(
    () => (data && "authors" in data ? authorOptions(data.authors, data.me, (n) => t("authorFilter.commits", { count: n }), t("authorFilter.you"), t("authorFilter.noEmail")) : []),
    [data, t],
  );

  if (data && "error" in data)
    return (
      <span className="graph-find-set" role="alert">
        {errorMessage(t, data.error)}
      </span>
    );
  return (
    <div className="author-filter" ref={boxRef}>
      <MultiPicker
        label={t("authorFilter.label")}
        options={options}
        selected={selected}
        onChange={(ids) => useGraphFind.getState().showAuthors(path, ids)}
        disabled={!data}
        placeholder={data ? t("authorFilter.placeholder") : t("authorFilter.loading")}
      />
    </div>
  );
}
