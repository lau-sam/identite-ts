import type { Point, Quadrilatere } from './geometrie';
import type { ImageDataLike } from './preprocess';

/** Grand côté de la copie de travail : assez pour des coins précis, assez peu pour aller vite. */
const COTE_TRAVAIL = 512;
/** Aire minimale du document, en fraction de l'image. */
const AIRE_MIN = 0.05;
/**
 * Plage admise pour le rapport réel des côtés. ID-1 vaut 1,586 ; le livret de passeport
 * ouvert, 1,41, doit tomber dehors. La marge absorbe l'imprécision des coins.
 */
const RAPPORT_MIN = 1.48;
const RAPPORT_MAX = 1.72;
/** Part du périmètre qui doit longer un vrai contour. */
const SOUTIEN_MIN = 0.6;
/** Focale supposée quand la perspective ne la donne pas, en grand côté de l'image. */
const FOCALE_TYPIQUE = 0.8;

/**
 * Cherche un document au format ID-1 dans la photo et rend ses quatre coins, en
 * coordonnées de l'image reçue, le grand côté en haut (0→1). Une ambiguïté de demi-tour
 * demeure : la lecture la tranche. `undefined` si rien de crédible.
 *
 * Contours (Sobel) sur une copie réduite, composantes connexes de pixels de contour,
 * enveloppe convexe réduite à quatre sommets, côtés réajustés par moindres carrés pour
 * tolérer les coins arrondis, puis filtres : convexité, aire, soutien du périmètre par les contours, et rapport réel des côtés.
 *
 * ponytail: un fond aussi clair que la carte ou un fond encombré qui touche ses bords
 * défont la composante ; c'est le plafond de l'approche géométrique. Au-delà, un
 * `localiser` injecté (OpenCV.js chargé à la demande) prendra le relais.
 */
export function localiserDocument(image: ImageDataLike): Quadrilatere | undefined {
  if (image.width < 16 || image.height < 16) return undefined;
  const travail = reduire(image);
  const contours = detecterContours(travail);
  const { largeur, hauteur, facteur } = travail;

  const retenus: Array<{ travail: Quadrilatere; coins: Quadrilatere; aire: number }> = [];
  for (const composante of composantes(contours, largeur, hauteur)) {
    const coins = quadrilatere(composante, contours, largeur, hauteur);
    if (!coins) continue;
    const aire = aireSignee(coins);
    if (aire < AIRE_MIN * largeur * hauteur) continue;
    if (soutien(coins, contours, largeur, hauteur) < SOUTIEN_MIN) continue;
    const oriente = orienter(coins, image.width / 2, image.height / 2, facteur);
    if (!oriente) continue;
    retenus.push({ travail: coins, coins: oriente, aire });
  }
  // Une carte posée sur une feuille, un écran ou un tirage photo : ce support peut avoir
  // des proportions voisines (3:2 = 1,5 ; 16:10 = 1,6) et passer tous les filtres. Un
  // quadrilatère qui en contient un autre retenu est donc écarté, puis le plus grand gagne.
  const interieurs = retenus.filter(
    (a) => !retenus.some((b) => b !== a && b.travail.every((p) => contient(a.travail, p))),
  );
  return interieurs.sort((a, b) => b.aire - a.aire)[0]?.coins;
}

interface Travail {
  largeur: number;
  hauteur: number;
  /** Pixels de l'image d'origine par pixel de travail. */
  facteur: number;
  gris: Float32Array;
}

/** Copie réduite par moyenne de blocs, en luminance. */
function reduire(image: ImageDataLike): Travail {
  const facteur = Math.max(1, Math.ceil(Math.max(image.width, image.height) / COTE_TRAVAIL));
  const largeur = Math.floor(image.width / facteur);
  const hauteur = Math.floor(image.height / facteur);
  const gris = new Float32Array(largeur * hauteur);
  const d = image.data;
  for (let y = 0; y < hauteur; y++) {
    for (let x = 0; x < largeur; x++) {
      let s = 0;
      for (let dy = 0; dy < facteur; dy++) {
        for (let dx = 0; dx < facteur; dx++) {
          const i = ((y * facteur + dy) * image.width + x * facteur + dx) * 4;
          s +=
            0.299 * (d[i] as number) + 0.587 * (d[i + 1] as number) + 0.114 * (d[i + 2] as number);
        }
      }
      gris[y * largeur + x] = s / (facteur * facteur);
    }
  }
  return { largeur, hauteur, facteur, gris };
}

