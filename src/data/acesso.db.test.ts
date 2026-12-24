// @vitest-environment node
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { addUser, applyFrom, as, errorOf, freshDb, migrationFiles } from '../test/pg';
import { COLS, eventToPayload, lotToPayload, newFarmToArgs, rainToPayload } from './rows';
import type { Lot, NewFarm } from './types';
import type { LotEvent } from '../lib/lots/types';

// Regras da migração "acesso e diagnóstico": convite, link do caderno, chuva de
// quem lê e limites de data e de peso, num Postgres de verdade.

const MIGRATION = '20261223';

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

/** As operações do app, presas a um banco. */
function api(db: PGlite) {
  const q = (sql: string, params: unknown[] = []) => db.query<R>(sql, params);
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params)).rows[0];
  return {
    q,
    one,
    createFarm: (f: NewFarm) => {
      const a = newFarmToArgs(f);
      return q('select public.create_farm($1::jsonb, $2::jsonb, $3::jsonb)', [JSON.stringify(a.p_farm), JSON.stringify(a.p_paddocks), JSON.stringify(a.p_water_points)]);
    },
    add: async (f: NewFarm, email: string, role = 'viewer') => (await one('select public.add_farm_member($1, $2, $3) as r', [f.farm.id, email, role])).r as string,
    remove: (f: NewFarm, user: string) => q('select public.remove_farm_member($1, $2)', [f.farm.id, user]),
    setRole: (f: NewFarm, user: string, role: string) => q('select public.set_farm_member_role($1, $2, $3)', [f.farm.id, user, role]),
    invites: async (f: NewFarm) => (await q('select email from public.list_farm_invites($1)', [f.farm.id])).rows.map((r) => r.email as string),
    claim: async () => Number((await one('select public.claim_farm_invites() as n')).n),
    role: async (f: NewFarm) => (await one('select public.my_farm_role($1) as r', [f.farm.id])).r as string | null,
    /** Link do caderno como o app lê: null para quem não pode ver. */
    link: async (f: NewFarm) => ((await q('select token from public.farm_links where farm_id = $1', [f.farm.id])).rows[0]?.token ?? null) as string | null,
    notebook: async (token: string | null) => (await one('select public.notebook_context($1) as c', [token])).c as R | null,
    events: (f: NewFarm, events: LotEvent[]) => q('select * from public.record_lot_events($1::jsonb)', [JSON.stringify(events.map((e) => eventToPayload(f.farm.id, e)))]),
    rain: (f: NewFarm, r: { id?: string; date: string; mm: number }, replace = false) =>
      one('select * from public.record_rain($1::jsonb, $2)', [JSON.stringify(rainToPayload(f.farm.id, { id: r.id ?? uuid(), date: r.date, mm: r.mm, note: null })), replace]),
    day: async (n: number) => String((await one(`select to_char((now() at time zone 'America/Bahia')::date + $1::int, 'YYYY-MM-DD') as d`, [n])).d),
  };
}
const invited = async (db: PGlite, id: string, email: string) => addUser(db, id, email, { admin: false });

const lucas = uuid();
let db: PGlite;
let t: ReturnType<typeof api>;

beforeAll(async () => {
  db = await freshDb();
  t = api(db);
  await addUser(db, lucas, 'lucas@exemplo.test');
}, 120_000);

