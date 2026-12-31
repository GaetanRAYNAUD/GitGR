// Co-auteurs du commit en préparation, choisis parmi les auteurs du dépôt.

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, errorCode } from "../../lib/api";
import { coAuthorOptions } from "../../lib/coAuthors";
import { errorMessage } from "../../lib/errors";
import type { Author } from "../../lib/types";
import { MultiPicker } from "../MultiPicker";

export function CoAuthors({ path, me, selected, focus, disabled, onChange }: { path: string; me: string | null; selected: string[]; focus: boolean; disabled: boolean; onChange: (people: string[]) => void }) {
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
  return (
    <div className="commit-coauthors" ref={boxRef}>
      <MultiPicker label={t("commit.coAuthors")} options={options} selected={selected} onChange={onChange} disabled={disabled} placeholder={t(authors || error ? "commit.coAuthorsSearch" : "authorFilter.loading")} />
      {error && (
        <p className="input-error" role="alert">
          {errorMessage(t, error)}
        </p>
      )}
    </div>
  );
}