/**
 * Masque des contours : flou gaussien 3 × 3, magnitude de Sobel ramenée en niveaux de
 * gris par pixel, seuil relatif au contour le plus marqué avec un plancher contre le bruit.
 */
function detecterContours({ largeur, hauteur, gris }: Travail): Uint8Array {
  const flou = new Float32Array(gris.length);
  const noyau = [1, 2, 1, 2, 4, 2, 1, 2, 1];
  for (let y = 1; y < hauteur - 1; y++) {
    for (let x = 1; x < largeur - 1; x++) {
      let s = 0;
      for (let k = 0; k < 9; k++) {
        s +=
          (noyau[k] as number) *
          (gris[(y + Math.floor(k / 3) - 1) * largeur + x + (k % 3) - 1] as number);
      }
      flou[y * largeur + x] = s / 16;
    }
  }
  const magnitude = new Float32Array(gris.length);
  let max = 0;
  for (let y = 2; y < hauteur - 2; y++) {
    for (let x = 2; x < largeur - 2; x++) {
      const p = (dx: number, dy: number) => flou[(y + dy) * largeur + x + dx] as number;
      const gx = p(1, -1) + 2 * p(1, 0) + p(1, 1) - p(-1, -1) - 2 * p(-1, 0) - p(-1, 1);
      const gy = p(-1, 1) + 2 * p(0, 1) + p(1, 1) - p(-1, -1) - 2 * p(0, -1) - p(1, -1);
      const m = Math.hypot(gx, gy) / 4;
      magnitude[y * largeur + x] = m;
      if (m > max) max = m;
    }
  }
  const seuil = Math.max(12, 0.15 * max);
  const masque = new Uint8Array(gris.length);
  for (let i = 0; i < masque.length; i++) masque[i] = (magnitude[i] as number) >= seuil ? 1 : 0;
  return masque;
}

/**
 * Composantes connexes (8-voisinage) du masque, chacune réduite à ses extrêmes par ligne :
 * c'est tout ce dont l'enveloppe convexe a besoin. Les composantes trop petites pour
 * porter un document sont écartées d'emblée.
 */
function* composantes(masque: Uint8Array, largeur: number, hauteur: number): Generator<Point[]> {
  const vu = new Uint8Array(masque.length);
  const pile: number[] = [];
  for (let depart = 0; depart < masque.length; depart++) {
    if (!masque[depart] || vu[depart]) continue;
    vu[depart] = 1;
    pile.push(depart);
    const gauche = new Map<number, number>();
    const droite = new Map<number, number>();
    let xMin = largeur;
    let xMax = 0;
    let yMin = hauteur;
    let yMax = 0;
    while (pile.length) {
      const i = pile.pop() as number;
      const x = i % largeur;
      const y = (i - x) / largeur;
      gauche.set(y, Math.min(gauche.get(y) ?? x, x));
      droite.set(y, Math.max(droite.get(y) ?? x, x));
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= largeur || ny >= hauteur) continue;
          const j = ny * largeur + nx;
          if (masque[j] && !vu[j]) {
            vu[j] = 1;
            pile.push(j);
          }
        }
      }
    }
    if ((xMax - xMin) * (yMax - yMin) < AIRE_MIN * largeur * hauteur) continue;
    const points: Point[] = [];
    for (const [y, x] of gauche) points.push({ x: x + 0.5, y: y + 0.5 });
    for (const [y, x] of droite) points.push({ x: x + 0.5, y: y + 0.5 });
    yield points;
  }
}

