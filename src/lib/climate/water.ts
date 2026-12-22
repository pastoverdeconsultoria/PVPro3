import { addDays, diffDays, type IsoDate } from '../lots/dates';
import { dayAt, HISTORY_YEARS, seriesEnd, type ClimateSeries, type DayWeather } from './openMeteo';

// Balanço hídrico e cenários de chuva. Revisto em 3 dez 2026, a pedido do Lucas
// ("o mais próximo possível da realidade"):
//
// - ETP = ET0 FAO-56 (Penman-Monteith) do Open-Meteo, no mesmo ponto da chuva.
//   Substitui o Hargreaves-Samani, que só usa temperatura.
// - Balanço DIÁRIO do solo, com o corte de evapotranspiração da FAO-56 (a planta
//   tira água sem restrição até gastar metade da CAD). Testado contra o mensal de
//   Thornthwaite-Mather pedido: com o clima real do sul da Bahia o diário dá FH de
//   julho 0,71 e o mensal 0,65; o mensal espalha a chuva pelo mês e perde as
//   pancadas que de fato molham o solo.
// - FH = ETR/ETP, entre 0 e 1. Acabou o degrau "1 se ETR/ETM ≥ 0,5", que deixava
//   a chuva quase sem efeito: a média anual SUBIA quando a normal de chuva caía.
// - Sem fallback: faltou ET0, temperatura ou chuva num dia, o mês sai "sem dados"
//   (FH NaN). Antes um mês sem dado virava FH 1.
// - Futuro por conjunto de anos reais: a partir da água no solo de hoje, cada um
//   dos últimos dez anos é repetido dia a dia. O cenário normal é a mediana do FH
//   de cada mês nesse conjunto, o seco o quantil 20% e o chuvoso o 80%. A
//   temperatura é a média do conjunto nos três: só a água muda entre eles, então
//   a faixa sempre contém o valor central e nunca se inverte.

/** Água disponível do solo, em mm. Não validado para os solos das fazendas. */
export const CAD_MM = 75;

/** Fração da CAD que o pasto gasta sem restrição (p da FAO-56). */
export const P_DEPLETION = 0.5;

/**
 * Kc do pasto, igual o ano todo: ETP = ET0. O simulador usava 0,6 no inverno e
 * 1,2 no verão, o que reduzia a demanda justamente na seca e escondia a falta de
 * água.
 */
export const KC_PASTURE = 1;

/** Meses projetados à frente do atual: o atual e mais 11 = 12 meses. */
export const HORIZON = 11;

/** Meses de passado calculados (servem também para a memória do M calibrado). */
export const PAST_MONTHS = 24;

export type Scenario = 0 | 1 | 2;
export const SCENARIOS: { label: string; quantile: number }[] = [
  { label: 'Seco', quantile: 0.2 },
  { label: 'Normal', quantile: 0.5 },
  { label: 'Chuvoso', quantile: 0.8 },
];

/** Mínimo de anos do histórico para um mês à frente ser projetado. */
export const MIN_MEMBERS = 3;

/** A normal de chuva de cada mês do ano, para o quadro do Clima. */
export interface Scenarios {
  /** Chuva média de cada mês do ano no histórico ("normal"), em mm. */
  normalRain: (number | null)[];
  /** Quantos anos completos entraram em cada mês. */
  years: number[];
}

const monthStart = (y: number, m: number): IsoDate => `${y}-${String(m + 1).padStart(2, '0')}-01`;
const nextMonth = (y: number, m: number): IsoDate => (m === 11 ? monthStart(y + 1, 0) : monthStart(y, m + 1));

export function buildScenarios(series: ClimateSeries, today: IsoDate): Scenarios {
  const firstYear = Number(series.start.slice(0, 4));
  const lastYear = Number(today.slice(0, 4));
  const normalRain: (number | null)[] = [];
  const years: number[] = [];
  for (let m = 0; m < 12; m++) {
    const totals: number[] = [];
    for (let y = firstYear; y <= lastYear; y++) {
      const a = monthStart(y, m);
      const b = nextMonth(y, m);
      // Só mês inteiro e já passado: nada de mês corrente nem de previsão.
      if (a < series.start || b > today) continue;
      let rain = 0;
      let complete = true;
      for (let d = a; d < b; d = addDays(d, 1)) {
        const w = dayAt(series, d);
        if (!w) {
          complete = false;
          break;
        }
        rain += w.rain;
      }
      if (complete) totals.push(rain);
    }
    years.push(totals.length);
    normalRain.push(totals.length ? totals.reduce((s, t) => s + t, 0) / totals.length : null);
  }
  return { normalRain, years };
}

