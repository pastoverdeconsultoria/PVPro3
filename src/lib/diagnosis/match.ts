import type { Paddock } from '../../data/types';
import type { LngLat } from '../geo';
import { overlap, type Shape } from '../kml/extras';
import type { CopyFarm, CopyPasture } from './copy';

/**
 * Quanto um desenho precisa cobrir o outro, nos dois sentidos, para serem o
 * mesmo pasto. Com o mesmo KML dá 1; a folga aceita contorno refeito à mão, e
 * recusa o pasto que depois foi dividido em dois.
 */
const SAME_PASTURE = 0.7;

export interface PastureMatch {
  pasture: CopyPasture;
  /** Piquete que ocupa o mesmo lugar no mapa, ou null. */
  paddockId: string | null;
}

const shapeOf = (p: Paddock): Shape => ({
  name: p.name,
  outer: p.geom.coordinates[0] as unknown as LngLat[],
  holes: p.geom.coordinates.slice(1) as unknown as LngLat[][],
  areaHa: p.areaHa,
});

/**
 * Acha o piquete de cada pasto da cópia pela posição no mapa, nunca pelo nome:
 * "P01" existe em toda fazenda. Um piquete recebe no máximo um pasto, e o par
 * que mais se cobre escolhe primeiro.
 */
export function matchPastures(farm: CopyFarm, paddocks: readonly Paddock[]): PastureMatch[] {
  const shapes = paddocks.map((p) => ({ id: p.id, shape: shapeOf(p) }));
  const pairs = farm.pastures.flatMap((pasture, i) =>
    shapes.flatMap(({ id, shape }) => {
      const score = overlap(pasture, shape);
      return score >= SAME_PASTURE ? [{ i, id, score }] : [];
    }),
  );
  pairs.sort((a, b) => b.score - a.score);
  const paddockOf = new Map<number, string>();
  const taken = new Set<string>();
  for (const { i, id } of pairs) {
    if (paddockOf.has(i) || taken.has(id)) continue;
    paddockOf.set(i, id);
    taken.add(id);
  }
  return farm.pastures.map((pasture, i) => ({ pasture, paddockId: paddockOf.get(i) ?? null }));
}

/** Fazendas da cópia que ficam no lugar desta, da que mais bate para a que menos bate. */
export function farmsHere(farms: readonly CopyFarm[], paddocks: readonly Paddock[]): { farm: CopyFarm; matches: PastureMatch[] }[] {
  return farms
    .map((farm) => ({ farm, matches: matchPastures(farm, paddocks) }))
    .filter((x) => x.matches.some((m) => m.paddockId))
    .sort((a, b) => b.matches.filter((m) => m.paddockId).length - a.matches.filter((m) => m.paddockId).length);
}
