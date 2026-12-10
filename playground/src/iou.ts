export interface Pt {
  x: number;
  y: number;
}

function aire(p: Pt[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i] as Pt;
    const b = p[(i + 1) % p.length] as Pt;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** Même polygone, parcouru dans le sens d'aire positive. */
function oriente(p: Pt[]): Pt[] {
  return aire(p) < 0 ? [...p].reverse() : p;
}

/** Intersection de deux polygones convexes (Sutherland–Hodgman). */
function intersection(sujet: Pt[], coupe: Pt[]): Pt[] {
  let sortie = sujet;
  for (let i = 0; i < coupe.length && sortie.length; i++) {
    const a = coupe[i] as Pt;
    const b = coupe[(i + 1) % coupe.length] as Pt;
    const dedans = (p: Pt) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
    const croise = (p: Pt, q: Pt): Pt => {
      const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      const d2 = (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x);
      const t = d1 / (d1 - d2);
      return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
    };
    const entree = sortie;
    sortie = [];
    for (let j = 0; j < entree.length; j++) {
      const p = entree[j] as Pt;
      const q = entree[(j + 1) % entree.length] as Pt;
      if (dedans(q)) {
        if (!dedans(p)) sortie.push(croise(p, q));
        sortie.push(q);
      } else if (dedans(p)) {
        sortie.push(croise(p, q));
      }
    }
  }
  return sortie;
}

/** Intersection sur union de deux quadrilatères convexes, insensible au sens de parcours. */
export function iou(a: Pt[], b: Pt[]): number {
  const p = oriente(a);
  const q = oriente(b);
  const inter = Math.abs(aire(intersection(p, q)));
  const union = Math.abs(aire(p)) + Math.abs(aire(q)) - inter;
  return union > 0 ? inter / union : 0;
}
