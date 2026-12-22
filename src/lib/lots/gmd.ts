import { diffDays, type IsoDate } from './dates';
import { orderEvents } from './deriveLot';
import type { LotEvent } from './types';

export interface Gmd {
  /** Ganho médio diário em kg por cabeça. */
  kgDay: number;
  from: IsoDate;
  to: IsoDate;
  days: number;
}

/** Ganho de peso de um lote entre duas balanças. É a base do GMD e da produção em @. */
export interface WeighInterval {
  lotId: string;
  from: IsoDate;
  to: IsoDate;
  /** Peso vivo ganho pelo lote inteiro no intervalo, kg. */
  kg: number;
  /** Soma de cabeças × dias de quem foi pesado nas duas pontas. */
  headDays: number;
  /** O intervalo fechou numa pesagem do lote; falso quando fechou na venda pesada do lote todo. */
  closedByWeighing: boolean;
}

/**
 * Intervalos entre dias de balança, com o ganho de cada um. Não é só a diferença
 * de duas médias: se entram animais mais leves no meio, a média do lote cai sem
 * ninguém emagrecer. Aqui o que conta é a pesagem contra o peso que o lote teria
 * sem ganho nenhum (a média já misturada com quem entrou).
 *
 * - Peso do cadastro não é balança: o primeiro intervalo começa na primeira pesagem.
 * - Venda com peso conta o ganho de quem saiu. Só aparece quando o intervalo
 *   fecha: vender a cabeceira pareceria ganho até o resto ser pesado.
 * - Quem sai sem peso (morte, transferência, venda sem balança) sai da conta.
 * - Várias pesagens no dia: vale a mais recente.
 */
export function weighIntervals(events: readonly LotEvent[]): WeighInterval[] {
  const ordered = orderEvents(events);
  const lastOfDay = new Map<IsoDate, LotEvent>();
  for (const e of ordered) if (e.type === 'pesagem') lastOfDay.set(e.date, e);
  const formed = ordered.some((e) => e.type === 'inicio');

  const out: WeighInterval[] = [];
  let heads = formed ? 0 : 1;
  let mean = 0;
  let basis: IsoDate | null = null;
  let clock: IsoDate | null = null;
  /** Cabeças-dia de quem ainda está no lote e de quem saiu pesado. */
  let present = 0;
  let sold = 0;
  let soldKg = 0;

  const start = (date: IsoDate | null) => {
    basis = date;
    clock = date;
    present = 0;
    sold = 0;
    soldKg = 0;
  };
  const close = (e: LotEvent, kg: number, closedByWeighing: boolean) => {
    if (basis && basis < e.date && present + sold > 0) {
      out.push({ lotId: e.lotId, from: basis, to: e.date, kg, headDays: present + sold, closedByWeighing });
    }
  };

  for (const e of ordered) {
    if (basis && clock && e.date > clock) {
      present += heads * diffDays(clock, e.date);
      clock = e.date;
    }
    switch (e.type) {
      case 'inicio':
        heads = e.heads;
        mean = e.weightKg;
        break;
      case 'animais_entrada':
      case 'transf_in': {
        const kg = e.weightKg ?? mean;
        mean = heads + e.heads > 0 ? (heads * mean + e.heads * kg) / (heads + e.heads) : kg;
        heads += e.heads;
        break;
      }
      case 'animais_saida':
      case 'transf_out': {
        const share = heads > 0 ? Math.min(1, e.heads / heads) : 0;
        if (e.weightKg != null) {
          sold += present * share;
          soldKg += e.heads * (e.weightKg - mean);
        }
        present *= 1 - share;
        heads = Math.max(0, heads - e.heads);
        if (heads === 0) {
          // Lote acabou: a venda pesada é a última balança. O que entrar depois é outro gado.
          if (sold > 0) close(e, soldKg, false);
          start(null);
        }
        break;
      }
      case 'pesagem':
        if (lastOfDay.get(e.date) !== e) break;
        close(e, heads * (e.weightKg - mean) + soldKg, true);
        mean = e.weightKg;
        start(e.date);
        break;
      default:
        break;
    }
  }
  return out;
}

/**
 * GMD do lote. É a única conta de GMD do app; toda tela lê daqui (CLAUDE.md,
 * invariante 5). Compara os dois últimos DIAS com pesagem, valendo a pesagem
 * mais recente de cada dia. Com menos de dois dias pesados devolve null, então
 * duas pesagens no mesmo dia nunca viram divisão por zero. O peso do cadastro
 * do lote não é pesagem e não entra. Sem animais entrando ou saindo no meio, é a
 * diferença das duas médias ÷ dias; com movimento, desconta a mistura.
 */
export function lotGmd(events: readonly LotEvent[]): Gmd | null {
  const last = weighIntervals(events)
    .filter((i) => i.closedByWeighing)
    .at(-1);
  if (!last) return null;
  return { kgDay: last.kg / last.headDays, from: last.from, to: last.to, days: diffDays(last.from, last.to) };
}

/** Data da pesagem mais recente, ou null se o lote nunca foi pesado. */
export function lastWeighDate(events: readonly LotEvent[]): IsoDate | null {
  let last: IsoDate | null = null;
  for (const e of events) {
    if (!e.deletedAt && e.type === 'pesagem' && (!last || e.date > last)) last = e.date;
  }
  return last;
}
