// Bouton de choix qui ouvre un menu (profils, comptes) : il montre des avatars, ce qu'un
// <select> ne sait pas faire. Partagé par les fenêtres de clone et de publication.

import { useId, useRef } from "react";
import type { Profile } from "../lib/types";
import { FILTER_FROM, isHeader, type MenuItem, openMenuBelow } from "./ContextMenu";
import { Icon } from "./Icon";
import { ProfileAvatar } from "./ProfileAvatar";

/** Avatar du profil (image, sinon initiales sur sa couleur) ; cercle vide pour « aucun ». */
export function ProfileMark({ profile }: { profile: Profile | null }) {
  if (!profile) return <span className="menu-swatch none" aria-hidden="true" />;
  return <ProfileAvatar profile={profile} className="picker-avatar" />;
}

/** `mono` : choix qui sont des identifiants Git (branches) ; `filter` : champ de filtre dans le
 *  menu, d'office au-delà de `FILTER_FROM` choix. */
export function Picker({ label, disabled, items, children, mono, filter }: { label: string; disabled?: boolean; items: () => MenuItem[]; children: React.ReactNode; mono?: boolean; filter?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const id = useId();
  // Nom lu : le libellé puis la valeur choisie (« Profil, Travail »), pas le libellé seul.
  return (
    <button
      ref={ref}
      type="button"
      className="pf-input picker"
      aria-labelledby={`${id}-l ${id}-v`}
      aria-haspopup="menu"
      disabled={disabled}
      onClick={() => {
        if (!ref.current) return;
        const list = items();
        const count = list.filter((i) => i !== "sep" && !isHeader(i)).length;
        openMenuBelow(ref.current, list, { mono, filter: filter ?? count > FILTER_FROM });
      }}
    >
      <span id={`${id}-l`} className="visually-hidden">
        {label}
      </span>
      <span id={`${id}-v`} className="picker-value">
        {children}
      </span>
      <Icon name="chevron" size={14} />
    </button>
  );
}
