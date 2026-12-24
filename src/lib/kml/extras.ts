import { pointInRing, type LngLat } from '../geo';
import { suggestGrazing, type ImportedPaddock } from './parseKml';

/**
 * Polígonos do arquivo que contam a mesma terra duas vezes: o contorno da fazenda
 * (ou de uma área já dividida) por cima dos piquetes, e piquete desenhado de novo
 * no mesmo lugar. Somados como piquete, dobram a área da fazenda.
 */
export type ExtraReason = 'contorno' | 'repetido';

export type Shape = Pick<ImportedPaddock, 'name' | 'outer' | 'holes' | 'areaHa'>;

/** Nomes usados no Google Earth para o contorno. Só valem se houver piquete dentro. */
const OUTLINE_NAME = /per[ií]metro|[aá]rea total|[aá]rea do im[oó]vel|^limite|divisa da (fazenda|propriedade)|contorno/i;

/** Quanto de um polígono precisa estar dentro do outro para contar como "dentro". */
const INSIDE = 0.85;
/** Quanto de um contorno precisa estar coberto pelos piquetes de dentro. */
const COVERED = 0.45;
/** Dois polígonos de mesmo tamanho com essa sobreposição são o mesmo desenho. */
const SAME = 0.93;

interface Meta {
  box: [number, number, number, number];
  samples: LngLat[];
  /** Contorno e buracos com poucos vértices: basta para medir sobreposição e é bem mais rápido no celular. */
  outer: LngLat[];
  holes: LngLat[][];
}

const MAX_VERTICES = 500;

function thin(ring: readonly LngLat[]): LngLat[] {
  const step = Math.ceil(ring.length / MAX_VERTICES);
  return step <= 1 ? [...ring] : ring.filter((_, i) => i % step === 0);
}

// O mesmo polígono é medido ao ler o arquivo e a cada vez que se tira ou inclui um.
const measured = new WeakMap<Shape, Meta>();

const overlaps = (a: Meta, b: Meta) => a.box[0] <= b.box[2] && b.box[0] <= a.box[2] && a.box[1] <= b.box[3] && b.box[1] <= a.box[3];

function contains(meta: Meta, p: LngLat): boolean {
  const [x0, y0, x1, y1] = meta.box;
  if (p[0] < x0 || p[0] > x1 || p[1] < y0 || p[1] > y1) return false;
  const ring = (r: readonly LngLat[]) => pointInRing(p, r as readonly (readonly [number, number])[]);
  return ring(meta.outer) && !meta.holes.some(ring);
}

/** Pontos em grade dentro do polígono, para medir sobreposição sem geometria pesada. */
function measure(shape: Shape): Meta {
  const known = measured.get(shape);
  if (known) return known;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of shape.outer) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const meta: Meta = { box: [x0, y0, x1, y1], samples: [], outer: thin(shape.outer), holes: shape.holes.map(thin) };
  // Polígono fino e comprido pega poucos pontos na grade grossa; aí a grade é refinada.
  for (const k of [20, 60]) {
    meta.samples = [];
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) {
        const p: LngLat = [x0 + ((i + 0.5) / k) * (x1 - x0), y0 + ((j + 0.5) / k) * (y1 - y0)];
        if (contains(meta, p)) meta.samples.push(p);
      }
    }
    if (meta.samples.length >= 40) break;
  }
  measured.set(shape, meta);
  return meta;
}

/** Fração dos pontos de `a` que caem dentro de `b`. */
function fraction(a: Meta, b: Meta): number {
  if (!a.samples.length || !overlaps(a, b)) return 0;
  let n = 0;
  for (const p of a.samples) if (contains(b, p)) n++;
  return n / a.samples.length;
}

/**
 * Quanto dois desenhos se cobrem, de 0 a 1: a menor das duas frações, então um
 * piquete pequeno dentro de um grande dá pouco. Desenho igual dá 1.
 */
export function overlap(a: Shape, b: Shape): number {
  const [ma, mb] = [measure(a), measure(b)];
  return Math.min(fraction(ma, mb), fraction(mb, ma));
}

/** Para cada polígono, o motivo de ficar fora dos piquetes, ou null. */
export function findExtras(shapes: readonly Shape[]): (ExtraReason | null)[] {
  const meta = shapes.map(measure);
  const out: (ExtraReason | null)[] = shapes.map(() => null);

  // Repetidos primeiro: um piquete desenhado duas vezes não pode fazer o de fora parecer contorno.
  shapes.forEach((s, i) => {
    for (let j = 0; j < i; j++) {
      if (out[j]) continue;
      if (Math.abs(shapes[j].areaHa - s.areaHa) > 0.05 * s.areaHa) continue;
      if (fraction(meta[i], meta[j]) >= SAME) {
        out[i] = 'repetido';
        return;
      }
    }
  });

  const unique = shapes.map((_, i) => i).filter((i) => !out[i]);
  for (const i of unique) {
    const big = shapes[i];
    const inside = unique.filter(
      (j) => j !== i && shapes[j].areaHa < 0.95 * big.areaHa && overlaps(meta[i], meta[j]) && fraction(meta[j], meta[i]) >= INSIDE,
    );
    if (!inside.length) continue;
    // Reserva, represa ou sede dentro de um pasto não fazem dele um contorno.
    const pastures = inside.filter((j) => suggestGrazing(shapes[j].name));
    const covered = () =>
      meta[i].samples.filter((p) => pastures.some((j) => contains(meta[j], p))).length / Math.max(1, meta[i].samples.length);
    const mostOfAll = inside.length >= Math.max(3, Math.ceil(0.7 * (unique.length - 1)));
    if (OUTLINE_NAME.test(big.name) || mostOfAll || (pastures.length >= 2 && covered() >= COVERED)) out[i] = 'contorno';
  }
  return out;
}

/** Área que os polígonos cobrem de fato, contando uma vez só onde há sobreposição. Estimativa por amostragem. */
export function coveredAreaHa(shapes: readonly Shape[]): number {
  const meta = shapes.map(measure);
  return shapes.reduce((total, s, i) => {
    const before = meta.slice(0, i).map((_, j) => j).filter((j) => overlaps(meta[i], meta[j]));
    const n = meta[i].samples.length;
    if (!n || !before.length) return total + s.areaHa;
    const fresh = meta[i].samples.filter((p) => !before.some((j) => contains(meta[j], p))).length;
    return total + (s.areaHa * fresh) / n;
  }, 0);
}
