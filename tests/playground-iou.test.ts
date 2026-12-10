import { describe, expect, it } from 'vitest';
import { iou } from '../playground/src/iou';

const carre = (x: number, y: number, c: number) => [
  { x, y },
  { x: x + c, y },
  { x: x + c, y: y + c },
  { x, y: y + c },
];

describe('iou (banc d’évaluation)', () => {
  it('vaut 1 pour deux quadrilatères identiques, quel que soit leur sens de parcours', () => {
    expect(iou(carre(0, 0, 10), carre(0, 0, 10).reverse())).toBeCloseTo(1, 9);
  });
  it('vaut 1/3 pour deux carrés décalés de la moitié', () => {
    expect(iou(carre(0, 0, 10), carre(5, 0, 10))).toBeCloseTo(1 / 3, 9);
  });
  it('vaut 0 sans recouvrement', () => {
    expect(iou(carre(0, 0, 10), carre(20, 0, 10))).toBe(0);
  });
});