/** Quadrilatère approchant une composante, côtés réajustés sur les pixels de contour. */
function quadrilatere(
  points: Point[],
  masque: Uint8Array,
  largeur: number,
  hauteur: number,
): Quadrilatere | undefined {
  const sommets = quadrilatereMaximal(enveloppe(points));
  if (!sommets) return undefined;

  const centre = {
    x: sommets.reduce((t, p) => t + p.x, 0) / 4,
    y: sommets.reduce((t, p) => t + p.y, 0) / 4,
  };
  const droites = [0, 1, 2, 3].map((i) =>
    ajusterCote(
      sommets[i] as Point,
      sommets[(i + 1) % 4] as Point,
      centre,
      masque,
      largeur,
      hauteur,
    ),
  );
  const coins = [0, 1, 2, 3].map(
    (i) =>
      intersection(droites[(i + 3) % 4] as Droite, droites[i] as Droite) ?? (sommets[i] as Point),
  ) as Quadrilatere;
  return estConvexe(coins) ? coins : undefined;
}

/**
 * Quadrilatère d'aire maximale dont les sommets sont des sommets de l'enveloppe. Pour une
 * diagonale (i, k) fixée, chaque moitié se maximise seule par le sommet le plus éloigné
 * de la diagonale : O(n³), quelques millisecondes sur une enveloppe de cent sommets.
 * Sur une carte aux coins arrondis, les sommets retenus tombent au milieu des arrondis,
 * et les côtés qui les joignent longent les vrais bords.
 */
function quadrilatereMaximal(h: Point[]): Point[] | undefined {
  const n = h.length;
  if (n < 4) return undefined;
  const aire = (a: Point, b: Point, c: Point) =>
    Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));
  let meilleur: number[] | undefined;
  let aireMax = 0;
  for (let i = 0; i < n; i++) {
    for (let k = i + 2; k < n; k++) {
      if (i === 0 && k === n - 1) continue;
      const a = h[i] as Point;
      const c = h[k] as Point;
      let j = -1;
      let aj = -1;
      for (let m = i + 1; m < k; m++) {
        const v = aire(a, h[m] as Point, c);
        if (v > aj) {
          aj = v;
          j = m;
        }
      }
      let l = -1;
      let al = -1;
      for (let m = (k + 1) % n; m !== i; m = (m + 1) % n) {
        const v = aire(a, h[m] as Point, c);
        if (v > al) {
          al = v;
          l = m;
        }
      }
      if (aj + al > aireMax) {
        aireMax = aj + al;
        meilleur = [i, j, k, l];
      }
    }
  }
  return meilleur?.map((m) => h[m] as Point);
}

/** Enveloppe convexe (chaîne monotone d'Andrew), sens positif en repère image. */
function enveloppe(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const croix = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const bas: Point[] = [];
  for (const q of p) {
    while (
      bas.length >= 2 &&
      croix(bas[bas.length - 2] as Point, bas[bas.length - 1] as Point, q) <= 0
    )
      bas.pop();
    bas.push(q);
  }
  const haut: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i] as Point;
    while (
      haut.length >= 2 &&
      croix(haut[haut.length - 2] as Point, haut[haut.length - 1] as Point, q) <= 0
    )
      haut.pop();
    haut.push(q);
  }
  return bas.slice(0, -1).concat(haut.slice(0, -1));
}

/** Droite passant par `p`, de direction unitaire `d`. */
interface Droite {
  p: Point;
  d: Point;
}

/**
 * Droite des moindres carrés totaux sur le bord extérieur du segment `ab` : pour chaque
 * abscisse de sa partie centrale (les extrémités tombent sur les arrondis des coins), le
 * premier contour rencontré en venant de l'extérieur, pris à mi-épaisseur. Les contours
 * intérieurs — lignes de texte, MRZ à un ou deux millimètres du bord — n'entrent pas dans
 * l'ajustement, qu'ils tireraient vers le dedans.
 */
