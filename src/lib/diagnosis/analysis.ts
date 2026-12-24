import { clipToWindow } from '../calc/occupancy';
import type { FarmView, PaddockView } from '../farm/farmView';
import { REST_TARGET_DAYS } from '../farm/modules';
import { diffDays, type IsoDate } from '../lots/dates';
import { CONDITIONS, conditionRank, visits, WEEDS, type Diagnosis, type PastureCondition, type WeedKey } from './diagnosis';

// Cruza o estado do pasto com o que a movimentação de gado registrou. Só entra
// piquete de pastejo. São comparações, não prova de causa: a tela diz isso.

export interface AreaShare {
  paddocks: number;
  areaHa: number;
}

export interface StateAreas {
  /** Um item por estado, do pior para o melhor, inclusive os que não têm pasto nenhum. */
  rows: (AreaShare & { condition: PastureCondition })[];
  /** Visitado, mas sem estado marcado. */
  unmarked: AreaShare;
  missing: AreaShare;
  totalHa: number;
}

const grazing = (view: FarmView) => view.paddocks.filter((p) => p.paddock.isGrazing);
const share = (list: readonly PaddockView[]): AreaShare => ({ paddocks: list.length, areaHa: list.reduce((s, p) => s + p.paddock.areaHa, 0) });

/** Área em cada estado, pela última visita de cada pasto. */
export function stateAreas(view: FarmView, latest: ReadonlyMap<string, Diagnosis>): StateAreas {
  const all = grazing(view);
  const of = (test: (d: Diagnosis | undefined) => boolean) => share(all.filter((p) => test(latest.get(p.paddock.id))));
  return {
    rows: CONDITIONS.map(({ id }) => ({ condition: id, ...of((d) => d?.condition === id) })),
    unmarked: of((d) => !!d && !d.condition),
    missing: of((d) => !d),
    totalHa: share(all).areaHa,
  };
}

/** Área com cada invasora em nível importante ou muito infestado, da maior para a menor. */
export function strongWeeds(view: FarmView, latest: ReadonlyMap<string, Diagnosis>): (AreaShare & { key: WeedKey; label: string })[] {
  return WEEDS.map((w) => ({
    ...w,
    ...share(
      grazing(view).filter((p) => {
        const level = latest.get(p.paddock.id)?.weeds[w.key];
        return level === 'importante' || level === 'muito_infestado';
      }),
    ),
  }))
    .filter((w) => w.paddocks > 0)
    .sort((a, b) => b.areaHa - a.areaHa);
}

/** Uso de um grupo de pastos num intervalo. */
export interface PastureUse {
  /** Lotação no intervalo: UA-dia ÷ área ÷ dias. O descanso entra na conta. */
  uaHa: number;
  /** O mesmo, em UA de pasto. */
  uapHa: number;
  /** Dias com gado e dias do intervalo, somados entre os pastos do grupo. */
  grazedDays: number;
  days: number;
  /** Descanso médio, em dias. Null se ainda não dá para medir. */
  restDays: number | null;
}

const mean = (list: readonly number[]) => (list.length ? list.reduce((s, x) => s + x, 0) / list.length : null);

/**
 * Descanso médio de um pasto no intervalo: dias entre a saída e a volta do gado.
 * O descanso em andamento só entra quando já é mais longo que essa média (ou que
 * o alvo de 30 dias, se o gado ainda não voltou): antes disso puxaria a média
 * para baixo só por não ter acabado, e sem ele o pasto vedado não apareceria.
 */
function meanRest(p: PaddockView, from: IsoDate, to: IsoDate): number | null {
  const inside = p.periods.filter((x) => x.start < to && x.end >= from);
  const closed = inside.slice(1).map((next, i) => diffDays(inside[i].end, next.start));
  const last = inside.at(-1);
  const running = last && !last.open && last.end < to ? diffDays(last.end, to) : 0;
  const done = mean(closed);
  return running >= (done ?? REST_TARGET_DAYS) && running > 0 ? mean([...closed, running]) : done;
}

