import type { jsPDF as JsPdf } from 'jspdf';
import { nf } from '../format';

// Peças comuns dos relatórios em PDF: identidade, cabeçalho, rodapé e texto.

// Identidade da Pasto Verde Consultoria: faixa verde, filete dourado, fundo creme.
// Georgia e Calibri são fontes da Microsoft e não podem ir num repositório
// público; no lugar, as do próprio PDF: Times (serifada) e Helvetica.
export const GREEN: [number, number, number] = [47, 69, 56]; // #2F4538
export const GOLD: [number, number, number] = [200, 169, 81]; // #C8A951
export const CREAM: [number, number, number] = [247, 246, 242]; // #F7F6F2
export const INK: [number, number, number] = [33, 42, 36];
export const MUTED: [number, number, number] = [104, 112, 104];
export const LINE: [number, number, number] = [222, 219, 208];
export const BAR: [number, number, number] = [110, 150, 118];
export const WARN: [number, number, number] = [196, 88, 24];
export const SOFT: [number, number, number] = [238, 236, 228];
export const PAPER: [number, number, number] = [255, 255, 253];
export const SERIF = 'times';
export const SANS = 'helvetica';

/** Número com casas, ou '-' quando o mês não tem dado. */
export const fmt = (v: number, digits = 2) => (Number.isFinite(v) ? nf(v, digits) : '-');

/** A fonte padrão do PDF não tem alguns símbolos: troca por equivalentes. */
export function pdfText(s: string): string {
  return s.replace(/−/g, '-').replace(/→/g, '->').replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/…/g, '...').replace(/[  ]/g, ' ');
}

export const hex = (c: string): [number, number, number] => {
  const v = c.replace('#', '');
  return [Number.parseInt(v.slice(0, 2), 16), Number.parseInt(v.slice(2, 4), 16), Number.parseInt(v.slice(4, 6), 16)];
};

export const stamp = (d: Date) =>
  `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} às ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Texto para nome de arquivo: sem acento, espaço nem símbolo. */
export const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

export type AutoTable = (doc: JsPdf, options: Record<string, unknown>) => void;

export const lastY = (doc: JsPdf) => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

/** Pula de página quando não cabem `need` mm. */
export function ensure(doc: JsPdf, y: number, need: number): number {
  if (y + need <= doc.internal.pageSize.getHeight() - 18) return y;
  doc.addPage();
  return 14;
}

export function paragraph(doc: JsPdf, text: string, x: number, y: number, w: number, size: number, color: [number, number, number]): number {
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

/** Título de seção, na serifada e no verde da marca. */
export function sectionTitle(doc: JsPdf, text: string, x: number, y: number): void {
  doc.setFont(SERIF, 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(...GREEN);
  doc.text(pdfText(text), x, y);
}

/** O logo branco (vai no pacote do app, então existe sem sinal). Null se não der para ler: o cabeçalho sai com a marca em texto. */
export async function loadLogo(): Promise<string | null> {
  try {
    const res = await fetch('/marca/logo.png');
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('image/')) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === 'string' ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** Fundo creme em todas as páginas e a faixa verde com filete dourado. Devolve o y onde o conteúdo começa. */
export function brandHeader(doc: JsPdf, h: { farmName: string; line: string; note: string; logo: string | null }): number {
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 14;
  const paint = () => {
    doc.setFillColor(...CREAM);
    doc.rect(0, 0, W, H, 'F');
  };
  paint();
  (doc as unknown as { internal: { events: { subscribe: (e: string, f: () => void) => void } } }).internal.events.subscribe('addPage', paint);

  doc.setFillColor(...GREEN);
  doc.rect(0, 0, W, 31, 'F');
  doc.setFillColor(...GOLD);
  doc.rect(0, 31, W, 1.2, 'F');
  if (h.logo) {
    // 480 × 474 px: 27 mm de altura cabem na faixa com folga.
    doc.addImage(h.logo, 'PNG', M, 2, 27.3, 27);
  } else {
    doc.setFont(SERIF, 'bold');
    doc.setFontSize(16);
    doc.setTextColor(...CREAM);
    doc.text('Pasto Verde', M, 15);
    doc.setFont(SANS, 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...GOLD);
    doc.text('C O N S U L T O R I A', M, 20.5);
  }
  doc.setFont(SERIF, 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...CREAM);
  doc.text(pdfText((doc.splitTextToSize(h.farmName, W - 2 * M - 60) as string[])[0] ?? h.farmName), W - M, 12.5, { align: 'right' });
  doc.setFont(SANS, 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(214, 222, 214);
  doc.text(pdfText(h.line), W - M, 18.5, { align: 'right' });
  doc.setFontSize(7.5);
  doc.setTextColor(...GOLD);
  doc.text(pdfText(h.note), W - M, 24.5, { align: 'right' });
  return 39;
}

/** Filete, fonte e paginação em todas as páginas. Chamar por último. */
export function brandFooter(doc: JsPdf, left: string, source: string): void {
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 14;
  const CW = W - 2 * M;
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...GOLD);
    doc.setLineWidth(0.4);
    doc.line(M, H - 13, W - M, H - 13);
    doc.setFont(SANS, 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(...MUTED);
    doc.text(pdfText(source), M, H - 9.5, { maxWidth: CW - 14 });
    doc.setFont(SERIF, 'bold');
    doc.setTextColor(...GREEN);
    doc.text(pdfText(`Pasto Verde Consultoria · ${left}`), M, H - 5.5, { maxWidth: CW - 14 });
    doc.setFont(SANS, 'normal');
    doc.setTextColor(...MUTED);
    doc.text(`${p} / ${pages}`, W - M, H - 5.5, { align: 'right' });
  }
}
