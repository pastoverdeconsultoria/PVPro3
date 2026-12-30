import type { Fertilization, ModuleCondition } from '../../data/types';
import { HORIZON, monthOffset, PAST_MONTHS, type MonthClimate } from '../climate/water';
import type { FarmView, PaddockView } from '../farm/farmView';
import { M_REF, type ModuleView } from '../farm/modules';
import { addDays, diffDays, type IsoDate } from '../lots/dates';
import { clipToWindow } from './occupancy';

// Projeção de capacidade de suporte. Portada do simulador (`projUnits`,
// `projModel`, `projScope`, `nPlan`). Modelo pedido pelo Lucas (Tonato, Barioni e
// Pedreira, Embrapa; N de Martha Jr.):
//
//   P   = M × PPR × FH + N × RN              (kg MS/ha/dia)
//   PPR = (T − Tb) / (Tótima − Tb), no máximo 1
//   FH  = ETR/ETP do balanço hídrico diário, entre 0 e 1 (desde 3 dez 2026;
//         antes era 1 com ETR/ETM ≥ 0,5, o que tirava o efeito da chuva)
//   capacidade (UA/ha) = P × eficiência ÷ 11,25
//
// Duas projeções lado a lado (pedido do Lucas, 29 nov 2026): sem adubação (M 55) e
// adubado (M 105). As duas seguem a chuva e a temperatura pelo mesmo PPR × FH.
// Nelas o N registrado NÃO soma, porque o M 105 já é de pasto adubado. O N entra
// na conta da dose e no M calibrado.
//
// NÃO VALIDADO com fazenda real: M, eficiência de 50%, CAD de 75 mm e consumo de
// 2,5% do PV para todas as categorias são hipóteses. A tela precisa dizer isso.

export const PROJECTION = {
  /** Temperatura ótima, °C. */
  tOpt: 30,
  /** Eficiência de pastejo. */
  efficiency: 0.5,
  /** Resposta ao nitrogênio, kg MS por kg de N. */
  rn: 26,
  /** kg de MS que uma UA consome por dia: 450 kg × 2,5%. */
  uaIntakeKg: 11.25,
  /** Dias em que a resposta a uma adubação se distribui. */
  nDays: 60,
  /** Teto físico de M, kg MS/ha/dia. Meta acima disso não é alcançável nem com adubo. */
  mCeiling: 250,
  /**
   * Peso do mês corrente na memória do crescimento quando M não é calibrado.
   * 1 = sem memória, como na equação: o simulador usava 0,4, que levava o
   * crescimento das águas para dentro da seca.
   */
  defaultMemory: 1,
} as const;

/** Temperatura base do capim: 15,5 °C para decumbens e humidícola, 16,5 °C para os demais. */
export const tbOf = (species: string | null | undefined) => (/decumbens|humid/i.test(species ?? '') ? 15.5 : 16.5);

export const pprOf = (t: number, tb: number) => (t >= PROJECTION.tOpt ? 1 : Math.max(0, (t - tb) / (PROJECTION.tOpt - tb)));

/** kg MS/ha/dia para UA/ha. */
export const capacityOf = (p: number) => (p * PROJECTION.efficiency) / PROJECTION.uaIntakeKg;

type ByMonth = Map<number, number>;

/** As duas projeções de referência, na ordem em que a tela mostra. */
export const CONDITIONS = ['extensiva', 'adubada'] as const satisfies readonly ModuleCondition[];

/** Produção e capacidade com um M de referência, por cenário e mês. Sem o N registrado. */
export interface Curve {
  m: number;
  production: ByMonth[];
  capacity: ByMonth[];
}

