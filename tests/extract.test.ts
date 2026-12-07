import { describe, expect, it } from 'vitest';
import type { ExtractOptions } from '../src/extract';
import { detecterMrz, extractDocument } from '../src/extract';
import type { Quadrilatere } from '../src/image/geometrie';
import { parseMrz } from '../src/parsers/mrz';
import { carteSynthetique, projeterCarte } from './image/synthese';

const IMAGE_FACTICE = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as ImageData;

/**
 * Image en dégradé de gris moyens : aucun pixel n'y vaut 0 ni 255, si bien qu'un
 * moteur factice peut décider s'il a reçu l'image brute ou une copie binarisée.
 */
function imageEnDegrade(largeur = 40, hauteur = 40): ImageData {
  const data = new Uint8ClampedArray(largeur * hauteur * 4);
  for (let i = 0; i < largeur * hauteur; i++) {
    const niveau = 60 + (i % 120);
    data.set([niveau, niveau, niveau, 255], i * 4);
  }
  return { width: largeur, height: hauteur, data } as ImageData;
}

function estBinarisee(image: ImageData): boolean {
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i] !== 0 && image.data[i] !== 255) return false;
  }
  return true;
}

const CODE_2DDOC = [
  'DC04FR011234111E111F0001FR',
  '62MARTIN\u001d60MAELYS/GAELLE/MARIE\u001d68F691307199066X4RTBPFW4',
  '\u001fSIGNATUREFACTICE',
].join('');

const TD3 = [
  'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<',
  'L898902C36UTO7408122F1204159ZE184226B<<<<<10',
];

// MRZ TD1 fictive émise par un État autre que la France (checksums recalculés).
const TD1_ETRANGER = [
  'IDCHES1234567<2<<<<<<<<<<<<<<<',
  '8501019M3001019CHE<<<<<<<<<<<8',
  'MUSTER<<HANS<PETER<<<<<<<<<<<<',
];

function optionsAvec(engines: {
  datamatrix?: string[];
  qr?: string[];
  ocrMrz?: string;
  ocrTexte?: string;
  traces?: string[];
}): ExtractOptions {
  const traces = engines.traces ?? [];
  return {
    preparer: async () => IMAGE_FACTICE,
    engines: {
      datamatrix: {
        async decoder() {
          traces.push('datamatrix');
          return [
            ...(engines.datamatrix ?? []).map((texte) => ({ format: 'DataMatrix', texte })),
            ...(engines.qr ?? []).map((texte) => ({ format: 'QRCode', texte })),
          ];
        },
      },
      ocr: {
        async reconnaitre(_image, mode) {
          traces.push(`ocr:${mode}`);
          return (mode === 'mrz' ? engines.ocrMrz : engines.ocrTexte) ?? '';
        },
        async liberer() {
          traces.push('liberer');
        },
      },
    },
  };
}

describe('extractDocument via 2D-DOC', () => {
  it('privilégie le Datamatrix et ne lance pas l’OCR', async () => {
    const traces: string[] = [];
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ datamatrix: [CODE_2DDOC], traces }),
    );
    expect(r.document).toBe('carte-identite');
    expect(r.source).toBe('2ddoc');
    expect(r.data?.nom?.valeur).toBe('MARTIN');
    expect(r.data?.dateNaissance?.valeur).toBe('1990-07-13');
    expect(r.confidence).toBeGreaterThanOrEqual(0.9);
    expect(traces).not.toContain('ocr:mrz');
    expect(r.raw.codesBarres).toEqual([{ format: 'DataMatrix', texte: CODE_2DDOC }]);
  });

  it("expose un QR non 2D-DOC sans l'interpréter", async () => {
    // Permis de conduire suisse : QR au format non documenté publiquement.
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ qr: ['CH01|charge utile inconnue'] }),
    );
    expect(r.raw.codesBarres).toEqual([{ format: 'QRCode', texte: 'CH01|charge utile inconnue' }]);
    expect(r.document).toBe('inconnu');
    expect(r.data).toBeNull();
  });

  it('ignore un payload non 2D-DOC et retombe sur l’OCR', async () => {
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ datamatrix: ['https://example.com'], ocrMrz: TD3.join('\n') }),
    );
    expect(r.source).toBe('mrz');
  });
});

