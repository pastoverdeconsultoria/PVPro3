import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { describe, expect, it } from 'vitest';
import { buildProjectionPdf, pdfText, reportFileName, type ProjectionReport } from './projectionPdf';

const v = (n: number) => ({ dry: n * 0.8, normal: n, wet: n * 1.2 });
const MONTHS = ['dez', 'jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov'];

function report(over: Partial<ProjectionReport> = {}): ProjectionReport {
  return {
    farmName: 'Fazenda Exemplo',
    scopeName: 'Fazenda',
    areaHa: 495.3,
    generatedAt: new Date(2026, 11, 2, 9, 5),
    monthNow: 'dez',
    yearRange: 'dez a nov/27',
    current: 0.9,
    series: [
      { label: 'Sem adubação', color: '#D55181', now: 0.8, yearAvg: 0.7, worst: 0.3 },
      { label: 'Adubado', color: '#3987E5', now: 2.1, yearAvg: 1.8, worst: 0.8 },
    ],
    worstMonth: 'ago/27',
    alert: 'Mantida a lotação de hoje, o pasto não sustenta em ago/27. Sobram 120 UA.',
    months: Array.from({ length: 13 }, (_, i) => ({ label: MONTHS[i % 12], rain: 80, T: i === 3 ? Number.NaN : 25, ppr: 0.7, fh: 1, values: [v(0.8), v(2.1)] })),
    chart: Array.from({ length: 24 }, (_, i) => ({ label: MONTHS[(i + 1) % 12], observed: i <= 11 ? 0.6 + i * 0.02 : null, values: [v(0.8), v(2.1)] })),
    plan: { target: 1.5, totalKg: 12_000, totalHa: 80, rows: [{ label: 'dez', capacity: 0.8, lack: 0.7, kgNHa: 40, note: '' }, { label: 'jan', capacity: 1.6, lack: 0, kgNHa: 0, note: 'meta acima do teto físico' }] },
    units: [{ name: 'Módulo 1', color: '#5DB383', line1: '120,0 ha · Tb 15,5 °C', line2: 'Sem calibração: precisa de 6 meses.' }],
    disclaimer: 'Hipótese, ainda não validada com fazenda real.',
    notes: ['P = M × PPR × FH + N × RN.'],
    stale: null,
    ...over,
  };
}

const raw = (r: ProjectionReport) => buildProjectionPdf(r, jsPDF, autoTable as never, false).output();

describe('PDF da projeção', () => {
  it('gera um PDF com cabeçalho, resumo, tabela mês a mês, dose de N e parâmetros', () => {
    const out = raw(report());
    expect(out.startsWith('%PDF-')).toBe(true);
    for (const text of ['Fazenda Exemplo', 'Ocorrido e projetado', 'UA/ha', 'Sem adubação', 'Adubado', 'seco a chuvoso', 'Dose de N', 'ureia', 'Parâmetros', 'Módulo 1', 'ago/27', '0,90 UA/ha']) {
      expect(out, text).toContain(text);
    }
    // O mês sem temperatura sai com traço, e o saldo negativo com hífen comum (a fonte não tem o sinal de menos).
    expect(out).toContain('-0,10');
  });

  it('sem meta de N e sem lotação, o relatório sai sem a tabela da dose e sem o aviso', () => {
    const out = raw(report({ plan: null, alert: null, current: 0 }));
    expect(out).not.toContain('Dose de N');
    expect(out).not.toContain('Sobram');
  });

  it('nome do arquivo sem acento, com o módulo quando não é a fazenda inteira', () => {
    expect(reportFileName(report())).toBe('projecao-fazenda-exemplo-2026-12-02.pdf');
    expect(reportFileName(report({ scopeName: 'Módulo Água Fria' }))).toBe('projecao-fazenda-exemplo-modulo-agua-fria-2026-12-02.pdf');
  });

  it('troca símbolos que a fonte do PDF não tem', () => {
    expect(pdfText('−0,5 → ≥ 2…')).toBe('-0,5 -> >= 2...');
  });
});