export interface ProjUnit {
  /** Id do módulo, ou '_avulsos' para os piquetes de pastejo sem módulo. */
  id: string;
  name: string;
  color: string;
  paddocks: PaddockView[];
  areaHa: number;
  /** Temperatura base ponderada pela área dos capins. */
  tb: number;
  mRef: number;
  /** Condição marcada no módulo: diz qual das duas projeções vale para o pasto hoje. */
  condition: ModuleCondition;
  /** Sem adubação e adubado. O M do próprio módulo substitui o padrão na condição dele. */
  curves: Record<ModuleCondition, Curve>;
  /** Lotação de pasto hoje, UA/ha. */
  current: number;
  /** Lotação de pasto ocorrida em cada mês passado (k de −11 a 0). */
  observed: ByMonth;
  /** M ajustado ao histórico, ou null sem seis meses de observação. */
  mCalibrated: number | null;
  calibrationUsed: boolean;
  /** Erro médio do modelo nos meses observados (fração), ou null. */
  error: number | null;
  observedMonths: number;
  /** M em uso. */
  m: number;
  /** Crescimento relativo (PPR × FH, com memória), produção e capacidade, por cenário e mês. */
  growth: ByMonth[];
  nitrogen: ByMonth[];
  production: ByMonth[];
  capacity: ByMonth[];
  ppr: ByMonth;
}

export interface ProjModel {
  today: IsoDate;
  units: ProjUnit[];
  /** Balanço hídrico por cenário (seco, normal, chuvoso). */
  climate: Map<number, MonthClimate>[];
  /** Faltou clima em algum mês usado. */
  incomplete: boolean;
  /** A tela está no M calibrado (pedido pelo usuário e há calibração em alguma unidade). */
  calibratedView: boolean;
}

const MEMORY_WEIGHTS = [1, 0.8, 0.65, 0.5, 0.4, 0.3, 0.25, 0.2];

/** Média com memória: cada mês pesa `w` e o acumulado anterior pesa o resto. */
export function smoothGrowth(raw: ByMonth, w: number): ByMonth {
  const out: ByMonth = new Map();
  let g = Number.NaN;
  for (let k = -PAST_MONTHS; k <= HORIZON; k++) {
    const v = raw.get(k) ?? Number.NaN;
    // Mês sem dado sai sem dado e não contamina a memória dos seguintes.
    if (Number.isNaN(v)) {
      out.set(k, Number.NaN);
      continue;
    }
    g = Number.isNaN(g) ? v : w * v + (1 - w) * g;
    out.set(k, g);
  }
  return out;
}

/**
 * M calibrado: o M que melhor explica a lotação de pasto ocorrida, por mínimos
 * quadrados, testando alguns pesos de memória e ficando com o de menor erro.
 * Só com seis meses ou mais de observação.
 *
 * Ressalva (revisão do simulador, 15 nov 2026): isto ajusta M ao que foi
 * PRATICADO, então mede o manejo, não a capacidade do pasto. Fazenda sublotada
 * sai com M baixo. Por isso a tela deixa alternar para o M de referência.
 */
export function calibrateM(rawGrowth: ByMonth, nitrogen: ByMonth, observed: ByMonth, months: number[]): { m: number; w: number; sse: number } | null {
  if (months.length < 6) return null;
  if (months.some((k) => Number.isNaN(rawGrowth.get(k) ?? Number.NaN))) months = months.filter((k) => !Number.isNaN(rawGrowth.get(k) ?? Number.NaN));
  if (months.length < 6) return null;
  let best: { m: number; w: number; sse: number } | null = null;
  for (const w of MEMORY_WEIGHTS) {
    const g = smoothGrowth(rawGrowth, w);
    let sxy = 0;
    let sxx = 0;
    for (const k of months) {
      if (Number.isNaN(g.get(k) ?? Number.NaN)) continue;
      const x = capacityOf(g.get(k) ?? 0);
      const y = (observed.get(k) ?? 0) - capacityOf(nitrogen.get(k) ?? 0);
      sxy += x * y;
      sxx += x * x;
    }
    if (!sxx) continue;
    const m = sxy / sxx;
    if (!(m > 0)) continue;
    let sse = 0;
    for (const k of months) {
      if (Number.isNaN(g.get(k) ?? Number.NaN)) continue;
      const e = capacityOf(m * (g.get(k) ?? 0) + (nitrogen.get(k) ?? 0)) - (observed.get(k) ?? 0);
      sse += e * e;
    }
    if (!best || sse < best.sse - 1e-12) best = { m, w, sse };
  }
  return best;
}

