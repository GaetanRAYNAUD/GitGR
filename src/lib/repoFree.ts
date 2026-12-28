// Un relais d'agent agit lui-même quand GitGR est fermé (cf. src-tauri/src/agent_alone.rs) ;
// GitGR ouvert pendant ce temps attend qu'il ait fini avant d'écrire dans le même dépôt.

import { api } from "./api";

/** Dépôts déjà vus libres : l'app ouverte, plus aucun relais n'y commence d'écriture. */
const free = new Set<string>();

/** Attend que le dépôt soit libre, à la première écriture de la session ; ne rejette jamais. */
export async function repoFree(path: string): Promise<void> {
  if (free.has(path)) return;
  await api.agentRepoFree(path).catch(() => {});
  free.add(path);
}
