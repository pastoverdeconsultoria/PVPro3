// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import type { Diagnosis } from '../lib/diagnosis/diagnosis';
import { addUser, as, errorOf, freshDb } from '../test/pg';
import { COLS, diagnosisToPayload, newFarmToArgs, rowToDiagnosis } from './rows';
import type { NewFarm } from './types';

// Diagnósticos de pastagem no banco: quem grava, quem lê, e a mesma cópia não entra duas vezes.

// biome-ignore lint: linhas do banco chegam sem tipo
type R = Record<string, any>;
const uuid = () => crypto.randomUUID();
const square = (lng: number) => ({
  type: 'Polygon' as const,
  coordinates: [[[lng, -15], [lng + 0.01, -15], [lng + 0.01, -14.99], [lng, -14.99], [lng, -15]] as [number, number][]],
});
function newFarm(name: string): NewFarm {
  const farmId = uuid();
  return {
    farm: { id: farmId, name, municipality: null, centroid: null },
    paddocks: ['P01', 'P02'].map((n, i) => ({ id: uuid(), farmId, name: n, folder: null, geom: square(-40 + i * 0.02), areaHa: 50, species: null, isGrazing: true, initialLastExit: null, sort: i })),
    waterPoints: [],
  };
}

let db: PGlite;
const lucas = uuid();
const cliente = uuid();
const estranho = uuid();
let faz: NewFarm;
let outra: NewFarm;

const q = (sql: string, params: unknown[] = []) => db.query<R>(sql, params);
const record = async (farm: NewFarm, list: Diagnosis[]) => Number((await q('select public.record_diagnoses($1, $2::jsonb) as n', [farm.farm.id, JSON.stringify(list.map(diagnosisToPayload))])).rows[0].n);
const live = async (farm: NewFarm) => (await q(`select ${COLS.paddock_diagnoses} from public.paddock_diagnoses where farm_id = $1 and deleted_at is null order by diagnosed_on, id`, [farm.farm.id])).rows.map(rowToDiagnosis);
const diag = (over: Partial<Diagnosis> = {}): Diagnosis => ({
  id: uuid(),
  paddockId: faz.paddocks[0].id,
  date: '2026-05-10',
  at: '2026-05-10T14:30:15.250Z',
  condition: 'muito_falhado',
  species: 'Marandu',
  weeds: { broadleaf: 'moderado', shrubs: null, cabeca: 'ausente', capeta: 'muito_infestado', tiririca: null },
  note: 'cupim no alto',
  position: { lat: -14.995, lon: -39.995 },
  ...over,
});

beforeAll(async () => {
  db = await freshDb();
  await addUser(db, lucas, 'lucas@exemplo.test');
  await addUser(db, cliente, 'cliente@exemplo.test', { admin: false });
  await addUser(db, estranho, 'estranho@exemplo.test');
  faz = newFarm('Fazenda A');
  outra = newFarm('Fazenda B');
  const create = (f: NewFarm) => {
    const a = newFarmToArgs(f);
    return q('select public.create_farm($1::jsonb, $2::jsonb, $3::jsonb)', [JSON.stringify(a.p_farm), JSON.stringify(a.p_paddocks), JSON.stringify(a.p_water_points)]);
  };
  await as(db, lucas, async () => {
    await create(faz);
    await q('select public.add_farm_member($1, $2)', [faz.farm.id, 'cliente@exemplo.test']);
  });
  await as(db, estranho, () => create(outra));
}, 120_000);

