import type { FarmData } from '../../data/types';
import type { FarmView } from '../farm/farmView';
import type { IsoDate } from '../lots/dates';
import { orderEvents } from '../lots/deriveLot';
import type { LotEvent } from '../lots/types';
import { slug } from './pdfKit';

// Exportação em CSV no formato que o Excel em português abre direto: ponto e
// vírgula, vírgula decimal, data DD/MM/AAAA e marca de UTF-8 no começo.

type Cell = string | number | null | undefined;

const number = (n: number) => (Number.isFinite(n) ? String(Math.round(n * 10_000) / 10_000).replace('.', ',') : '');

/**
 * Texto que começa com = + - @ viraria fórmula ao abrir na planilha, e nome de
 * lote ou observação pode vir de fora (caderno sem login). Leva um apóstrofo.
 */
function cell(v: Cell): string {
  if (v == null) return '';
  if (typeof v === 'number') return number(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(head: string[], rows: Cell[][]): string {
  return `\uFEFF${[head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}

const br = (d: IsoDate | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

const TYPE_LABEL: Record<LotEvent['type'], string> = {
  inicio: 'Formação do lote',
  animais_entrada: 'Entrada de animais',
  animais_saida: 'Saída de animais',
  transf_in: 'Recebeu de outro lote',
  transf_out: 'Passou para outro lote',
  pesagem: 'Pesagem',
  categoria: 'Mudança de categoria',
  suplemento: 'Suplemento',
  piquete_entrada: 'Entrou no piquete',
  piquete_saida: 'Saiu do piquete',
};

export type Sheet = 'registros' | 'pastejos' | 'chuva' | 'piquetes';
export const SHEETS: { key: Sheet; label: string; hint: string }[] = [
  { key: 'registros', label: 'Registros do gado', hint: 'todo o histórico dos lotes' },
  { key: 'pastejos', label: 'Pastejos', hint: 'cada uso de piquete, com a lotação ocorrida' },
  { key: 'chuva', label: 'Chuva registrada', hint: 'leituras do pluviômetro' },
  { key: 'piquetes', label: 'Piquetes', hint: 'área, capim e módulo' },
];

export function buildSheet(sheet: Sheet, data: FarmData, view: FarmView, moduleName: (paddockId: string) => string | null): string {
  const paddock = (id: string) => view.paddockById.get(id)?.paddock.name ?? 'piquete removido';
  switch (sheet) {
    case 'registros':
      return toCsv(
        ['Data', 'Lote', 'Registro', 'Cabeças', 'Peso kg', 'Categoria', 'Suplemento % PV', 'Piquete', 'Motivo', 'Observação'],
        view.lots
          .flatMap((l) => orderEvents(l.events).map((e) => ({ e, lot: l.lot.name })))
          .sort((a, b) => (a.e.date < b.e.date ? -1 : a.e.date > b.e.date ? 1 : 0))
          .map(({ e, lot }) => [
            br(e.date),
            lot,
            TYPE_LABEL[e.type],
            'heads' in e ? e.heads : null,
            'weightKg' in e ? e.weightKg : null,
            'category' in e ? e.category : null,
            'pctPv' in e ? e.pctPv : null,
            'paddockId' in e ? paddock(e.paddockId) : null,
            'reason' in e ? e.reason : null,
            e.note,
          ]),
      );
    case 'pastejos':
      return toCsv(
        ['Piquete', 'Módulo', 'Área ha', 'Entrada', 'Saída', 'Dias', 'Lotes', 'Ocorrida UA/ha', 'Ocorrida de pasto UA/ha'],
        view.paddocks
          .flatMap((p) => p.periods.map((x) => ({ p, x })))
          .sort((a, b) => (a.x.start < b.x.start ? -1 : a.x.start > b.x.start ? 1 : 0))
          .map(({ p, x }) => [p.paddock.name, moduleName(p.paddock.id), p.paddock.areaHa, br(x.start), x.open ? 'em uso' : br(x.end), x.days, x.lotIds.map((id) => view.lotById.get(id)?.lot.name ?? 'lote removido').join(' e '), x.uaHa, x.uapHa]),
      );
    case 'chuva':
      return toCsv(
        ['Data', 'Milímetros', 'Origem'],
        [...data.rain].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((r) => [br(r.date), r.mm, r.note ?? 'registro do consultor']),
      );
    case 'piquetes':
      return toCsv(
        ['Piquete', 'Módulo', 'Área ha', 'Capim', 'Área de pastejo', 'Última saída'],
        view.paddocks.map((p) => [p.paddock.name, moduleName(p.paddock.id), p.paddock.areaHa, p.paddock.species, p.paddock.isGrazing ? 'sim' : 'não', p.occupants.length ? 'ocupado' : br(p.lastExit?.date)]),
      );
  }
}

export function sheetFile(sheet: Sheet, data: FarmData, view: FarmView, moduleName: (paddockId: string) => string | null): File {
  return new File([buildSheet(sheet, data, view, moduleName)], `${sheet}-${slug(data.farm.name) || 'fazenda'}-${view.today}.csv`, { type: 'text/csv;charset=utf-8' });
}
