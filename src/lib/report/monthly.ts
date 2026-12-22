import type { FarmData } from '../../data/types';
import { farmProduction, type Production } from '../calc/production';
import { clipToWindow } from '../calc/occupancy';
import type { ClimateSeries } from '../climate/openMeteo';
import { dayAt } from '../climate/openMeteo';
import { differs, type FarmView } from '../farm/farmView';
import type { ModuleView } from '../farm/modules';
import { rainByDay } from '../farm/rain';
import { addDays, diffDays, type IsoDate } from '../lots/dates';
import { orderEvents, stateAt } from '../lots/deriveLot';
import { describeEvent } from '../lots/describe';
import { lotGmd } from '../lots/gmd';
import { ua } from '../lots/ua';

/**
 * Dados do relatório do mês, todos recalculados do histórico como a tela faz.
 * Mês corrente vai até hoje. Aqui não se desenha nada: `monthlyPdf` só imprime.
 */
export interface MonthlyReport {
  farmName: string;
  /** 'AAAA-MM' */
  month: string;
  from: IsoDate;
  to: IsoDate;
  days: number;
  /** O mês ainda não acabou. */
  partial: boolean;
  /** Dias do mês com histórico de gado; antes da primeira entrada não há lotação. */
  stockedDays: number;
  areaHa: number;
  uaHa: number | null;
  /** Lotação de pasto, só quando o suplemento faz diferença. */
  uapHa: number | null;
  previousUaHa: number | null;
  modules: { name: string; color: string; areaHa: number; uaHa: number; grazings: number }[];
  grazings: { paddock: string; lots: string; start: IsoDate; end: IsoDate | null; days: number; uaHa: number; restBefore: number | null }[];
  moves: { date: IsoDate; lot: string; from: string | null; to: string | null }[];
  lots: { name: string; category: string; heads: number; weightKg: number; lastWeigh: IsoDate | null; ua: number; gmd: number | null; where: string }[];
  heads: number;
  events: { date: IsoDate; lot: string; text: string }[];
  rain: { registered: number | null; readings: number; estimated: number | null; normal: number | null };
  production: Production;
}

const monthEnd = (month: string): IsoDate => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};
const monthBefore = (month: string): string => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** Meses que dão relatório: do primeiro registro até hoje, do mais recente para o mais antigo (no máximo 24). */
export function reportMonths(view: FarmView): string[] {
  let first: IsoDate | null = null;
  for (const l of view.lots) {
    const f = l.derived.formationDate;
    if (f && (!first || f < first)) first = f;
  }
  const out: string[] = [];
  if (!first) return out;
  for (let m = view.today.slice(0, 7); m >= first.slice(0, 7) && out.length < 24; m = monthBefore(m)) out.push(m);
  return out;
}

/** Lotação global da fazenda na janela `[from, end)`, contada desde a primeira entrada de gado. */
function globalStocking(view: FarmView, from: IsoDate, end: IsoDate) {
  let first: IsoDate | null = null;
  for (const p of view.paddocks) for (const s of p.segments) if (!first || s.start < first) first = s.start;
  const start = first && first > from ? first : from;
  const area = view.totals.grazingAreaHa;
  if (!first || end <= start || !(area > 0)) return { days: 0, uaHa: null, uapHa: null, start };
  const days = diffDays(start, end);
  let u = 0;
  let up = 0;
  for (const p of view.paddocks) {
    if (!p.paddock.isGrazing) continue;
    const c = clipToWindow(p.segments, start, end);
    u += c.uaDays;
    up += c.uapDays;
  }
  return { days, uaHa: u / area / days, uapHa: up / area / days, start };
}