describe('extractDocument via MRZ', () => {
  it('détecte une MRZ TD3 dans du texte OCR bruité', async () => {
    const texte = `RÉPUBLIQUE FRANÇAISE\n${TD3[0]}\n${TD3[1]}\n`;
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: texte }));
    expect(r.document).toBe('passeport');
    expect(r.source).toBe('mrz');
    expect(r.data?.nom?.valeur).toBe('ERIKSSON');
    expect(r.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r.raw.lignesMrz).toEqual(TD3);
  });

  it('tolère les espaces insérés par l’OCR dans la MRZ', async () => {
    const texte = `${TD3[0]?.slice(0, 10)} ${TD3[0]?.slice(10)}\n${TD3[1]}`;
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: texte }));
    expect(r.source).toBe('mrz');
    expect(r.data?.nom?.valeur).toBe('ERIKSSON');
  });

  it("remonte l'État émetteur d'une carte d'identité étrangère", async () => {
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ ocrMrz: TD1_ETRANGER.join('\n') }),
    );
    expect(r.document).toBe('carte-identite');
    expect(r.paysEmetteur).toBe('CHE');
    expect(r.data?.nom?.valeur).toBe('MUSTER');
  });

  it('réduit la confiance quand des checksums échouent', async () => {
    const lignesAbimees = `${TD3[0]}\n${TD3[1]?.replace('7408122', '7408123')}`;
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: lignesAbimees }));
    expect(r.source).toBe('mrz');
    expect(r.confidence).toBeLessThan(0.9);
  });
});

