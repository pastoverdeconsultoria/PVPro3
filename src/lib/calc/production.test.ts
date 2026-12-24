import { describe, expect, it } from 'vitest';
import type { FarmData } from '../../data/types';
import { exampleNewFarm } from '../../test/fixtures';
import { deriveFarm } from '../farm/farmView';
import { lotGmd, weighIntervals } from '../lots/gmd';
import type { LotEvent } from '../lots/types';
import { arrobas, farmProduction } from './production';

type Draft = LotEvent extends infer E ? (E extends LotEvent ? Omit<E, 'id' | 'lotId' | 'seq'> : never) : never;
const log = (drafts: Draft[], lotId = 'l1'): LotEvent[] => drafts.map((d, i) => ({ ...d, id: `${lotId}-${i}`, lotId, seq: i + 1 }) as LotEvent);
const start = (heads = 100, weightKg = 300): Draft[] => [
  { type: 'inicio', date: '2026-09-01', heads, weightKg, category: 'Recria' },
  { type: 'pesagem', date: '2026-09-01', weightKg },
];

describe('ganho entre pesagens', () => {
  it('sem movimento, é a diferença das médias', () => {
    const ev = log([...start(), { type: 'pesagem', date: '2026-10-01', weightKg: 315 }]);
    expect(weighIntervals(ev)).toEqual([{ lotId: 'l1', from: '2026-09-01', to: '2026-10-01', kg: 1500, headDays: 3000, closedByWeighing: true }]);
    expect(lotGmd(ev)).toEqual({ kgDay: 0.5, from: '2026-09-01', to: '2026-10-01', days: 30 });
  });

  it('entrada de animais leves não vira perda de peso', () => {
    // 100 cab. de 300 kg; no dia 15 entram 100 de 200 kg (média 250); todos ganham 0,5 kg/dia.
    // Em 1/10: 100 × 315 + 100 × 208 = média 261,5. A diferença das médias daria −1,28 kg/dia.
    const ev = log([...start(), { type: 'animais_entrada', date: '2026-09-15', heads: 100, weightKg: 200 }, { type: 'pesagem', date: '2026-10-01', weightKg: 261.5 }]);
    expect(lotGmd(ev)!.kgDay).toBeCloseTo(0.5, 6);
    expect(weighIntervals(ev)[0].kg).toBeCloseTo(100 * 15 + 100 * 8, 6);
  });

  it('venda da cabeceira pesada: conta o ganho de todos quando o resto é pesado, e nada antes', () => {
    // Todos ganham 0,5 kg/dia por 30 dias. No mesmo dia da 1ª pesagem saem os 50 mais pesados (330 kg).
    const venda: Draft = { type: 'animais_saida', date: '2026-09-01', heads: 50, weightKg: 330, reason: 'venda' };
    expect(weighIntervals(log([...start(), venda]))).toEqual([]);
    // Os 50 que ficaram pesavam 270 e chegam a 285.
    const ev = log([...start(), venda, { type: 'pesagem', date: '2026-10-01', weightKg: 285 }]);
    expect(weighIntervals(ev)[0].kg).toBeCloseTo(50 * 15, 6);
    expect(lotGmd(ev)!.kgDay).toBeCloseTo(0.5, 6);
  });

  it('lote vendido inteiro com peso fecha o intervalo na venda; sem peso, não inventa ganho', () => {
    const saida = (w?: number): Draft => ({ type: 'animais_saida', date: '2026-10-01', heads: 100, ...(w ? { weightKg: w } : {}), reason: 'venda' });
    expect(weighIntervals(log([...start(), saida(318)]))).toEqual([{ lotId: 'l1', from: '2026-09-01', to: '2026-10-01', kg: 1800, headDays: 3000, closedByWeighing: false }]);
    expect(weighIntervals(log([...start(), saida()]))).toEqual([]);
  });

  it('morte no meio não derruba o GMD de quem ficou', () => {
    const ev = log([...start(), { type: 'animais_saida', date: '2026-09-16', heads: 10, reason: 'morte' }, { type: 'pesagem', date: '2026-10-01', weightKg: 315 }]);
    expect(lotGmd(ev)!.kgDay).toBeCloseTo(0.5, 6);
  });

  it('peso do cadastro não é balança; duas pesagens no dia valem a última; lote refeito não compara gado diferente', () => {
    const cadastro: Draft = { type: 'inicio', date: '2026-09-01', heads: 10, weightKg: 200, category: 'Recria' };
    expect(lotGmd(log([cadastro, { type: 'pesagem', date: '2026-10-01', weightKg: 300 }]))).toBeNull();
    expect(lotGmd(log([...start(), { type: 'pesagem', date: '2026-10-01', weightKg: 400 }, { type: 'pesagem', date: '2026-10-01', weightKg: 330 }]))!.kgDay).toBeCloseTo(1, 6);
    expect(
      lotGmd(log([...start(), { type: 'animais_saida', date: '2026-09-10', heads: 100, reason: 'venda' }, { type: 'animais_entrada', date: '2026-09-12', heads: 50, weightKg: 200 }, { type: 'pesagem', date: '2026-10-01', weightKg: 210 }])),
    ).toBeNull();
  });
});

