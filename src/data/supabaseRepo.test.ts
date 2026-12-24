import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Diagnosis } from '../lib/diagnosis/diagnosis';
import { createSupabaseClient, createSupabaseRepo } from './supabaseRepo';
import type { RepoError } from './types';

// O app novo vai ao ar antes de o SQL novo ser rodado. Estes testes trocam a
// rede por respostas iguais às do Supabase, com e sem as tabelas novas.

type Call = { method: string; table: string; query: URLSearchParams; body: unknown };
let calls: Call[];
/** Resposta por tabela ou função. Sem resposta combinada, devolve lista vazia. */
let answers: Record<string, (c: Call) => { status?: number; json: unknown }>;

const missing = (name: string) => ({ status: 404, json: { code: 'PGRST205', message: `Could not find the table 'public.${name}' in the schema cache` } });
const FARM = { id: 'f1', name: 'Fazenda A', municipality: null, centroid_lat: null, centroid_lon: null };
const repo = () => createSupabaseRepo(createSupabaseClient('https://exemplo.supabase.co', 'chave-publica'));

beforeEach(() => {
  localStorage.clear();
  calls = [];
  answers = {
    // `maybeSingle` pede a lista e fica com a primeira linha.
    farms: () => ({ json: [FARM] }),
    'rpc/my_farm_role': () => ({ json: 'owner' }),
  };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const table = url.pathname.replace('/rest/v1/', '');
    const call: Call = { method: init?.method ?? 'GET', table, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const { status = 200, json } = answers[table]?.(call) ?? { json: [] };
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const diag = (i: number): Diagnosis => ({
  id: `d${i}`, paddockId: 'p1', date: '2026-05-10', at: '2026-05-10T10:00:00.000Z', condition: 'degradado', species: null,
  weeds: { broadleaf: null, shrubs: null, cabeca: null, capeta: null, tiririca: null }, note: null, position: null,
});

describe('app novo com o banco antigo (SQL de dezembro ainda não rodado)', () => {
  beforeEach(() => {
    answers.farm_links = () => missing('farm_links');
    answers.paddock_diagnoses = () => missing('paddock_diagnoses');
    answers.farms = (c) => ({ json: [c.query.get('select')?.includes('share_token') ? { share_token: 'a'.repeat(64) } : FARM] });
  });

  it('a fazenda abre, o link do caderno continua aparecendo e os diagnósticos ficam desligados', async () => {
    const d = await repo().loadFarm('f1');
    expect(d.farm).toMatchObject({ name: 'Fazenda A', shareToken: 'a'.repeat(64) });
    expect(d.diagnoses).toEqual([]);
    expect(d.diagnosesReady).toBe(false);
    expect(d.notebookReady).toBe(true);
  });

  it('gravar diagnóstico avisa que falta preparar o banco', async () => {
    answers['rpc/record_diagnoses'] = () => ({ status: 404, json: { code: 'PGRST202', message: 'Could not find the function public.record_diagnoses' } });
    const e = await repo().recordDiagnoses('f1', [diag(1)]).catch((x: RepoError) => x);
    expect(e).toMatchObject({ schemaMissing: true, offline: false });
    expect((e as RepoError).message).toMatch(/O banco ainda não foi preparado/);
  });
});

describe('app novo com o banco novo', () => {
  it('lê o link da tabela separada e nunca pede o link junto com a fazenda', async () => {
    answers.farm_links = () => ({ json: [{ farm_id: 'f1', token: 'b'.repeat(64) }] });
    answers.paddock_diagnoses = () => ({ json: [{ id: 'd1', paddock_id: 'p1', diagnosed_on: '2026-05-10', diagnosed_at: '2026-05-10T10:00:00+00:00', condition: 'degradado', species: 'Marandu', broadleaf: 'moderado', shrubs: null, cabeca: null, capeta: null, tiririca: null, note: null, lat: -15.1, lon: -40.2 }] });
    const d = await repo().loadFarm('f1');
    expect(d.farm.shareToken).toBe('b'.repeat(64));
    expect(d.diagnosesReady).toBe(true);
    expect(d.diagnoses).toEqual([{ ...diag(1), species: 'Marandu', weeds: { ...diag(1).weeds, broadleaf: 'moderado' }, position: { lat: -15.1, lon: -40.2 } }]);
    for (const c of calls.filter((x) => x.table === 'farms')) expect(c.query.get('select')).not.toContain('share_token');
  });

  it('quem tem só leitura fica sem o link, mesmo que o servidor mande', async () => {
    answers['rpc/my_farm_role'] = () => ({ json: 'viewer' });
    answers.farm_links = () => ({ json: [{ farm_id: 'f1', token: 'b'.repeat(64) }] });
    expect((await repo().loadFarm('f1')).farm.shareToken).toBeNull();
  });

  it('alteração que o banco ignorou vira erro na tela, não "apagado"', async () => {
    answers.rain_records = () => ({ json: [] });
    await expect(repo().setRainDeleted('r1', '2026-12-01T00:00:00Z')).rejects.toThrow('Esse registro foi feito por outra pessoa');
    answers.rain_records = () => ({ json: [{ id: 'r1' }] });
    await expect(repo().setRainDeleted('r1', '2026-12-01T00:00:00Z')).resolves.toBeUndefined();
    answers.lot_events = () => ({ json: [{ id: 'e1' }] });
    await expect(repo().setEventsDeleted(['e1', 'e2'], '2026-12-01T00:00:00Z')).rejects.toThrow('Esse registro foi feito por outra pessoa');
  });

  it('apagar muitos diagnósticos vai em partes de 100', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `d${i}`);
    answers.paddock_diagnoses = (c) => ({ json: c.query.get('id')!.replace(/^in\.\(|\)$/g, '').split(',').map((id) => ({ id })) });
    await repo().setDiagnosesDeleted(ids, null);
    expect(calls.map((c) => [c.method, c.query.get('id')!.split(',').length])).toEqual([['PATCH', 100], ['PATCH', 100], ['PATCH', 50]]);
  });
});
