import { describe, expect, it } from 'vitest';
import type { Paddock } from '../../data/types';
import { exampleNewFarm } from '../../test/fixtures';
import { exampleKml } from '../kml/exampleKml.fixture';
import { parseKml } from '../kml/parseKml';
import { CopyError, diagnosedCount, looksLikeCopy, readCopy } from './copy';
import { copyBytes, exampleCopy } from './copy.fixture';
import { farmsHere, matchPastures } from './match';

const TODAY = '2026-11-15';
const read = (db: unknown) => readCopy(copyBytes(db), TODAY);
// biome-ignore lint: o teste estraga a cópia de propósito
const broken = (fn: (db: any) => void) => {
  const db = exampleCopy();
  fn(db);
  return db;
};
const pasture = (name: string, db: unknown = exampleCopy()) => read(db)[0].pastures.find((p) => p.name === name)!;

describe('leitura da cópia do diagnóstico', () => {
  it('traz pastos com a área do KML, módulos, capim, bebedouros e o que não é pasto', () => {
    const [f] = read(exampleCopy());
    const kml = parseKml(exampleKml());
    expect(f.name).toBe('Fazenda da Cópia');
    expect(f.pastures.map((p) => p.areaHa)).toEqual(kml.paddocks.map((p) => p.areaHa));
    expect(f.pastures[0].outer).toEqual(kml.paddocks[0].outer);
    expect(f.waterPoints).toEqual(kml.waterPoints);
    expect(f.modules).toEqual([
      { ref: 'm1', name: 'Módulo 01', color: '#1E88E5' },
      { ref: 'm2', name: 'Módulo 02', color: '#E53935' },
    ]);
    expect(f.pastures.filter((p) => p.use).map((p) => p.use)).toEqual(['Reserva legal']);
    expect(f.pastures.find((p) => p.kmlName === 'Pasto 04')).toMatchObject({ name: 'Pasto do Açude', moduleRef: null });
    // Do caminho de pastas fica a última, como na leitura do KML.
    expect(f.pastures[0].folder).not.toContain('/');
    expect(diagnosedCount(f)).toBe(4);
    expect(f.skipped).toEqual({ pastures: 0, diagnoses: 0 });
  });

  it('traduz o diagnóstico; o que não foi marcado fica vazio', () => {
    expect(pasture('Pasto 01')).toMatchObject({
      moduleRef: 'm1',
      diagnosis: {
        date: '2026-05-10',
        at: '2026-05-10T14:30:15.250Z',
        condition: 'degradado',
        species: 'Decumbens',
        weeds: { broadleaf: 'importante', shrubs: 'ausente', cabeca: null, capeta: 'muito_infestado', tiririca: null },
        note: 'cupim no alto',
        position: { lat: -15, lon: -40 },
      },
    });
    expect(pasture('Pasto 02').diagnosis).toMatchObject({ note: null, position: null });
    // Capim "Outro" traz o nome escrito à mão.
    expect(pasture('Pasto do Açude').diagnosis!.species).toBe('Andropogon');
    expect(pasture('Pasto 05').diagnosis).toBeNull();
  });

  it('o dia é o do celular de quem anotou, não o de Londres', () => {
    // 22h30 na Bahia já é o dia seguinte em UTC.
    const late = new Date(2026, 4, 10, 22, 30);
    expect(pasture('Pasto 01', exampleCopy({ at: late.toISOString() })).diagnosis!.date).toBe('2026-05-10');
  });

  it('recusa o que não é cópia, com mensagem que ajuda', () => {
    const fail = (bytes: Uint8Array) => {
      try {
        readCopy(bytes, TODAY);
      } catch (e) {
        expect(e).toBeInstanceOf(CopyError);
        return (e as Error).message;
      }
      return 'leu';
    };
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(fail(enc(''))).toBe('O arquivo está vazio.');
    expect(fail(enc(exampleKml()))).toMatch(/não é uma cópia/);
    expect(fail(enc('{"a":1}'))).toMatch(/não é uma cópia/);
    expect(fail(enc('[1,2]'))).toMatch(/não é uma cópia/);
    expect(fail(copyBytes(exampleCopy()).slice(0, 900))).toMatch(/incompleta ou corrompida/);
    expect(fail(copyBytes({ ...exampleCopy(), farms: [] }))).toMatch(/nenhuma fazenda/);
    expect(fail(new Uint8Array(25 * 1024 * 1024 + 1))).toMatch(/grande demais/);
    expect(looksLikeCopy(enc('\uFEFF  {"farms":[]}'))).toBe(true);
    expect(looksLikeCopy(enc(exampleKml()))).toBe(false);
  });

  it('cópia mexida à mão não derruba a leitura nem inventa dado', () => {
    // Desenho impossível sai; o resto da fazenda entra.
    const f = read(
      broken((db) => {
        db.farms[0].pastures[4].outer = [[999, 0], [0, 0], [1, 1]];
        db.farms[0].pastures[5].outer = [[-15, -40], [-15, -40], [-15, -40]];
        db.farms[0].pastures[6].outer = 'texto';
        db.farms[0].pastures.push(null, 7, { id: 'p1', name: 'repetido', outer: db.farms[0].pastures[0].outer });
      }),
    )[0];
    expect(f.pastures).toHaveLength(10);
    expect(f.skipped.pastures).toBe(6);

    const d = pasture('Pasto 01', broken((db) => {
      Object.assign(db.diags.faz1.p1, { estado: 'Ótimo', folhaLarga: 'EXCESSO', arbustivas: ' importante ', ind: 'x', obs: 'a\u0000b', lat: 'x', lng: 5 });
    })).diagnosis!;
    expect(d).toMatchObject({ condition: null, weeds: { broadleaf: null, shrubs: 'importante', cabeca: null }, note: 'ab', position: null });

    // Relógio errado ou data ausente: o diagnóstico fica de fora e a tela avisa.
    for (const data of ['1970-01-01T00:00:00Z', '2090-01-01T00:00:00Z', '2026-11-16T15:00:00Z', 'ontem', undefined, 12]) {
      const g = read(broken((db) => (db.diags.faz1.p1.data = data)))[0];
      expect(g.pastures[0].diagnosis).toBeNull();
      expect(g.skipped.diagnoses).toBe(1);
    }

    // Nomes de campo herdados do JavaScript não viram dado.
    const proto = read(broken((db) => {
      db.farms[0].id = 'constructor';
      db.farms[0].moduloDe = { p1: '__proto__' };
      db.farms[0].modulos = [{ id: 'x', nome: '', cor: 'red;background:url(//mal)' }];
    }))[0];
    expect(diagnosedCount(proto)).toBe(0);
    expect(proto.pastures[0].moduleRef).toBeNull();
    expect(proto.modules).toEqual([{ ref: 'x', name: 'Módulo 1', color: '#5B8DEF' }]);
  });

  it('corta textos longos e recusa quantidade absurda', () => {
    const long = 'x'.repeat(9000);
    const f = read(broken((db) => {
      db.farms[0].pastures[0].name = long;
      db.diags.faz1.p1.obs = long;
    }))[0];
    expect(f.pastures[0].name).toHaveLength(120);
    expect(f.pastures[0].diagnosis!.note).toHaveLength(2000);
    expect(() => read(broken((db) => (db.farms[0].pastures = Array.from({ length: 2001 }, () => ({})))))).toThrow(/pastos demais/);
    expect(() => read(broken((db) => (db.farms = Array.from({ length: 201 }, () => ({})))))).toThrow(/fazendas demais/);
  });
});

