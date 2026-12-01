import type { Lot } from '../../data/types';

/**
 * Lotes gravados juntos, como numa importação por planilha. O banco não guarda
 * de qual importação o lote veio; a importação grava um lote atrás do outro, em
 * segundos, então lotes com menos de BATCH_GAP_MS entre um e o seguinte são do
 * mesmo grupo. Lote cadastrado à mão sozinho não forma grupo.
 */
export interface LotBatch {
  /** Hora do primeiro lote do grupo. */
  at: string;
  lots: Lot[];
}

export const BATCH_GAP_MS = 2 * 60_000;

/** Grupos de dois ou mais lotes ativos, do mais recente para o mais antigo. */
export function importBatches(lots: Lot[]): LotBatch[] {
  const dated = lots
    .filter((l) => !l.deletedAt && l.createdAt && !Number.isNaN(Date.parse(l.createdAt)))
    // Ordenação estável: na mesma hora, fica a ordem da lista (a da planilha).
    .sort((a, b) => Date.parse(a.createdAt!) - Date.parse(b.createdAt!));
  const groups: Lot[][] = [];
  let prev = -Infinity;
  for (const l of dated) {
    const t = Date.parse(l.createdAt!);
    if (t - prev > BATCH_GAP_MS || !groups.length) groups.push([]);
    groups[groups.length - 1].push(l);
    prev = t;
  }
  return groups
    .filter((g) => g.length >= 2)
    .map((g) => ({ at: g[0].createdAt!, lots: g }))
    .reverse();
}
