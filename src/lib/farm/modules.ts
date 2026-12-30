import type { CompositionRow, Module, ModuleCondition } from '../../data/types';
import type { IsoDate } from '../lots/dates';
import type { FarmView, PaddockView } from './farmView';

/** Cores dos módulos, na ordem em que são sugeridas. */
export const MODULE_COLORS = ['#5B8DEF', '#D08A4B', '#9B7BE0', '#4FC3B0', '#E06C9F', '#E0C14F'] as const;

/**
 * M de referência por condição (kg MS/ha/dia). O 105 é da prática do Lucas. O sem
 * adubação era 40 e passou a 55 em 30 dez 2026: o 40 era de quando o FH tinha
 * degrau, e com o FH linear a conta ficou abaixo da produção medida num ensaio de
 * decumbens sem adubo (ver docs/HISTORICO.md). Módulo já gravado guarda o M dele.
 */
export const M_REF: Record<ModuleCondition, number> = { extensiva: 55, adubada: 105 };

/**
 * Nomes na tela. "Extensiva" não aparece: no campo é o nome de quem não usa
 * tecnologia (pedido do Lucas, 29 nov 2026). O valor gravado no banco continua
 * 'extensiva' / 'adubada'.
 */
export const CONDITION_LABEL: Record<ModuleCondition, string> = { extensiva: 'Sem adubação', adubada: 'Adubado' };

/**
 * Piquetes do módulo, em ordem, num dia. Cada (módulo, data) gravada é uma
 * versão inteira da composição; vale a versão mais recente até aquele dia.
 */
export function compositionAt(rows: readonly CompositionRow[], moduleId: string, date: IsoDate): string[] {
  let version: IsoDate | null = null;
  for (const r of rows) {
    if (r.moduleId === moduleId && r.validFrom <= date && (!version || r.validFrom > version)) version = r.validFrom;
  }
  if (!version) return [];
  return rows
    .filter((r) => r.moduleId === moduleId && r.validFrom === version)
    .sort((a, b) => a.ord - b.ord)
    .map((r) => r.paddockId);
}

/** Datas das versões de composição de um módulo, da mais recente para a mais antiga. */
export function compositionVersions(rows: readonly CompositionRow[], moduleId: string): IsoDate[] {
  return [...new Set(rows.filter((r) => r.moduleId === moduleId).map((r) => r.validFrom))].sort().reverse();
}

/** De qual módulo é cada piquete num dia. */
export function paddockModules(modules: readonly Module[], rows: readonly CompositionRow[], date: IsoDate): Map<string, Module> {
  const out = new Map<string, Module>();
  for (const m of modules) {
    for (const id of compositionAt(rows, m.id, date)) if (!out.has(id)) out.set(id, m);
  }
  return out;
}

export interface ModuleView {
  module: Module;
  /** Piquetes na ordem do rodízio (os que ainda existem na fazenda). */
  paddocks: PaddockView[];
  areaHa: number;
  /** UA presentes nos piquetes do módulo. */
  ua: number;
  /** Lotação do módulo agora: UA presentes ÷ área do módulo. Null sem área. */
  uaHa: number | null;
  /** Piquete ocupado agora (o primeiro na ordem, se houver mais de um). */
  current: PaddockView | null;
  /** Próximo piquete na ordem do rodízio, depois do ocupado. */
  next: PaddockView | null;
}

export function moduleViews(
  modules: readonly Module[],
  rows: readonly CompositionRow[],
  view: FarmView,
): ModuleView[] {
  return modules.map((module) => {
    const paddocks = compositionAt(rows, module.id, view.today)
      .map((id) => view.paddockById.get(id))
      .filter((p): p is PaddockView => !!p);
    const areaHa = paddocks.reduce((s, p) => s + p.paddock.areaHa, 0);
    const sumUa = paddocks.reduce((s, p) => s + p.ua, 0);
    const idx = paddocks.findIndex((p) => p.occupants.length > 0);
    return {
      module,
      paddocks,
      areaHa,
      ua: sumUa,
      uaHa: areaHa > 0 ? sumUa / areaHa : null,
      current: idx >= 0 ? paddocks[idx] : null,
      next: idx >= 0 && paddocks.length > 1 ? paddocks[(idx + 1) % paddocks.length] : null,
    };
  });
}

/**
 * Confere a composição antes de gravar. Um piquete só pode estar em um módulo
 * por vez. Devolve a mensagem de erro, ou null se pode gravar.
 */
export function checkComposition(
  module: Pick<Module, 'id'>,
  paddockIds: readonly string[],
  validFrom: IsoDate,
  modules: readonly Module[],
  rows: readonly CompositionRow[],
  paddockName: (id: string) => string,
): string | null {
  if (!paddockIds.length) return 'O módulo precisa de pelo menos um piquete. Para desfazer o módulo, exclua-o.';
  if (new Set(paddockIds).size !== paddockIds.length) return 'O mesmo piquete aparece duas vezes.';
  for (const other of modules) {
    if (other.id === module.id) continue;
    const taken = compositionAt(rows, other.id, validFrom);
    const clash = paddockIds.find((id) => taken.includes(id));
    if (clash) return `${paddockName(clash)} já está no ${other.name}. Tire de lá primeiro.`;
  }
  return null;
}

