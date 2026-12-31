// Co-auteurs du commit en préparation, choisis parmi les auteurs du dépôt.

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { coAuthorOptions } from "../../lib/coAuthors";
import { errorMessage } from "../../lib/errors";
import type { Author } from "../../lib/types";
import { pressed } from "../../lib/useShortcut";
import { MultiPicker } from "../MultiPicker";

export function CoAuthors({
  path,
  me,
  selected,
  focus,
  disabled,
  onChange,
  onSubmit,
}: {
  path: string;
  me: string | null;
  selected: string[];
  /** Mettre le curseur dans le champ. */
  focus: boolean;
  disabled: boolean;
  onChange: (people: string[]) => void;
  /** Raccourci de commit, tapé depuis le champ. */
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const [authors, setAuthors] = useState<Author[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    api.repoAuthors(path).then(
      (list) => live && setAuthors(list),
      (e) => live && setError(errorCode(e)),
    );
    return () => {
      live = false;
    };
  }, [path]);
  // Ouvert par son bouton (pas par un amend) : le curseur dans le champ.
  useEffect(() => {
    if (focus) boxRef.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, [focus]);
  const options = useMemo(() => coAuthorOptions(authors ?? [], me, selected), [authors, me, selected]);
  const loading = authors || error ? undefined : t("authorFilter.loading");
  return (
    <div
      className="commit-coauthors"
      ref={boxRef}
      // Avant le champ, où Entrée choisit la personne surlignée.
      onKeyDownCapture={(e) => {
        if (!pressed(e.nativeEvent, "commit")) return;
        e.preventDefault();
        e.stopPropagation();
        onSubmit();
      }}
    >
      <MultiPicker label={t("commit.coAuthors")} options={options} selected={selected} onChange={onChange} disabled={disabled} placeholder={loading ?? t("commit.coAuthorsSearch")} emptyText={loading} />
      {error && (
        <p className="input-error" role="alert">
          {errorMessage(t, error)}
        </p>
      )}
    </div>
  );
}