describe('convite', () => {
  it('quem perde o acesso não volta por um convite que ficou aberto', async () => {
    const faz = newFarm('Fazenda A');
    const ana = uuid();
    await as(db, lucas, async () => {
      await t.createFarm(faz);
      expect(await t.add(faz, 'ana@exemplo.test')).toBe('invited');
    });
    // Ela cria a conta mas ainda não abriu o app; o dono dá acesso de novo e depois tira.
    await invited(db, ana, 'ana@exemplo.test');
    await as(db, lucas, async () => {
      expect(await t.add(faz, 'ana@exemplo.test')).toBe('member');
      expect(await t.invites(faz)).toEqual([]);
      await t.remove(faz, ana);
    });
    await as(db, ana, async () => {
      expect(await t.claim()).toBe(0);
      expect(await t.role(faz)).toBeNull();
    });
  });

  it('tirar o acesso cancela o convite do mesmo e-mail', async () => {
    const faz = newFarm('Fazenda B');
    const bia = uuid();
    await as(db, lucas, () => t.createFarm(faz));
    await invited(db, bia, 'Bia@Exemplo.test');
    await as(db, lucas, () => t.add(faz, 'bia@exemplo.test', 'member'));
    // Convite aberto por fora, como os que existiam antes desta migração.
    await db.query("insert into public.farm_invites (farm_id, email, role) values ($1, 'bia@exemplo.test', 'member')", [faz.farm.id]);
    await as(db, lucas, async () => {
      await t.remove(faz, bia);
      expect(await t.invites(faz)).toEqual([]);
    });
    await as(db, bia, async () => {
      expect(await t.claim()).toBe(0);
      expect(await t.role(faz)).toBeNull();
    });
    // Dar acesso de novo continua funcionando.
    await as(db, lucas, () => t.add(faz, 'bia@exemplo.test', 'viewer'));
    await as(db, bia, async () => expect(await t.role(faz)).toBe('viewer'));
  });

  it('o papel dado por último vale: convite antigo não muda acesso que já existe', async () => {
    const faz = newFarm('Fazenda C');
    const caio = uuid();
    await as(db, lucas, async () => {
      await t.createFarm(faz);
      await t.add(faz, 'caio@exemplo.test', 'member');
    });
    await invited(db, caio, 'caio@exemplo.test');
    await as(db, lucas, () => t.add(faz, 'caio@exemplo.test', 'viewer'));
    await db.query("insert into public.farm_invites (farm_id, email, role) values ($1, 'caio@exemplo.test', 'member')", [faz.farm.id]);
    await as(db, caio, async () => {
      expect(await t.claim()).toBe(0);
      expect(await t.role(faz)).toBe('viewer');
    });
  });

  it('o convite normal continua abrindo a fazenda com o papel escolhido', async () => {
    const faz = newFarm('Fazenda D');
    const davi = uuid();
    await as(db, lucas, async () => {
      await t.createFarm(faz);
      await t.add(faz, 'davi@exemplo.test', 'member');
    });
    await invited(db, davi, 'davi@exemplo.test');
    await as(db, davi, async () => {
      expect(await t.claim()).toBe(1);
      expect(await t.role(faz)).toBe('member');
    });
  });
});

