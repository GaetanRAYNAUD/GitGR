// Réduction d'une image choisie pour une icône d'onglet : dessinée dans un carré de
// `ICON_SIZE` px (en entier, centrée, fond transparent), puis enregistrée en PNG par le backend.
// Une photo de plusieurs Mo devient ainsi quelques Ko dans le dossier de GitGR.

/** Côté de l'icône enregistrée (px) : nette jusqu'à 32 px affichés sur un écran 2x. */
export const ICON_SIZE = 64;

/** Place d'une image `w` × `h` dans un carré `size` : entière, centrée. */
export function fitSquare(w: number, h: number, size = ICON_SIZE): { x: number; y: number; w: number; h: number } {
  if (w <= 0 || h <= 0) return { x: 0, y: 0, w: size, h: size };
  const k = size / Math.max(w, h);
  const [dw, dh] = [Math.round(w * k), Math.round(h * k)];
  return { x: Math.floor((size - dw) / 2), y: Math.floor((size - dh) / 2), w: dw, h: dh };
}

/** L'image `src` (data URL) réduite en PNG carré, en data URL ; `icon_not_image` si la
 *  WebView ne sait pas la lire. */
export async function shrinkIcon(src: string): Promise<string> {
  const img = new Image();
  img.decoding = "async";
  await new Promise<void>((ok, fail) => {
    img.onload = () => ok();
    img.onerror = () => fail("icon_not_image");
    img.src = src;
  });
  // Un SVG sans taille propre se dessine au format du carré.
  const box = fitSquare(img.naturalWidth || ICON_SIZE, img.naturalHeight || ICON_SIZE);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = ICON_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw "icon_not_image";
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, box.x, box.y, box.w, box.h);
  return canvas.toDataURL("image/png");
}
