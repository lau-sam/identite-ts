import { describe, expect, it } from 'vitest';
import {
  appliquer,
  homographie,
  type Quadrilatere,
  RAPPORT_ID1,
  redresser,
  tourner180,
} from '../../src/image/geometrie';
import { carteSynthetique } from './synthese';

const RECT: Quadrilatere = [
  { x: 0, y: 0 },
  { x: 1600, y: 0 },
  { x: 1600, y: 1009 },
  { x: 0, y: 1009 },
];

const COINS_BIAIS: Quadrilatere = [
  { x: 60, y: 50 },
  { x: 340, y: 80 },
  { x: 320, y: 250 },
  { x: 40, y: 220 },
];

function luminance(image: { width: number; data: Uint8ClampedArray }, x: number, y: number) {
  return image.data[(y * image.width + x) * 4] as number;
}

describe('homographie', () => {
  it('envoie chaque coin source sur son coin cible', () => {
    const de: Quadrilatere = [
      { x: 10, y: 20 },
      { x: 300, y: 40 },
      { x: 280, y: 220 },
      { x: 30, y: 200 },
    ];
    const h = homographie(de, RECT);
    de.forEach((p, i) => {
      const q = appliquer(h, p);
      expect(q.x).toBeCloseTo(RECT[i]?.x as number, 6);
      expect(q.y).toBeCloseTo(RECT[i]?.y as number, 6);
    });
  });

  it('jette sur des coins dégénérés (trois points alignés)', () => {
    const aligne: Quadrilatere = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 0, y: 10 },
    ];
    expect(() => homographie(aligne, RECT)).toThrow('Quadrilatère dégénéré');
  });

  it('jette aussi quand ce sont les coins d’arrivée qui sont alignés', () => {
    const aligne: Quadrilatere = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 0, y: 10 },
    ];
    expect(() => homographie(RECT, aligne)).toThrow('Quadrilatère dégénéré');
  });
});

describe('redresser', () => {
  it('rend les dimensions ID-1 pour la largeur demandée', () => {
    const image = carteSynthetique({ largeur: 400, hauteur: 300, coins: COINS_BIAIS });
    const r = redresser(image, COINS_BIAIS, 320);
    expect(RAPPORT_ID1).toBeCloseTo(1.5858, 4);
    expect([r.width, r.height]).toEqual([320, 202]);
  });

  it('retrouve la carte : centre clair, bandes sombres dans le tiers bas', () => {
    const image = carteSynthetique({ largeur: 400, hauteur: 300, coins: COINS_BIAIS });
    const r = redresser(image, COINS_BIAIS, 320);
    let somme = 0;
    let n = 0;
    for (let y = 40; y < 100; y++) {
      for (let x = 60; x < 260; x++) {
        somme += luminance(r, x, y);
        n++;
      }
    }
    expect(somme / n).toBeGreaterThan(170);
    let sombres = 0;
    for (let y = 150; y < 195; y++) if (luminance(r, 160, y) < 100) sombres++;
    expect(sombres).toBeGreaterThan(5);
  });

  it('rend un alpha opaque', () => {
    const image = carteSynthetique({ largeur: 400, hauteur: 300, coins: COINS_BIAIS });
    const r = redresser(image, COINS_BIAIS, 64);
    for (let i = 3; i < r.data.length; i += 4) expect(r.data[i]).toBe(255);
  });
});

describe('tourner180', () => {
  it('échange le premier et le dernier pixel, sans muter l’original', () => {
    const image = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([10, 10, 10, 255, 250, 250, 250, 255]),
    };
    const t = tourner180(image);
    expect(Array.from(t.data)).toEqual([250, 250, 250, 255, 10, 10, 10, 255]);
    expect(image.data[0]).toBe(10);
  });

  it('deux rotations rendent l’image d’origine', () => {
    const image = carteSynthetique({ largeur: 40, hauteur: 30, coins: COINS_BIAIS });
    expect(Array.from(tourner180(tourner180(image)).data)).toEqual(Array.from(image.data));
  });
});
