import type { Module, NewFarm } from '../../data/types';
import { M_REF } from '../farm/modules';
import { byName, cleanPaddockName } from '../farm/names';
import type { PaddockDraft } from '../farm/newFarm';
import { knownSpecies } from '../farm/species';
import { findExtras } from '../kml/extras';
import { grazingCentroid, suggestGrazing, type ImportedPaddock, type KmlImport } from '../kml/parseKml';
import type { IsoDate } from '../lots/dates';
import type { CopyFarm, CopyPasture } from './copy';
import type { Diagnosis } from './diagnosis';

// Abertura de fazenda pela cópia do diagnóstico: além do mapa, vêm nome
// corrigido, capim, módulos, o que não é pasto e os diagnósticos.

/** Plano de um módulo importado, até o consultor ajustar: o mesmo de um módulo novo. */
const DEFAULT_OCCUPATION_DAYS = 5;

/** Marcado como mata, sede etc. não é pasto. Quem tem diagnóstico ou módulo é, seja qual for o nome. */
const isPasture = (p: CopyPasture) => !p.use && (!!p.diagnosis || !!p.moduleRef || suggestGrazing(p.name));

/** A fazenda da cópia no formato da leitura de KML, para a mesma tela servir às duas. */
export function importFromCopy(farm: CopyFarm): KmlImport {
  const paddocks = farm.pastures.map((p): ImportedPaddock => ({ name: p.name, folder: p.folder, outer: p.outer, holes: p.holes, areaHa: p.areaHa, grazing: isPasture(p) }));
  return { paddocks, waterPoints: farm.waterPoints, centroid: grazingCentroid(paddocks), ignored: { lines: 0, invalidPolygons: farm.skipped.pastures } };
}

/** Um rascunho por pasto da cópia, na mesma ordem. */
export function draftsFromCopy(farm: CopyFarm): PaddockDraft[] {
  const { paddocks } = importFromCopy(farm);
  const extras = findExtras(paddocks);
  return farm.pastures.map((p, i) => {
    // Quem ganhou diagnóstico ou módulo foi usado como pasto: não é contorno.
    const extra = p.diagnosis || p.moduleRef ? null : extras[i];
    return { source: paddocks[i], name: cleanPaddockName(p.name), grazing: paddocks[i].grazing, species: knownSpecies(p.diagnosis?.species), include: !extra, extra };
  });
}

/** O que falta gravar depois de a fazenda existir. */
export interface CopyPlan {
  farmId: string;
  modules: { module: Module; composition: { validFrom: IsoDate; paddockIds: string[] } }[];
  diagnoses: Diagnosis[];
}

/** Liga módulos e diagnósticos da cópia aos piquetes que acabaram de nascer. */
export function copyPlan(farm: CopyFarm, drafts: readonly PaddockDraft[], built: NewFarm, today: IsoDate, newId: () => string = () => crypto.randomUUID()): CopyPlan {
  // `buildNewFarm` cria um piquete por rascunho incluído, na ordem.
  const included = drafts.flatMap((d, i) => (d.include ? [{ draft: d, pasture: farm.pastures[i] }] : []));
  const born = included.map((x, k) => ({ ...x, paddock: built.paddocks[k] }));
  const farmId = built.farm.id;
  return {
    farmId,
    modules: farm.modules.flatMap((m) => {
      const paddocks = born.filter((b) => b.pasture.moduleRef === m.ref && b.paddock.isGrazing).map((b) => b.paddock);
      if (!paddocks.length) return [];
      const module: Module = { id: newId(), farmId, name: m.name, color: m.color, occupationDays: DEFAULT_OCCUPATION_DAYS, plannedLotId: null, condition: 'extensiva', mRef: M_REF.extensiva };
      return [{ module, composition: { validFrom: today, paddockIds: paddocks.sort((a, b) => byName(a.name, b.name)).map((p) => p.id) } }];
    }),
    diagnoses: born.flatMap((b) => (b.pasture.diagnosis ? [{ id: newId(), paddockId: b.paddock.id, ...b.pasture.diagnosis }] : [])),
  };
}