describe('extractDocument via NIR', () => {
  it('détecte un NIR et résout la commune de naissance', async () => {
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ ocrTexte: 'CARTE VITALE\n2 69 05 75 056 157 12\nASSURANCE MALADIE' }),
    );
    expect(r.document).toBe('carte-vitale');
    expect(r.source).toBe('nir');
    expect(r.data?.sexe?.valeur).toBe('F');
    expect(r.data?.dateNaissance?.valeur).toEqual({ annee: 1969, mois: 5 });
    expect(r.data?.lieuNaissance?.valeur.commune).toBe('Paris');
    expect(r.raw.nir).toBe('2690575056157');
  });

  it('récupère nom et prénom imprimés au-dessus du NIR (source ocr)', async () => {
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({
        ocrTexte:
          'Vitale\ncarte d’assurance maladie\nNATHALIE\nDURAND\n2 69 05 75 056 157 12\nSPECIMEN',
      }),
    );
    expect(r.data?.prenoms?.valeur).toEqual(['NATHALIE']);
    expect(r.data?.nom?.valeur).toBe('DURAND');
    expect(r.data?.nom?.source).toBe('ocr');
    expect(r.data?.nom?.checksumValide).toBeUndefined();
  });

  it('sépare nom et prénom quand ils sont sur la même ligne', async () => {
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ ocrTexte: 'CARTE VITALE\nNATHALIE DURAND\n2 69 05 75 056 157 12' }),
    );
    expect(r.data?.prenoms?.valeur).toEqual(['NATHALIE']);
    expect(r.data?.nom?.valeur).toBe('DURAND');
  });

  it("n'invente pas de nom quand rien n'est lisible au-dessus du NIR", async () => {
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ ocrTexte: 'carte d’assurance maladie\n2 69 05 75 056 157 12' }),
    );
    expect(r.data?.nom).toBeUndefined();
    expect(r.data?.prenoms).toBeUndefined();
  });

  it('retient la meilleure passe MRZ, pas la première qui se parse', async () => {
    // Une première passe peut rendre une MRZ lisible mais fautive : l'OCR confond un
    // caractère et les checksums tombent faux. Constaté sur une CNI réelle, qui sortait
    // figée à 47 % de confiance. Une passe ultérieure, mieux préparée, doit l'emporter.
    const DEGRADEE = [
      'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<',
      'L898902C36UTO7408123F1204159ZE184226B<<<<<10',
    ];
    let appels = 0;
    const r = await extractDocument(IMAGE_FACTICE, {
      preparer: async () => IMAGE_FACTICE,
      engines: {
        datamatrix: {
          async decoder() {
            return [];
          },
        },
        ocr: {
          async reconnaitre(_image, mode) {
            if (mode !== 'mrz') return '';
            appels++;
            return (appels === 1 ? DEGRADEE : TD3).join('\n');
          },
          async liberer() {},
        },
      },
    });
    expect(appels).toBeGreaterThan(1);
    expect(r.data?.dateNaissance?.checksumValide).toBe(true);
    expect(r.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("s'arrête dès qu'une passe MRZ a tous ses checksums valides", async () => {
    let appels = 0;
    await extractDocument(IMAGE_FACTICE, {
      preparer: async () => IMAGE_FACTICE,
      engines: {
        datamatrix: {
          async decoder() {
            return [];
          },
        },
        ocr: {
          async reconnaitre(_image, mode) {
            if (mode !== 'mrz') return '';
            appels++;
            return TD3.join('\n');
          },
          async liberer() {},
        },
      },
    });
    expect(appels).toBe(1);
  });

  it('binarise avant de chercher le NIR, comme pour la MRZ', async () => {
    // Reproduit le fond guilloché d'une vraie carte Vitale : tant que l'image n'est pas
    // binarisée, l'OCR ne rend que du bruit. Sans cette passe, la carte sortait `inconnu`
    // alors que le NIR y est imprimé en clair.
    const image = imageEnDegrade();
    const vues: boolean[] = [];
    const r = await extractDocument(image, {
      preparer: async () => image,
      engines: {
        datamatrix: {
          async decoder() {
            return [];
          },
        },
        ocr: {
          async reconnaitre(recue, mode) {
            if (mode !== 'texte') return '';
            const binarisee = estBinarisee(recue);
            vues.push(binarisee);
            return binarisee ? 'CARTE VITALE\n2 69 05 75 056 157 12' : 'A . ~ ° , ;';
          },
          async liberer() {},
        },
      },
    });
    expect(vues).toContain(true);
    expect(r.document).toBe('carte-vitale');
    expect(r.raw.nir).toBe('2690575056157');
  });

  it("garde une passe sur l'image non binarisée", async () => {
    // Symétrique du test précédent : un texte fin et peu contrasté survit parfois mal au
    // seuillage d'Otsu. Les deux passes doivent exister, pas l'une à la place de l'autre.
    const image = imageEnDegrade();
    const vues: boolean[] = [];
    const r = await extractDocument(image, {
      preparer: async () => image,
      engines: {
        datamatrix: {
          async decoder() {
            return [];
          },
        },
        ocr: {
          async reconnaitre(recue, mode) {
            if (mode !== 'texte') return '';
            const binarisee = estBinarisee(recue);
            vues.push(binarisee);
            return binarisee ? '' : 'CARTE VITALE\n2 69 05 75 056 157 12';
          },
          async liberer() {},
        },
      },
    });
    expect(vues).toContain(false);
    expect(r.document).toBe('carte-vitale');
  });

  it('peut désactiver la résolution INSEE', async () => {
    const r = await extractDocument(IMAGE_FACTICE, {
      ...optionsAvec({ ocrTexte: '2 69 05 75 056 157 12' }),
      resoudreCommune: false,
    });
    expect(r.data?.lieuNaissance?.valeur.codeInsee).toBe('75056');
    expect(r.data?.lieuNaissance?.valeur.commune).toBeUndefined();
  });
});

describe('detecterMrz robustesse OCR', () => {
  it('élimine les caractères parasites autour des lignes MRZ (fenêtrage par checksums)', async () => {
    // parasites en tête de ligne : étoiles/décor lus comme chiffres par l'OCR
    const texte = [
      'IDFRAX4RTBPFW46<<<<<<<<<<<<<<<',
      '39007138F3002119FRA<<<<<<<<<<<6',
      '5MARTIN<<MAELYS<GAELLE<MARIE<<<',
    ].join('\n');
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: texte }));
    expect(r.source).toBe('mrz');
    expect(r.document).toBe('carte-identite');
    expect(r.data?.nom?.valeur).toBe('MARTIN');
    expect(r.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('tolère un parasite en tête de la ligne du nom', async () => {
    // Aucun checksum ne couvre cette ligne : sans garde, la fenêtre décalée
    // passe pour valide et le nom sort amputé de sa première lettre.
    const texte = `7${TD3[0]}\n${TD3[1]}`;
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: texte }));
    expect(r.raw.lignesMrz).toEqual(TD3);
    expect(r.data?.nom?.valeur).toBe('ERIKSSON');
    expect(r.paysEmetteur).toBe('UTO');
  });

  it("tolère un parasite en tête quand l'État émetteur tient en une lettre", async () => {
    // Spécimen allemand (Erika Mustermann) : le code pays « D » est complété
    // par des chevrons — un en-tête parfaitement légal qui n'a rien d'anormal.
    const lignes = [
      'P<D<<MUSTERMANN<<ERIKA<<<<<<<<<<<<<<<<<<<<<<',
      'C01X00T478D<<6408125F2702283<<<<<<<<<<<<<<<4',
    ];
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ ocrMrz: `9${lignes[0]}\n${lignes[1]}` }),
    );
    expect(r.raw.lignesMrz).toEqual(lignes);
    expect(r.data?.nom?.valeur).toBe('MUSTERMANN');
    expect(r.paysEmetteur).toBe('D');
  });

  it('tolère un parasite en fin de ligne', async () => {
    const texte = `${TD3[0]}4\n${TD3[1]}`;
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: texte }));
    expect(r.source).toBe('mrz');
    expect(r.data?.nom?.valeur).toBe('ERIKSSON');
  });
});

