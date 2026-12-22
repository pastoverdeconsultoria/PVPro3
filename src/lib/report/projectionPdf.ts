import type { jsPDF as JsPdf } from 'jspdf';
import { nf } from '../format';

/**
 * Relatório da projeção em PDF, gerado no aparelho (funciona sem sinal).
 * Os dados chegam já prontos da tela (`ProjectionReport`), para o PDF mostrar
 * exatamente os mesmos números; aqui só se desenha.
 */

export interface ReportSeries {
  label: string;
  /** Cor da curva, '#RRGGBB'. */
  color: string;
  now: number;
  yearAvg: number;
  worst: number;
  /** Média das águas e da seca, na ordem. Vazio sem a normal de chuva. */
  seasons: { label: string; value: number }[];
}

export interface ReportMonth {
  /** 'dez', 'jan/27' */
  label: string;
  rain: number;
  /** NaN quando falta temperatura. */
  T: number;
  /** ETP do mês (ET0 FAO-56), mm. */
  etp: number;
  ppr: number;
  /** NaN: faltou dado de clima, o mês não foi calculado. */
  fh: number;
  /** Uma entrada por série: capacidade nos cenários seco, normal e chuvoso. */
  values: { dry: number; normal: number; wet: number }[];
}

export interface ReportChartMonth {
  label: string;
  /** Lotação de pasto ocorrida; null nos meses à frente. */
  observed: number | null;
  values: { dry: number; normal: number; wet: number }[];
}

export interface ReportPlanRow {
  label: string;
  capacity: number;
  lack: number;
  kgNHa: number;
  note: string;
}

export interface ProjectionReport {
  farmName: string;
  scopeName: string;
  areaHa: number;
  /** Hora em que o relatório foi gerado. */
  generatedAt: Date;
  /** 'dez/26' */
  monthNow: string;
  /** 'dez a nov/27' */
  yearRange: string;
  current: number;
  series: ReportSeries[];
  worstMonth: string;
  /** Texto do aviso de excesso, ou null. */
  alert: string | null;
  months: ReportMonth[];
  /** 23 meses: 11 antes, o atual (índice 11) e 11 à frente. */
  chart: ReportChartMonth[];
  /** Há lotação ocorrida no gráfico (senão a legenda não a mostra). */
  hasObserved: boolean;
  /** De onde vêm os dados, por extenso. */
  sources: string;
  plan: { target: number; rows: ReportPlanRow[]; totalKg: number; totalHa: number } | null;
  units: { name: string; color: string; line1: string; line2: string }[];
  disclaimer: string;
  notes: string[];
  stale: string | null;
}

// Identidade da Pasto Verde Consultoria: faixa verde, filete dourado, fundo creme.
// Georgia e Calibri são fontes da Microsoft e não podem ir num repositório
// público; no lugar, as do próprio PDF: Times (serifada) e Helvetica.
const GREEN: [number, number, number] = [47, 69, 56]; // #2F4538
const GOLD: [number, number, number] = [200, 169, 81]; // #C8A951
const CREAM: [number, number, number] = [247, 246, 242]; // #F7F6F2
const INK: [number, number, number] = [33, 42, 36];
const MUTED: [number, number, number] = [104, 112, 104];
const LINE: [number, number, number] = [222, 219, 208];
const BAR: [number, number, number] = [110, 150, 118];
const WARN: [number, number, number] = [196, 88, 24];
const SOFT: [number, number, number] = [238, 236, 228];
const PAPER: [number, number, number] = [255, 255, 253];
const SERIF = 'times';
const SANS = 'helvetica';
const SOURCE_SHORT = 'Fonte: ERA5 e previsão (Open-Meteo) no centroide; ET0 FAO-56; modelo Tonato, Barioni e Pedreira (Embrapa). Hipótese não validada com fazenda real.';

/** Número com casas, ou '-' quando o mês não tem dado. */
const fmt = (v: number, digits = 2) => (Number.isFinite(v) ? nf(v, digits) : '-');

/** A fonte padrão do PDF não tem alguns símbolos: troca por equivalentes. */
export function pdfText(s: string): string {
  return s.replace(/−/g, '-').replace(/→/g, '->').replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/…/g, '...').replace(/[  ]/g, ' ');
}

const hex = (c: string): [number, number, number] => {
  const v = c.replace('#', '');
  return [Number.parseInt(v.slice(0, 2), 16), Number.parseInt(v.slice(2, 4), 16), Number.parseInt(v.slice(4, 6), 16)];
};