export function buildMonthlyReport(input: {
  data: FarmData;
  view: FarmView;
  modules: readonly ModuleView[];
  month: string;
  climate?: ClimateSeries | null;
  normalRain?: readonly (number | null)[] | null;
}): MonthlyReport {
  const { data, view, month } = input;
  const from: IsoDate = `${month}-01`;
  const next = monthEnd(month);
  const endOfToday = addDays(view.today, 1);
  const end = next < endOfToday ? next : endOfToday;
  const to = addDays(end, -1);
  const name = (id: string) => view.paddockById.get(id)?.paddock.name ?? 'piquete removido';

  const now = globalStocking(view, from, end);
  const before = globalStocking(view, `${monthBefore(month)}-01`, from);

  const modules = input.modules
    .map((m) => {
      const list = m.paddocks.filter((p) => p.paddock.isGrazing);
      const areaHa = list.reduce((s, p) => s + p.paddock.areaHa, 0);
      const clips = list.map((p) => clipToWindow(p.segments, now.start, end));
      return {
        name: m.module.name,
        color: m.module.color,
        areaHa,
        uaHa: areaHa > 0 && now.days ? clips.reduce((s, c) => s + c.uaDays, 0) / areaHa / now.days : 0,
        grazings: clips.reduce((s, c) => s + c.periods, 0),
      };
    })
    .filter((m) => m.areaHa > 0);

  // Pastejos que tocaram o mês. A ocorrida é a do período inteiro, até o fim do mês se ele seguiu.
  const grazings: MonthlyReport['grazings'] = [];
  for (const p of view.paddocks) {
    p.periods.forEach((x, i) => {
      if (x.start >= end || x.end <= from) return;
      const ended = !x.open && x.end <= end;
      const stop = ended ? x.end : end;
      const days = diffDays(x.start, stop);
      if (days < 1) return;
      const c = clipToWindow(p.segments, x.start, stop);
      const prev = p.periods[i - 1];
      const lastExit = prev ? prev.end : p.paddock.initialLastExit && p.paddock.initialLastExit <= x.start ? p.paddock.initialLastExit : null;
      const lotIds = [...new Set(p.segments.filter((s) => s.start < stop && s.end > x.start).map((s) => s.lotId))];
      grazings.push({
        paddock: p.paddock.name,
        lots: lotIds.map((id) => view.lotById.get(id)?.lot.name ?? 'lote removido').join(' e '),
        start: x.start,
        end: ended ? x.end : null,
        days,
        uaHa: c.uaDays / p.paddock.areaHa / days,
        restBefore: lastExit ? diffDays(lastExit, x.start) : null,
      });
    });
  }
  grazings.sort((a, b) => (a.start === b.start ? a.paddock.localeCompare(b.paddock, 'pt-BR', { numeric: true }) : a.start < b.start ? -1 : 1));

  const moves: MonthlyReport['moves'] = [];
  const events: MonthlyReport['events'] = [];
  const lots: MonthlyReport['lots'] = [];
  for (const l of view.lots) {
    const stays = l.derived.stays;
    stays.forEach((s, i) => {
      if (s.start >= from && s.start < end) {
        const prev = stays[i - 1];
        moves.push({ date: s.start, lot: l.lot.name, from: prev?.end === s.start ? name(prev.paddockId) : null, to: name(s.paddockId) });
      }
      // Saiu e não entrou em outro no mesmo dia.
      if (s.end && s.end >= from && s.end < end && stays[i + 1]?.start !== s.end) moves.push({ date: s.end, lot: l.lot.name, from: name(s.paddockId), to: null });
    });
    const past = orderEvents(l.events).filter((e) => e.date < end);
    for (const e of past) {
      if (e.date < from || e.type === 'piquete_entrada' || e.type === 'piquete_saida') continue;
      events.push({ date: e.date, lot: l.lot.name, text: describeEvent(e, name) });
    }
    const st = stateAt(l.derived, to);
    if (!st || st.heads <= 0) continue;
    const stay = stays.find((s) => s.start <= to && (!s.end || s.end > to));
    const weighed = past.filter((e) => e.type === 'pesagem').at(-1);
    lots.push({
      name: l.lot.name,
      category: st.category,
      heads: st.heads,
      weightKg: st.weightKg,
      lastWeigh: weighed?.date ?? null,
      ua: ua(st.heads, st.weightKg),
      gmd: lotGmd(past)?.kgDay ?? null,
      where: stay ? name(stay.paddockId) : 'fora de piquete',
    });
  }
  const byDate = <T extends { date: IsoDate; lot: string }>(a: T, b: T) => (a.date === b.date ? a.lot.localeCompare(b.lot, 'pt-BR', { numeric: true }) : a.date < b.date ? -1 : 1);
  moves.sort(byDate);
  events.sort(byDate);

  const readings = rainByDay(data.rain).filter((d) => d.date >= from && d.date < end);
  let estimated: number | null = null;
  if (input.climate) {
    let sum = 0;
    let known = 0;
    for (let d = from; d < end; d = addDays(d, 1)) {
      const w = dayAt(input.climate, d);
      if (!w) continue;
      sum += w.rain;
      known += 1;
    }
    // Faltando dia, o total sairia menor do que foi.
    if (known === diffDays(from, end)) estimated = sum;
  }

  return {
    farmName: data.farm.name,
    month,
    from,
    to,
    days: diffDays(from, end),
    partial: end < next,
    stockedDays: now.days,
    areaHa: view.totals.grazingAreaHa,
    uaHa: now.uaHa,
    uapHa: now.uaHa != null && now.uapHa != null && differs(now.uaHa, now.uapHa) ? now.uapHa : null,
    previousUaHa: before.uaHa,
    modules,
    grazings,
    moves,
    lots,
    heads: lots.reduce((s, l) => s + l.heads, 0),
    events,
    rain: {
      registered: readings.length ? readings.reduce((s, d) => s + d.mm, 0) : null,
      readings: readings.length,
      estimated,
      normal: input.normalRain?.[Number(month.slice(5, 7)) - 1] ?? null,
    },
    production: farmProduction(view, from, to),
  };
}