describe('link do caderno', () => {
  const colega = uuid();
  const cliente = uuid();
  const estranho = uuid();
  let faz: NewFarm;

  beforeAll(async () => {
    faz = newFarm('Fazenda do Link');
    await invited(db, colega, 'colega@exemplo.test');
    await invited(db, cliente, 'cliente@exemplo.test');
    await invited(db, estranho, 'estranho@exemplo.test');
    await as(db, lucas, async () => {
      await t.createFarm(faz);
      await t.add(faz, 'colega@exemplo.test', 'member');
      await t.add(faz, 'cliente@exemplo.test', 'viewer');
    });
  });

  it('a fazenda nasce com link; só quem tem acesso completo lê', async () => {
    const token = (await as(db, lucas, () => t.link(faz)))!;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await as(db, colega, () => t.link(faz))).toBe(token);
    expect(await as(db, cliente, () => t.link(faz))).toBeNull();
    expect(await as(db, estranho, () => t.link(faz))).toBeNull();
    await as(db, null, async () => {
      expect(await errorOf(() => t.q('select * from public.farm_links'))).toMatch(/permission denied/);
      expect((await t.notebook(token))!.farm_name).toBe('Fazenda do Link');
    });
    // A coluna antiga ficou vazia: versão velha do app abre a lista, só sem o link.
    await as(db, cliente, async () => expect((await t.one('select share_token from public.farms where id = $1', [faz.farm.id])).share_token).toBeNull());
  });

  it('ninguém grava o link direto; quem tem acesso completo troca pela função', async () => {
    const old = (await as(db, lucas, () => t.link(faz)))!;
    await as(db, colega, async () => {
      expect(await errorOf(() => t.q("update public.farm_links set token = 'x'"))).toMatch(/permission denied/);
      expect(await errorOf(() => t.q("insert into public.farm_links (farm_id, token) values ($1, 'x')", [faz.farm.id]))).toMatch(/permission denied/);
      const novo = (await t.one('select public.rotate_share_token($1) as t', [faz.farm.id])).t;
      expect(novo).toMatch(/^[0-9a-f]{64}$/);
      expect(novo).not.toBe(old);
      expect(await t.link(faz)).toBe(novo);
    });
    await as(db, cliente, async () => expect(await errorOf(() => t.q('select public.rotate_share_token($1)', [faz.farm.id]))).toMatch(/não pode trocar o link/));
    await as(db, null, async () => expect(await t.notebook(old)).toBeNull());
  });

  it('muda quando alguém deixa de ter acesso completo, e só nesse caso', async () => {
    const link = () => as(db, lucas, () => t.link(faz));
    const first = (await link())!;

    // Leitor não via o link: tirar o acesso dele não atrapalha a equipe.
    await as(db, lucas, () => t.remove(faz, cliente));
    expect(await link()).toBe(first);
    await as(db, lucas, () => t.add(faz, 'cliente@exemplo.test', 'viewer'));
    // Subir de leitura para completo também não.
    await as(db, lucas, () => t.setRole(faz, cliente, 'member'));
    expect(await link()).toBe(first);

    // De completo para leitura, por qualquer dos dois caminhos.
    await as(db, lucas, () => t.setRole(faz, cliente, 'viewer'));
    const second = (await link())!;
    expect(second).not.toBe(first);
    await as(db, lucas, () => t.setRole(faz, cliente, 'member'));
    await as(db, lucas, () => t.add(faz, 'cliente@exemplo.test', 'viewer'));
    const third = (await link())!;
    expect(third).not.toBe(second);

    // Perdeu o acesso completo de vez.
    await as(db, lucas, () => t.remove(faz, colega));
    const fourth = (await link())!;
    expect(fourth).not.toBe(third);
    await as(db, null, async () => {
      expect(await t.notebook(third)).toBeNull();
      expect((await t.notebook(fourth))!.farm_name).toBe('Fazenda do Link');
    });
    // Tirar de novo quem já saiu não troca o link outra vez.
    await as(db, lucas, () => t.remove(faz, colega));
    expect(await link()).toBe(fourth);
  });
});

