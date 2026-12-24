import { exampleKml } from '../kml/exampleKml.fixture';
import { parseKml } from '../kml/parseKml';

// Cópia inventada, no formato que o aplicativo de diagnóstico exporta
// (`JSON.stringify(db)`): coordenadas em [latitude, longitude], rótulos em português.

type Json = Record<string, unknown>;

export interface ExampleCopyOptions {
  /** Momento das anotações. */
  at?: string;
  farmName?: string;
}

/**
 * A fazenda do simulador como sairia do aplicativo: Pasto 01 e 02 degradados e
 * no Módulo 01, Pasto 03 bem formado e no Módulo 02, Pasto 04 com nome trocado
 * e capim escrito à mão, a reserva marcada como não pasto.
 */
export function exampleCopy({ at = '2026-05-10T14:30:15.250Z', farmName = 'Fazenda da Cópia' }: ExampleCopyOptions = {}) {
  const imp = parseKml(exampleKml());
  const flip = (r: readonly (readonly [number, number])[]) => r.map(([lng, lat]) => [lat, lng]);
  const pastures: Json[] = imp.paddocks.map((p, i) => ({
    id: `p${i + 1}`,
    name: p.name,
    folder: `Mapa / ${p.folder ?? 'Pastos'}`,
    outer: flip(p.outer),
    holes: p.holes.map(flip),
    areaHa: p.areaHa,
  }));
  const id = (name: string) => pastures.find((p) => p.name === name)!.id as string;
  const reserva = pastures.find((p) => /reserva/i.test(String(p.name)))!;
  reserva.uso = 'Reserva legal';
  const p4 = pastures.find((p) => p.name === 'Pasto 04')!;
  p4.kmlName = p4.name;
  p4.name = 'Pasto do Açude';
  const none = { cabeca: '', capeta: '', tiririca: '' };
  const farm: Json = {
    id: 'faz1',
    name: farmName,
    importedAt: at,
    pastures,
    lines: [],
    points: imp.waterPoints.map((w) => ({ name: w.name, coords: [w.position[1], w.position[0]] })),
    modulos: [
      { id: 'm1', nome: 'Módulo 01', cor: '#1e88e5' },
      { id: 'm2', nome: 'Módulo 02', cor: '#e53935' },
    ],
    moduloDe: { [id('Pasto 02')]: 'm1', [id('Pasto 01')]: 'm1', [id('Pasto 03')]: 'm2' },
  };
  const diags: Record<string, Json> = {
    [id('Pasto 01')]: { capim: 'Decumbens', capimOutro: '', estado: 'Degradado', folhaLarga: 'Importante', arbustivas: 'Ausente', ind: { ...none, capeta: 'Muito infestado' }, obs: 'cupim no alto', lat: -15.0, lng: -40.0, data: at },
    [id('Pasto 02')]: { capim: 'Decumbens', capimOutro: '', estado: 'Degradado', folhaLarga: '', arbustivas: '', ind: none, obs: '', lat: null, lng: null, data: at },
    [id('Pasto 03')]: { capim: 'Braquiária do brejo', capimOutro: '', estado: 'Bem formado', folhaLarga: 'Ausente', arbustivas: 'Ausente', ind: { cabeca: 'Ausente', capeta: 'Ausente', tiririca: 'Ausente' }, obs: '', data: at },
    [p4.id as string]: { capim: 'Outro', capimOutro: 'Andropogon', estado: 'Falhas pontuais', folhaLarga: 'Moderado', arbustivas: '', ind: none, obs: '', data: at },
  };
  return { version: 1, farms: [farm], diags: { faz1: diags }, currentFarmId: 'faz1', settings: { base: 'sat', tracking: false } };
}

export const copyBytes = (db: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(db));
