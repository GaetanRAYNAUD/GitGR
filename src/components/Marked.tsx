import { markedParts } from "../lib/fuzzy";

/** Texte dont les lettres trouvées par une recherche floue sont soulignées (`at` : leurs
 *  positions, cf. `fuzzyPositions` ; `null` : texte tel quel). Lu comme le texte entier. */
export function Marked({ text, at }: { text: string; at: number[] | null }) {
  if (!at?.length) return <>{text}</>;
  return (
    <>
      {markedParts(text, at).map((p, i) =>
        p.hit ? (
          <mark key={i} className="fuzzy-hit">
            {p.text}
          </mark>
        ) : (
          p.text
        ),
      )}
    </>
  );
}
