import { describe, expect, it } from 'vitest';
import type { FarmData } from '../../data/types';
import { exampleNewFarm } from '../../test/fixtures';
import { deriveFarm } from '../farm/farmView';
import type { LotEvent } from '../lots/types';
import { changes, stateAreas, strongWeeds, useByCondition, useByTrend } from './analysis';
import { latestByPaddock, presentWeeds, visits, type Diagnosis, type PastureCondition } from './diagnosis';

// Contas feitas à mão: 90 cabeças de 450 kg são 90 UA.

const nf = exampleNewFarm();
const pid = (name: string) => nf.paddocks.find((p) => p.name === name)!.id;
const area = (name: string) => nf.paddocks.find((p) => p.name === name)!.areaHa;
let seq = 0;
const ev = (e: Omit<LotEvent, 'id' | 'lotId' | 'seq'> & Record<string, unknown>): LotEvent => ({ id: crypto.randomUUID(), lotId: 'l1', seq: ++seq, ...e }) as LotEvent;
const start = (date: string) => ev({ type: 'inicio', date, heads: 90, weightKg: 450, category: 'Vacas' } as never);
const move = (to: string, date: string, from?: string): LotEvent[] => [
  ...(from ? [ev({ type: 'piquete_saida', date, paddockId: pid(from) } as never)] : []),
  ev({ type: 'piquete_entrada', date, paddockId: pid(to) } as never),
];
const none = { broadleaf: null, shrubs: null, cabeca: null, capeta: null, tiririca: null };
const diag = (name: string, date: string, condition: PastureCondition | null, over: Partial<Diagnosis> = {}): Diagnosis => ({
  id: crypto.randomUUID(), paddockId: pid(name), date, at: `${date}T12:00:00.000Z`, condition, species: null, weeds: none, note: null, position: null, ...over,
});
const farm = (events: LotEvent[], diagnoses: Diagnosis[], today = '2026-11-15') => {
  const data: FarmData = { ...nf, lots: [{ id: 'l1', farmId: nf.farm.id, name: 'Lote 1', deletedAt: null }], modules: [], compositions: [], events, reports: [], rain: [], fertilizations: [], diagnoses };
  return { view: deriveFarm(data, today), latest: latestByPaddock(diagnoses), diagnoses };
};

describe('visitas', () => {
  const list = [
    diag('P01', '2026-05-10', 'degradado'),
    diag('P01', '2026-05-10', 'muito_falhado', { at: '2026-05-10T18:00:00.000Z' }),
    diag('P01', '2026-10-01', 'bem_formado'),
    diag('P02', '2026-05-10', null),
  ];
  it('duas anotações no mesmo dia são uma visita só, e vale a última', () => {
    expect(visits(list, pid('P01')).map((d) => [d.date, d.condition])).toEqual([['2026-10-01', 'bem_formado'], ['2026-05-10', 'muito_falhado']]);
    expect(latestByPaddock(list).get(pid('P01'))!.condition).toBe('bem_formado');
    expect(latestByPaddock(list.slice(0, 2)).get(pid('P01'))!.condition).toBe('muito_falhado');
  });
  it('invasoras: só o que passa de "Ausente", da pior para a mais leve', () => {
    expect(presentWeeds({ weeds: { broadleaf: 'moderado', shrubs: 'ausente', cabeca: null, capeta: 'muito_infestado', tiririca: 'importante' } }).map((w) => w.label)).toEqual(['Capim-capeta', 'Tiririca', 'Folha larga']);
  });
});

