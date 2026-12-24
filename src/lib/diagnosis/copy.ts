import { EARLIEST_DATE, todayLocal } from '../lots/dates';
import { polygonAreaHa, type LngLat } from '../geo';
import { cleanRing, type ImportedWaterPoint } from '../kml/parseKml';
import { decodeText, MAX_FILE_BYTES } from '../kml/readKml';
import { MODULE_COLORS } from '../farm/modules';
import { CONDITIONS, WEED_LEVELS, type Diagnosis, type PastureCondition, type WeedLevel } from './diagnosis';

// Leitura da cópia (.json) que o aplicativo de diagnóstico exporta. O arquivo vem
// de fora: nada dele entra sem conferir tipo, intervalo e tamanho. Valor que não
// se reconhece vira "não marcado", nunca um palpite.

/** Erro de leitura da cópia, com mensagem pronta para a tela. */
export class CopyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CopyError';
  }
}

export interface CopyModule {
  ref: string;
  name: string;
  color: string;
}

export interface CopyPasture {
  /** Identidade dentro da cópia. */
  ref: string;
  name: string;
  /** Nome no mapa, quando foi trocado no aplicativo de diagnóstico. */
  kmlName: string | null;
  folder: string | null;
  outer: LngLat[];
  holes: LngLat[][];
  areaHa: number;
  /** Motivo de não ser pasto (mata, sede, represa…), ou null. */
  use: string | null;
  moduleRef: string | null;
  diagnosis: Omit<Diagnosis, 'id' | 'paddockId'> | null;
}

export interface CopyFarm {
  ref: string;
  name: string;
  pastures: CopyPasture[];
  modules: CopyModule[];
  waterPoints: ImportedWaterPoint[];
  /** O que a cópia tinha e não deu para usar, para a tela poder avisar. */
  skipped: { pastures: number; diagnoses: number };
}

const NOT_A_COPY = 'Este arquivo não é uma cópia do PV Diagnóstico.';
const MAX_FARMS = 200;
const MAX_PASTURES = 2000;
const MAX_NOTE = 2000;
const MAX_NAME = 120;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  // Caractere de controle não aparece na tela e o banco recusa o nulo.
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return clean ? clean.slice(0, max).trim() : null;
};
const line = (v: unknown, max: number): string | null => text(typeof v === 'string' ? v.replace(/\s+/g, ' ') : v, max);
/** Campo de um objeto da cópia, sem alcançar o que é herdado (`constructor`, `__proto__`). */
const field = (o: unknown, key: string): unknown => (isObject(o) && Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined);

/** Compara sem acento, caixa nem espaço sobrando. */
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const byLabel = <T extends string>(options: readonly { id: T; label: string }[], v: unknown): T | null =>
  typeof v === 'string' ? options.find((o) => plain(o.label) === plain(v))?.id ?? null : null;

/** A cópia guarda [latitude, longitude]; aqui e no KML é [longitude, latitude]. */
function point(v: unknown): LngLat | null {
  const [lat, lng] = list(v);
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lng, lat] : null;
}

function ring(v: unknown): LngLat[] | null {
  const points = list(v).map(point);
  if (points.some((p) => !p)) return null;
  const clean = cleanRing(points as LngLat[]);
  return clean.length >= 3 ? clean : null;
}

function readDiagnosis(v: unknown, today: string): CopyPasture['diagnosis'] | 'invalido' {
  if (!isObject(v)) return null;
  const weeds = v.ind;
  const level = (x: unknown): WeedLevel | null => byLabel(WEED_LEVELS, x);
  const species = line(v.capim, MAX_NAME);
  const out = {
    condition: byLabel<PastureCondition>(CONDITIONS, v.estado),
    species: species === 'Outro' ? line(v.capimOutro, MAX_NAME) ?? species : species,
    weeds: {
      broadleaf: level(v.folhaLarga),
      shrubs: level(v.arbustivas),
      cabeca: level(field(weeds, 'cabeca')),
      capeta: level(field(weeds, 'capeta')),
      tiririca: level(field(weeds, 'tiririca')),
    },
    note: text(v.obs, MAX_NOTE),
  };
  if (!out.condition && !out.species && !out.note && Object.values(out.weeds).every((w) => !w)) return null;

  const at = typeof v.data === 'string' ? new Date(v.data) : null;
  if (!at || Number.isNaN(at.getTime())) return 'invalido';
  const date = todayLocal(at);
  // Relógio do celular errado: sem data confiável não há antes e depois.
  if (date < EARLIEST_DATE || date > today) return 'invalido';
  const position = point([v.lat, v.lng]);
  return { ...out, date, at: at.toISOString(), position: position ? { lat: position[1], lon: position[0] } : null };
}