/** Um mês do balanço hídrico. `k` é a distância em meses do mês corrente (0 = este mês). */
export interface MonthClimate {
  k: number;
  /** Primeiro dia do mês e primeiro dia do mês seguinte. */
  a: IsoDate;
  b: IsoDate;
  /** Mês do ano, 0 = janeiro. */
  month: number;
  year: number;
  days: number;
  /** Chuva do mês em mm. No passado, a registrada entra no lugar da estimada, dia a dia; à frente, o quantil do cenário. */
  rain: number;
  /** Temperatura média do mês; NaN sem dado. */
  T: number;
  /** ETP do mês (ET0 FAO-56 × Kc), mm. */
  etp: number;
  /** Evapotranspiração real do mês, mm. */
  etr: number;
  /** Fator hídrico: ETR/ETP, entre 0 e 1. NaN quando faltou dado: o mês não é calculado. */
  FH: number;
  /** Anos do histórico que entraram no mês (0 nos meses já fechados). */
  members: number;
  /** Faltou dado de clima: o mês fica sem projeção. */
  incomplete: boolean;
}

export function monthOffset(today: IsoDate, k: number): { a: IsoDate; b: IsoDate; month: number; year: number } {
  const total = Number(today.slice(0, 4)) * 12 + (Number(today.slice(5, 7)) - 1) + k;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  return { a: monthStart(year, month), b: nextMonth(year, month), month, year };
}

/** Em que mês (k) cai a data, contado do mês de hoje. */
const monthIndex = (today: IsoDate, date: IsoDate) =>
  (Number(date.slice(0, 4)) - Number(today.slice(0, 4))) * 12 + (Number(date.slice(5, 7)) - Number(today.slice(5, 7)));

/** Um dia de balanço: a chuva entra, o pasto tira o que pode. */
export function soilDay(soil: number, rain: number, etp: number, cad = CAD_MM): { soil: number; etr: number } {
  const available = soil + rain;
  const etr = Math.min(available, etp * Math.min(1, available / ((1 - P_DEPLETION) * cad)));
  return { soil: Math.min(cad, available - etr), etr };
}

interface Acc {
  rain: number;
  etp: number;
  etr: number;
  temp: number;
  days: number;
  missing: number;
}
const emptyAcc = (): Acc => ({ rain: 0, etp: 0, etr: 0, temp: 0, days: 0, missing: 0 });
const addAcc = (a: Acc, b: Acc): Acc => ({ rain: a.rain + b.rain, etp: a.etp + b.etp, etr: a.etr + b.etr, temp: a.temp + b.temp, days: a.days + b.days, missing: a.missing + b.missing });

/** O mesmo dia `years` anos antes; 29 de fevereiro sem par cai no dia 28. */
function sameDayBefore(series: ClimateSeries, date: IsoDate, years: number): DayWeather | null {
  const d = `${Number(date.slice(0, 4)) - years}${date.slice(4)}`;
  return dayAt(series, d) ?? (date.endsWith('-02-29') ? dayAt(series, d.replace('-02-29', '-02-28')) : null);
}

