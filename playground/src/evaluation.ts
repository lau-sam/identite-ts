import { localiserDocument, preparerImage } from 'identite-ts';
import { iou, type Pt } from './iou';

const dossier = document.querySelector('#dossier') as HTMLInputElement;
const statut = document.querySelector('#statut') as HTMLParagraphElement;
const resultats = document.querySelector('#resultats') as HTMLDivElement;

const SEUIL_IOU = 0.9;

/** Nom sans extension : `CA01_01.tif.jpg` et `CA01_01.json` partagent `CA01_01`. */
const souche = (nom: string) => nom.split('/').pop()?.split('.')[0] ?? nom;

/** Type de document : le premier dossier sous la racine choisie (`01_alb_id`…). */
const typeDe = (f: File) => f.webkitRelativePath.split('/')[1] ?? '?';

async function verite(f: File): Promise<Pt[] | undefined> {
  try {
    const json = JSON.parse(await f.text()) as { quad?: unknown };
    const quad = json.quad;
    if (!Array.isArray(quad) || quad.length !== 4) return undefined;
    return quad.map((p) => ({ x: Number((p as number[])[0]), y: Number((p as number[])[1]) }));
  } catch {
    return undefined;
  }
}

interface Ligne {
  essais: number;
  reussites: number;
  sansReponse: number;
}

dossier.addEventListener('change', async () => {
  const fichiers = [...(dossier.files ?? [])];
  const jsons = new Map(fichiers.filter((f) => f.name.endsWith('.json')).map((f) => [souche(f.name), f]));
  const images = fichiers.filter((f) => /\.(jpe?g|png|webp|tiff?)$/i.test(f.name));
  const parType = new Map<string, Ligne>();
  const durees: number[] = [];
  let echecsDecodage = 0;

  for (const [i, image] of images.entries()) {
    const json = jsons.get(souche(image.name));
    const vrai = json && (await verite(json));
    if (!vrai) continue;
    statut.textContent = `${i + 1} / ${images.length} — ${image.name}`;

    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(image);
    } catch {
      echecsDecodage++;
      continue;
    }
    const prepare = await preparerImage(image);
    const echelle = prepare.width / bitmap.width;
    bitmap.close();

    const debut = performance.now();
    const trouve = localiserDocument(prepare);
    durees.push(performance.now() - debut);

    const ligne = parType.get(typeDe(image)) ?? { essais: 0, reussites: 0, sansReponse: 0 };
    ligne.essais++;
    if (!trouve) ligne.sansReponse++;
    else if (iou(trouve, vrai.map((p) => ({ x: p.x * echelle, y: p.y * echelle }))) >= SEUIL_IOU) {
      ligne.reussites++;
    }
    parType.set(typeDe(image), ligne);
  }

  afficher(parType, durees, echecsDecodage);
});

function afficher(parType: Map<string, Ligne>, durees: number[], echecsDecodage: number): void {
  const total = [...parType.values()].reduce(
    (t, l) => ({
      essais: t.essais + l.essais,
      reussites: t.reussites + l.reussites,
      sansReponse: t.sansReponse + l.sansReponse,
    }),
    { essais: 0, reussites: 0, sansReponse: 0 },
  );
  const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)} %` : '—');
  const tri = [...durees].sort((a, b) => a - b);
  const mediane = tri.length ? tri[Math.floor(tri.length / 2)] : undefined;

  const table = document.createElement('table');
  table.innerHTML = '<tr><th>Type</th><th>Images</th><th>Réussite (IoU ≥ 0,9)</th><th>Sans réponse</th></tr>';
  for (const [type, l] of [...[...parType].sort(), ['Total', total] as const]) {
    const tr = table.insertRow();
    for (const v of [type, l.essais, pct(l.reussites, l.essais), pct(l.sansReponse, l.essais)]) {
      tr.insertCell().textContent = String(v);
    }
  }
  resultats.replaceChildren(table);
  statut.textContent =
    `Terminé. Médiane de localiserDocument : ${mediane?.toFixed(0) ?? '—'} ms.` +
    (echecsDecodage ? ` ${echecsDecodage} image(s) non décodée(s) par ce navigateur : convertir.` : '');
}