describe('diagnósticos de pastagem', () => {
  it('grava a cópia inteira e devolve igual; a mesma cópia outra vez não repete nada', async () => {
    const a = diag();
    const b = diag({ paddockId: faz.paddocks[1].id, at: '2026-05-10T15:00:00.000Z', condition: null, species: null, note: null, position: null, weeds: { broadleaf: null, shrubs: null, cabeca: null, capeta: null, tiririca: null } });
    await as(db, lucas, async () => {
      expect(await record(faz, [a, b])).toBe(2);
      const saved = await live(faz);
      expect(saved).toHaveLength(2);
      expect(saved).toEqual(expect.arrayContaining([a, b]));
      // Reimportar gera ids novos no aparelho: quem segura é o piquete com o momento da anotação.
      expect(await record(faz, [{ ...a, id: uuid() }, { ...b, id: uuid() }])).toBe(0);
      // Nova visita ao mesmo piquete entra ao lado da antiga.
      expect(await record(faz, [{ ...a, id: uuid() }, diag({ date: '2026-11-02', at: '2026-11-02T12:00:00.000Z', condition: 'falhas_pontuais' })])).toBe(1);
      expect((await live(faz)).map((d) => d.condition)).toEqual(expect.arrayContaining(['muito_falhado', null, 'falhas_pontuais']));
      expect((await q('select distinct author from public.paddock_diagnoses')).rows).toEqual([{ author: lucas }]);
    });
  });

  it('o cliente vê e não grava nem apaga; quem não tem vínculo e o anônimo não veem nada', async () => {
    await as(db, cliente, async () => {
      expect((await live(faz)).length).toBe(3);
      expect(await errorOf(() => record(faz, [diag({ at: '2026-06-01T10:00:00.000Z' })]))).toMatch(/row-level security/);
      expect((await q('update public.paddock_diagnoses set deleted_at = now() returning id')).rows).toEqual([]);
    });
    await as(db, estranho, async () => {
      expect(await live(faz)).toEqual([]);
      expect(await errorOf(() => record(faz, [diag({ at: '2026-06-01T10:00:00.000Z' })]))).toMatch(/row-level security/);
    });
    await as(db, null, async () => {
      expect(await errorOf(() => q('select * from public.paddock_diagnoses'))).toMatch(/permission denied/);
      expect(await errorOf(() => record(faz, []))).toMatch(/permission denied/);
    });
  });

  it('recusa piquete de outra fazenda, valor fora da lista e data impossível, sem gravar pela metade', async () => {
    await as(db, lucas, async () => {
      const before = (await live(faz)).length;
      const ok = () => diag({ at: `2026-07-01T10:00:00.${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}Z`, date: '2026-07-01' });
      expect(await errorOf(() => record(faz, [ok(), diag({ paddockId: outra.paddocks[0].id })]))).toMatch(/foreign key/);
      expect(await errorOf(() => record(faz, [ok(), diag({ at: '2026-07-02T10:00:00Z', condition: 'otimo' as never })]))).toMatch(/check constraint/);
      expect(await errorOf(() => record(faz, [ok(), diag({ at: '2026-07-02T10:00:00Z', date: '1998-01-01' })]))).toMatch(/Data antiga demais/);
      expect(await errorOf(() => record(faz, [ok(), diag({ at: '2026-07-02T10:00:00Z', date: '2090-01-01' })]))).toMatch(/depois de hoje/);
      expect(await errorOf(() => record(faz, [ok(), diag({ at: '2026-07-02T10:00:00Z', position: { lat: 200, lon: 0 } })]))).toMatch(/check constraint/);
      expect(await errorOf(() => q("select public.record_diagnoses($1, '{}'::jsonb)", [faz.farm.id]))).toMatch(/Lista de diagnósticos inválida/);
      expect((await live(faz)).length).toBe(before);
    });
  });

  it('apagar é suave; depois de apagar, a mesma cópia pode entrar de novo', async () => {
    await as(db, lucas, async () => {
      const [first] = await live(faz);
      expect((await q('update public.paddock_diagnoses set deleted_at = now() where id = $1 returning id', [first.id])).rows).toHaveLength(1);
      expect((await live(faz)).some((d) => d.id === first.id)).toBe(false);
      expect(await record(faz, [{ ...first, id: uuid() }])).toBe(1);
      expect(await errorOf(() => q('delete from public.paddock_diagnoses'))).toMatch(/permission denied/);
      expect(await errorOf(() => q("update public.paddock_diagnoses set condition = 'bem_formado'"))).toMatch(/permission denied/);
    });
  });
});