describe('chuva de quem só lê', () => {
  const cliente = uuid();
  let faz: NewFarm;
  const deletedAt = async (id: string) => (await db.query<R>('select deleted_at from public.rain_records where id = $1', [id])).rows[0].deleted_at;

  beforeAll(async () => {
    faz = newFarm('Fazenda da Chuva');
    await invited(db, cliente, 'chuva@exemplo.test');
    await as(db, lucas, async () => {
      await t.createFarm(faz);
      await t.add(faz, 'chuva@exemplo.test', 'viewer');
    });
  });

  it('apaga só a leitura que ele mesmo fez; o consultor apaga qualquer uma', async () => {
    const dia = await t.day(-3);
    const doConsultor = (await as(db, lucas, () => t.rain(faz, { date: dia, mm: 10 }))).id;
    const doCliente = (await as(db, cliente, () => t.rain(faz, { date: dia, mm: 5 }))).id;
    const apagar = (id: string) => t.q('update public.rain_records set deleted_at = now() where id = $1 returning id', [id]);
    await as(db, cliente, async () => {
      expect((await apagar(doConsultor)).rows).toEqual([]);
      expect((await apagar(doCliente)).rows).toEqual([{ id: doCliente }]);
    });
    expect(await deletedAt(doConsultor)).toBeNull();
    await as(db, lucas, async () => {
      await t.q('update public.rain_records set deleted_at = null where id = $1', [doCliente]);
      expect((await apagar(doCliente)).rows).toHaveLength(1);
      expect((await apagar(doConsultor)).rows).toHaveLength(1);
    });
  });

  it('não substitui o dia que tem leitura de outra pessoa; o próprio dia, sim', async () => {
    const dia = await t.day(-4);
    const doConsultor = (await as(db, lucas, () => t.rain(faz, { date: dia, mm: 10 }))).id;
    await as(db, cliente, async () => {
      expect(await errorOf(() => t.rain(faz, { date: dia, mm: 1 }, true))).toMatch(/anotada por outra pessoa/);
      // Somar continua valendo.
      expect(Number((await t.rain(faz, { date: dia, mm: 1 })).mm)).toBe(1);
    });
    expect(await deletedAt(doConsultor)).toBeNull();

    const outro = await t.day(-5);
    await as(db, cliente, async () => {
      const antiga = (await t.rain(faz, { date: outro, mm: 3 })).id;
      await t.rain(faz, { date: outro, mm: 7 }, true);
      const vivas = (await t.q('select mm from public.rain_records where rain_date = $1 and farm_id = $2 and deleted_at is null', [outro, faz.farm.id])).rows;
      expect(vivas.map((r) => Number(r.mm))).toEqual([7]);
      expect(antiga).toBeTruthy();
    });
    // O consultor substitui o dia inteiro, de quem for.
    await as(db, lucas, async () => {
      await t.rain(faz, { date: dia, mm: 20 }, true);
      const vivas = (await t.q('select mm from public.rain_records where rain_date = $1 and farm_id = $2 and deleted_at is null', [dia, faz.farm.id])).rows;
      expect(vivas.map((r) => Number(r.mm))).toEqual([20]);
    });
  });

  it('reenviar a mesma leitura (resposta perdida no sinal fraco) não dá erro nem duplica', async () => {
    const dia = await t.day(-6);
    const id = uuid();
    await as(db, cliente, async () => {
      const first = await t.rain(faz, { id, date: dia, mm: 12 }, true);
      const again = await t.rain(faz, { id, date: dia, mm: 12 }, true);
      expect(again.id).toBe(first.id);
      expect(again.deleted_at).toBeNull();
      expect((await t.q('select id from public.rain_records where rain_date = $1 and farm_id = $2', [dia, faz.farm.id])).rows).toHaveLength(1);
    });
  });

  it('id de leitura de outra fazenda não é devolvido', async () => {
    const outra = newFarm('Outra');
    const id = uuid();
    const dia = await t.day(-2);
    await as(db, lucas, async () => {
      await t.createFarm(outra);
      await t.rain(outra, { id, date: dia, mm: 33 });
    });
    await as(db, cliente, async () => expect(await errorOf(() => t.rain(faz, { id, date: dia, mm: 1 }))).toMatch(/Tente de novo/));
  });
});