function readFarm(v: unknown, diags: unknown, today: string): CopyFarm | null {
  if (!isObject(v)) return null;
  const ref = typeof v.id === 'string' ? v.id : '';
  const pastures = list(v.pastures);
  if (pastures.length > MAX_PASTURES) throw new CopyError(`Cópia com pastos demais (mais de ${MAX_PASTURES}) numa fazenda.`);

  const modules: CopyModule[] = [];
  for (const m of list(v.modulos).slice(0, MAX_PASTURES)) {
    if (!isObject(m) || typeof m.id !== 'string' || modules.some((x) => x.ref === m.id)) continue;
    const color = typeof m.cor === 'string' && /^#[0-9a-f]{6}$/i.test(m.cor) ? m.cor.toUpperCase() : MODULE_COLORS[modules.length % MODULE_COLORS.length];
    modules.push({ ref: m.id, name: line(m.nome, MAX_NAME) ?? `Módulo ${modules.length + 1}`, color });
  }

  const farm: CopyFarm = { ref, name: line(v.name, MAX_NAME) ?? '', pastures: [], modules, waterPoints: [], skipped: { pastures: 0, diagnoses: 0 } };
  const ofFarm = field(diags, ref);
  for (const p of pastures) {
    const id = field(p, 'id');
    const outer = ring(field(p, 'outer'));
    const holes = list(field(p, 'holes')).map(ring);
    const areaHa = outer ? polygonAreaHa(outer, holes.filter((h): h is LngLat[] => !!h)) : 0;
    if (!isObject(p) || typeof id !== 'string' || !outer || areaHa <= 0 || farm.pastures.some((x) => x.ref === id)) {
      farm.skipped.pastures++;
      continue;
    }
    const use = line(p.uso, MAX_NAME);
    let diagnosis = use ? null : readDiagnosis(field(ofFarm, id), today);
    if (diagnosis === 'invalido') {
      farm.skipped.diagnoses++;
      diagnosis = null;
    }
    const moduleRef = field(v.moduloDe, id);
    farm.pastures.push({
      ref: id,
      name: line(p.name, MAX_NAME) ?? `Pasto ${farm.pastures.length + 1}`,
      kmlName: line(p.kmlName, MAX_NAME),
      // A cópia guarda o caminho inteiro das pastas; aqui vale a última, como na leitura do KML.
      folder: line(typeof p.folder === 'string' ? p.folder.split(' / ').pop() : null, MAX_NAME),
      outer,
      holes: holes.filter((h): h is LngLat[] => !!h),
      areaHa,
      use,
      moduleRef: !use && typeof moduleRef === 'string' && modules.some((m) => m.ref === moduleRef) ? moduleRef : null,
      diagnosis,
    });
  }
  for (const w of list(v.points).slice(0, MAX_PASTURES)) {
    const position = point(field(w, 'coords'));
    if (position) farm.waterPoints.push({ name: line(field(w, 'name'), MAX_NAME) ?? '', position });
  }
  return farm;
}

/** O arquivo parece uma cópia (JSON), e não um mapa? Decide pelo conteúdo: no celular a extensão às vezes se perde. */
export function looksLikeCopy(data: ArrayBuffer | Uint8Array): boolean {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return /^\s*[{[]/.test(decodeText(bytes.subarray(0, 64)));
}

/** Lê os bytes da cópia. Devolve só as fazendas que têm pelo menos um desenho aproveitável. */
export function readCopy(data: ArrayBuffer | Uint8Array, today: string = todayLocal()): CopyFarm[] {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (!bytes.length) throw new CopyError('O arquivo está vazio.');
  if (bytes.length > MAX_FILE_BYTES) throw new CopyError('Arquivo grande demais (mais de 25 MB).');
  if (!looksLikeCopy(bytes)) throw new CopyError(NOT_A_COPY);
  let db: unknown;
  try {
    db = JSON.parse(decodeText(bytes));
  } catch {
    throw new CopyError('A cópia está incompleta ou corrompida. Exporte de novo pelo PV Diagnóstico.');
  }
  if (!isObject(db) || !Array.isArray(db.farms) || !isObject(db.diags)) throw new CopyError(NOT_A_COPY);
  if (db.farms.length > MAX_FARMS) throw new CopyError(`Cópia com fazendas demais (mais de ${MAX_FARMS}).`);
  const farms = db.farms.map((f) => readFarm(f, (db as Json).diags, today)).filter((f): f is CopyFarm => !!f && f.pastures.length > 0);
  if (!farms.length) throw new CopyError('A cópia não tem nenhuma fazenda com pastos desenhados.');
  return farms;
}

/** Quantos pastos da fazenda vieram com diagnóstico. */
export const diagnosedCount = (f: CopyFarm): number => f.pastures.filter((p) => p.diagnosis).length;