export function projectFarm(input: {
  view: FarmView;
  modules: readonly ModuleView[];
  fertilizations: readonly Fertilization[];
  /** Balanço hídrico por cenário: [seco, normal, chuvoso]. */
  climate: Map<number, MonthClimate>[];
  useCalibrated: boolean;
}): ProjModel {
  const { view, climate } = input;
  const today = view.today;
  const endOfToday = addDays(today, 1);
  let incomplete = false;

  const base: Pick<ProjUnit, 'id' | 'name' | 'color' | 'paddocks' | 'mRef' | 'condition'>[] = input.modules.map((m) => ({
    id: m.module.id,
    name: m.module.name,
    color: m.module.color,
    paddocks: m.paddocks.filter((p) => p.paddock.isGrazing),
    mRef: m.module.mRef,
    condition: m.module.condition,
  }));
  const inModule = new Set(base.flatMap((u) => u.paddocks.map((p) => p.paddock.id)));
  const loose = view.paddocks.filter((p) => p.paddock.isGrazing && !inModule.has(p.paddock.id));
  if (loose.length) base.push({ id: '_avulsos', name: 'Avulsos', color: '#3A433E', paddocks: loose, mRef: M_REF.extensiva, condition: 'extensiva' });

  const units: ProjUnit[] = base
    .map((u) => ({ ...u, areaHa: u.paddocks.reduce((s, p) => s + p.paddock.areaHa, 0) }))
    .filter((u) => u.areaHa > 0)
    .map((u) => {
      const tb = u.paddocks.reduce((s, p) => s + tbOf(p.paddock.species) * p.paddock.areaHa, 0) / u.areaHa;
      const current = u.paddocks.reduce((s, p) => s + p.uap, 0) / u.areaHa;

      const observed: ByMonth = new Map();
      const usable: number[] = [];
      for (let k = -11; k <= 0; k++) {
        const r = monthOffset(today, k);
        const b = r.b < endOfToday ? r.b : endOfToday;
        const days = diffDays(r.a, b);
        if (days < 1) continue;
        const uapDays = u.paddocks.reduce((s, p) => s + clipToWindow(p.segments, r.a, b).uapDays, 0);
        const v = uapDays / u.areaHa / days;
        observed.set(k, v);
        if (v > 0 && days >= 10) usable.push(k);
      }

      const raw: ByMonth[] = [];
      const nitrogen: ByMonth[] = [];
      for (let s = 0; s < 3; s++) {
        raw[s] = new Map();
        nitrogen[s] = new Map();
        for (let k = -PAST_MONTHS; k <= HORIZON; k++) {
          const c = climate[s].get(k);
          // Sem dado o mês não é calculado: nada de supor água ou temperatura.
          if (!c || Number.isNaN(c.T) || Number.isNaN(c.FH)) {
            if (k >= -11) incomplete = true;
            raw[s].set(k, Number.NaN);
            nitrogen[s].set(k, 0);
            continue;
          }
          raw[s].set(k, pprOf(c.T, tb) * c.FH);
          // Cada adubação responde nos 60 dias seguintes, reduzida pelo fator hídrico do mês.
          let n = 0;
          for (const f of input.fertilizations) {
            const p = u.paddocks.find((x) => x.paddock.id === f.paddockId);
            if (!p) continue;
            const until = addDays(f.date, PROJECTION.nDays);
            const from = c.a > f.date ? c.a : f.date;
            const to = c.b < until ? c.b : until;
            const overlap = Math.max(0, diffDays(from, to));
            if (overlap > 0) n += (f.nKgHa * PROJECTION.rn * c.FH * (overlap / PROJECTION.nDays) * p.paddock.areaHa) / u.areaHa / c.days;
          }
          nitrogen[s].set(k, n);
        }
      }

      const best = calibrateM(raw[1], nitrogen[1], observed, usable);
      const calibrationUsed = !!best && input.useCalibrated;
      const m = calibrationUsed ? best!.m : u.mRef;
      const w = calibrationUsed ? best!.w : PROJECTION.defaultMemory;

      const growth: ByMonth[] = [];
      const production: ByMonth[] = [];
      const capacity: ByMonth[] = [];
      for (let s = 0; s < 3; s++) {
        const g = smoothGrowth(raw[s], w);
        growth[s] = new Map();
        production[s] = new Map();
        capacity[s] = new Map();
        for (let k = -11; k <= HORIZON; k++) {
          // No M de referência o N registrado não soma: o M adubado já o representa.
          const p = m * (g.get(k) ?? Number.NaN) + (calibrationUsed ? (nitrogen[s].get(k) ?? 0) : 0);
          growth[s].set(k, g.get(k) ?? Number.NaN);
          production[s].set(k, p);
          capacity[s].set(k, capacityOf(p));
        }
      }
      const curve = (condition: ModuleCondition): Curve => {
        const cm = condition === u.condition ? u.mRef : M_REF[condition];
        const out: Curve = { m: cm, production: [], capacity: [] };
        for (let s = 0; s < 3; s++) {
          const g = smoothGrowth(raw[s], PROJECTION.defaultMemory);
          out.production[s] = new Map();
          out.capacity[s] = new Map();
          for (let k = -11; k <= HORIZON; k++) {
            const p = cm * (g.get(k) ?? Number.NaN);
            out.production[s].set(k, p);
            out.capacity[s].set(k, capacityOf(p));
          }
        }
        return out;
      };
      const curves = { extensiva: curve('extensiva'), adubada: curve('adubada') };
      const ppr: ByMonth = new Map();
      for (let k = -11; k <= HORIZON; k++) {
        const c = climate[1].get(k);
        ppr.set(k, c && !Number.isNaN(c.T) ? pprOf(c.T, tb) : Number.NaN);
      }

      // O erro mostrado junto do M calibrado é o do próprio calibrado, mesmo com a tela na referência.
      const fitted = best ? smoothGrowth(raw[1], best.w) : null;
      let err = 0;
      let errMonths = 0;
      for (const k of usable) {
        const model = fitted ? capacityOf(best!.m * (fitted.get(k) ?? 0) + (nitrogen[1].get(k) ?? 0)) : (capacity[1].get(k) ?? 0);
        if (Number.isNaN(model)) continue;
        err += Math.abs(model - observed.get(k)!) / observed.get(k)!;
        errMonths += 1;
      }

      return {
        ...u,
        tb,
        current,
        observed,
        mCalibrated: best?.m ?? null,
        calibrationUsed,
        error: errMonths ? err / errMonths : null,
        observedMonths: usable.length,
        m,
        curves,
        growth,
        nitrogen,
        production,
        capacity,
        ppr,
      };
    });

  return { today, units, climate, incomplete, calibratedView: units.some((u) => u.calibrationUsed) };
}