describe('limites de data e de peso', () => {
  let faz: NewFarm;
  let lote: Lot;

  beforeAll(async () => {
    faz = newFarm('Fazenda dos Limites');
    lote = { id: uuid(), farmId: faz.farm.id, name: 'Lote 1', deletedAt: null };
    await as(db, lucas, async () => {
      await t.createFarm(faz);
      await t.q('select public.create_lot($1::jsonb, $2::jsonb)', [
        JSON.stringify(lotToPayload(lote)),
        JSON.stringify([eventToPayload(faz.farm.id, { id: uuid(), lotId: lote.id, date: '2026-01-10', type: 'inicio', heads: 100, weightKg: 300, category: 'Recria' })]),
      ]);
    });
  });
  const pesagem = (date: string, weightKg = 310): LotEvent => ({ id: uuid(), lotId: lote.id, date, type: 'pesagem', weightKg });

  it('registro do lote: do ano 2000 até amanhã, e peso até 1.500 kg', async () => {
    const amanha = await t.day(1);
    const depois = await t.day(2);
    await as(db, lucas, async () => {
      expect(await errorOf(() => t.events(faz, [pesagem('1999-12-31')]))).toMatch(/Data antiga demais/);
      expect(await errorOf(() => t.events(faz, [pesagem(depois)]))).toMatch(/depois de hoje/);
      for (const d of ['infinity', '-infinity']) expect(await errorOf(() => t.events(faz, [pesagem(d)])), d).toMatch(/Data|depois de hoje/);
      expect(await errorOf(() => t.events(faz, [pesagem('2026-02-01', 1501)]))).toMatch(/Peso acima/);
      // Um dia de folga para o fuso do aparelho.
      expect(await errorOf(() => t.events(faz, [pesagem('2000-01-01'), pesagem(amanha), pesagem('2026-02-01', 1500)]))).toBeNull();
    });
  });

  it('chuva e adubação seguem o mesmo limite de data', async () => {
    const depois = await t.day(2);
    const adubar = (date: string) =>
      t.q('insert into public.fertilizations (id, farm_id, paddock_id, applied_on, n_kg_ha) values ($1, $2, $3, $4, 50)', [uuid(), faz.farm.id, faz.paddocks[0].id, date]);
    await as(db, lucas, async () => {
      expect(await errorOf(() => t.rain(faz, { date: depois, mm: 5 }))).toMatch(/depois de hoje/);
      expect(await errorOf(() => t.rain(faz, { date: '1990-01-01', mm: 5 }))).toMatch(/Data antiga demais/);
      expect(await errorOf(() => adubar(depois))).toMatch(/depois de hoje/);
      expect(await errorOf(() => adubar('1990-01-01'))).toMatch(/Data antiga demais/);
      expect(await errorOf(() => adubar('2026-03-01'))).toBeNull();
    });
  });

  it('registro antigo fora do limite ainda pode ser apagado', async () => {
    // Entrou antes desta migração: o limite só vale para o que chega agora.
    const id = uuid();
    await db.exec('alter table public.lot_events disable trigger lot_events_before_insert');
    await db.query("insert into public.lot_events (id, farm_id, lot_id, event_date, seq, type, weight_kg) values ($1, $2, $3, '9999-01-01', 1, 'pesagem', 9000)", [id, faz.farm.id, lote.id]);
    await db.exec('alter table public.lot_events enable trigger lot_events_before_insert');
    await as(db, lucas, async () => {
      expect((await t.q('update public.lot_events set deleted_at = now() where id = $1 returning id', [id])).rows).toHaveLength(1);
    });
  });
});

