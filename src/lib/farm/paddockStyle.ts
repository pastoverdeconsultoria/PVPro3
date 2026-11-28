import type { ShapeStyle } from '../../components/FarmMap';
import { nf } from '../format';
import type { PaddockView } from './farmView';

// Paleta do simulador (CLAUDE.md, Design).
export const MAP_COLORS = {
  occupied: '#C6F24E',
  rest0: '#1E3A2B',
  rest7: '#2F6B4A',
  rest14: '#5DB383',
  unknown: '#3A433E',
  off: '#18211C',
  /** No mapa por módulo: pasto sem módulo, vazio e ocupado. */
  loose: '#7C8A81',
  looseOccupied: '#424B45',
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
  { color: MAP_COLORS.rest0, label: 'Descanso 0–6 d' },
  { color: MAP_COLORS.rest7, label: '7–13 d' },
  { color: MAP_COLORS.rest14, label: '14 d ou mais' },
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
  if (!moduleColor && !p.paddock.isGrazing) return { fill: MAP_COLORS.off, text: '#9DB0A3', dashed: true, lines: [] };
  return { fill: moduleColor ?? MAP_COLORS.loose, text: '#0B120E', lines: emptyLines(p) };
}

/** Mapa por descanso: ocupado em verde-limão, vazio pela idade do descanso. */
export function paddockStyle(p: PaddockView): ShapeStyle {
  if (p.occupants.length) {
    return { fill: MAP_COLORS.occupied, text: '#0B120E', lines: occupiedLines(p), cow: true };
  }
  if (!p.paddock.isGrazing) return { fill: MAP_COLORS.off, text: '#9DB0A3', dashed: true, lines: [] };
  if (p.restDays == null) return { fill: MAP_COLORS.unknown, text: '#EEF3EC', lines: emptyLines(p) };
  const fill = p.restDays >= 14 ? MAP_COLORS.rest14 : p.restDays >= 7 ? MAP_COLORS.rest7 : MAP_COLORS.rest0;
  return { fill, text: p.restDays >= 14 ? '#0B120E' : '#EEF3EC', lines: emptyLines(p) };
}
