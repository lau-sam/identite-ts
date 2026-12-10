import { appliquer, homographie, type Quadrilatere } from '../../src/image/geometrie';
import type { ImageDataLike } from '../../src/image/preprocess';

/** Carte de référence, en dixièmes de millimètre (ID-1 : 85,60 × 53,98 mm). */
const CARTE_L = 856;
const CARTE_H = 540;

export interface OptionsCarte {
  largeur: number;
  hauteur: number;
  /** Coins de la carte dans l'image : haut-gauche, haut-droit, bas-droit, bas-gauche. */
  coins: Quadrilatere;
  fond?: 'bruit' | 'uni';
  /** Rayon des coins arrondis, en dixièmes de millimètre de carte. */
  arrondi?: number;
  graine?: number;
  /** Proportions de la carte (largeur / hauteur). Défaut : ID-1. */
  rapport?: number;
}

/** PRNG déterministe (mulberry32) : une même graine rend la même image. */
function prng(graine: number): () => number {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Image synthétique : une carte claire, barrée de bandes sombres dans son tiers bas
 * (des lignes de texte, la MRZ), posée sur un fond sombre, vue sous la perspective
 * donnée par `coins`. Aucune donnée de document réel.
 */
export function carteSynthetique(o: OptionsCarte): ImageDataLike {
  const hauteurCarte = o.rapport ? CARTE_L / o.rapport : CARTE_H;
  const rect: Quadrilatere = [
    { x: 0, y: 0 },
    { x: CARTE_L, y: 0 },
    { x: CARTE_L, y: hauteurCarte },
    { x: 0, y: hauteurCarte },
  ];
  const versCarte = homographie(o.coins, rect);
  const hasard = prng(o.graine ?? 1);
  const r = o.arrondi ?? 0;
  const data = new Uint8ClampedArray(o.largeur * o.hauteur * 4);

  for (let y = 0; y < o.hauteur; y++) {
    for (let x = 0; x < o.largeur; x++) {
      const bruit = o.fond === 'uni' ? 0 : (hasard() - 0.5) * 40;
      let v = 80 + bruit;
      const q = appliquer(versCarte, { x: x + 0.5, y: y + 0.5 });
      if (dansCarte(q.x, q.y, CARTE_L, hauteurCarte, r)) {
        const ligne = q.y > (hauteurCarte * 2) / 3 && q.x > 40 && q.x < CARTE_L - 40;
        v = ligne && Math.floor(q.y / 20) % 2 === 0 ? 40 : 200;
      }
      data.set([v, v, v, 255], (y * o.largeur + x) * 4);
    }
  }
  return { width: o.largeur, height: o.hauteur, data };
}

function dansCarte(x: number, y: number, l: number, h: number, r: number): boolean {
  if (x < 0 || y < 0 || x > l || y > h) return false;
  if (r <= 0) return true;
  const cx = Math.min(Math.max(x, r), l - r);
  const cy = Math.min(Math.max(y, r), h - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

export interface OptionsProjection {
  largeurImage: number;
  hauteurImage: number;
  /** Centre de la carte dans l'image, en pixels. */
  cx: number;
  cy: number;
  /** Largeur de la carte vue de face, en pixels. */
  largeurCarte: number;
  /** Inclinaison de la carte autour de son axe horizontal, en degrés. */
  inclinaison?: number;
  /** Inclinaison autour de l'axe vertical de la carte, en degrés. */
  lacet?: number;
  /** Rotation dans le plan de l'image, en degrés. */
  rotation?: number;
  /** Focale en pixels. Défaut : la largeur de l'image (≈ un téléphone, 50° de champ). */
  focale?: number;
  rapport?: number;
}

/**
 * Coins d'une carte vue par une caméra à sténopé dont le point principal est le centre
 * de l'image : une perspective réelle, et non un quadrilatère tracé à la main, sans quoi
 * le rapport des côtés n'aurait aucune vérité à retrouver.
 */
export function projeterCarte(o: OptionsProjection): Quadrilatere {
  const f = o.focale ?? o.largeurImage;
  const u0 = o.largeurImage / 2;
  const v0 = o.hauteurImage / 2;
  const w = o.largeurCarte / 2;
  const h = o.largeurCarte / (o.rapport ?? CARTE_L / CARTE_H) / 2;
  const t = ((o.inclinaison ?? 0) * Math.PI) / 180;
  const r = ((o.rotation ?? 0) * Math.PI) / 180;
  const z0 = f;
  const tx = ((o.cx - u0) * z0) / f;
  const ty = ((o.cy - v0) * z0) / f;
  const l = ((o.lacet ?? 0) * Math.PI) / 180;
  // Rotation rigide : inclinaison autour de l'axe x, puis lacet autour de l'axe y.
  const coin = (x0: number, y: number) => {
    const y1 = y * Math.cos(t);
    const zt = y * Math.sin(t);
    const x = x0 * Math.cos(l) + zt * Math.sin(l);
    const z1 = -x0 * Math.sin(l) + zt * Math.cos(l);
    const x2 = x * Math.cos(r) - y1 * Math.sin(r);
    const y2 = x * Math.sin(r) + y1 * Math.cos(r);
    const z = z0 + z1;
    return { x: u0 + (f * (x2 + tx)) / z, y: v0 + (f * (y2 + ty)) / z };
  };
  return [coin(-w, -h), coin(w, -h), coin(w, h), coin(-w, h)];
}