describe('qual piquete é cada pasto da cópia', () => {
  const nf = exampleNewFarm();
  const nameOf = (id: string | null) => nf.paddocks.find((p) => p.id === id)?.name ?? null;

  it('acha pela posição, mesmo com o nome trocado dos dois lados', () => {
    const m = matchPastures(read(exampleCopy())[0], nf.paddocks);
    expect(m.map((x) => [x.pasture.kmlName ?? x.pasture.name, nameOf(x.paddockId)])).toEqual(
      parseKml(exampleKml()).paddocks.map((p) => [p.name, p.name.replace(/^Pasto /, 'P')]),
    );
    expect(new Set(m.map((x) => x.paddockId)).size).toBe(13);
  });

  it('nome igual em outro lugar não casa: P01 existe em toda fazenda', () => {
    const far = nf.paddocks.map((p): Paddock => ({ ...p, geom: { ...p.geom, coordinates: p.geom.coordinates.map((r) => r.map(([x, y]) => [x + 1, y] as [number, number])) } }));
    const farms = read(exampleCopy());
    expect(matchPastures(farms[0], far).every((m) => m.paddockId === null)).toBe(true);
    expect(farmsHere(farms, far)).toEqual([]);
    expect(farmsHere(farms, nf.paddocks)).toHaveLength(1);
  });

  it('contorno refeito à mão ainda casa; pasto que foi dividido em dois, não', () => {
    const copy = read(exampleCopy())[0];
    const p1 = nf.paddocks.find((p) => p.name === 'P01')!;
    const xs = p1.geom.coordinates[0].map((c) => c[0]);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
    const squeeze = (k: number): Paddock => ({ ...p1, areaHa: p1.areaHa * k, geom: { ...p1.geom, coordinates: [p1.geom.coordinates[0].map(([x, y]) => [x0 + (x - x0) * k, y] as [number, number])] } });
    const hit = (k: number) => matchPastures(copy, [squeeze(k)]).filter((m) => m.paddockId).map((m) => m.pasture.name);
    expect(x1).toBeGreaterThan(x0);
    expect(hit(0.93)).toEqual(['Pasto 01']);
    expect(hit(0.5)).toEqual([]);
  });

  it('entre as fazendas da cópia, a que mais bate vem primeiro', () => {
    const db = exampleCopy();
    const other = structuredClone(db.farms[0]) as Record<string, unknown> & { pastures: unknown[] };
    other.id = 'faz2';
    other.name = 'Pedaço';
    other.pastures = other.pastures.slice(0, 2);
    db.farms.unshift(other);
    expect(farmsHere(read(db), nf.paddocks).map((x) => x.farm.name)).toEqual(['Fazenda da Cópia', 'Pedaço']);
  });
});
