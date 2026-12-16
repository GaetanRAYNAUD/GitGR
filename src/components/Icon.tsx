// Icônes au trait (24×24), couleur héritée de `currentColor`.

const PATHS = {
  branch: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9",
  pull: "M12 4v12m-5-5 5 5 5-5M5 20h14",
  push: "M12 20V8m-5 5 5-5 5 5M5 4h14",
  fetch: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  stash: "M4 9h16v11H4zM9 13h6M3 5h18v4H3z",
  pop: "M4 11h16v9H4zM12 16V3m-4 4 4-4 4 4",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7v5l3 2",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  plus: "M12 5v14M5 12h14",
  undo: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  redo: "m15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13",
  pipette: "m2 22 1-1h3l9-9M3 21v-3l9-9m3-3 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z",
  close: "M6 6l12 12M18 6 6 18",
  minimize: "M5 12h14",
  maximize: "M6 6h12v12H6z",
  restore: "M6 9h9v9H6zM9 9V6h9v9h-3",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4",
  check: "m5 12 5 5 9-10",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18",
  cloud:"M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9Z",
  /** Fetch : un nuage et une flèche qui descend (Actualiser garde la flèche circulaire). */
  cloudDown: "M7 17.5H6.5a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 17.6 8 4 4 0 0 1 18 16M12 11v9m-3.5-3.5L12 20l3.5-3.5",
  commit: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM3 12h5M16 12h5",
  tag: "M3 12V4h8l9 9-8 8-9-9ZM7.5 8h.01",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  agent: "M5 9h14v10H5zM12 5v4M12 4h.01M9 13h.01M15 13h.01M9.5 16h5M3 13v2M21 13v2",
  chevron: "m6 9 6 6 6-6",
  back: "M19 12H5m6-6-6 6 6 6",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  sliders: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4",
  edit: "M4 20h4L19.5 8.5l-4-4L4 16ZM13 7l4 4",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  inline: "M4 5h16v14H4zM8 9h8M8 12h8M8 15h5",
  split: "M4 5h16v14H4zM12 5v14M6.5 9h3M6.5 12h3M14.5 9h3M14.5 12h3",
  /** Ignorer les espaces : la barre d'espace (⎵) barrée. */
  whitespace: "M4 10v4h16v-4M5 19 19 5",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  tree: "M4 4h6v4H4zM13 10h7v4h-7zM13 17h7v4h-7zM7 8v11h6M7 12h6",
  file: "M14 3H6v18h12V7l-4-4ZM14 3v4h4",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  worktree: "M3 9a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM7 4h4l2 2",
  /** Submodule : un dépôt rangé dans un autre (une boîte dans une boîte). */
  submodule: "M3 4h18v16H3zM8 9h8v6H8zM3 4l5 5M21 4l-5 5",
  bisect: "M12 3v18M5 8l-3 4 3 4M19 8l3 4-3 4",
  ci: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM10 8.5v7l5.5-3.5z",
  bug: "M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0ZM12 11v8M9.5 5.5 8 3M14.5 5.5 16 3M8 11H4M16 11h4M8 15H4.5M16 15h3.5M8.7 18.3 6.5 21M15.3 18.3l2.2 2.7",
  alert: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5h.01",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20a7.5 7.5 0 0 1 15 0",
  // Équipe (relecteurs) : deux personnes.
  users: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 13.6a6.5 6.5 0 0 1 3.5 6.4",
  filter: "M4 5h16l-6.5 7.5V18l-3 2v-7.5Z",
  // Jalon d'une issue : un fanion (pas l'étiquette des tags Git).
  milestone: "M5 21V4M5 4h11l-2.5 4L16 12H5",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  key: "M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM11 11h10M18 11v3M15 11v2",
  pr: "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM6 9v12M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 15V8a2 2 0 0 0-2-2h-4m2-3-3 3 3 3",
  wand: "M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5",
  merge: "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM6 9v12M18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM6 9a9 9 0 0 0 9 9",
  comment: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.3A8 8 0 1 1 21 12Z",
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  share: "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6M8.6 13.5l6.8 4M15.4 6.5l-6.8 4",
  link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
  github:
    "M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4M9 18c-4.51 2-5-2-7-2",
  gitlab:
    "m22 13.29-3.33-10a.42.42 0 0 0-.14-.18.38.38 0 0 0-.22-.11.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18l-2.26 6.67H8.32L6.1 3.26a.42.42 0 0 0-.1-.18.38.38 0 0 0-.26-.08.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18L2 13.29a.74.74 0 0 0 .27.83L12 21l9.69-6.88a.71.71 0 0 0 .31-.83Z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className ? `ico ${className}` : "ico"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
