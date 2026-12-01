import { describe, expect, it } from 'vitest';
import type { Lot } from '../../data/types';
import { importBatches } from './importBatches';

const lot = (id: string, createdAt: string | null, deletedAt: string | null = null): Lot => ({ id, farmId: 'f', name: id, createdAt, deletedAt });

describe('importBatches', () => {
  it('junta lotes gravados em sequência e ignora lote cadastrado sozinho', () => {
    const lots = [
      lot('a1', '2026-11-30T14:00:00Z'),
      lot('a2', '2026-11-30T14:00:03Z'),
      lot('a3', '2026-11-30T14:01:30Z'),
      lot('sozinho', '2026-11-30T16:00:00Z'),
      lot('b1', '2026-12-01T09:00:00Z'),
      lot('b2', '2026-12-01T09:00:01Z'),
      lot('sem-hora', null),
    ];
    const batches = importBatches(lots);
    expect(batches.map((b) => b.lots.map((l) => l.id))).toEqual([
      ['b1', 'b2'],
      ['a1', 'a2', 'a3'],
    ]);
    expect(batches[1].at).toBe('2026-11-30T14:00:00Z');
  });

  it('lote já excluído não entra no grupo', () => {
    const lots = [lot('a1', '2026-11-30T14:00:00Z'), lot('a2', '2026-11-30T14:00:03Z', '2026-11-30T15:00:00Z')];
    expect(importBatches(lots)).toEqual([]);
  });
});