function ajusterCote(
  a: Point,
  b: Point,
  centre: Point,
  masque: Uint8Array,
  largeur: number,
  hauteur: number,
): Droite {
  const longueur = Math.hypot(b.x - a.x, b.y - a.y);
  const d = { x: (b.x - a.x) / longueur, y: (b.y - a.y) / longueur };
  let n = { x: -d.y, y: d.x };
  // Normale tournée vers l'extérieur du quadrilatère.
  if (n.x * (a.x - centre.x) + n.y * (a.y - centre.y) < 0) n = { x: -n.x, y: -n.y };
  const tolerance = 3 + 0.02 * longueur;
  const allume = (t: number, s: number) => {
    const x = Math.floor(a.x + d.x * t + n.x * s);
    const y = Math.floor(a.y + d.y * t + n.y * s);
    return x >= 0 && y >= 0 && x < largeur && y < hauteur && masque[y * largeur + x] === 1;
  };
  const xs: number[] = [];
  const ys: number[] = [];
  for (let t = 0.15 * longueur; t <= 0.85 * longueur; t += 1) {
    let s = tolerance;
    while (s >= -tolerance && !allume(t, s)) s -= 0.5;
    if (s < -tolerance) continue;
    const exterieur = s;
    while (s >= -tolerance && allume(t, s)) s -= 0.5;
    const milieu = (exterieur + s + 0.5) / 2;
    xs.push(a.x + d.x * t + n.x * milieu);
    ys.push(a.y + d.y * t + n.y * milieu);
  }
  if (xs.length < 10) return { p: a, d };
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = (xs[i] as number) - mx;
    const dy = (ys[i] as number) - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: { x: mx, y: my }, d: { x: Math.cos(angle), y: Math.sin(angle) } };
}

function intersection(u: Droite, v: Droite): Point | undefined {
  const det = u.d.x * v.d.y - u.d.y * v.d.x;
  if (Math.abs(det) < 1e-6) return undefined;
  const t = ((v.p.x - u.p.x) * v.d.y - (v.p.y - u.p.y) * v.d.x) / det;
  return { x: u.p.x + t * u.d.x, y: u.p.y + t * u.d.y };
}

function estConvexe(q: Quadrilatere): boolean {
  let signe = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Point;
    const b = q[(i + 1) % 4] as Point;
    const c = q[(i + 2) % 4] as Point;
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (z === 0) return false;
    if (signe && Math.sign(z) !== signe) return false;
    signe = Math.sign(z);
  }
  return true;
}

/** Vrai si `p` est dans le quadrilatère convexe `q`, quel que soit son sens de parcours. */
function contient(q: Quadrilatere, p: Point): boolean {
  let signe = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Point;
    const b = q[(i + 1) % 4] as Point;
    const z = Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    if (z === 0) continue;
    if (signe && z !== signe) return false;
    signe = z;
  }
  return true;
}

function aireSignee(q: Quadrilatere): number {
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Point;
    const b = q[(i + 1) % 4] as Point;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** Part des points du périmètre qui ont un pixel de contour à deux pixels près. */
function soutien(q: Quadrilatere, masque: Uint8Array, largeur: number, hauteur: number): number {
  let total = 0;
  let soutenus = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Point;
    const b = q[(i + 1) % 4] as Point;
    for (let k = 0; k < 50; k++) {
      const x = Math.floor(a.x + ((b.x - a.x) * (k + 0.5)) / 50);
      const y = Math.floor(a.y + ((b.y - a.y) * (k + 0.5)) / 50);
      total++;
      let trouve = false;
      for (let dy = -2; dy <= 2 && !trouve; dy++) {
        for (let dx = -2; dx <= 2 && !trouve; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < largeur && ny < hauteur && masque[ny * largeur + nx])
            trouve = true;
        }
      }
      if (trouve) soutenus++;
    }
  }
  return soutenus / total;
}

/**
 * Remet les coins à l'échelle de l'image d'origine, dans l'ordre haut-gauche, haut-droit,
 * bas-droit, bas-gauche, le grand côté réel en premier ; `undefined` si le rapport réel
 * des côtés n'est pas celui d'une carte ID-1.
 */
function orienter(
  coins: Quadrilatere,
  u0: number,
  v0: number,
  facteur: number,
): Quadrilatere | undefined {
  let q = coins.map((p) => ({ x: p.x * facteur, y: p.y * facteur }));
  // Sens horaire à l'écran (y vers le bas) : aire de Gauss positive.
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Point;
    const b = q[(i + 1) % 4] as Point;
    s += a.x * b.y - b.x * a.y;
  }
  if (s < 0) q.reverse();
  // Départ au coin le plus en haut à gauche.
  const depart = q.reduce(
    (m, p, i) => (p.x + p.y < (q[m] as Point).x + (q[m] as Point).y ? i : m),
    0,
  );
  q = [...q.slice(depart), ...q.slice(0, depart)];

  let rapport = rapportReel(q as Quadrilatere, u0, v0);
  if (rapport === undefined) return undefined;
  if (rapport < 1) {
    q = [...q.slice(1), q[0] as Point];
    rapport = 1 / rapport;
  }
  return rapport >= RAPPORT_MIN && rapport <= RAPPORT_MAX ? (q as Quadrilatere) : undefined;
}