describe('detecterMrz sur une MRZ TD2', () => {
  it('retrouve les lignes exactes malgré des parasites en tête', async () => {
    // Spécimen ICAO 9303 partie 6, précédé du décor lu comme un caractère
    const lignes = ['I<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<', 'D231458907UTO7408122F1204159<<<<<<<6'];
    const texte = `5${lignes[0]}\n3${lignes[1]}`;
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: texte }));
    expect(r.source).toBe('mrz');
    expect(r.raw.lignesMrz).toEqual(lignes);
    expect(r.data?.nom?.valeur).toBe('ERIKSSON');
    expect(r.paysEmetteur).toBe('UTO');
  });
});

describe('detecterMrz insertion OCR au milieu de ligne', () => {
  it('choisit la fenêtre qui donne une vraie date de naissance', async () => {
    // insertion OCR simulée : 'HERVE' lu 'HERV0E' → ligne de 37 caractères
    const texte = [
      'IDFRALOISEAU<<<<<<<<<<<<<<<<<<<<<<<<',
      '970675K002774HERV0E<<DJAMEL<7303216M4',
    ].join('\n');
    const r = await extractDocument(IMAGE_FACTICE, optionsAvec({ ocrMrz: texte }));
    expect(r.source).toBe('mrz');
    expect(r.data?.dateNaissance?.valeur).toBe('1973-03-21');
    expect(r.data?.dateNaissance?.checksumValide).toBe(true);
    expect(r.data?.sexe?.valeur).toBe('M');
  });
});

describe('extractDocument sans détection', () => {
  it('renvoie unknown sans jeter, avec le texte brut pour debug', async () => {
    const r = await extractDocument(
      IMAGE_FACTICE,
      optionsAvec({ ocrMrz: 'rien ici', ocrTexte: 'toujours rien' }),
    );
    expect(r.document).toBe('inconnu');
    expect(r.data).toBeNull();
    expect(r.source).toBeNull();
    expect(r.confidence).toBe(0);
    expect(r.raw.texteOcr).toContain('toujours rien');
  });

  it('libère le moteur OCR injecté ? non : le propriétaire le garde', async () => {
    const traces: string[] = [];
    await extractDocument(IMAGE_FACTICE, optionsAvec({ traces }));
    expect(traces).not.toContain('liberer');
  });
});

describe('detecterMrz — parasites OCR sur un document réel', () => {
  // Spécimen d'ancienne CNI (IDFRA 2×36), checksums valides.
  const L1 = 'IDFRALOISEAU<<<<<<<<<<<<<<<<<<<<<<<<';
  const L2 = '970675K002774HERVE<<DJAMEL<7303216M4';

  it('retrouve une MRZ noyée sous six caractères de décor', () => {
    // Le bord de la carte et le fond sont lus comme des caractères : sur une photo
    // réelle, les lignes sortent à 39 voire 42 signes au lieu de 36.
    expect(detecterMrz(`X9${L1}9X\nZ8${L2}8Z`)).toEqual([L1, L2]);
  });

  it("répare un '<' lu comme une lettre dans la zone nom, quand le composite le confirme", () => {
    // Cas constaté : un caractère de remplissage lu comme une lettre s'accroche au nom
    // (« …EN » devenait « …ENS »). Le composite IDFRA couvre toute la ligne 1 : une
    // variante nettoyée se prouve donc elle-même, on n'invente rien.
    const abime = `${L1.slice(0, 20)}S${L1.slice(21)}`;
    const lignes = detecterMrz(`${abime}\n${L2}`);
    expect(lignes).toBeDefined();
    const mrz = parseMrz(lignes as string[]);
    expect(mrz.identite.nom?.valeur).toBe('LOISEAU');
    expect(mrz.checksums.composite).toBe(true);
  });

  it('ne réécrit rien quand aucune variante ne valide le composite', () => {
    // Garde-fou : sans confirmation par le checksum, la lecture doit rester telle quelle
    // plutôt que d'être « corrigée » au jugé.
    const abime = `${L1.slice(0, 20)}S${L1.slice(21)}`;
    const l2Abime = `${L2.slice(0, 5)}9${L2.slice(6)}`;
    const lignes = detecterMrz(`${abime}\n${l2Abime}`);
    if (lignes) expect(parseMrz(lignes).checksums.composite).toBe(false);
  });
});

