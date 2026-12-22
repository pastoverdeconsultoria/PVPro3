import type { ShapeStyle } from '../../components/FarmMap';
import { nf } from '../format';
import type { PaddockView } from './farmView';
import { REST_TARGET_DAYS } from './modules';

// Paleta da marca (CLAUDE.md, Design).
export const MAP_COLORS = {
  occupied: '#C8A951',
  rest0: '#DFE9DB',
  rest10: '#AECBAC',
  rest20: '#6F9F79',
  /** Descanso no alvo de 30 dias ou mais. */
  rest30: '#3F6B4F',
  unknown: '#D2CDC1',
  off: '#F0EEE7',
  /** No mapa por módulo: pasto sem módulo, vazio e ocupado. */
  loose: '#B9BFB8',
  looseOccupied: '#5F6A63',
} as const;

/** Letra sobre piquete claro, letra apagada e a escolha de piquete no Campo e no caderno. */
export const MAP_TEXT = '#16221B';
const MAP_TEXT_OFF = '#5C6B61';
export const PICK_STYLES = {
  chosen: { fill: '#2F4538', text: '#F7F6F2' },
  here: { fill: MAP_COLORS.off, text: MAP_TEXT_OFF, dashed: true },
  other: { fill: MAP_COLORS.rest10, text: MAP_TEXT },
} as const;

/** Quanto sobra da cor do módulo no piquete ocupado: o mesmo tom, mais escuro. */
const OCCUPIED_SHADE = 0.5;

/** Escurece uma cor '#RRGGBB' multiplicando os três canais. */
export function darken(hex: string, keep = OCCUPIED_SHADE): string {
  const channel = (i: number) =>
    Math.round(parseInt(hex.slice(i, i + 2), 16) * keep)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(1)}${channel(3)}${channel(5)}`.toUpperCase();
}

export const MAP_LEGEND: { color: string; label: string }[] = [
  { color: MAP_COLORS.occupied, label: 'Ocupado' },
  { color: MAP_COLORS.rest0, label: 'Descanso 0–9 d' },
  { color: MAP_COLORS.rest10, label: '10–19 d' },
  { color: MAP_COLORS.rest20, label: '20–29 d' },
  { color: MAP_COLORS.rest30, label: '30 d ou mais' },
  { color: MAP_COLORS.unknown, label: 'Sem dado' },
];

/** Uma palavra para a situação do piquete, usada em listas e rótulos. */
export function paddockStatusText(p: PaddockView): string {
  if (p.occupants.length) return `ocupado por ${p.occupants.map((o) => o.lot.name).join(' e ')}`;
  if (p.restDays == null) return 'sem dado de saída';
  return p.restDays === 0 ? 'saiu hoje' : `vazio há ${p.restDays} d`;
}

/** Linhas do piquete vazio: dias de descanso e, havendo, a lotação global do ciclo, como no simulador. */
function emptyLines(p: PaddockView): string[] {
  if (!p.paddock.isGrazing) return [];
  if (p.restDays == null) return ['—', 'sem dado'];
  return [`${p.restDays} d`, p.cycleUaHa != null ? `global ${nf(p.cycleUaHa, 2)}` : 'de descanso'];
}

const occupiedLines = (p: PaddockView) => [nf(p.instantUaHa ?? 0, 2), `UA/ha · dia ${p.dayOfUse}`];

/**
 * Mapa por módulo: cada piquete na cor do módulo; ocupado no mesmo tom, mais
 * escuro, com o boi. Pasto sem módulo fica em cinza, com a mesma regra.
 */
export function moduleStyle(p: PaddockView, moduleColor: string | null): ShapeStyle {
  if (p.occupants.length) {
    return {
      fill: moduleColor ? darken(moduleColor) : MAP_COLORS.looseOccupied,
      text: '#FFFFFF',
      lines: occupiedLines(p),
      cow: true,
    };
  }
  if (!moduleColor && !p.paddock.isGrazing) return { fill: MAP_COLORS.off, text: MAP_TEXT_OFF, dashed: true, lines: [] };
  return { fill: moduleColor ?? MAP_COLORS.loose, text: MAP_TEXT, lines: emptyLines(p) };
}

/** Mapa por descanso: ocupado em dourado, vazio pela idade do descanso. */
export function paddockStyle(p: PaddockView): ShapeStyle {
  if (p.occupants.length) {
    return { fill: MAP_COLORS.occupied, text: MAP_TEXT, lines: occupiedLines(p), cow: true };
  }
  if (!p.paddock.isGrazing) return { fill: MAP_COLORS.off, text: MAP_TEXT_OFF, dashed: true, lines: [] };
  if (p.restDays == null) return { fill: MAP_COLORS.unknown, text: MAP_TEXT, lines: emptyLines(p) };
  // Até 30 dias, o descanso padrão do Lucas: com a última faixa em 14, 15 e 40 dias ficavam iguais.
  if (p.restDays >= REST_TARGET_DAYS) return { fill: MAP_COLORS.rest30, text: '#FFFFFF', lines: emptyLines(p) };
  const fill = p.restDays >= 20 ? MAP_COLORS.rest20 : p.restDays >= 10 ? MAP_COLORS.rest10 : MAP_COLORS.rest0;
  return { fill, text: MAP_TEXT, lines: emptyLines(p) };
}
