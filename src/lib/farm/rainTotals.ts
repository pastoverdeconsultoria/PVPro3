import { diffDays, type IsoDate } from '../lots/dates';

/** Um mês do quadro de chuva: estimada pelo centroide, registrada no pluviômetro e normal. */
export interface ChartMonth {
  /** 'AAAA-MM' */
  key: string;
  estimated: number;
  real: { mm: number; days: number } | null;
  normal: number | null;
}

export interface RainTotal {
  /** Primeiro mês somado, 'AAAA-MM'. */
  from: string;
  estimated: number;
  /** Soma do registrado; null quando nenhum mês do período tem leitura. */
  real: { mm: number; days: number } | null;
  /** Normal até a mesma data: o mês corrente entra proporcional aos dias passados. Null sem normal. */
  normal: number | null;
}

const daysInMonth = (key: string) => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)).getUTCDate();

/** Fração do mês corrente já passada (hoje conta inteiro, como a estimada, que soma até hoje). */
export function monthFraction(key: string, today: IsoDate): number {
  if (today.slice(0, 7) !== key) return today.slice(0, 7) > key ? 1 : 0;
  return (diffDays(`${key}-01`, today) + 1) / daysInMonth(key);
}

function sum(months: ChartMonth[], today: IsoDate): RainTotal {
  let estimated = 0;
  let realMm = 0;
  let realDays = 0;
  let anyReal = false;
  let normal: number | null = 0;
  for (const m of months) {
    estimated += m.estimated;
    if (m.real) {
      anyReal = true;
      realMm += m.real.mm;
      realDays += m.real.days;
    }
    normal = m.normal == null || normal == null ? null : normal + m.normal * monthFraction(m.key, today);
  }
  return { from: months[0]?.key ?? today.slice(0, 7), estimated, real: anyReal ? { mm: realMm, days: realDays } : null, normal };
}

/**
 * Totais do quadro de chuva: o ano civil até hoje e os 12 meses do quadro.
 * A normal é cortada na mesma data, senão um 2 de dezembro compararia dois
 * dias de chuva com o dezembro inteiro.
 */
export function rainTotals(months: ChartMonth[], today: IsoDate): { year: RainTotal; last12: RainTotal } {
  const y = today.slice(0, 4);
  return { year: sum(months.filter((m) => m.key.startsWith(y)), today), last12: sum(months, today) };
}

/** Total registrado por ano civil, do mais recente para o mais antigo. */
export function rainByYear(months: { month: string; mm: number; days: number }[]): { year: string; mm: number; days: number }[] {
  const years = new Map<string, { year: string; mm: number; days: number }>();
  for (const m of months) {
    const key = m.month.slice(0, 4);
    const t = years.get(key) ?? { year: key, mm: 0, days: 0 };
    t.mm += m.mm;
    t.days += m.days;
    years.set(key, t);
  }
  return [...years.values()].sort((a, b) => (a.year < b.year ? 1 : -1));
}