export interface ProjSeries {
  key: ModuleCondition | 'calibrado';
  label: string;
  capacity: ByMonth[];
}

const SERIES_LABEL: Record<ProjSeries['key'], string> = { extensiva: 'Sem adubação', adubada: 'Adubado', calibrado: 'M calibrado' };

export interface ProjScope {
  name: string;
  areaHa: number;
  units: ProjUnit[];
  current: number;
  observed: ByMonth;
  /** Capacidade do pasto como está: cada unidade na sua condição (ou no M calibrado). */
  capacity: ByMonth[];
  /** O que a tela desenha: sem adubação e adubado, ou só o calibrado. */
  series: ProjSeries[];
  ppr: ByMonth;
  /** Clima do cenário normal. */
  months: Map<number, MonthClimate>;
}

/** A fazenda inteira ('farm') ou uma unidade, com as médias ponderadas pela área. */
export function projectScope(model: ProjModel, scope: string): ProjScope | null {
  const units = scope === 'farm' ? model.units : model.units.filter((u) => u.id === scope);
  const areaHa = units.reduce((s, u) => s + u.areaHa, 0);
  if (!units.length || !areaHa) return null;
  const weighted = (fn: (u: ProjUnit) => number) => units.reduce((s, u) => s + fn(u) * u.areaHa, 0) / areaHa;
  const observed: ByMonth = new Map();
  const capacity: ByMonth[] = [new Map(), new Map(), new Map()];
  const ppr: ByMonth = new Map();
  for (let k = -11; k <= HORIZON; k++) {
    if (k <= 0) observed.set(k, weighted((u) => u.observed.get(k) ?? 0));
    ppr.set(k, weighted((u) => u.ppr.get(k) ?? 0));
    for (let s = 0; s < 3; s++) capacity[s].set(k, weighted((u) => u.capacity[s].get(k) ?? 0));
  }
  const curveSeries = (key: ModuleCondition): ProjSeries => ({
    key,
    label: SERIES_LABEL[key],
    capacity: [0, 1, 2].map((s) => {
      const out: ByMonth = new Map();
      for (let k = -11; k <= HORIZON; k++) out.set(k, weighted((u) => u.curves[key].capacity[s].get(k) ?? 0));
      return out;
    }),
  });
  const series: ProjSeries[] = model.calibratedView ? [{ key: 'calibrado', label: SERIES_LABEL.calibrado, capacity }] : CONDITIONS.map(curveSeries);
  return { name: scope === 'farm' ? 'Fazenda' : units[0].name, areaHa, units, current: weighted((u) => u.current), observed, capacity, series, ppr, months: model.climate[1] };
}