const signed = (v: number) => (Number.isFinite(v) ? `${v < 0 ? '-' : '+'}${nf(Math.abs(v), 2)}` : '-');

const stamp = (d: Date) =>
  `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} às ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Nome de arquivo sem acento nem espaço: projecao-fazenda-modulo-2026-12-02.pdf */
export function reportFileName(r: Pick<ProjectionReport, 'farmName' | 'scopeName' | 'generatedAt'>): string {
  const slug = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
  const d = r.generatedAt;
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return ['projecao', slug(r.farmName), r.scopeName === 'Fazenda' ? '' : slug(r.scopeName), date].filter(Boolean).join('-') + '.pdf';
}

type AutoTable = (doc: JsPdf, options: Record<string, unknown>) => void;

/** Monta o documento. Recebe jsPDF e autoTable de fora para a tela carregar a biblioteca só quando precisa. */
export function buildProjectionPdf(r: ProjectionReport, JsPDF: typeof JsPdf, autoTable: AutoTable, compress = true): JsPdf {
  const doc = new JsPDF({ unit: 'mm', format: 'a4', compress });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 14;
  const CW = W - 2 * M;
  const t = (s: string) => pdfText(s);
  doc.setProperties({ title: t(`Projeção · ${r.farmName} · ${r.scopeName}`), creator: 'Projeção de capacidade de suporte' });

  // Fundo creme em todas as páginas, desenhado antes do conteúdo de cada uma.
  const paint = () => {
    doc.setFillColor(...CREAM);
    doc.rect(0, 0, W, H, 'F');
  };
  paint();
  (doc as unknown as { internal: { events: { subscribe: (e: string, f: () => void) => void } } }).internal.events.subscribe('addPage', paint);

  // Faixa verde com a marca, e filete dourado.
  doc.setFillColor(...GREEN);
  doc.rect(0, 0, W, 31, 'F');
  doc.setFillColor(...GOLD);
  doc.rect(0, 31, W, 1.2, 'F');
  doc.setFont(SERIF, 'bold');
  doc.setFontSize(16);
  doc.setTextColor(...CREAM);
  doc.text('Pasto Verde', M, 15);
  doc.setFont(SANS, 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(...GOLD);
  doc.text('C O N S U L T O R I A', M, 20.5);
  doc.setFont(SERIF, 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...CREAM);
  doc.text(t(doc.splitTextToSize(r.farmName, CW - 60)[0] ?? r.farmName), W - M, 12.5, { align: 'right' });
  doc.setFont(SANS, 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(214, 222, 214);
  doc.text(t(`${r.scopeName} · ${nf(r.areaHa, 1)} ha de pastejo`), W - M, 18.5, { align: 'right' });
  doc.setFontSize(7.5);
  doc.setTextColor(...GOLD);
  doc.text(t(`Projeção de capacidade de suporte · ${stamp(r.generatedAt)}`), W - M, 24.5, { align: 'right' });
  let y = 39;

  // Aviso de hipótese.
  doc.setFontSize(8);
  const disc = doc.splitTextToSize(t(r.disclaimer), CW - 8) as string[];
  const discH = disc.length * 3.6 + 5;
  doc.setFillColor(253, 244, 232);
  doc.setDrawColor(...GOLD);
  doc.roundedRect(M, y, CW, discH, 2, 2, 'FD');
  doc.setTextColor(...INK);
  doc.text(disc, M + 4, y + 5);
  y += discH + 4;
  if (r.stale) {
    doc.setTextColor(...MUTED);
    doc.text(t(r.stale), M, y);
    y += 5;
  }

  // Cartões de resumo.
  const cards: { label: string; lines: { k: string; v: string; c?: [number, number, number] }[] }[] = [
    { label: `Sustentável em ${r.monthNow}`, lines: r.series.map((s) => ({ k: s.label, v: `${fmt(s.now)} UA/ha`, c: hex(s.color) })) },
    { label: 'Lotação de pasto hoje', lines: [{ k: '', v: r.current > 0 ? `${nf(r.current, 2)} UA/ha` : '-' }] },
    { label: `Média ${r.yearRange}`, lines: r.series.map((s) => ({ k: s.label, v: `${fmt(s.yearAvg)} UA/ha`, c: hex(s.color) })) },
    { label: `Pior mês: ${r.worstMonth}`, lines: r.series.map((s) => ({ k: s.label, v: `${fmt(s.worst)} UA/ha`, c: hex(s.color) })) },
  ];
  const gap = 3;
  const cw = (CW - gap * 3) / 4;
  const ch = 10 + Math.max(...cards.map((c) => c.lines.length)) * 8.5;
  cards.forEach((c, i) => {
    const x = M + i * (cw + gap);
    doc.setDrawColor(...LINE);
    if (i === 0) doc.setFillColor(...GREEN);
    else doc.setFillColor(...PAPER);
    doc.roundedRect(x, y, cw, ch, 2, 2, i === 0 ? 'F' : 'FD');
    doc.setFont(SANS, 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...(i === 0 ? GOLD : MUTED));
    doc.text(t(c.label.toUpperCase()), x + 3, y + 5.5, { maxWidth: cw - 6 });
    c.lines.forEach((l, j) => {
      const ly = y + 11 + j * 8.5;
      if (l.k) {
        doc.setFont(SANS, 'normal');
        doc.setFontSize(7);
        doc.setTextColor(...(i === 0 ? CREAM : MUTED));
        if (l.c && i > 0) {
          doc.setFillColor(...l.c);
          doc.rect(x + 3, ly - 2.1, 2, 2, 'F');
        }
        doc.text(t(l.k), x + (l.c && i > 0 ? 6.5 : 3), ly);
      }
      doc.setFont(SERIF, 'bold');
      doc.setFontSize(12);
      doc.setTextColor(...(i === 0 ? CREAM : INK));
      doc.text(t(l.v), x + 3, ly + (l.k ? 4.6 : 5));
    });
  });
  y += ch + 3;

  // Médias do ano, das águas e da seca.
  const seasonNames = r.series[0]?.seasons.map((x) => x.label) ?? [];
  if (seasonNames.length) {
    autoTable(doc, {
      startY: y,
      margin: { left: M, right: M, bottom: 18 },
      head: [['Lotação sustentável média (UA/ha)', t(`Ano (${r.yearRange})`), ...seasonNames.map(t)]],
      body: r.series.map((s) => [t(s.label), fmt(s.yearAvg), ...s.seasons.map((x) => fmt(x.value))]),
      theme: 'plain',
      styles: { font: SANS, fontSize: 8, cellPadding: 1.3, textColor: INK, halign: 'right' },
      headStyles: { fontStyle: 'bold', textColor: MUTED, fontSize: 7, fillColor: SOFT },
      bodyStyles: { fillColor: PAPER },
      columnStyles: { 0: { halign: 'left', fontStyle: 'bold' } },
      didParseCell: (d: { section: string; column: { index: number }; cell: { styles: { halign: string } } }) => {
        if (d.section === 'head' && d.column.index === 0) d.cell.styles.halign = 'left';
      },
    });
    y = lastY(doc) + 4;
  }

  if (r.alert) {
    doc.setFontSize(8.5);
    const lines = doc.splitTextToSize(t(r.alert), CW - 8) as string[];
    const h = lines.length * 3.8 + 4.5;
    doc.setFillColor(253, 232, 218);
    doc.roundedRect(M, y, CW, h, 2, 2, 'F');
    doc.setFont(SANS, 'bold');
    doc.setTextColor(...WARN);
    doc.text(lines, M + 4, y + 5);
    y += h + 4;
  }

  // Gráfico: ocorrido (barras) e capacidade (linhas, com a faixa seco a chuvoso à frente).
  doc.setFont(SERIF, 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(...GREEN);
  doc.text(t('Ocorrido e projetado'), M, y + 4);
  y += 7;
  y = drawChart(doc, r, M, y, CW, 62) + 4;

  // Mês a mês.
  y = ensure(doc, y, 60);
  doc.setFont(SERIF, 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(...GREEN);
  doc.text(t('Mês a mês'), M, y + 4);
  const two = r.series.length > 1;
  const head = [
    [
      { content: 'Mês', rowSpan: 2, styles: { halign: 'left' } },
      { content: 'Chuva mm', rowSpan: 2 },
      { content: 'T °C', rowSpan: 2 },
      { content: 'ETP mm', rowSpan: 2 },
      { content: 'PPR', rowSpan: 2 },
      { content: 'FH', rowSpan: 2 },
      ...r.series.map((s) => ({ content: t(two ? s.label : `Capacidade (${s.label})`), colSpan: 3, styles: { halign: 'center' } })),
    ],
    r.series.flatMap(() => ['UA/ha', 'saldo', 'seco a chuvoso']),
  ];
  const body = r.months.map((m) =>
    Number.isNaN(m.fh)
      ? [m.label, { content: 'sem dados de clima: mês não calculado', colSpan: 5 + 3 * m.values.length, styles: { halign: 'left', textColor: WARN } }]
      : [
          m.label,
          fmt(m.rain, 0),
          fmt(m.T, 1),
          fmt(m.etp, 0),
          fmt(m.ppr),
          fmt(m.fh),
          ...m.values.flatMap((v) => [fmt(v.normal), r.current > 0 ? signed(v.normal - r.current) : '-', `${fmt(v.dry)} a ${fmt(v.wet)}`]),
        ],
  );
  autoTable(doc, {
    startY: y + 6,
    margin: { left: M, right: M, bottom: 18 },
    head,
    body,
    theme: 'plain',
    styles: { font: SANS, fontSize: 7.6, cellPadding: { top: 1.4, bottom: 1.4, left: 1.3, right: 1.3 }, textColor: INK, halign: 'right' },
    headStyles: { fontStyle: 'bold', textColor: CREAM, fontSize: 7, fillColor: GREEN, valign: 'middle' },
    bodyStyles: { fillColor: PAPER },
    columnStyles: { 0: { halign: 'left', fontStyle: 'bold' } },
    alternateRowStyles: { fillColor: [243, 241, 234] },
    didParseCell: (d: { section: string; column: { index: number }; cell: { raw: unknown; styles: { textColor: unknown; fontStyle: string } } }) => {
      if (d.section === 'body' && d.column.index === 5 && typeof d.cell.raw === 'string' && Number.parseFloat(d.cell.raw.replace(',', '.')) < 0.5) d.cell.styles.textColor = WARN;
      if (d.section !== 'body' || d.column.index < 6) return;
      const pos = (d.column.index - 6) % 3;
      if (pos === 1 && typeof d.cell.raw === 'string' && d.cell.raw.startsWith('-') && d.cell.raw !== '-') d.cell.styles.textColor = WARN;
      if (pos === 0) d.cell.styles.fontStyle = 'bold';
      if (pos === 2) d.cell.styles.textColor = MUTED;
    },
  });
  y = lastY(doc) + 3;
  y = paragraph(doc, 'Capacidade em UA/ha de pasto no cenário normal; saldo sobre a lotação de pasto de hoje; faixa do seco (quantil 20%) ao chuvoso (80%). FH = ETR/ETP do balanço hídrico diário; em laranja, abaixo de 0,5. À frente, a partir da água no solo de hoje, os últimos anos do centroide repetidos dia a dia; chuva do mês na mediana; mesma temperatura nos três cenários.', M, y, CW, 7, MUTED);

  // Dose de N.
  if (r.plan) {
    y = ensure(doc, y, 40);
    doc.setFont(SERIF, 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(...GREEN);
    doc.text(t(`Dose de N para a meta de ${nf(r.plan.target, 2)} UA/ha`), M, y + 6);
    autoTable(doc, {
      startY: y + 8,
      margin: { left: M, right: M, bottom: 18 },
      head: [['Mês', 'Sem adubação nova', 'Falta', 'kg N/ha', 'Observação']],
      body: r.plan.rows.map((p) => [p.label, fmt(p.capacity), !Number.isFinite(p.capacity) ? '-' : p.lack > 0.005 ? nf(p.lack, 2) : 'cabe', p.kgNHa > 0 ? nf(p.kgNHa, 0) : '-', t(p.note)]),
      foot: [['Total', '', '', nf(r.plan.totalHa, 0), t(`${nf(r.plan.totalKg / 1000, 1)} t de N · ${nf(r.plan.totalKg / 0.45 / 1000, 1)} t de ureia (45% N)`)]],
      theme: 'plain',
      styles: { font: SANS, fontSize: 7.8, cellPadding: 1.4, textColor: INK, halign: 'right' },
      headStyles: { fontStyle: 'bold', textColor: CREAM, fontSize: 7, fillColor: GREEN },
      bodyStyles: { fillColor: PAPER },
      footStyles: { fontStyle: 'bold', fillColor: SOFT },
      columnStyles: { 0: { halign: 'left', fontStyle: 'bold' }, 4: { halign: 'left', cellWidth: 78 } },
      alternateRowStyles: { fillColor: [243, 241, 234] },
      didParseCell: (d: { section: string; column: { index: number }; cell: { styles: { halign: string } } }) => {
        if (d.section !== 'body' && (d.column.index === 0 || d.column.index === 4)) d.cell.styles.halign = 'left';
      },
    });
    y = lastY(doc) + 3;
  }

  // Parâmetros.
  y = ensure(doc, y, 30);
  doc.setFont(SERIF, 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(...GREEN);
  doc.text(t('Parâmetros'), M, y + 6);
  y += 13;
  for (const u of r.units) {
    y = ensure(doc, y, 14);
    doc.setFillColor(...hex(u.color));
    doc.rect(M, y - 2.6, 2.6, 2.6, 'F');
    doc.setFont(SANS, 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...INK);
    doc.text(t(u.name), M + 4.5, y);
    y = paragraph(doc, u.line1, M + 4.5, y + 0.6, CW - 4.5, 8, INK);
    y = paragraph(doc, u.line2, M + 4.5, y - 0.4, CW - 4.5, 7.5, MUTED) + 4;
  }
  for (const n of r.notes) y = paragraph(doc, n, M, y + 1, CW, 7.5, MUTED);
  y = paragraph(doc, r.sources, M, y + 1, CW, 7.5, MUTED);

  // Rodapé de todas as páginas.
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...GOLD);
    doc.setLineWidth(0.4);
    doc.line(M, H - 13, W - M, H - 13);
    doc.setFont(SANS, 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(...MUTED);
    doc.text(t(SOURCE_SHORT), M, H - 9.5, { maxWidth: CW - 14 });
    doc.setFont(SERIF, 'bold');
    doc.setTextColor(...GREEN);
    doc.text(t(`Pasto Verde Consultoria · ${r.farmName} · ${r.scopeName}`), M, H - 5.5, { maxWidth: CW - 14 });
    doc.setFont(SANS, 'normal');
    doc.setTextColor(...MUTED);
    doc.text(`${p} / ${pages}`, W - M, H - 5.5, { align: 'right' });
  }
  return doc;
}

const lastY = (doc: JsPdf) => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

/** Pula de página quando não cabem `need` mm. */
function ensure(doc: JsPdf, y: number, need: number): number {
  if (y + need <= doc.internal.pageSize.getHeight() - 18) return y;
  doc.addPage();
  return 14;
}

function paragraph(doc: JsPdf, text: string, x: number, y: number, w: number, size: number, color: [number, number, number]): number {
  doc.setFont(SANS, 'normal');
  doc.setFontSize(size);
  doc.setTextColor(...color);
  const lines = doc.splitTextToSize(pdfText(text), w) as string[];
  const lh = size * 0.45;
  let cy = y + lh;
  for (const l of lines) {
    cy = ensure(doc, cy, lh);
    doc.setFont(SANS, 'normal');
    doc.setFontSize(size);
    doc.setTextColor(...color);
    doc.text(l, x, cy);
    cy += lh;
  }
  return cy;
}

function drawChart(doc: JsPdf, r: ProjectionReport, X: number, Y: number, W: number, H: number): number {
  const ks = r.chart;
  const top = 4;
  const bottom = 7;
  const left = 10;
  const slot = (W - left) / ks.length;
  const vals = [r.current, ...ks.flatMap((m) => [m.observed ?? 0, ...m.values.flatMap((v) => [v.wet, v.normal])])].filter(Number.isFinite);
  const max = Math.max(...vals, 0.1) * 1.08;
  const y = (v: number) => Y + top + (H - top - bottom) * (1 - Math.max(0, v) / max);
  const x = (i: number) => X + left + slot * (i + 0.5);
  const nowIdx = 11;

  // Fundo do gráfico e linhas de grade com rótulo.
  doc.setFillColor(...PAPER);
  doc.rect(X + left, Y, W - left, H - bottom, 'F');
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.2);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(...MUTED);
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const v = (max / 1.08) * f;
    doc.line(X + left, y(v), X + W, y(v));
    doc.text(nf(v, 1), X + left - 1.5, y(v) + 1, { align: 'right' });
  }

  // Faixa seco a chuvoso, translúcida.
  const ahead = ks.map((m, i) => ({ m, i })).filter(({ i }) => i >= nowIdx);
  r.series.forEach((s, si) => {
    // Um polígono por trecho seguido de meses com dado.
    const parts: typeof ahead[] = [];
    let cur: typeof ahead = [];
    for (const a of ahead) {
      if (Number.isFinite(a.m.values[si].dry) && Number.isFinite(a.m.values[si].wet)) cur.push(a);
      else if (cur.length) {
        parts.push(cur);
        cur = [];
      }
    }
    if (cur.length) parts.push(cur);
    for (const part of parts) {
      const pts = [...part.map(({ m, i }) => [x(i), y(m.values[si].wet)]), ...[...part].reverse().map(({ m, i }) => [x(i), y(m.values[si].dry)])];
      if (pts.length < 3) continue;
      const deltas = pts.slice(1).map((p, j) => [p[0] - pts[j][0], p[1] - pts[j][1]]);
      doc.saveGraphicsState();
      doc.setGState(new (doc as unknown as { GState: new (o: { opacity: number }) => unknown }).GState({ opacity: 0.18 }) as never);
      doc.setFillColor(...hex(s.color));
      doc.lines(deltas, pts[0][0], pts[0][1], [1, 1], 'F', true);
      doc.restoreGraphicsState();
    }
  });

  // Barras do ocorrido.
  doc.setFillColor(...BAR);
  ks.forEach((m, i) => {
    if (m.observed == null || m.observed <= 0) return;
    const bw = slot * 0.6;
    doc.rect(x(i) - bw / 2, y(m.observed), bw, Y + H - bottom - y(m.observed), 'F');
  });

  // Divisa do presente e lotação de hoje.
  doc.setDrawColor(...MUTED);
  doc.setLineWidth(0.2);
  doc.line(x(nowIdx) + slot / 2, Y + top, x(nowIdx) + slot / 2, Y + H - bottom);
  if (r.current > 0) {
    doc.setDrawColor(...WARN);
    doc.setLineWidth(0.5);
    doc.setLineDashPattern([1.6, 1.2], 0);
    doc.line(x(nowIdx), y(r.current), X + W, y(r.current));
    doc.setLineDashPattern([], 0);
  }

  // Curvas de capacidade (cenário normal).
  r.series.forEach((s, si) => {
    doc.setDrawColor(...hex(s.color));
    doc.setLineWidth(0.7);
    for (let i = 1; i < ks.length; i++) {
      const a = ks[i - 1].values[si].normal;
      const b = ks[i].values[si].normal;
      if (Number.isFinite(a) && Number.isFinite(b)) doc.line(x(i - 1), y(a), x(i), y(b));
    }
  });

  // Meses, um sim um não, sempre com o atual.
  doc.setFontSize(6.5);
  ks.forEach((m, i) => {
    if ((i - nowIdx) % 2 !== 0) return;
    doc.setFont(SANS, i === nowIdx ? 'bold' : 'normal');
    doc.setTextColor(...(i === nowIdx ? INK : MUTED));
    doc.text(pdfText(m.label), x(i), Y + H - 2, { align: 'center' });
  });

  // Legenda.
  let lx = X + left;
  const ly = Y + H + 4;
  const item = (draw: () => void, label: string) => {
    draw();
    doc.setFont(SANS, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(pdfText(label), lx + 6, ly + 1);
    lx += 8 + doc.getTextWidth(pdfText(label)) + 4;
  };
  // Só entra na legenda o que está desenhado.
  if (r.hasObserved)
    item(() => {
      doc.setFillColor(...BAR);
      doc.rect(lx, ly - 1.5, 4, 3, 'F');
    }, 'Lotação de pasto ocorrida');
  for (const s of r.series) {
    const c = hex(s.color);
    item(() => {
      doc.setDrawColor(...c);
      doc.setLineWidth(0.7);
      doc.line(lx, ly, lx + 4.5, ly);
    }, r.series.length > 1 ? s.label : `Capacidade (${s.label})`);
  }
  item(() => {
    doc.setFillColor(226, 230, 236);
    doc.rect(lx, ly - 1.5, 4, 3, 'F');
  }, 'Faixa: seco a chuvoso');
  if (r.current > 0)
    item(() => {
      doc.setDrawColor(...WARN);
      doc.setLineWidth(0.5);
      doc.setLineDashPattern([1.2, 0.8], 0);
      doc.line(lx, ly, lx + 4.5, ly);
      doc.setLineDashPattern([], 0);
    }, 'Lotação de hoje');
  return ly + 2;
}

/** Gera o PDF carregando a biblioteca sob demanda. */
export async function projectionPdfBlob(r: ProjectionReport): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  return buildProjectionPdf(r, jsPDF, autoTable as unknown as AutoTable).output('blob');
}