describe('detecterMrz — jamais de lecture fautive certifiée', () => {
  const L2 = '970675K002774HERVE<<DJAMEL<7303216M4';

  it('ne certifie pas un nom recomposé à partir de parasites du remplissage', () => {
    // Élargir la fenêtre de recherche a un effet pervers : le composite ne vaut qu'un
    // chiffre (dix valeurs), donc parmi des centaines de combinaisons, l'une finit par
    // le satisfaire au hasard — avec un nom faux. Mesuré : « LOISEAU S C C » certifié
    // à 95 %. Un « suspect » honnête vaut mieux qu'une erreur silencieuse.
    const abime = 'IDFRALOISEAU<<<<<<<<S<<<<C<<C<<<<<<<';
    expect(abime.length).toBe(36);
    const lignes = detecterMrz(`${abime}\n${L2}`);
    if (!lignes) return;
    const mrz = parseMrz(lignes);
    if (mrz.identite.nom?.valeur !== 'LOISEAU') {
      expect(mrz.checksums.composite).toBe(false);
    }
  });
});

describe('extractDocument avec localisation', () => {
  // Image d'origine en dégradé horizontal, sombre à gauche : une copie redressée garde
  // le sombre à gauche, sa version retournée le met à droite — Otsu compris.
  const LARGEUR = 200;
  const HAUTEUR = 150;
  const origine = (() => {
    const data = new Uint8ClampedArray(LARGEUR * HAUTEUR * 4);
    for (let y = 0; y < HAUTEUR; y++) {
      for (let x = 0; x < LARGEUR; x++) {
        const v = Math.round(20 + (x / LARGEUR) * 215);
        data.set([v, v, v, 255], (y * LARGEUR + x) * 4);
      }
    }
    return { width: LARGEUR, height: HAUTEUR, data } as ImageData;
  })();
  const COINS: Quadrilatere = [
    { x: 20, y: 15 },
    { x: 180, y: 15 },
    { x: 180, y: 115 },
    { x: 20, y: 115 },
  ];

  type Genre = 'redressee' | 'retournee' | 'origine';
  const genre = (image: ImageData): Genre =>
    image.width !== 1600 ? 'origine' : (image.data[0] as number) < 128 ? 'redressee' : 'retournee';

  function options(o: {
    mrz?: Partial<Record<Genre, string>>;
    texte?: { redressee?: string; origine?: string };
    codes?: Partial<Record<Genre, string[]>>;
    traces: string[];
    localiser?: ExtractOptions['localiser'];
    image?: ImageData;
  }): ExtractOptions {
    // `localiser: undefined` explicite = le défaut de la bibliothèque ; absent = COINS fixes.
    const localiser = 'localiser' in o ? o.localiser : () => COINS;
    return {
      preparer: async () => o.image ?? origine,
      ...(localiser === undefined ? {} : { localiser }),
      engines: {
        datamatrix: {
          async decoder(image) {
            const g = genre(image);
            o.traces.push(`dm:${g}`);
            return (o.codes?.[g] ?? []).map((texte) => ({ format: 'DataMatrix', texte }));
          },
        },
        ocr: {
          async reconnaitre(image, mode) {
            if (mode === 'mrz') {
              const g = genre(image);
              o.traces.push(`mrz:${g}`);
              return o.mrz?.[g] ?? '';
            }
            const g = image.width === 1600 ? 'redressee' : 'origine';
            o.traces.push(`texte:${g}`);
            return o.texte?.[g] ?? '';
          },
          async liberer() {},
        },
      },
    };
  }

  const mrz = (lignes: string[]) => lignes.join('\n');
  // Deux lectures fautives de même score (2 contrôles justes sur 4) : chacune casse un
  // chiffre de contrôle et le composite.
  const TD3_NUMERO_FAUX = [TD3[0] as string, (TD3[1] as string).replace(/^(.{9})6/, '$17')];
  const TD3_NAISSANCE_FAUSSE = [TD3[0] as string, (TD3[1] as string).replace(/^(.{19})2/, '$13')];

  it('lit la redressée en premier, une seule passe MRZ, et s’arrête si elle est valide', async () => {
    const traces: string[] = [];
    const r = await extractDocument(origine, options({ mrz: { redressee: mrz(TD3) }, traces }));
    expect(r.source).toBe('mrz');
    expect(r.confidence).toBe(0.95);
    expect(traces.filter((t) => t.startsWith('mrz'))).toEqual(['mrz:redressee']);
    expect(r.raw.redressee).toBe(true);
    expect(r.raw.coins).toEqual(COINS);
  });

  it('essaie la redressée retournée avant l’origine, puis les trois passes de l’origine', async () => {
    const traces: string[] = [];
    await extractDocument(origine, options({ traces }));
    expect(traces.filter((t) => t.startsWith('mrz'))).toEqual([
      'mrz:redressee',
      'mrz:retournee',
      'mrz:origine',
      'mrz:origine',
      'mrz:origine',
    ]);
  });

  it('retient une lecture valide de la redressée retournée', async () => {
    const traces: string[] = [];
    const r = await extractDocument(origine, options({ mrz: { retournee: mrz(TD3) }, traces }));
    expect(r.confidence).toBe(0.95);
    expect(r.raw.redressee).toBe(true);
    expect(traces.filter((t) => t.startsWith('mrz'))).toEqual(['mrz:redressee', 'mrz:retournee']);
  });

  it('à score égal, garde la lecture de l’origine', async () => {
    const traces: string[] = [];
    const r = await extractDocument(
      origine,
      options({
        mrz: { redressee: mrz(TD3_NUMERO_FAUX), origine: mrz(TD3_NAISSANCE_FAUSSE) },
        traces,
      }),
    );
    expect(r.raw.lignesMrz).toEqual(TD3_NAISSANCE_FAUSSE);
    expect(r.raw.redressee).toBe(false);
  });

  it('une lecture redressée strictement meilleure l’emporte sur l’origine', async () => {
    const traces: string[] = [];
    // Redressée : 2 contrôles justes sur 4. Origine : 1 sur 4 (numéro, naissance et
    // composite faux — avec un 3 au lieu du 4, le composite retomberait juste par hasard).
    const deuxFaux = [TD3[0] as string, (TD3_NUMERO_FAUX[1] as string).replace(/^(.{19})2/, '$14')];
    const r = await extractDocument(
      origine,
      options({ mrz: { redressee: mrz(TD3_NUMERO_FAUX), origine: mrz(deuxFaux) }, traces }),
    );
    expect(r.raw.lignesMrz).toEqual(TD3_NUMERO_FAUX);
    expect(r.raw.redressee).toBe(true);
  });

  it('une MRZ non valide lue sur la redressée seule ne masque pas le NIR de l’origine', async () => {
    // Carte Vitale : la redressée fait sortir une ligne à chevrons qui se parse, l'origine
    // aucune MRZ. Avant la localisation, le NIR était lu : il doit l'être encore.
    const traces: string[] = [];
    const r = await extractDocument(
      origine,
      options({
        mrz: { redressee: mrz(TD3_NUMERO_FAUX) },
        texte: { origine: '2 69 05 75 056 157 12' },
        traces,
      }),
    );
    expect(r.document).toBe('carte-vitale');
    expect(r.source).toBe('nir');
  });

  it('NIR à clé fausse sur la redressée : continue jusqu’à une clé juste sur l’origine', async () => {
    const traces: string[] = [];
    const r = await extractDocument(
      origine,
      options({
        texte: { redressee: '1 69 05 75 056 157 12', origine: '2 69 05 75 056 157 12' },
        traces,
      }),
    );
    expect(r.document).toBe('carte-vitale');
    expect(r.data?.sexe?.valeur).toBe('F');
    expect(r.confidence).toBe(0.85);
    expect(r.raw.redressee).toBe(false);
  });

  it('NIR à clé juste sur la redressée : retenu sans lire l’origine', async () => {
    const traces: string[] = [];
    const r = await extractDocument(
      origine,
      options({ texte: { redressee: '2 69 05 75 056 157 12' }, traces }),
    );
    expect(r.confidence).toBe(0.85);
    expect(r.raw.redressee).toBe(true);
    expect(traces).not.toContain('texte:origine');
  });

  it('aucune clé juste : rend le NIR de l’origine, confiance 0,5', async () => {
    const traces: string[] = [];
    const r = await extractDocument(
      origine,
      options({
        texte: { redressee: '2 69 05 75 056 157 13', origine: '1 69 05 75 056 157 12' },
        traces,
      }),
    );
    expect(r.data?.sexe?.valeur).toBe('M');
    expect(r.confidence).toBe(0.5);
  });

  it('sans quadrilatère : comportement actuel, aucune trace de redressée', async () => {
    const traces: string[] = [];
    const r = await extractDocument(origine, options({ localiser: () => undefined, traces }));
    expect(traces.every((t) => t.endsWith('origine'))).toBe(true);
    expect(r.raw.coins).toBeUndefined();
    expect(r.raw.redressee).toBeUndefined();
  });

  it('par défaut, localise avec localiserDocument', async () => {
    const vrai = projeterCarte({
      largeurImage: 640,
      hauteurImage: 480,
      cx: 320,
      cy: 240,
      largeurCarte: 360,
    });
    const image = carteSynthetique({ largeur: 640, hauteur: 480, coins: vrai }) as ImageData;
    const traces: string[] = [];
    const r = await extractDocument(image, options({ localiser: undefined, image, traces }));
    expect(r.raw.coins).toBeDefined();
    // Le sens se lit sur le dégradé, pas sur cette carte : seule compte la largeur redressée.
    expect(traces[0]).not.toBe('dm:origine');
  });

  it('localiser: false : la localisation n’est jamais tentée', async () => {
    const vrai = projeterCarte({
      largeurImage: 640,
      hauteurImage: 480,
      cx: 320,
      cy: 240,
      largeurCarte: 360,
    });
    const image = carteSynthetique({ largeur: 640, hauteur: 480, coins: vrai }) as ImageData;
    const traces: string[] = [];
    const r = await extractDocument(image, options({ localiser: false, image, traces }));
    expect(r.raw.coins).toBeUndefined();
    expect(traces.every((t) => t.endsWith('origine'))).toBe(true);
  });

  it('coins dégénérés : repli sur l’origine, sans jeter', async () => {
    const traces: string[] = [];
    const alignes: Quadrilatere = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 0, y: 10 },
    ];
    const r = await extractDocument(origine, options({ localiser: () => alignes, traces }));
    expect(r.document).toBe('inconnu');
    expect(r.raw.coins).toBeUndefined();
    expect(traces.every((t) => t.endsWith('origine'))).toBe(true);
  });

  it('localiser qui jette : repli sur l’origine, sans jeter', async () => {
    const traces: string[] = [];
    const r = await extractDocument(
      origine,
      options({
        localiser: () => {
          throw new Error('panne');
        },
        traces,
      }),
    );
    expect(r.document).toBe('inconnu');
    expect(traces.every((t) => t.endsWith('origine'))).toBe(true);
  });

  it('Datamatrix tenté sur la redressée, puis sur l’origine s’il n’y trouve rien', async () => {
    const traces: string[] = [];
    const r = await extractDocument(origine, options({ codes: { origine: [CODE_2DDOC] }, traces }));
    expect(r.source).toBe('2ddoc');
    expect(traces.filter((t) => t.startsWith('dm'))).toEqual(['dm:redressee', 'dm:origine']);
    expect(r.raw.redressee).toBe(false);
  });

  it('Datamatrix trouvé sur la redressée : l’origine n’est pas relue', async () => {
    const traces: string[] = [];
    const r = await extractDocument(
      origine,
      options({ codes: { redressee: [CODE_2DDOC] }, traces }),
    );
    expect(r.source).toBe('2ddoc');
    expect(traces).toEqual(['dm:redressee']);
    expect(r.raw.redressee).toBe(true);
  });
});