export interface HeadsRow {
  k: number;
  month: MonthClimate;
  /** Cabeças que o pasto sustenta no mês, com o peso e o suplemento de hoje. NaN sem dado de clima. */
  fits: number;
  /** O mesmo no cenário seco. */
  fitsDry: number;
  /** Cabem menos as que há hoje. Negativo: sobram animais. */
  balance: number;
}

export interface HeadsPlan {
  /** Cabeças nos piquetes de pastejo do escopo hoje. */
  heads: number;
  /** UA de pasto por cabeça, do gado que está lá. */
  uapPerHead: number;
  rows: HeadsRow[];
  /** Primeiro mês em que falta pasto e o mês em que mais falta. */
  firstShort: HeadsRow | null;
  worst: HeadsRow | null;
}

/**
 * A capacidade em cabeças: quantos animais como os de hoje cabem em cada mês, e
 * quantos sobram. Usa o pasto como está marcado em cada módulo. Null sem gado.
 * Conta com o peso de hoje: se o gado ganhar peso, cabem menos.
 */
export function headsPlan(sc: ProjScope): HeadsPlan | null {
  const occupants = sc.units.flatMap((u) => u.paddocks.flatMap((p) => p.occupants));
  const heads = occupants.reduce((s, l) => s + l.heads, 0);
  const uap = occupants.reduce((s, l) => s + l.uap, 0);
  if (!heads || !(uap > 0)) return null;
  const uapPerHead = uap / heads;
  const fit = (ua: number) => Math.floor((ua * sc.areaHa) / uapPerHead + 1e-6);
  const rows: HeadsRow[] = [];
  for (let k = 0; k <= HORIZON; k++) {
    const month = sc.months.get(k);
    if (!month) continue;
    const fits = fit(sc.capacity[1].get(k) ?? Number.NaN);
    rows.push({ k, month, fits, fitsDry: fit(sc.capacity[0].get(k) ?? Number.NaN), balance: fits - heads });
  }
  const short = rows.filter((r) => r.balance < 0);
  return {
    heads,
    uapPerHead,
    rows,
    firstShort: short[0] ?? null,
    worst: short.length ? short.reduce((a, r) => (r.balance < a.balance ? r : a)) : null,
  };
}

