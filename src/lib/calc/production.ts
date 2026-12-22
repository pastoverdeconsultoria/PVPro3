import type { FarmView } from '../farm/farmView';
import { addDays, diffDays, type IsoDate } from '../lots/dates';
import { orderEvents, stateAt } from '../lots/deriveLot';
import { weighIntervals } from '../lots/gmd';

// Produção de peso vivo por hectare. Sai só do que passou na balança: o ganho
// entre duas pesagens é espalhado por igual nos dias do intervalo, e cada dia vai
// para o piquete onde o lote estava. Nada aqui estima peso de quem não foi pesado.

/** Rendimento de carcaça para converter peso vivo em arroba (decisão do Claude, 21 dez 2026; o Lucas pode rever). */
export const CARCASS_YIELD = 0.5;
const ARROBA_KG = 15;

/** Peso vivo (kg) em arrobas de carcaça: 30 kg vivos por @ com 50% de rendimento. */
export const arrobas = (liveKg: number) => (liveKg * CARCASS_YIELD) / ARROBA_KG;

export interface Exits {
  heads: number;
  /** Peso vivo que saiu, kg. */
  kg: number;
  /** Cabeças sem peso na saída: entram com o peso médio do lote no dia. */
  headsEstimated: number;
}

export interface Production {
  /** Primeiro e último dia com ganho medido dentro da janela. Null sem medição. */
  from: IsoDate | null;
  to: IsoDate | null;
  days: number;
  areaHa: number;
  /** Ganho nos piquetes de pastejo, kg de peso vivo. */
  kg: number;
  kgHa: number;
  /** Ganho medido com o lote fora de piquete de pastejo (não entra no por hectare). */
  kgOutside: number;
  byPaddock: Map<string, number>;
  /** Lotes com ganho medido na janela, e os que têm animais mas não têm. */
  measured: string[];
  missing: string[];
  sales: Exits;
  deaths: Exits;
}

/** Produção na janela `[from, to]`, os dois dias inclusive. */
export function farmProduction(view: FarmView, from: IsoDate, to: IsoDate): Production {
  const end = addDays(to, 1);
  const grazing = new Set(view.paddocks.filter((p) => p.paddock.isGrazing).map((p) => p.paddock.id));
  const byPaddock = new Map<string, number>();
  const measured: string[] = [];
  const missing: string[] = [];
  const sales: Exits = { heads: 0, kg: 0, headsEstimated: 0 };
  const deaths: Exits = { heads: 0, kg: 0, headsEstimated: 0 };
  let kg = 0;
  let kgOutside = 0;
  let first: IsoDate | null = null;
  let last: IsoDate | null = null;

  for (const l of view.lots) {
    let any = false;
    for (const i of weighIntervals(l.events)) {
      const a = i.from > from ? i.from : from;
      const b = i.to < end ? i.to : end;
      if (b <= a) continue;
      any = true;
      if (!first || a < first) first = a;
      if (!last || b > last) last = b;
      const perDay = i.kg / diffDays(i.from, i.to);
      let inPasture = 0;
      for (const s of l.derived.stays) {
        const x = s.start > a ? s.start : a;
        const y = s.end && s.end < b ? s.end : b;
        if (y <= x || !grazing.has(s.paddockId)) continue;
        const d = diffDays(x, y);
        inPasture += d;
        byPaddock.set(s.paddockId, (byPaddock.get(s.paddockId) ?? 0) + perDay * d);
      }
      kg += perDay * inPasture;
      kgOutside += perDay * (diffDays(a, b) - inPasture);
    }
    if (any) measured.push(l.lot.id);
    else if (l.heads > 0) missing.push(l.lot.id);

    for (const e of orderEvents(l.events)) {
      if (e.type !== 'animais_saida' || e.date < from || e.date > to) continue;
      const target = e.reason === 'morte' ? deaths : e.reason === 'venda' ? sales : null;
      if (!target) continue;
      target.heads += e.heads;
      // Sem balança na saída, vale o peso médio do lote no dia.
      target.kg += e.heads * (e.weightKg ?? stateAt(l.derived, e.date)?.weightKg ?? 0);
      if (e.weightKg == null) target.headsEstimated += e.heads;
    }
  }

  const areaHa = view.totals.grazingAreaHa;
  return {
    from: first,
    to: last ? addDays(last, -1) : null,
    days: first && last ? diffDays(first, last) : 0,
    areaHa,
    kg,
    kgHa: areaHa > 0 ? kg / areaHa : 0,
    kgOutside,
    byPaddock,
    measured,
    missing,
    sales,
    deaths,
  };
}
