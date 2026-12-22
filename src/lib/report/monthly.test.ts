import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { beforeAll, describe, expect, it } from 'vitest';
import { createMemoryBackend } from '../../data/memoryRepo';
import type { FarmData } from '../../data/types';
import { createAppStore } from '../../state/store';
import { exampleNewFarm, NOW, TODAY } from '../../test/fixtures';
import { deriveFarm, type FarmView } from '../farm/farmView';
import { moduleViews, type ModuleView } from '../farm/modules';
import { buildSheet, toCsv } from './csv';
import { buildMonthlyReport, reportMonths } from './monthly';
import { buildMonthlyPdf, monthlyFileName } from './monthlyPdf';

let data: FarmData;
let view: FarmView;
let modules: ModuleView[];
let area: (n: string) => number;
const report = (month: string) => buildMonthlyReport({ data, view, modules, month });

beforeAll(async () => {
  localStorage.clear();
  const be = createMemoryBackend();
  const store = createAppStore({ repo: be.repo, auth: be.auth, now: NOW });
  const s = store.getState;
  await be.signInAs('ana@exemplo.test');
  await s().init();
  const nf = exampleNewFarm();
  await s().createFarm(nf);
  const pid = (n: string) => nf.paddocks.find((p) => p.name === n)!.id;
  area = (n) => nf.paddocks.find((p) => p.name === n)!.areaHa;
  // 90 UA. Out: P01 de 1 a 21, P02 de 21 em diante. Nov: volta para P01 em 6.
  await s().createLot({ name: 'Lote 1', date: '2026-10-01', heads: 90, weightKg: 450, category: 'Vacas', weighed: true, paddockId: pid('P01') });
  const lot = s().data!.lots[0].id;
  await s().moveLot(lot, pid('P02'), '2026-10-21');
  await s().addEvent(lot, { type: 'pesagem', date: '2026-10-31', weightKg: 465 });
  await s().moveLot(lot, pid('P01'), '2026-11-06');
  await s().addEvent(lot, { type: 'animais_saida', date: '2026-11-10', heads: 10, weightKg: 480, reason: 'venda' });
  await s().addRain({ date: '2026-10-05', mm: 20 }, 'somar');
  await s().addRain({ date: '2026-10-05', mm: 5.5 }, 'somar');
  await s().addRain({ date: '2026-11-02', mm: 12 }, 'somar');
  await s().saveModule({ id: 'm1', farmId: nf.farm.id, name: 'Módulo A', color: '#5B8DEF', occupationDays: 5, plannedLotId: null, condition: 'extensiva', mRef: 40 }, { validFrom: '2026-10-01', paddockIds: ['P01', 'P02'].map(pid) });
  data = s().data!;
  view = deriveFarm(data, TODAY);
  modules = moduleViews(data.modules, data.compositions, view);
});

