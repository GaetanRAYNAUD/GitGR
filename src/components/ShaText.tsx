// Phrase qui cite des SHA (« Rebase arrêté sur a1b2c3d… ») : les SHA en police à chasse fixe,
// comme tout nom Git de l'interface.

import { Fragment } from "react";

/** `text` avec chaque SHA abrégé (7 à 40 caractères hexadécimaux) en `.mono`. */
export function ShaText({ text }: { text: string }) {
  const parts = text.split(/\b([0-9a-f]{7,40})\b/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <span key={i} className="mono">
            {p}
          </span>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}
