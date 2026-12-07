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