describe('banco que já estava em uso', () => {
  it('o app novo vai ao ar antes do arquivo: tudo o que ele lê já existe, menos as duas tabelas novas', async () => {
    const old = await freshDb(MIGRATION);
    const read = (table: string, cols: string) => as(old, lucas, () => errorOf(() => old.query(`select ${cols} from public.${table} limit 1`)));
    const without: string[] = [];
    for (const [table, cols] of Object.entries(COLS)) if ((await read(table, cols)) !== null) without.push(table);
    expect(without.sort()).toEqual(['farm_links', 'paddock_diagnoses']);
    // Enquanto isso o link do caderno vem da coluna antiga.
    expect(await read('farms', 'share_token')).toBeNull();

    await applyFrom(old, MIGRATION);
    for (const [table, cols] of Object.entries(COLS)) expect(await read(table, cols), table).toBeNull();
    await old.close();
  }, 120_000);

  it('a migração mantém o link da equipe, fecha convite vencido e não mexe no resto', async () => {
    const old = await freshDb(MIGRATION);
    const o = api(old);
    const dono = uuid();
    const saiu = uuid();
    const leitor = uuid();
    const novato = uuid();
    await addUser(old, dono, 'dono@exemplo.test');
    await invited(old, saiu, 'saiu@exemplo.test');
    await invited(old, leitor, 'leitor@exemplo.test');
    const faz = newFarm('Antiga');
    const outra = newFarm('Outra antiga');
    await as(old, dono, async () => {
      await o.createFarm(faz);
      await o.createFarm(outra);
      await o.add(faz, 'saiu@exemplo.test', 'member');
      await o.add(faz, 'leitor@exemplo.test', 'viewer');
      await o.remove(faz, saiu);
      // Convites de gente que ainda não criou conta: continuam valendo.
      expect(await o.add(faz, 'novato@exemplo.test', 'member')).toBe('invited');
    });
    // Convites esquecidos de quem já teve ou tem vínculo.
    for (const email of ['saiu@exemplo.test', 'leitor@exemplo.test']) await old.query("insert into public.farm_invites (farm_id, email, role) values ($1, $2, 'member')", [faz.farm.id, email]);
    const token = (await old.query<R>('select share_token from public.farms where id = $1', [faz.farm.id])).rows[0].share_token as string;
    const tokenOutra = (await old.query<R>('select share_token from public.farms where id = $1', [outra.farm.id])).rows[0].share_token as string;

    await applyFrom(old, MIGRATION);

    // O link que a equipe já usa continua funcionando.
    await as(old, null, async () => {
      expect((await o.notebook(token))!.farm_name).toBe('Antiga');
      expect((await o.notebook(tokenOutra))!.farm_name).toBe('Outra antiga');
    });
    await as(old, dono, async () => {
      expect(await o.link(faz)).toBe(token);
      expect(await o.invites(faz)).toEqual(['novato@exemplo.test']);
    });
    await as(old, saiu, async () => {
      expect(await o.claim()).toBe(0);
      expect(await o.role(faz)).toBeNull();
    });
    await as(old, leitor, async () => {
      expect(await o.claim()).toBe(0);
      expect(await o.role(faz)).toBe('viewer');
      expect(await o.link(faz)).toBeNull();
      expect((await o.q('select share_token from public.farms')).rows).toEqual([{ share_token: null }]);
    });
    await invited(old, novato, 'novato@exemplo.test');
    await as(old, novato, async () => expect(await o.claim()).toBe(1));

    // O link herdado podia ser lido por qualquer papel: sair como leitor também troca.
    await as(old, dono, async () => {
      await o.remove(faz, leitor);
      expect(await o.link(faz)).not.toBe(token);
      expect(await o.link(outra)).toBe(tokenOutra);
    });
    await old.close();
  }, 120_000);

  it('o arquivo entregue ao Lucas é a migração inteira; confirma no fim, e rodar de novo não estraga nada', async () => {
    const text = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    const file = text('supabase/pendentes.sql');
    expect(file).toContain(text(`supabase/migrations/${migrationFiles().find((f) => f.startsWith(MIGRATION))}`).trim());

    const twice = await freshDb(MIGRATION);
    const o = api(twice);
    const dono = uuid();
    await addUser(twice, dono, 'dono@exemplo.test');
    const faz = newFarm('Fazenda');
    await as(twice, dono, () => o.createFarm(faz));
    expect((await twice.exec(file)).at(-1)!.rows).toEqual([{ resultado: 'Banco pronto', fazendas_com_link: 1 }]);
    const token = await as(twice, dono, () => o.link(faz));
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    // De novo, como quem clicou em Run duas vezes.
    expect(await errorOf(() => twice.exec(file))).toMatch(/already exists/);
    expect(await as(twice, dono, () => o.link(faz))).toBe(token);
    await as(twice, null, async () => expect((await o.notebook(token))!.farm_name).toBe('Fazenda'));
    await twice.close();
  }, 120_000);
});
