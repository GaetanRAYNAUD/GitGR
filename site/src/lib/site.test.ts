import { describe, expect, it } from "vitest";
import { parseChangelog } from "./changelog";
import { pickAssets } from "./release";

describe("parseChangelog", () => {
  const text = [
    "# Changelog",
    "",
    "Intro.",
    "",
    "## Non publié",
    "",
    "### Corrections",
    "",
    "- **Pas encore** : ignoré.",
    "",
    "## [0.2.0] — 2026-11-23",
    "",
    "### Nouveautés et améliorations",
    "",
    "- **Graphe** : un élément",
    "  sur deux lignes.",
    "- **Diff** : `code`.",
    "",
    "### Corrections",
    "",
    "- **CI** : corrigé.",
    "",
    "## [0.1.0] — 2026-11-20",
    "",
    "- Première version ([#1](https://example.com/1))",
  ].join("\r\n");

  it("garde les versions datées, sans « Non publié », dans l'ordre du fichier", () => {
    const versions = parseChangelog(text);
    expect(versions.map((v) => [v.version, v.date])).toEqual([
      ["0.2.0", "2026-11-23"],
      ["0.1.0", "2026-11-20"],
    ]);
  });

  it("range les éléments par section et recolle les lignes de suite", () => {
    const [v2, v1] = parseChangelog(text);
    expect(v2.sections).toEqual([
      { title: "Nouveautés et améliorations", items: ["**Graphe** : un élément sur deux lignes.", "**Diff** : `code`."] },
      { title: "Corrections", items: ["**CI** : corrigé."] },
    ]);
    // Éléments sans titre de section (versions anciennes remplies par les titres de PR).
    expect(v1.sections).toEqual([{ title: "", items: ["Première version ([#1](https://example.com/1))"] }]);
  });
});

describe("pickAssets", () => {
  const asset = (name: string) => ({ name, browser_download_url: `https://dl/${name}`, size: 1 });

  it("garde les paquets, sans signatures ni fichiers de l'updater", () => {
    const names = [
      "GitGR-0.5.0-1.x86_64.rpm",
      "GitGR_0.5.0_amd64.AppImage",
      "GitGR_0.5.0_amd64.AppImage.sig",
      "GitGR_0.5.0_amd64.deb",
      "GitGR_0.5.0_universal.app.tar.gz",
      "GitGR_0.5.0_universal.app.tar.gz.sig",
      "GitGR_0.5.0_universal.dmg",
      "GitGR_0.5.0_x64-setup.exe",
      "GitGR_0.5.0_x64-setup.exe.sig",
      "latest.json",
    ];
    const picked = pickAssets(names.map(asset));
    expect(picked.map((a) => [a.name, a.os, a.kind, a.main])).toEqual([
      ["GitGR-0.5.0-1.x86_64.rpm", "linux", "rpm", false],
      ["GitGR_0.5.0_amd64.AppImage", "linux", "appimage", true],
      ["GitGR_0.5.0_amd64.deb", "linux", "deb", false],
      ["GitGR_0.5.0_universal.dmg", "mac", "dmg", true],
      ["GitGR_0.5.0_x64-setup.exe", "windows", "setup", true],
    ]);
  });
});
