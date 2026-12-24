import type { IsoDate } from '../lots/dates';

// Diagnóstico de pastagem anotado no campo pelo aplicativo de diagnóstico da
// Pasto Verde. Os nomes que aparecem na tela são os mesmos de lá.

export type PastureCondition = 'degradado' | 'muito_falhado' | 'falhas_pontuais' | 'bem_formado';
export type WeedLevel = 'ausente' | 'moderado' | 'importante' | 'muito_infestado';
export type WeedKey = 'broadleaf' | 'shrubs' | 'cabeca' | 'capeta' | 'tiririca';

/** Situação de um piquete num dia. Nada é sobrescrito: cada visita é um registro. */
export interface Diagnosis {
  id: string;
  paddockId: string;
  /** Dia da visita. */
  date: IsoDate;
  /** Momento exato da anotação, em ISO. É por ele que a mesma cópia não entra duas vezes. */
  at: string;
  condition: PastureCondition | null;
  /** Capim visto no dia. */
  species: string | null;
  weeds: Record<WeedKey, WeedLevel | null>;
  note: string | null;
  /** Onde a pessoa estava ao anotar. */
  position: { lat: number; lon: number } | null;
}

/** Estados do pasto, do pior para o melhor. */
export const CONDITIONS: readonly { id: PastureCondition; label: string }[] = [
  { id: 'degradado', label: 'Degradado' },
  { id: 'muito_falhado', label: 'Muito falhado' },
  { id: 'falhas_pontuais', label: 'Falhas pontuais' },
  { id: 'bem_formado', label: 'Bem formado' },
];

/** Infestação, da menor para a maior. */
export const WEED_LEVELS: readonly { id: WeedLevel; label: string }[] = [
  { id: 'ausente', label: 'Ausente' },
  { id: 'moderado', label: 'Moderado' },
  { id: 'importante', label: 'Importante' },
  { id: 'muito_infestado', label: 'Muito infestado' },
];

export const WEEDS: readonly { key: WeedKey; label: string }[] = [
  { key: 'broadleaf', label: 'Folha larga' },
  { key: 'shrubs', label: 'Arbustivas' },
  { key: 'cabeca', label: 'Capim-cabeça' },
  { key: 'capeta', label: 'Capim-capeta' },
  { key: 'tiririca', label: 'Tiririca' },
];

export const conditionLabel = (c: PastureCondition | null): string => CONDITIONS.find((x) => x.id === c)?.label ?? 'Sem estado marcado';
export const weedLabel = (l: WeedLevel): string => WEED_LEVELS.find((x) => x.id === l)!.label;
/** Posição na escala: 0 é o pior estado. */
export const conditionRank = (c: PastureCondition): number => CONDITIONS.findIndex((x) => x.id === c);
const weedRank = (l: WeedLevel | null): number => (l ? WEED_LEVELS.findIndex((x) => x.id === l) : -1);

/** Invasoras acima de "Ausente", da mais grave para a mais leve. */
export function presentWeeds(d: Pick<Diagnosis, 'weeds'>): { key: WeedKey; label: string; level: WeedLevel }[] {
  return WEEDS.flatMap((w) => {
    const level = d.weeds[w.key];
    return level && level !== 'ausente' ? [{ ...w, level }] : [];
  }).sort((a, b) => weedRank(b.level) - weedRank(a.level));
}

/**
 * Diagnósticos de um piquete, um por dia, do mais recente para o mais antigo.
 * Duas anotações no mesmo dia são correção da mesma visita: vale a última.
 */
export function visits(list: readonly Diagnosis[], paddockId: string): Diagnosis[] {
  const byDay = new Map<IsoDate, Diagnosis>();
  for (const d of list) {
    if (d.paddockId !== paddockId) continue;
    const seen = byDay.get(d.date);
    if (!seen || d.at > seen.at) byDay.set(d.date, d);
  }
  return [...byDay.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** Último diagnóstico de cada piquete. */
export function latestByPaddock(list: readonly Diagnosis[]): Map<string, Diagnosis> {
  const out = new Map<string, Diagnosis>();
  for (const d of list) {
    const seen = out.get(d.paddockId);
    if (!seen || d.date > seen.date || (d.date === seen.date && d.at > seen.at)) out.set(d.paddockId, d);
  }
  return out;
}
