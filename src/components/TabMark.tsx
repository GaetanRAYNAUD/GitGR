// Marque d'un dépôt ou d'un groupe (onglets, accueil, ouverture rapide) : son icône si elle en a
// une, sinon la pastille de sa couleur. Les classes passées (`tab-dot`, `pending`, `sync`, `lg`)
// valent pour l'une comme pour l'autre.

import { useIconUrl } from "../store/icons";

export function TabMark({ color, icon, className }: { color: string; icon?: string; className?: string }) {
  const url = useIconUrl(icon);
  const cls = className ? ` ${className}` : "";
  if (url)
    return (
      <span className={`tab-icon${cls}`}>
        <img src={url} alt="" draggable={false} />
      </span>
    );
  return <span className={`dot${cls}`} style={{ background: color }} />;
}
