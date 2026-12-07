import type { ImageDataLike } from './preprocess';

export interface Point {
  x: number;
  y: number;
}

/** Coins d'un document : haut-gauche, haut-droit, bas-droit, bas-gauche. */
export type Quadrilatere = [Point, Point, Point, Point];

/** Rapport largeur / hauteur du format ID-1 (ISO/IEC 7810) : 85,60 × 53,98 mm. */
export const RAPPORT_ID1 = 85.6 / 53.98;

/**
 * Homographie qui envoie les quatre points `de` sur les quatre points `vers`.
 * Rend les 9 coefficients ligne par ligne, le dernier valant 1.
 *
 * Transformation linéaire directe : chaque correspondance donne deux équations,
 * soit un système 8 × 8 résolu par élimination de Gauss à pivot partiel. Trois
 * points alignés rendent le système singulier : aucune perspective ne les sépare.
 */
export function homographie(de: Quadrilatere, vers: Quadrilatere): number[] {
  // Le système n'est singulier que si `de` l'est : des points d'arrivée alignés donnent
  // une transformation qui écrase l'image sur une droite, sans erreur. On les refuse ici.
  if (degenere(vers)) throw new Error('Quadrilatère dégénéré');
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = de[i] as Point;
    const { x: u, y: v } = vers[i] as Point;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }

  // Seuil relatif à l'amplitude du système : les coordonnées vont jusqu'au millier,
  // leurs produits au million, un seuil absolu n'aurait pas de sens.
  const amplitude = Math.max(...a.flatMap((ligne) => ligne.slice(0, 8).map(Math.abs)));
  const seuil = amplitude * 1e-12;

  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let l = col + 1; l < 8; l++) {
      if (Math.abs(a[l]?.[col] as number) > Math.abs(a[pivot]?.[col] as number)) pivot = l;
    }
    if (!(Math.abs(a[pivot]?.[col] as number) > seuil)) throw new Error('Quadrilatère dégénéré');
    [a[col], a[pivot]] = [a[pivot] as number[], a[col] as number[]];
    const ligneCol = a[col] as number[];
    for (let l = 0; l < 8; l++) {
      if (l === col) continue;
      const ligne = a[l] as number[];
      const f = (ligne[col] as number) / (ligneCol[col] as number);
      for (let c = col; c < 9; c++) ligne[c] = (ligne[c] as number) - f * (ligneCol[c] as number);
    }
  }

  const h = a.map((ligne, i) => (ligne[8] as number) / (ligne[i] as number));
  h.push(1);
  return h;
}

/** Vrai si trois des quatre points sont alignés, à l'échelle du quadrilatère près. */
function degenere(q: Quadrilatere): boolean {
  const echelle = Math.max(...q.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]), 1) ** 2;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Point;
    const b = q[(i + 1) % 4] as Point;
    const c = q[(i + 2) % 4] as Point;
    const aire = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    if (Math.abs(aire) <= 1e-9 * echelle) return true;
  }
  return false;
}

/** Applique une homographie à un point. */
export function appliquer(h: number[], p: Point): Point {
  const [a, b, c, d, e, f, g, i] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const w = g * p.x + i * p.y + 1;
  return { x: (a * p.x + b * p.y + c) / w, y: (d * p.x + e * p.y + f) / w };
}

/**
 * Projette le quadrilatère `coins` de l'image sur un rectangle aux proportions ID-1,
 * large de `largeur` pixels. Échantillonnage bilinéaire ; hors de l'image, noir.
 * Jette si les coins sont dégénérés.
 */
export function redresser(
  image: ImageDataLike,
  coins: Quadrilatere,
  largeur = 1600,
): ImageDataLike {
  const hauteur = Math.round(largeur / RAPPORT_ID1);
  const sortie: Quadrilatere = [
    { x: 0, y: 0 },
    { x: largeur, y: 0 },
    { x: largeur, y: hauteur },
    { x: 0, y: hauteur },
  ];
  const h = homographie(sortie, coins);
  const { width: lSrc, height: hSrc, data: src } = image;
  const data = new Uint8ClampedArray(largeur * hauteur * 4);

  for (let y = 0; y < hauteur; y++) {
    for (let x = 0; x < largeur; x++) {
      const p = appliquer(h, { x: x + 0.5, y: y + 0.5 });
      const sx = p.x - 0.5;
      const sy = p.y - 0.5;
      const o = (y * largeur + x) * 4;
      data[o + 3] = 255;
      if (sx < 0 || sy < 0 || sx > lSrc - 1 || sy > hSrc - 1) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(x0 + 1, lSrc - 1);
      const y1 = Math.min(y0 + 1, hSrc - 1);
      const fx = sx - x0;
      const fy = sy - y0;
      for (let c = 0; c < 3; c++) {
        const v00 = src[(y0 * lSrc + x0) * 4 + c] as number;
        const v10 = src[(y0 * lSrc + x1) * 4 + c] as number;
        const v01 = src[(y1 * lSrc + x0) * 4 + c] as number;
        const v11 = src[(y1 * lSrc + x1) * 4 + c] as number;
        data[o + c] = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
      }
    }
  }
  return { width: largeur, height: hauteur, data };
}

/** Nouvelle image tournée d'un demi-tour. */
export function tourner180(image: ImageDataLike): ImageDataLike {
  const n = image.width * image.height;
  const data = new Uint8ClampedArray(image.data.length);
  for (let i = 0; i < n; i++) {
    data.set(image.data.subarray(i * 4, i * 4 + 4), (n - 1 - i) * 4);
  }
  return { width: image.width, height: image.height, data };
}