describe('produção por hectare', () => {
  const nf = exampleNewFarm();
  const pid = (n: string) => nf.paddocks.find((p) => p.name === n)!.id;
  const reserve = nf.paddocks.find((p) => !p.isGrazing)?.id;
  const farm = (events: LotEvent[]): FarmData => ({
    farm: nf.farm,
    paddocks: nf.paddocks,
    waterPoints: [],
    lots: [...new Set(events.map((e) => e.lotId))].map((id) => ({ id, farmId: nf.farm.id, name: id, deletedAt: null })),
    modules: [],
    compositions: [],
    events,
    reports: [],
    rain: [],
    fertilizations: [], diagnoses: [],
  });
  const events = log([
    ...start(),
    { type: 'piquete_entrada', date: '2026-09-01', paddockId: pid('P01') },
    { type: 'piquete_saida', date: '2026-09-11', paddockId: pid('P01') },
    { type: 'piquete_entrada', date: '2026-09-11', paddockId: pid('P02') },
    { type: 'pesagem', date: '2026-10-01', weightKg: 315 },
  ]);

  it('reparte o ganho pelos dias em cada piquete, e a soma fecha', () => {
    const view = deriveFarm(farm(events), '2026-10-15');
    const p = farmProduction(view, '2026-01-01', '2026-10-15');
    expect(p.kg).toBeCloseTo(1500, 6);
    expect(p.byPaddock.get(pid('P01'))).toBeCloseTo(500, 6);
    expect(p.byPaddock.get(pid('P02'))).toBeCloseTo(1000, 6);
    expect(p.kgHa).toBeCloseTo(1500 / view.totals.grazingAreaHa, 6);
    expect([p.from, p.to, p.days]).toEqual(['2026-09-01', '2026-09-30', 30]);
    expect(p.measured).toEqual(['l1']);
  });

  it('a janela corta o intervalo na proporção dos dias', () => {
    const p = farmProduction(deriveFarm(farm(events), '2026-10-15'), '2026-09-16', '2026-10-15');
    expect(p.kg).toBeCloseTo(750, 6);
    expect(p.days).toBe(15);
  });

  it('separa lote sem duas pesagens, venda e morte', () => {
    const outros = log(
      [
        { type: 'inicio', date: '2026-09-01', heads: 50, weightKg: 400, category: 'Vacas' },
        { type: 'animais_saida', date: '2026-09-20', heads: 5, reason: 'venda' },
        { type: 'animais_saida', date: '2026-09-21', heads: 10, weightKg: 450, reason: 'venda' },
        { type: 'animais_saida', date: '2026-09-22', heads: 1, reason: 'morte' },
        { type: 'animais_saida', date: '2026-10-20', heads: 1, reason: 'morte' },
      ],
      'l2',
    );
    const p = farmProduction(deriveFarm(farm([...events, ...outros]), '2026-10-30'), '2026-09-01', '2026-09-30');
    expect(p.missing).toEqual(['l2']);
    expect(p.sales).toEqual({ heads: 15, kg: 5 * 400 + 10 * 450, headsEstimated: 5 });
    expect(p.deaths).toEqual({ heads: 1, kg: 400, headsEstimated: 1 });
  });

  it('ganho fora de piquete de pastejo não entra no por hectare', () => {
    if (!reserve) return;
    const ev = log([...start(), { type: 'piquete_entrada', date: '2026-09-01', paddockId: reserve }, { type: 'pesagem', date: '2026-10-01', weightKg: 315 }]);
    const p = farmProduction(deriveFarm(farm(ev), '2026-10-15'), '2026-01-01', '2026-10-15');
    expect([p.kg, p.kgOutside]).toEqual([0, 1500]);
  });

  it('30 kg vivos por arroba, com 50% de rendimento', () => {
    expect(arrobas(300)).toBe(10);
  });
});