describe('área por estado', () => {
  it('soma a área útil inteira, uma vez cada pasto, e a reserva fica de fora', () => {
    const reserva = nf.paddocks.find((p) => !p.isGrazing)!;
    const f = farm([], [diag('P01', '2026-05-10', 'degradado'), diag('P02', '2026-05-10', 'degradado'), diag('P03', '2026-05-10', null, { note: 'x' }), { ...diag('P01', '2026-05-10', 'degradado'), paddockId: reserva.id }]);
    const a = stateAreas(f.view, f.latest);
    expect(a.rows.map((r) => [r.condition, r.paddocks])).toEqual([['degradado', 2], ['muito_falhado', 0], ['falhas_pontuais', 0], ['bem_formado', 0]]);
    expect(a.rows[0].areaHa).toBeCloseTo(area('P01') + area('P02'), 6);
    expect(a.unmarked).toEqual({ paddocks: 1, areaHa: area('P03') });
    expect(a.missing.paddocks).toBe(9);
    expect(a.rows.reduce((s, r) => s + r.areaHa, 0) + a.unmarked.areaHa + a.missing.areaHa).toBeCloseTo(a.totalHa, 6);
    expect(a.totalHa).toBeCloseTo(f.view.totals.grazingAreaHa, 6);
  });
  it('invasora forte conta só importante e muito infestado', () => {
    const f = farm([], [diag('P01', '2026-05-10', null, { weeds: { ...none, capeta: 'importante', broadleaf: 'moderado' } }), diag('P02', '2026-05-10', null, { weeds: { ...none, capeta: 'muito_infestado', tiririca: 'importante' } })]);
    expect(strongWeeds(f.view, f.latest).map((w) => [w.key, w.paddocks])).toEqual([['capeta', 2], ['tiririca', 1]]);
  });
});