function quantile(sorted: number[], q: number): number {
  return sorted[Math.round(q * (sorted.length - 1))];
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * Balanço hídrico diário resumido por mês, de 24 meses atrás a 11 à frente, nos
 * três cenários [seco, normal, chuvoso]. O solo começa no primeiro dia da série
 * (dez anos atrás) com metade da CAD e chega a hoje no valor que o clima real
 * deixou. `realRain` é a chuva registrada no app, por dia; onde existe, substitui
 * a estimada daquele dia (só até hoje).
 */
export function climateMonths(series: ClimateSeries, realRain: ReadonlyMap<IsoDate, number>, today: IsoDate, cad = CAD_MM): Map<number, MonthClimate>[] {
  const first = monthOffset(today, -PAST_MONTHS).a;
  const end = monthOffset(today, HORIZON).b; // exclusivo
  const known = seriesEnd(series); // último dia com dado (inclui a previsão)

  // Passado e previsão: um caminho só, igual nos três cenários.
  const past = new Map<number, Acc>();
  let soil = cad / 2;
  for (let d = series.start; d <= known && d < end; d = addDays(d, 1)) {
    const w = dayAt(series, d);
    const k = monthIndex(today, d);
    const acc = d >= first ? (past.get(k) ?? past.set(k, emptyAcc()).get(k)!) : null;
    if (!w || w.et0 == null) {
      if (acc) acc.missing += 1;
      continue;
    }
    const mm = (d <= today ? realRain.get(d) : undefined) ?? w.rain;
    const etp = w.et0 * KC_PASTURE;
    const step = soilDay(soil, mm, etp, cad);
    soil = step.soil;
    if (acc) {
      acc.rain += mm;
      acc.etp += etp;
      acc.etr += step.etr;
      acc.temp += (w.tmin + w.tmax) / 2;
      acc.days += 1;
    }
  }

  // Daqui em diante: cada ano do histórico, a partir da água no solo de hoje.
  const futureFrom = addDays(known, 1) > first ? addDays(known, 1) : first;
  const members: Map<number, Acc>[] = [];
  if (futureFrom < end) {
    for (let y = 1; y <= HISTORY_YEARS; y++) {
      const out = new Map<number, Acc>();
      let s = soil;
      for (let d = futureFrom; d < end; d = addDays(d, 1)) {
        const k = monthIndex(today, d);
        const acc = out.get(k) ?? out.set(k, emptyAcc()).get(k)!;
        const w = sameDayBefore(series, d, y);
        if (!w || w.et0 == null) {
          acc.missing += 1;
          continue;
        }
        const etp = w.et0 * KC_PASTURE;
        const step = soilDay(s, w.rain, etp, cad);
        s = step.soil;
        acc.rain += w.rain;
        acc.etp += etp;
        acc.etr += step.etr;
        acc.temp += (w.tmin + w.tmax) / 2;
        acc.days += 1;
      }
      members.push(out);
    }
  }

  const result: Map<number, MonthClimate>[] = [new Map(), new Map(), new Map()];
  for (let k = -PAST_MONTHS; k <= HORIZON; k++) {
    const r = monthOffset(today, k);
    const days = diffDays(r.a, r.b);
    const base = { k, ...r, days };
    const p = past.get(k) ?? emptyAcc();
    const futureDays = r.b > futureFrom ? diffDays(r.a > futureFrom ? r.a : futureFrom, r.b) : 0;

    if (!futureDays) {
      const ok = p.missing === 0 && p.days === days && p.etp > 0;
      const m: MonthClimate = {
        ...base,
        rain: p.rain,
        T: p.days ? p.temp / p.days : Number.NaN,
        etp: p.etp,
        etr: p.etr,
        FH: ok ? clamp01(p.etr / p.etp) : Number.NaN,
        members: 0,
        incomplete: !ok,
      };
      for (const out of result) out.set(k, m);
      continue;
    }

    // Mês com dias à frente: soma o pedaço conhecido a cada ano do histórico.
    const valid = members
      .map((mem) => addAcc(p, mem.get(k) ?? emptyAcc()))
      .filter((a) => a.missing === 0 && a.days === days && a.etp > 0);
    if (valid.length < MIN_MEMBERS) {
      const m: MonthClimate = { ...base, rain: Number.NaN, T: Number.NaN, etp: Number.NaN, etr: Number.NaN, FH: Number.NaN, members: valid.length, incomplete: true };
      for (const out of result) out.set(k, m);
      continue;
    }
    const fhs = valid.map((a) => clamp01(a.etr / a.etp)).sort((x, y) => x - y);
    const rains = valid.map((a) => a.rain).sort((x, y) => x - y);
    const T = valid.reduce((s, a) => s + a.temp / a.days, 0) / valid.length;
    const etp = valid.reduce((s, a) => s + a.etp, 0) / valid.length;
    SCENARIOS.forEach(({ quantile: q }, s) => {
      const FH = quantile(fhs, q);
      result[s].set(k, { ...base, rain: quantile(rains, q), T, etp, etr: FH * etp, FH, members: valid.length, incomplete: false });
    });
  }
  return result;
}
