#!/usr/bin/env node
// Captures de l'app pour le site, prises sur l'interface simulée (`npm run dev`, backend simulé,
// dépôts de démonstration) : chaque écran en français et en anglais, en sombre et en clair.
//
//   npm run dev                      (à la racine du dépôt, port 1420)
//   node site/scripts/captures.mjs   (écrit site/public/captures/<écran>-<langue>-<thème>.png)
//
// À relancer quand l'interface change visiblement. Les données affichées sont celles du
// backend simulé (src/lib/mock*.ts) : rien de réel.

import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.GITGR_UI ?? "http://localhost:1420";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "captures");
const VIEWPORT = { width: 1440, height: 900 };

const STATE = {
  repos: [],
  session: { openTabs: [], active: null },
  settings: { theme: "system", language: "system" },
  profiles: [
    {
      id: "p-boulot",
      name: "Boulot",
      userName: "Camille Dupont",
      userEmail: "camille.dupont@boulot.fr",
      sshKey: null,
      rules: ["gitlab.exemple.fr"],
      color: 1,
      accounts: [
        { id: "gitlab|https://gitlab.exemple.fr|camille.dupont", kind: "gitlab", url: "https://gitlab.exemple.fr", login: "camille.dupont", name: null },
      ],
    },
    {
      id: "p-perso",
      name: "Perso",
      userName: "Camille",
      userEmail: "camille@exemple.fr",
      sshKey: null,
      rules: ["github.com"],
      color: 2,
      accounts: [{ id: "github|https://github.com|camille-demo", kind: "github", url: "https://github.com", login: "camille-demo", name: null }],
    },
  ],
};

const lines = (...l) => l.map((x) => `${x}\n`).join("");
const CONFLICT = {
  repo: "C:/Users/demo/work/api-backend",
  file: "src/config.ts",
  working: lines(
    "import { load } from './env';",
    "<<<<<<< HEAD",
    "export const timeout = 30_000;",
    "export const retries = 3;",
    "=======",
    "export const timeout = 10_000;",
    ">>>>>>> feature/retries",
    "",
    "export function url(path: string) {",
    "<<<<<<< HEAD",
    "  return `${load('API_URL')}/v2/${path}`;",
    "=======",
    "  return new URL(path, load('API_URL')).href;",
    ">>>>>>> feature/retries",
    "}",
  ),
  versions: {
    base: lines(
      "import { load } from './env';",
      "export const timeout = 10_000;",
      "",
      "export function url(path: string) {",
      "  return `${load('API_URL')}/${path}`;",
      "}",
    ),
    ours: lines(
      "import { load } from './env';",
      "export const timeout = 30_000;",
      "export const retries = 3;",
      "",
      "export function url(path: string) {",
      "  return `${load('API_URL')}/v2/${path}`;",
      "}",
    ),
    theirs: lines(
      "import { load } from './env';",
      "export const timeout = 10_000;",
      "",
      "export function url(path: string) {",
      "  return new URL(path, load('API_URL')).href;",
      "}",
    ),
  },
};

/** Revient à l'accueil et ouvre le dépôt simulé suivant (GitGR, puis api-backend…). */
async function openNextRepo(page) {
  const home = page.getByRole("button", { name: /^(Accueil|Home)/ });
  if (await home.count()) await home.first().click();
  await page
    .locator("button", { hasText: /Ouvrir un dépôt|Open a repository/ })
    .first()
    .click();
  await page.waitForTimeout(600);
}

/** Ferme les toasts (profil choisi à l'ouverture…), pour qu'ils ne cachent pas l'écran. */
async function closeToasts(page) {
  const close = page.getByRole("button", { name: /^(Fermer|Close)$/ });
  for (let i = await close.count(); i > 0; i--)
    await close
      .first()
      .click()
      .catch(() => {});
}

async function fresh(page) {
  await page.goto(BASE);
  await page.evaluate((s) => localStorage.setItem("gitgr.mock-state", JSON.stringify(s)), STATE);
  await page.reload();
  await page.waitForLoadState("networkidle");
  // Les toasts (profil choisi à l'ouverture…) cacheraient le bas de l'écran.
  await page.addStyleTag({ content: ".toast-stack { display: none !important; }" });
}

const SCREENS = {
  /** Graphe du dépôt GitGR, un commit sélectionné. */
  async graphe(page) {
    await fresh(page);
    await openNextRepo(page);
    await closeToasts(page);
    await page.getByText("feat(graph): rendu canvas virtualisé").first().click();
    await page.waitForTimeout(400);
  },
  /** Vue de suivi d'une MR (!12). */
  async pr(page) {
    await fresh(page);
    await openNextRepo(page);
    await closeToasts(page);
    await page.locator(".side-pull", { hasText: "!12" }).first().click();
    await page.locator(".pull-view").waitFor();
    await page.waitForTimeout(400);
  },
  /** Page des profils, sous-page des dépôts qui suivent le profil. */
  async profils(page) {
    await fresh(page);
    await openNextRepo(page);
    await closeToasts(page);
    await page
      .getByRole("button", { name: /^(Profils et comptes|Profiles and accounts)$/ })
      .first()
      .click();
    await page.locator(".profiles-page").waitFor();
    await page
      .getByRole("navigation", { name: /^(Sections du profil|Profile sections)$/ })
      .getByRole("button")
      .nth(3)
      .click();
    await page.waitForTimeout(400);
  },
  /** Résolution de conflit en trois panneaux, dans api-backend. */
  async conflits(page) {
    await fresh(page);
    await openNextRepo(page);
    await closeToasts(page);
    await openNextRepo(page);
    await page.evaluate((c) => window.__mockConflict(c.repo, c.file, c.working, c.versions), CONFLICT);
    await page.keyboard.press("F5");
    await page.getByRole("option").filter({ hasText: "config.ts" }).first().click();
    await page.locator(".conflict-status").waitFor();
    await page.waitForTimeout(400);
  },
};

/** Hauteur utile par écran (la page des profils laisse le bas vide) : capture coupée là. */
const HEIGHT = { profils: 560 };

/** Détail de chaque écran pour les petits écrans (`<écran>-<langue>-<thème>-detail.png`). */
const DETAIL = {
  graphe: { x: 240, y: 98, width: 860, height: 520 },
  pr: { x: 240, y: 98, width: 860, height: 600 },
  profils: { x: 470, y: 60, width: 810, height: 440 },
  conflits: { x: 240, y: 98, width: 860, height: 360 },
};

mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const browser = await chromium.launch();
try {
  for (const lang of ["fr", "en"]) {
    for (const theme of ["dark", "light"]) {
      const context = await browser.newContext({ viewport: VIEWPORT, locale: lang === "fr" ? "fr-FR" : "en-US", colorScheme: theme });
      const page = await context.newPage();
      for (const [name, go] of Object.entries(SCREENS)) {
        if (only.length && !only.includes(name)) continue;
        await go(page);
        const file = join(OUT, `${name}-${lang}-${theme}.png`);
        await page.screenshot({ path: file, clip: { x: 0, y: 0, width: VIEWPORT.width, height: HEIGHT[name] ?? VIEWPORT.height } });
        await page.screenshot({ path: file.replace(/\.png$/, "-detail.png"), clip: DETAIL[name] });
        console.log(file);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