describe('estado cruzado com o manejo', () => {
  // P01: 10 a 20/out e 30/out a 9/nov (10 dias de descanso). P02: 20 a 30/out e desde 9/nov.
  const events = [start('2026-10-10'), ...move('P01', '2026-10-10'), ...move('P02', '2026-10-20', 'P01'), ...move('P01', '2026-10-30', 'P02'), ...move('P02', '2026-11-09', 'P01')];

  it('lotação é UA-dia ÷ área ÷ dias, e o descanso é o tempo entre a saída e a volta', () => {
    const f = farm(events, [diag('P01', '2026-11-10', 'degradado'), diag('P02', '2026-11-10', 'bem_formado')]);
    const rows = useByCondition(f.view, f.latest, '2026-10-10', '2026-11-16');
    expect(rows.map((r) => r.condition)).toEqual(['degradado', 'bem_formado']);
    // P01: 20 dias × 90 UA em 37 dias. Descanso de 20 a 30/out.
    expect(rows[0].use.uaHa).toBeCloseTo((20 * 90) / area('P01') / 37, 6);
    expect(rows[0].use.restDays).toBe(10);
    // P02: 10 dias + 7 dias até hoje; descanso de 30/out a 9/nov.
    expect(rows[1].use.uaHa).toBeCloseTo((17 * 90) / area('P02') / 37, 6);
    expect(rows[1].use.restDays).toBe(10);
  });

  it('descanso curto em andamento, ou que começou antes do período, não entra na média', () => {
    const f = farm(events, [diag('P01', '2026-11-10', 'degradado')]);
    expect(useByCondition(f.view, f.latest, '2026-10-25', '2026-11-16')[0].use.restDays).toBeNull();
    expect(useByCondition(f.view, f.latest, '2026-10-10', '2026-10-30')[0].use.restDays).toBeNull();
  });

  it('pasto vedado: o descanso em andamento conta quando passa da média, ou de 30 dias se o gado não voltou', () => {
    const vedado = [start('2026-08-01'), ...move('P01', '2026-08-01'), ...move('P02', '2026-08-10', 'P01')];
    const rest = (events: LotEvent[], name: string, to: string) => useByCondition(farm(events, [diag(name, '2026-11-10', 'degradado')]).view, latestByPaddock([diag(name, '2026-11-10', 'degradado')]), '2026-08-01', to)[0].use.restDays;
    expect(rest(vedado, 'P01', '2026-09-08')).toBeNull(); // 29 dias
    expect(rest(vedado, 'P01', '2026-09-09')).toBe(30);
    expect(rest(vedado, 'P01', '2026-11-16')).toBe(98);
    // P02 segue ocupado: não há descanso.
    expect(rest(vedado, 'P02', '2026-11-16')).toBeNull();
    // P01 já teve um descanso de 10 dias; o seguinte, em andamento, entra só ao passar de 10.
    expect(rest(events, 'P01', '2026-11-16')).toBe(10); // 7 dias
    expect(rest(events, 'P01', '2026-11-29')).toBe(15); // (10 + 20) / 2
  });

  it('cada pasto pesa igual na média de descanso, mesmo girando mais rápido', () => {
    // P01: 5, 5 e 52 em andamento, média 62/3. P03: 20. Vale (62/3 + 20) / 2, não a média dos quatro.
    const quick = [
      start('2026-09-01'), ...move('P01', '2026-09-01'), ...move('P04', '2026-09-05', 'P01'), ...move('P01', '2026-09-10', 'P04'), ...move('P04', '2026-09-15', 'P01'), ...move('P01', '2026-09-20', 'P04'),
      ...move('P03', '2026-09-25', 'P01'), ...move('P04', '2026-09-28', 'P03'), ...move('P03', '2026-10-18', 'P04'),
    ];
    const f = farm(quick, [diag('P01', '2026-11-10', 'degradado'), diag('P03', '2026-11-10', 'degradado')]);
    expect(useByCondition(f.view, f.latest, '2026-09-01', '2026-11-16')[0].use.restDays).toBeCloseTo((62 / 3 + 20) / 2, 6);
  });

  it('antes e depois usa a lotação e o descanso ENTRE as duas visitas', () => {
    const f = farm(events, [
      diag('P01', '2026-10-15', 'degradado'), diag('P01', '2026-11-04', 'falhas_pontuais'),
      diag('P02', '2026-10-15', 'bem_formado'), diag('P02', '2026-11-04', 'muito_falhado'),
      diag('P03', '2026-10-15', 'degradado'), diag('P03', '2026-11-04', 'degradado'),
      diag('P04', '2026-11-04', 'degradado'),
    ]);
    const c = changes(f.view, f.diagnoses);
    expect(c.map((x) => [x.paddock.paddock.name, x.trend])).toEqual([['P01', 'melhorou'], ['P02', 'piorou'], ['P03', 'igual']]);
    // P01, de 15/out a 4/nov (20 dias): 5 dias até a saída + 5 depois da volta.
    expect(c[0].use!.uaHa).toBeCloseTo((10 * 90) / area('P01') / 20, 6);
    expect(c[0].use!.restDays).toBe(10);
    expect([c[0].use!.grazedDays, c[0].use!.days]).toEqual([10, 20]);
    expect(c[2].use).toEqual({ uaHa: 0, uapHa: 0, grazedDays: 0, days: 20, restDays: null });
    const t = useByTrend(c);
    expect(t.map((x) => [x.trend, x.paddocks])).toEqual([['melhorou', 1], ['igual', 1], ['piorou', 1]]);
    expect(t[2].use!.uaHa).toBeCloseTo((10 * 90) / area('P02') / 20, 6);
  });

  it('visita sem estado marcado não vira antes nem depois', () => {
    const f = farm(events, [diag('P01', '2026-10-15', 'degradado'), diag('P01', '2026-10-25', null, { note: 'só anotei' }), diag('P01', '2026-11-04', 'bem_formado')]);
    const [c] = changes(f.view, f.diagnoses);
    expect([c.before.date, c.after.date]).toEqual(['2026-10-15', '2026-11-04']);
  });

  it('sem registro de gado no intervalo não inventa lotação zero', () => {
    const f = farm(events, [diag('P01', '2026-01-10', 'degradado'), diag('P01', '2026-09-01', 'bem_formado'), diag('P02', '2026-01-10', 'degradado'), diag('P02', '2026-10-30', 'degradado')]);
    const c = changes(f.view, f.diagnoses);
    expect(c[0].use).toBeNull();
    // Registro começa em 10/out: a conta usa de 10 a 30/out, não desde janeiro.
    expect(c[1].since).toBe('2026-10-10');
    expect(c[1].use!.uaHa).toBeCloseTo((10 * 90) / area('P02') / 20, 6);
    expect(useByTrend(c).find((t) => t.trend === 'melhorou')!.use).toBeNull();
    const vazia = farm([], [diag('P01', '2026-01-10', 'degradado'), diag('P01', '2026-09-01', 'bem_formado')]);
    expect(changes(vazia.view, vazia.diagnoses)[0].use).toBeNull();
  });
});
