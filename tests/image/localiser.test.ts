import { describe, expect, it } from 'vitest';
import type { Point, Quadrilatere } from '../../src/image/geometrie';
import { localiserDocument } from '../../src/image/localiser';
import { carteSynthetique, projeterCarte } from './synthese';

const L = 640;
const H = 480;

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Vrai si chaque coin trouvé est à moins de 2 % de la diagonale de la carte du coin
 * vrai correspondant, pour l'un des décalages circulaires admis (0 et 2 : la carte et
 * son demi-tour ; 1 et 3 : un quart de tour).
 */
function coinsProches(trouve: Quadrilatere | undefined, vrai: Quadrilatere, decalages: number[]) {
  if (!trouve) return false;
  const tolerance = 0.02 * distance(vrai[0], vrai[2]);
  return decalages.some((k) =>
    trouve.every((p, i) => distance(p, vrai[(i + k) % 4] as Point) < tolerance),
  );
}

function grandCoteHorizontal(q: Quadrilatere): boolean {
  const [a, b, c, d] = q;
  return distance(a, b) + distance(c, d) > distance(b, c) + distance(d, a);
}

describe('localiserDocument', () => {
  it('trouve une carte de face, petite dans le cadre', () => {
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 300,
      cy: 260,
      largeurCarte: 270,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai });
    expect(coinsProches(localiserDocument(image), vrai, [0, 2])).toBe(true);
  });

  it('trouve une carte inclinée de 30° et tournée de 20°', () => {
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 330,
      cy: 230,
      largeurCarte: 380,
      inclinaison: 30,
      rotation: 20,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai, graine: 7 });
    expect(coinsProches(localiserDocument(image), vrai, [0, 2])).toBe(true);
  });

  it('trouve une carte inclinée sur les deux axes, focale déduite de la perspective', () => {
    // Focale 1,5 × la largeur, loin de la valeur supposée : seule la perspective la donne.
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 320,
      cy: 240,
      largeurCarte: 300,
      inclinaison: 35,
      lacet: 35,
      focale: 1.5 * L,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai, graine: 9 });
    expect(coinsProches(localiserDocument(image), vrai, [0, 2])).toBe(true);
  });

  it('trouve une carte aux coins arrondis', () => {
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 320,
      cy: 240,
      largeurCarte: 400,
      rotation: -8,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai, arrondi: 32, graine: 3 });
    expect(coinsProches(localiserDocument(image), vrai, [0, 2])).toBe(true);
  });

  it('carte posée sur une feuille 3:2 : rend la carte, pas la feuille qui la contient', () => {
    // La feuille (1,5) tombe dans la plage admise : sans préférence pour l'intérieur, c'est
    // elle, plus grande, qui sortait. Idem d'un écran 16:10 ou d'un tirage photo.
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 330,
      cy: 250,
      largeurCarte: 250,
      rotation: 10,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai, fond: 'uni' });
    for (let y = 60; y < 420; y++) {
      for (let x = 50; x < 590; x++) {
        const i = (y * L + x) * 4;
        if (image.data[i] === 80) image.data.set([140, 140, 140], i);
      }
    }
    expect(coinsProches(localiserDocument(image), vrai, [0, 2])).toBe(true);
  });

  it('carte en portrait : coins ordonnés grand côté horizontal', () => {
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 320,
      cy: 240,
      largeurCarte: 360,
      rotation: 90,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai, graine: 5 });
    const trouve = localiserDocument(image);
    expect(coinsProches(trouve, vrai, [0, 1, 2, 3])).toBe(true);
    expect(grandCoteHorizontal(trouve as Quadrilatere)).toBe(true);
  });

  it('rejette un rectangle au rapport 1,41 (livret de passeport ouvert)', () => {
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 320,
      cy: 240,
      largeurCarte: 380,
      rapport: 1.41,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai, rapport: 1.41 });
    expect(localiserDocument(image)).toBeUndefined();
  });

  it('rejette un livret incliné sur deux axes, que la focale supposée ferait passer pour une carte', () => {
    // Focale courte (0,5 × la largeur) : avec la focale supposée, le rapport sortirait à 1,50.
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 320,
      cy: 240,
      largeurCarte: 300,
      inclinaison: 35,
      lacet: 35,
      focale: 0.5 * L,
      rapport: 1.41,
    });
    const image = carteSynthetique({
      largeur: L,
      hauteur: H,
      coins: vrai,
      rapport: 1.41,
      graine: 4,
    });
    expect(localiserDocument(image)).toBeUndefined();
  });

  it('rejette une ellipse aux proportions d’une carte (assiette, pièce)', () => {
    const data = new Uint8ClampedArray(L * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < L; x++) {
        const v = ((x - 320) / 190) ** 2 + ((y - 240) / 120) ** 2 <= 1 ? 200 : 80;
        data.set([v, v, v, 255], (y * L + x) * 4);
      }
    }
    expect(localiserDocument({ width: L, height: H, data })).toBeUndefined();
  });

  it('rejette une carte sous 5 % de l’image, même tournée de 45°', () => {
    // Tournée, son emprise dépasse 5 % alors que la carte elle-même reste à 3,7 %.
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 320,
      cy: 240,
      largeurCarte: 135,
      rotation: 45,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai });
    expect(localiserDocument(image)).toBeUndefined();
  });

  it('carte bord à bord (photo déjà cadrée) : undefined', () => {
    const l = 634;
    const h = 400;
    const bord: Quadrilatere = [
      { x: 0, y: 0 },
      { x: l, y: 0 },
      { x: l, y: h },
      { x: 0, y: h },
    ];
    const image = carteSynthetique({ largeur: l, hauteur: h, coins: bord });
    expect(localiserDocument(image)).toBeUndefined();
  });

  it('image 1×1 : undefined sans jeter', () => {
    expect(
      localiserDocument({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
    ).toBeUndefined();
  });

  it('image uniforme : undefined', () => {
    const data = new Uint8ClampedArray(L * H * 4).fill(128);
    expect(localiserDocument({ width: L, height: H, data })).toBeUndefined();
  });

  it('bruit sans rectangle : undefined', () => {
    const horsChamp: Quadrilatere = [
      { x: -50, y: -50 },
      { x: -40, y: -50 },
      { x: -40, y: -40 },
      { x: -50, y: -40 },
    ];
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: horsChamp, graine: 11 });
    expect(localiserDocument(image)).toBeUndefined();
  });

  it('ne mute pas l’image reçue', () => {
    const vrai = projeterCarte({
      largeurImage: L,
      hauteurImage: H,
      cx: 320,
      cy: 240,
      largeurCarte: 300,
    });
    const image = carteSynthetique({ largeur: L, hauteur: H, coins: vrai });
    const avant = image.data.slice();
    localiserDocument(image);
    expect(image.data).toEqual(avant);
  });
});