/**
 * Descanso padrão do Lucas, em dias. É referência para avisar, não regra: a fila
 * mostra a sugestão mesmo abaixo disso, e diz que está curto.
 */
export const REST_TARGET_DAYS = 30;

/** Próxima troca prevista num piquete ocupado, pelo plano de dias de ocupação. */
export interface PlannedMove {
  module: Module;
  /** Todos os lotes que estão no piquete: a troca é de todos. */
  lotIds: string[];
  lotName: string;
  from: PaddockView;
  /** Primeiro piquete livre na ordem do rodízio. Null quando o módulo não tem nenhum livre. */
  to: PaddockView | null;
  /** Piquetes ocupados que vinham antes de `to` na ordem e foram pulados. */
  skipped: PaddockView[];
  /** Dias até a troca: 1 = amanhã, 0 = hoje, negativo = atrasada. */
  daysUntil: number;
  /** Descanso que o piquete de destino terá no dia da troca. Null sem dado de saída. */
  restAtEntry: number | null;
  /** Destino entraria com menos descanso que o alvo. */
  shortRest: boolean;
  /** Com descanso curto no destino: o piquete livre mais descansado do módulo, se houver um melhor. */
  better: { paddock: PaddockView; restAtEntry: number } | null;
}

/**
 * Fila de trocas: para cada piquete ocupado de um módulo, quando o gado deve ir
 * para o próximo da ordem. O último dia planejado de ocupação é a véspera da
 * troca (dia 6 de 6 → troca amanhã). Piquete ocupado é pulado; sem nenhum livre,
 * a troca continua na fila, sem destino, para o atraso não sumir da vista. Dois
 * lotes do mesmo módulo nunca recebem o mesmo destino: o mais urgente escolhe
 * primeiro. Não entra módulo com um piquete só.
 */
export function moveQueue(mods: readonly ModuleView[], restTarget: number = REST_TARGET_DAYS): PlannedMove[] {
  const out: PlannedMove[] = [];
  for (const m of mods) {
    const n = m.paddocks.length;
    if (n < 2) continue;
    const busy = m.paddocks
      .map((from, i) => ({ from, i }))
      .filter(({ from }) => from.occupants.length > 0 && from.dayOfUse != null)
      .map((x) => ({ ...x, daysUntil: m.module.occupationDays - x.from.dayOfUse! + 1 }))
      .sort((a, b) => a.daysUntil - b.daysUntil);
    const taken = new Set<string>();
    for (const { from, i, daysUntil } of busy) {
      const restOf = (p: PaddockView) => (p.restDays == null ? null : p.restDays + Math.max(0, daysUntil));
      const order = Array.from({ length: n - 1 }, (_, k) => m.paddocks[(i + 1 + k) % n]);
      const free = order.filter((p) => !p.occupants.length && !taken.has(p.paddock.id));
      const to = free[0] ?? null;
      const restAtEntry = to ? restOf(to) : null;
      const shortRest = restAtEntry != null && restAtEntry < restTarget;
      let better: PlannedMove['better'] = null;
      if (shortRest) {
        for (const p of free) {
          const r = restOf(p);
          if (r != null && r > (better?.restAtEntry ?? restAtEntry!)) better = { paddock: p, restAtEntry: r };
        }
      }
      if (to) taken.add(to.paddock.id);
      out.push({
        module: m.module,
        lotIds: from.occupants.map((o) => o.lot.id),
        lotName: from.occupants.map((o) => o.lot.name).join(' e '),
        from,
        to,
        skipped: to ? order.slice(0, order.indexOf(to)).filter((p) => p.occupants.length > 0) : [],
        daysUntil,
        restAtEntry,
        shortRest,
        better,
      });
    }
  }
  return out.sort((a, b) => a.daysUntil - b.daysUntil);
}

/**
 * Descanso que o plano do módulo dá a cada piquete, com um lote rodando: os dias
 * de ocupação dos outros piquetes. É o teto do descanso, mesmo sem atraso.
 */
export function plannedRest(m: Pick<ModuleView, 'module' | 'paddocks'>): number | null {
  return m.paddocks.length > 1 ? (m.paddocks.length - 1) * m.module.occupationDays : null;
}

/** "Amanhã", "Em 3 dias", "Hoje", "Atrasada 2 dias". */
export function whenText(daysUntil: number): string {
  if (daysUntil === 0) return 'Hoje';
  if (daysUntil === 1) return 'Amanhã';
  if (daysUntil > 1) return `Em ${daysUntil} dias`;
  return `Atrasada ${-daysUntil} ${daysUntil === -1 ? 'dia' : 'dias'}`;
}
