import type { jsPDF as JsPdf } from 'jspdf';
import { arrobas } from '../calc/production';
import { monthLabel } from '../farm/rain';
import { gmdText, nf } from '../format';
import { formatBr, formatDayMonth } from '../lots/dates';
import type { MonthlyReport } from './monthly';
import { brandFooter, brandHeader, CREAM, ensure, GOLD, GREEN, hex, INK, lastY, LINE, loadLogo, MUTED, PAPER, paragraph, pdfText, SANS, sectionTitle, SERIF, slug, stamp, WARN, type AutoTable } from './pdfKit';

/** relatorio-fazenda-2026-11.pdf */
export const monthlyFileName = (r: Pick<MonthlyReport, 'farmName' | 'month'>) => `relatorio-${slug(r.farmName) || 'fazenda'}-${r.month}.pdf`;

const SOURCE = 'Calculado das movimentações, pesagens e chuvas registradas no app. UA = cabeças × peso médio ÷ 450 kg.';

/** Desenha o relatório do mês para o cliente. Os números vêm prontos de `buildMonthlyReport`. */
export function buildMonthlyPdf(r: MonthlyReport, JsPDF: typeof JsPdf, autoTable: AutoTable, options: { generatedAt: Date; logo?: string | null; compress?: boolean }): JsPdf {
  const doc = new JsPDF({ unit: 'mm', format: 'a4', compress: options.compress ?? true });
  const W = doc.internal.pageSize.getWidth();
  const M = 14;
  const CW = W - 2 * M;
  const t = pdfText;
  const title = monthLabel(r.month);
  doc.setProperties({ title: t(`Relatório de ${title} · ${r.farmName}`), creator: 'Relatório mensal de pastejo' });
  let y = brandHeader(doc, {
    farmName: r.farmName,
    line: `Relatório de ${title} · ${nf(r.areaHa, 1)} ha de pastejo`,
    note: `${formatBr(r.from)} a ${formatBr(r.to)}${r.partial ? ' (mês em andamento)' : ''} · gerado em ${stamp(options.generatedAt)}`,
    logo: options.logo ?? null,
  });

  // Cartões de resumo.
  const p = r.production;
  const rain = r.rain.registered ?? r.rain.estimated;
  const diff = r.uaHa != null && r.previousUaHa != null ? r.uaHa - r.previousUaHa : null;
  const cards: { label: string; value: string; foot: string }[] = [
    {
      label: 'Lotação global',
      value: r.uaHa == null ? '-' : `${nf(r.uaHa, 2)} UA/ha`,
      foot: r.uapHa != null ? `${nf(r.uapHa, 2)} de pasto` : diff == null ? 'média do período' : `${diff < 0 ? '-' : '+'}${nf(Math.abs(diff), 2)} sobre o mês anterior`,
    },
    { label: 'Rebanho', value: `${nf(r.heads)} cab.`, foot: `${r.lots.length} ${r.lots.length === 1 ? 'lote' : 'lotes'} no fim do período` },
    {
      label: 'Produção medida',
      value: p.measured.length ? `${nf(arrobas(p.kgHa), 2)} @/ha` : '-',
      foot: p.measured.length ? `${nf(p.kgHa, 1)} kg vivos/ha · ${p.measured.length} de ${p.measured.length + p.missing.length} lotes` : 'faltam duas pesagens',
    },
    {
      label: 'Chuva',
      value: rain == null ? '-' : `${nf(rain, 0)} mm`,
      foot: r.rain.registered != null ? `registrada, ${r.rain.readings} ${r.rain.readings === 1 ? 'leitura' : 'leituras'}` : rain == null ? 'sem registro' : 'estimada pelo clima',
    },
  ];
  const gap = 3;
  const cw = (CW - gap * 3) / 4;
  cards.forEach((c, i) => {
    const x = M + i * (cw + gap);
    doc.setDrawColor(...LINE);
    doc.setFillColor(...(i === 0 ? GREEN : PAPER));
    doc.roundedRect(x, y, cw, 23, 2, 2, i === 0 ? 'F' : 'FD');
    doc.setFont(SANS, 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...(i === 0 ? GOLD : MUTED));
    doc.text(t(c.label.toUpperCase()), x + 3, y + 5.5);
    doc.setFont(SERIF, 'bold');
    doc.setFontSize(14);
    doc.setTextColor(...(i === 0 ? CREAM : INK));
    doc.text(t(c.value), x + 3, y + 13);
    doc.setFont(SANS, 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(...(i === 0 ? CREAM : MUTED));
    doc.text(t(c.foot), x + 3, y + 18.5, { maxWidth: cw - 5 });
  });
  y += 27;

  const base = {
    margin: { left: M, right: M, bottom: 18 },
    theme: 'plain',
    styles: { font: SANS, fontSize: 7.8, cellPadding: 1.4, textColor: INK, halign: 'right' },
    headStyles: { fontStyle: 'bold', textColor: CREAM, fontSize: 7, fillColor: GREEN },
    bodyStyles: { fillColor: PAPER },
    alternateRowStyles: { fillColor: [243, 241, 234] },
  };
  /** Tabela com título. `left`: colunas alinhadas à esquerda. */
  const table = (heading: string, head: string[], body: string[][], left: number[], extra: Record<string, unknown> = {}) => {
    y = ensure(doc, y, 26);
    sectionTitle(doc, heading, M, y + 4);
    autoTable(doc, {
      ...base,
      startY: y + 6,
      head: [head.map(t)],
      body: body.map((row) => row.map(t)),
      didParseCell: (d: { column: { index: number }; cell: { styles: { halign: string } } }) => {
        if (left.includes(d.column.index)) d.cell.styles.halign = 'left';
      },
      ...extra,
    });
    y = lastY(doc) + 4;
  };

  if (r.stockedDays && r.stockedDays < r.days) {
    y = paragraph(doc, `O registro de gado começa dentro do mês: a lotação é a média de ${r.stockedDays} dias.`, M, y - 1, CW, 7.5, MUTED) + 1;
  }

  if (r.lots.length) {
    table(
      'Rebanho no fim do período',
      ['Lote', 'Categoria', 'Cabeças', 'Peso kg', 'Última pesagem', 'UA', 'GMD kg/dia', 'Onde está'],
      r.lots.map((l) => [l.name, l.category, nf(l.heads), nf(l.weightKg, 0), l.lastWeigh ? formatBr(l.lastWeigh) : 'cadastro', nf(l.ua, 0), l.gmd == null ? '-' : gmdText(l.gmd), l.where]),
      [0, 1, 7],
    );
  }

  if (r.modules.length) {
    table(
      'Lotação por módulo no mês',
      ['', 'Módulo', 'Área ha', 'Pastejos', 'UA/ha'],
      r.modules.map((m) => ['', m.name, nf(m.areaHa, 1), String(m.grazings), nf(m.uaHa, 2)]),
      [0, 1],
      {
        columnStyles: { 0: { cellWidth: 6 } },
        didDrawCell: (d: { section: string; column: { index: number }; row: { index: number }; cell: { x: number; y: number; height: number } }) => {
          if (d.section !== 'body' || d.column.index !== 0) return;
          doc.setFillColor(...hex(r.modules[d.row.index].color));
          doc.rect(d.cell.x + 1.6, d.cell.y + d.cell.height / 2 - 1.3, 2.6, 2.6, 'F');
        },
      },
    );
  }

  if (r.grazings.length) {
    table(
      'Pastejos do mês',
      ['Piquete', 'Lote', 'Entrada', 'Saída', 'Dias', 'Descanso antes', 'Lotação ocorrida UA/ha'],
      r.grazings.map((g) => [g.paddock, g.lots, formatDayMonth(g.start), g.end ? formatDayMonth(g.end) : 'em uso', String(g.days), g.restBefore == null ? 'sem dado' : `${g.restBefore} d`, nf(g.uaHa, 2)]),
      [0, 1],
    );
    y = paragraph(doc, 'Lotação ocorrida: UA médias durante o pastejo ÷ área do piquete. O descanso não entra nela.', M, y - 4, CW, 7, MUTED) + 1;
  }

  if (r.moves.length) {
    table(
      'Mudanças de piquete',
      ['Data', 'Lote', 'De', 'Para'],
      r.moves.map((m) => [formatDayMonth(m.date), m.lot, m.from ?? '-', m.to ?? 'fora de piquete']),
      [0, 1, 2, 3],
    );
  }

  if (r.events.length) {
    table('Pesagens, entradas, saídas e suplemento', ['Data', 'Lote', 'Registro'], r.events.map((e) => [formatDayMonth(e.date), e.lot, e.text]), [0, 1, 2], { columnStyles: { 2: { cellWidth: 118 } } });
  }

  // Chuva e produção em texto: cada uma é um punhado de números com ressalva.
  y = ensure(doc, y, 34);
  sectionTitle(doc, 'Chuva', M, y + 4);
  const parts = [
    r.rain.registered != null ? `Registrada: ${nf(r.rain.registered, 1)} mm em ${r.rain.readings} ${r.rain.readings === 1 ? 'dia' : 'dias'} com leitura.` : 'Nenhuma leitura registrada no período.',
    r.rain.estimated != null ? `Estimada pelo clima (ERA5, centro da fazenda): ${nf(r.rain.estimated, 0)} mm.` : '',
    r.rain.normal != null ? `Normal do mês inteiro: ${nf(r.rain.normal, 0)} mm.` : '',
  ].filter(Boolean);
  y = paragraph(doc, parts.join(' '), M, y + 5, CW, 8.5, INK) + 1;

  y = ensure(doc, y, 34);
  sectionTitle(doc, 'Produção', M, y + 4);
  y += 5;
  if (p.measured.length) {
    y = paragraph(doc, `Ganho medido nos piquetes: ${nf(p.kg, 0)} kg de peso vivo, ou ${nf(arrobas(p.kg), 1)} @ (${nf(arrobas(p.kgHa), 2)} @/ha), de ${formatDayMonth(p.from!)} a ${formatDayMonth(p.to!)}.`, M, y, CW, 8.5, INK);
  } else {
    y = paragraph(doc, 'Sem ganho medido no período: a produção precisa de duas pesagens do mesmo lote em dias diferentes.', M, y, CW, 8.5, INK);
  }
  const exits = [
    p.sales.heads ? `Vendas: ${nf(p.sales.heads)} cabeças, ${nf(arrobas(p.sales.kg), 1)} @${p.sales.headsEstimated ? ` (${nf(p.sales.headsEstimated)} pelo peso médio do lote, sem balança)` : ''}.` : '',
    p.deaths.heads ? `Mortes: ${nf(p.deaths.heads)} ${p.deaths.heads === 1 ? 'cabeça' : 'cabeças'}.` : '',
  ].filter(Boolean);
  if (exits.length) y = paragraph(doc, exits.join(' '), M, y - 1, CW, 8.5, p.deaths.heads ? WARN : INK);
  y = paragraph(doc, `@ com 50% de rendimento de carcaça. O ganho entre duas pesagens é dividido por igual pelos dias.${p.missing.length ? ` Fora da conta por falta de pesagem: ${p.missing.length} ${p.missing.length === 1 ? 'lote' : 'lotes'}.` : ''}`, M, y, CW, 7, MUTED);

  brandFooter(doc, `${r.farmName} · ${title}`, SOURCE);
  return doc;
}

/** Gera o PDF carregando a biblioteca sob demanda. */
export async function monthlyPdfFile(r: MonthlyReport): Promise<File> {
  const [{ jsPDF }, { autoTable }, logo] = await Promise.all([import('jspdf'), import('jspdf-autotable'), loadLogo()]);
  const blob = buildMonthlyPdf(r, jsPDF, autoTable as unknown as AutoTable, { generatedAt: new Date(), logo }).output('blob');
  return new File([blob], monthlyFileName(r), { type: 'application/pdf' });
}
