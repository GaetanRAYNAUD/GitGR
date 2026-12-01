import { defineConfig } from "astro/config";

// Site de GitGR : https://git.gaetanraynaud.fr, publié par GitHub Pages
// (.github/workflows/site.yml). Français à la racine, anglais sous /en/.
export default defineConfig({
  site: "https://git.gaetanraynaud.fr",
  trailingSlash: "always",
  i18n: {
    locales: ["fr", "en"],
    defaultLocale: "fr",
    routing: { prefixDefaultLocale: false },
  },
});