export interface NitrogenRow {
  k: number;
  month: MonthClimate;
  /** Capacidade do mês sem adubação novo (conta o N já aplicado), UA/ha. */
  capacity: number;
  /** kg de N no mês, somando as unidades. */
  kgN: number;
  /** kg de N por hectare do escopo. */
  kgNHa: number;
  /** FH < 0,5: sem água o adubo não responde, então não há dose. */
  blocked: boolean;
  /** Faltou clima no mês: não há como calcular a dose. */
  noData: boolean;
  /** UA que faltam e precisam sair por outra via (venda, suplemento, diferimento) quando o mês está bloqueado. */
  deficitUa: number;
  /** A meta passa do teto físico do pasto, mesmo com adubo. */
  ceiling: boolean;
}

/**
 * De onde a dose parte: o pasto sem adubação mais o N já registrado. Partir do M
 * adubado e somar N contaria o adubo duas vezes. No M calibrado, parte da
 * produção calibrada, que já inclui o N.
 */
function doseBase(u: ProjUnit, k: number): number {
  if (u.calibrationUsed) return u.production[1].get(k) ?? 0;
  return (u.curves.extensiva.production[1].get(k) ?? 0) + (u.nitrogen[1].get(k) ?? 0);
}

/**
 * Conta inversa: dada a meta de lotação de pasto (UA/ha), quanto N por mês nos
 * próximos doze meses. need = meta × 11,25 ÷ eficiência; déficit = need − P;
 * kg N/ha = déficit × dias ÷ (RN × FH).
 */
export function nitrogenPlan(model: ProjModel, scope: string, target: number): NitrogenRow[] {
  const units = scope === 'farm' ? model.units : model.units.filter((u) => u.id === scope);
  const rows: NitrogenRow[] = [];
  for (let k = 0; k <= HORIZON; k++) {
    const c = model.climate[1].get(k);
    if (!c) continue;
    if (Number.isNaN(c.FH)) {
      rows.push({ k, month: c, capacity: Number.NaN, kgN: 0, kgNHa: 0, blocked: false, noData: true, deficitUa: 0, ceiling: false });
      continue;
    }
    let kgN = 0;
    let deficitUa = 0;
    let ceiling = false;
    let area = 0;
    let cap = 0;
    for (const u of units) {
      const need = (target * PROJECTION.uaIntakeKg) / PROJECTION.efficiency;
      const base = doseBase(u, k);
      const deficit = Math.max(0, need - base);
      area += u.areaHa;
      cap += capacityOf(base) * u.areaHa;
      if (deficit <= 0) continue;
      if (need > PROJECTION.mCeiling * (u.growth[1].get(k) ?? 0) + (u.nitrogen[1].get(k) ?? 0)) ceiling = true;
      if (c.FH < 0.5) {
        deficitUa += (target - capacityOf(base)) * u.areaHa;
        continue;
      }
      kgN += ((deficit * c.days) / (PROJECTION.rn * c.FH)) * u.areaHa;
    }
    rows.push({ k, month: c, capacity: area ? cap / area : 0, kgN, kgNHa: area ? kgN / area : 0, blocked: c.FH < 0.5, noData: false, deficitUa, ceiling });
  }
  return rows;
}

/**
 * As águas: os seis meses seguidos de maior chuva normal no centroide (no
 * sul da Bahia, nov a abr). O resto é a seca. Null sem a normal de todos os meses.
 */
export function wetSeason(normalRain: readonly (number | null)[]): number[] | null {
  if (normalRain.length !== 12 || normalRain.some((v) => v == null)) return null;
  let best = -1;
  let start = 0;
  for (let m = 0; m < 12; m++) {
    let sum = 0;
    for (let i = 0; i < 6; i++) sum += normalRain[(m + i) % 12]!;
    if (sum > best + 1e-9) {
      best = sum;
      start = m;
    }
  }
  return Array.from({ length: 6 }, (_, i) => (start + i) % 12);
}

/** Média ponderada pelos dias, só dos meses com dado. NaN se nenhum tem. */
export function averageOver(values: { v: number; days: number }[]): number {
  let sum = 0;
  let days = 0;
  for (const { v, days: d } of values) {
    if (!Number.isFinite(v)) continue;
    sum += v * d;
    days += d;
  }
  return days ? sum / days : Number.NaN;
}