function useOf(list: readonly { p: PaddockView; from: IsoDate; to: IsoDate }[]): PastureUse | null {
  let ua = 0;
  let uap = 0;
  let haDays = 0;
  let grazedDays = 0;
  let days = 0;
  const restMeans: number[] = [];
  for (const { p, from, to } of list) {
    if (from >= to) continue;
    const c = clipToWindow(p.segments, from, to);
    ua += c.uaDays;
    uap += c.uapDays;
    grazedDays += c.grazedDays;
    days += diffDays(from, to);
    haDays += p.paddock.areaHa * diffDays(from, to);
    // Cada pasto conta uma vez: o que gira rápido tem mais descansos e pesaria mais que os outros.
    const m = meanRest(p, from, to);
    if (m != null) restMeans.push(m);
  }
  return haDays ? { uaHa: ua / haDays, uapHa: uap / haDays, grazedDays, days, restDays: mean(restMeans) } : null;
}

/** Lotação e descanso dos pastos em cada estado, no período `[from, to)`. */
export function useByCondition(view: FarmView, latest: ReadonlyMap<string, Diagnosis>, from: IsoDate, to: IsoDate): (AreaShare & { condition: PastureCondition; use: PastureUse })[] {
  return CONDITIONS.flatMap(({ id }) => {
    const list = grazing(view).filter((p) => latest.get(p.paddock.id)?.condition === id);
    const use = useOf(list.map((p) => ({ p, from, to })));
    return use ? [{ condition: id, ...share(list), use }] : [];
  });
}

export type Trend = 'melhorou' | 'igual' | 'piorou';

/** O que mudou num pasto entre as duas últimas visitas com estado marcado. */
export interface Change {
  paddock: PaddockView;
  before: Diagnosis & { condition: PastureCondition };
  after: Diagnosis & { condition: PastureCondition };
  trend: Trend;
  /** Parte do intervalo coberta pelo registro de gado: começa na visita ou na primeira movimentação. */
  since: IsoDate;
  /** Null quando não havia registro de gado no intervalo. */
  use: PastureUse | null;
}

/** Primeira entrada de gado registrada na fazenda. Antes dela, "sem gado" é falta de registro, não descanso. */
export function firstRecord(view: FarmView): IsoDate | null {
  let first: IsoDate | null = null;
  for (const p of view.paddocks) for (const s of p.segments) if (!first || s.start < first) first = s.start;
  return first;
}

export function changes(view: FarmView, list: readonly Diagnosis[]): Change[] {
  const first = firstRecord(view);
  const marked = list.filter((d): d is Change['before'] => !!d.condition);
  return grazing(view).flatMap((paddock) => {
    const [after, before] = visits(marked, paddock.paddock.id) as Change['before'][];
    if (!before) return [];
    const step = conditionRank(after.condition) - conditionRank(before.condition);
    const since = first && first > before.date ? first : before.date;
    return [{ paddock, before, after, trend: step > 0 ? 'melhorou' : step < 0 ? 'piorou' : 'igual', since, use: first ? useOf([{ p: paddock, from: since, to: after.date }]) : null }];
  });
}

/** Lotação e descanso, entre as duas visitas, de quem melhorou, ficou igual e piorou. */
export function useByTrend(list: readonly Change[]): (AreaShare & { trend: Trend; use: PastureUse | null })[] {
  return (['melhorou', 'igual', 'piorou'] as const).flatMap((trend) => {
    const group = list.filter((c) => c.trend === trend);
    if (!group.length) return [];
    const covered = group.filter((c) => c.use);
    return [{ trend, ...share(group.map((c) => c.paddock)), use: useOf(covered.map((c) => ({ p: c.paddock, from: c.since, to: c.after.date }))) }];
  });
}