/**
 * Rapport largeur / hauteur du rectangle réel vu sous la perspective `q` (côté 0→1 sur
 * côté 1→2), par la méthode de Zhang et He (« Whiteboard scanning and image enhancement »,
 * 2007). La focale se déduit des points de fuite ; le point principal est pris au centre
 * de l'image. Le rapport apparent des côtés ne suffit pas : une carte inclinée de 30°
 * paraît à 1,37, plus carrée qu'un livret de passeport de face (1,41).
 *
 * Plafond connu : sans second point de fuite, le rapport dépend de la focale supposée.
 */
function rapportReel(q: Quadrilatere, u0: number, v0: number): number | undefined {
  // Notation de l'article : m1 haut-gauche, m2 haut-droit, m3 bas-gauche, m4 bas-droit.
  const m = (p: Point): [number, number, number] => [p.x - u0, p.y - v0, 1];
  const m1 = m(q[0]);
  const m2 = m(q[1]);
  const m3 = m(q[3]);
  const m4 = m(q[2]);
  const croix = (a: number[], b: number[]) => [
    (a[1] as number) * (b[2] as number) - (a[2] as number) * (b[1] as number),
    (a[2] as number) * (b[0] as number) - (a[0] as number) * (b[2] as number),
    (a[0] as number) * (b[1] as number) - (a[1] as number) * (b[0] as number),
  ];
  const scal = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * (b[i] as number), 0);
  const d2 = scal(croix(m2, m4), m3);
  const d3 = scal(croix(m3, m4), m2);
  if (d2 === 0 || d3 === 0) return undefined;
  const k2 = scal(croix(m1, m4), m3) / d2;
  const k3 = scal(croix(m1, m4), m2) / d3;
  const n2 = m2.map((v, i) => k2 * v - (m1[i] as number));
  const n3 = m3.map((v, i) => k3 * v - (m1[i] as number));
  const [a1, a2, a3] = n2 as [number, number, number];
  const [b1, b2, b3] = n3 as [number, number, number];

  // Focale tirée des deux points de fuite quand ils existent nettement et qu'elle est plausible ;
  // sinon (une famille de côtés reste parallèle dans l'image, cas le plus courant : la
  // carte n'est inclinée qu'autour d'un axe), elle est indéterminée et l'on prend celle
  // d'un téléphone courant, ≈ 0,8 fois le grand côté de la photo (26 mm équivalent).
  const cote = 2 * Math.max(u0, v0);
  let f2 = (FOCALE_TYPIQUE * cote) ** 2;
  if (convergent(q[0], q[1], q[3], q[2]) && convergent(q[0], q[3], q[1], q[2])) {
    const estime = -(a1 * b1 + a2 * b2) / (a3 * b3);
    if (estime > (0.3 * cote) ** 2 && estime < (5 * cote) ** 2) f2 = estime;
  }
  const num = a1 * a1 + a2 * a2 + f2 * a3 * a3;
  const den = b1 * b1 + b2 * b2 + f2 * b3 * b3;
  if (!(den > 0) || !(num > 0)) return undefined;
  return Math.sqrt(num / den);
}

/**
 * Vrai si les côtés `ab` et `cd` font entre eux plus de 3° : en deçà, le point de fuite
 * qu'on en tirerait relève du bruit sur les coins, et la focale qui s'en déduit est
 * arbitraire (mesuré : 1,21 au lieu de 1,586 sur une carte inclinée de 30°).
 */
function convergent(a: Point, b: Point, c: Point, d: Point): boolean {
  const u = Math.atan2(b.y - a.y, b.x - a.x);
  const v = Math.atan2(d.y - c.y, d.x - c.x);
  let ecart = Math.abs(u - v) % Math.PI;
  if (ecart > Math.PI / 2) ecart = Math.PI - ecart;
  return ecart > (3 * Math.PI) / 180;
}
