import { describe, expect, it } from 'vitest';
import { monthFraction, rainByYear, rainTotals, type ChartMonth } from './rainTotals';

const m = (key: string, estimated: number, normal: number | null, real: ChartMonth['real'] = null): ChartMonth => ({ key, estimated, normal, real });

describe('rainTotals', () => {
  const months = [m('2025-12', 100, 120, { mm: 90, days: 20 }), m('2026-01', 150, 140), m('2026-11', 80, 110, { mm: 70, days: 10 }), m('2026-12', 3, 124)];

  it('soma o ano civil até hoje, com a normal do mês corrente proporcional', () => {
    const { year } = rainTotals(months, '2026-12-02');
    expect(year.from).toBe('2026-01');
    expect(year.estimated).toBe(233);
    expect(year.real).toEqual({ mm: 70, days: 10 });
    // dezembro: 2 de 31 dias
    expect(year.normal).toBeCloseTo(140 + 110 + (124 * 2) / 31, 6);
  });

  it('soma os 12 meses do quadro, incluindo o ano anterior', () => {
    const { last12 } = rainTotals(months, '2026-12-02');
    expect(last12.from).toBe('2025-12');
    expect(last12.estimated).toBe(333);
    expect(last12.real).toEqual({ mm: 160, days: 30 });
  });

  it('sem leitura no período, registrada é nula; sem normal num mês, a normal some', () => {
    const t = rainTotals([m('2026-01', 10, null), m('2026-02', 5, 90)], '2026-02-10');
    expect(t.year.real).toBeNull();
    expect(t.year.normal).toBeNull();
  });

  it('fração do mês', () => {
    expect(monthFraction('2026-02', '2026-02-28')).toBe(1);
    expect(monthFraction('2026-02', '2026-03-01')).toBe(1);
    expect(monthFraction('2026-03', '2026-02-10')).toBe(0);
    expect(monthFraction('2026-11', '2026-11-15')).toBeCloseTo(0.5, 6);
  });
});

describe('rainByYear', () => {
  it('agrupa o registrado por ano', () => {
    expect(
      rainByYear([
        { month: '2026-11', mm: 10, days: 2 },
        { month: '2026-10', mm: 5, days: 1 },
        { month: '2025-12', mm: 7, days: 3 },
      ]),
    ).toEqual([
      { year: '2026', mm: 15, days: 3 },
      { year: '2025', mm: 7, days: 3 },
    ]);
  });
});