describe('relatório do mês', () => {
  it('lista os meses com registro, do mais recente ao mais antigo', () => {
    expect(reportMonths(view)).toEqual(['2026-11', '2026-10']);
  });

  it('mês fechado: lotação, pastejos, descanso, chuva e produção', () => {
    const r = report('2026-10');
    expect([r.from, r.to, r.days, r.partial]).toEqual(['2026-10-01', '2026-10-31', 31, false]);
    // 90 UA o mês todo; no dia 31 já com 465 kg (93 UA).
    expect(r.uaHa).toBeCloseTo((90 * 30 + 93) / view.totals.grazingAreaHa / 31, 6);
    expect(r.previousUaHa).toBeNull();
    expect(r.modules).toEqual([expect.objectContaining({ name: 'Módulo A', grazings: 2 })]);
    expect(r.modules[0].uaHa).toBeCloseTo((90 * 30 + 93) / (area('P01') + area('P02')) / 31, 6);
    expect(r.grazings.map((g) => [g.paddock, g.start, g.end, g.days, g.restBefore])).toEqual([
      ['P01', '2026-10-01', '2026-10-21', 20, null],
      // Seguiu em novembro: no relatório de outubro ainda está em uso, contado até o dia 31.
      ['P02', '2026-10-21', null, 11, null],
    ]);
    expect(r.grazings[0].uaHa).toBeCloseTo(90 / area('P01'), 6);
    expect(r.moves).toEqual([
      { date: '2026-10-01', lot: 'Lote 1', from: null, to: 'P01' },
      { date: '2026-10-21', lot: 'Lote 1', from: 'P01', to: 'P02' },
    ]);
    // O retrato é o do fim do mês, não o de hoje.
    expect(r.lots).toEqual([expect.objectContaining({ name: 'Lote 1', heads: 90, weightKg: 465, lastWeigh: '2026-10-31', where: 'P02' })]);
    expect(r.lots[0].gmd).toBeCloseTo(0.5, 6);
    expect(r.rain).toEqual({ registered: 25.5, readings: 1, estimated: null, normal: null });
    expect(r.production.kg).toBeCloseTo(90 * 15, 6);
  });

  it('mês corrente vai até hoje e compara com o anterior', () => {
    const r = report('2026-11');
    expect([r.to, r.days, r.partial]).toEqual([TODAY, 15, true]);
    expect(r.previousUaHa).toBeCloseTo(report('2026-10').uaHa!, 9);
    expect(r.grazings.map((g) => [g.paddock, g.end, g.days, g.restBefore])).toEqual([
      ['P02', '2026-11-06', 16, null],
      ['P01', null, 10, 16],
    ]);
    expect(r.heads).toBe(80);
    expect(r.events).toEqual([{ date: '2026-11-10', lot: 'Lote 1', text: 'Saída de 10 cabeças com 480 kg (venda)' }]);
    expect(r.production.sales).toEqual({ heads: 10, kg: 4800, headsEstimated: 0 });
    // Sem pesagem depois de 31/10, não há ganho medido em novembro.
    expect(r.production.measured).toEqual([]);
  });

  it('PDF sai com as seções e sem número inválido, com e sem dados', () => {
    const raw = (m: string) => buildMonthlyPdf(report(m), jsPDF, autoTable as never, { generatedAt: new Date(2026, 10, 15, 9, 5), compress: false }).output();
    const out = raw('2026-10');
    expect(out.startsWith('%PDF-')).toBe(true);
    for (const text of ['Fazenda Exemplo', 'out 2026', 'Pastejos do mês', 'Mudanças de piquete', 'Rebanho no fim', 'Lotação por módulo', 'Módulo A', 'Chuva', '25,5 mm', '@/ha', 'Pasto Verde Consultoria']) expect(out, text).toContain(text);
    expect(out).not.toMatch(/NaN|undefined|null cab/);
    const nov = raw('2026-11');
    expect(nov).toContain('mês em andamento');
    expect(nov).toContain('faltam duas pesagens');
    expect(nov).toContain('Vendas: 10 cabeças, 160,0 @');
    expect(monthlyFileName(report('2026-10'))).toBe('relatorio-fazenda-exemplo-2026-10.pdf');
  });
});

describe('planilhas', () => {
  const lines = (csv: string) => csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');

  it('abre no Excel em português: ponto e vírgula, vírgula decimal, data brasileira', () => {
    const csv = buildSheet('registros', data, view, () => 'Módulo A');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const l = lines(csv);
    expect(l[0]).toBe('Data;Lote;Registro;Cabeças;Peso kg;Categoria;Suplemento % PV;Piquete;Motivo;Observação');
    expect(l[1]).toBe('01/10/2026;Lote 1;Formação do lote;90;450;Vacas;;;;');
    expect(l.at(-1)).toBe('10/11/2026;Lote 1;Saída de animais;10;480;;;;venda;');
    expect(lines(buildSheet('chuva', data, view, () => null))[2]).toBe('05/10/2026;5,5;registro do consultor');
    const past = lines(buildSheet('pastejos', data, view, () => 'Módulo A'));
    expect(past).toHaveLength(4);
    expect(past[1]).toContain('P01;Módulo A;');
    expect(past[3]).toContain('em uso');
    expect(lines(buildSheet('piquetes', data, view, () => null))).toHaveLength(data.paddocks.length + 1);
  });

  it('texto que pareceria fórmula não vira fórmula, e separador dentro do texto não quebra a linha', () => {
    expect(lines(toCsv(['a'], [['=SOMA(A1)'], ['@x'], ['um;dois'], ['diz "oi"'], [-1.5]])).slice(1)).toEqual(["'=SOMA(A1)", "'@x", '"um;dois"', '"diz ""oi"""', '-1,5']);
  });
});
