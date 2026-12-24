import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryBackend, type MemoryBackend } from '../data/memoryRepo';
import { OFFLINE_MESSAGE, RepoError, type NewFarm, type Repo } from '../data/types';
import type { Diagnosis } from '../lib/diagnosis/diagnosis';
import { rainOn } from '../lib/farm/rain';
import { exampleNewFarm, NOW } from '../test/fixtures';
import { createAppStore, type AppStore } from './store';

// O que o app faz com as regras de acesso do banco: link do caderno que muda,
// cópias no aparelho, chuva de quem só lê, datas e reenvio.

let be: MemoryBackend;
let store: AppStore;
let nf: NewFarm;

const s = () => store.getState();
const pid = (name: string) => nf.paddocks.find((p) => p.name === name)!.id;
const lotId = (name: string) => s().data!.lots.find((l) => l.name === name)!.id;
const newStore = (repo: Repo = be.repo) => createAppStore({ repo, auth: be.auth, now: NOW });
/** Entra com outra conta num aparelho com o app aberto do zero. */
const enter = async (email: string, repo?: Repo) => {
  await be.signInAs(email);
  store = newStore(repo);
  await s().init();
  await vi.waitFor(() => expect(s().data).not.toBeNull());
};
const offline = () => new RepoError(OFFLINE_MESSAGE, true);
const copies = () => Object.keys(localStorage).filter((k) => k.includes(':farm:'));

beforeEach(async () => {
  localStorage.clear();
  be = createMemoryBackend();
  await be.signInAs('bruno@exemplo.test');
  await be.signInAs('ana@exemplo.test');
  store = newStore();
  await s().init();
  nf = exampleNewFarm();
  await s().createFarm(nf);
  await s().createLot({ name: 'Lote 1', date: '2026-10-01', heads: 90, weightKg: 450, category: 'Vacas', weighed: false });
});

describe('link do caderno', () => {
  it('muda quando alguém perde o acesso completo, e o app avisa; dar acesso não muda', async () => {
    await s().openFarm(nf.farm.id);
    const first = s().data!.farm.shareToken!;
    expect(first).toMatch(/^[0-9a-f]{64}$/);

    await s().addMember('bruno@exemplo.test', 'member');
    expect(s().data!.farm.shareToken).toBe(first);
    expect(s().linkChanged).toBe(false);

    const bruno = s().members!.find((m) => m.email === 'bruno@exemplo.test')!.userId;
    await s().setMemberRole(bruno, 'viewer');
    const second = s().data!.farm.shareToken!;
    expect(second).not.toBe(first);
    expect(s().linkChanged).toBe(true);
    // O link antigo não abre mais nada; o novo abre.
    expect(await be.notebook.context(first)).toBeNull();
    expect((await be.notebook.context(second))!.farmName).toBe(nf.farm.name);

    // Quem já era só leitura nunca viu o link: sair não muda nada.
    s().dismissLinkChanged();
    await s().removeMember(bruno);
    expect(s().data!.farm.shareToken).toBe(second);
    expect(s().linkChanged).toBe(false);
  });

  it('quem tem só leitura não recebe o link, nem na cópia do aparelho', async () => {
    await s().addMember('bruno@exemplo.test', 'viewer');
    const token = s().data!.farm.shareToken!;
    await s().signOut();
    await enter('bruno@exemplo.test');
    expect(s().data!.farm.shareToken).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain(token);
  });
});

describe('acesso retirado', () => {
  it('a cópia da fazenda sai do aparelho; a fila de registros não enviados fica', async () => {
    await s().addMember('bruno@exemplo.test', 'viewer');
    const bruno = (await be.repo.listMembers(nf.farm.id)).find((m) => m.email === 'bruno@exemplo.test')!.userId;
    await s().signOut();
    await enter('bruno@exemplo.test');
    expect(copies()).toHaveLength(1);
    be.setOffline(true);
    await s().addRain({ date: '2026-11-10', mm: 12 }, 'somar');
    be.setOffline(false);
    expect(s().outbox).toHaveLength(1);

    await be.signInAs('ana@exemplo.test');
    await be.repo.removeMember(nf.farm.id, bruno);
    await be.signInAs('bruno@exemplo.test');
    store = newStore();
    await s().init();
    await vi.waitFor(() => expect(s().farmsReady && s().farmId === null).toBe(true));
    await vi.waitFor(() => expect(copies()).toEqual([]));
    expect(Object.keys(localStorage).filter((k) => k.includes(':outbox:'))).toHaveLength(1);
  });

  it('convite antigo não devolve o acesso de quem foi tirado', async () => {
    be.restrictTo(['ana@exemplo.test']);
    expect(await s().addMember('carla@exemplo.test', 'member')).toEqual({ ok: true, value: 'invited' });
    const carla = await be.signInAs('carla@exemplo.test');
    await be.signInAs('ana@exemplo.test');
    // A conta apareceu e o dono deu o acesso direto, só de leitura; depois tirou.
    await s().addMember('carla@exemplo.test', 'viewer');
    await s().removeMember(carla.id);
    await be.signInAs('carla@exemplo.test');
    expect(await be.repo.claimInvites()).toBe(0);
    expect(await be.repo.listFarms()).toEqual([]);
  });
});

describe('chuva de quem tem leitura + campo', () => {
  beforeEach(async () => {
    await s().addRain({ date: '2026-11-10', mm: 40 }, 'somar');
    await s().addMember('bruno@exemplo.test', 'viewer');
    await s().signOut();
    await enter('bruno@exemplo.test');
  });
  const onServer = async () => (await be.repo.loadFarm(nf.farm.id)).rain;

  it('soma a leitura dele e não apaga nem troca a do consultor, com ou sem sinal', async () => {
    const refusal = 'Nesse dia já há chuva anotada por outra pessoa. Some a sua leitura ou peça ao consultor para corrigir.';
    expect(await s().addRain({ date: '2026-11-10', mm: 5 }, 'substituir')).toEqual({ ok: false, error: refusal });
    be.setOffline(true);
    expect(await s().addRain({ date: '2026-11-10', mm: 5 }, 'substituir')).toEqual({ ok: false, error: refusal });
    expect(s().outbox).toEqual([]);
    be.setOffline(false);

    expect((await s().addRain({ date: '2026-11-10', mm: 5 }, 'somar')).ok).toBe(true);
    const doConsultor = s().data!.rain.find((r) => r.mm === 40)!;
    expect(await s().removeRain(doConsultor.id)).toEqual({ ok: false, error: 'Esse registro foi feito por outra pessoa. Só quem registrou, ou o consultor, pode mexer nele.' });
    expect(rainOn(await onServer(), '2026-11-10')).toBe(45);
    // A dele, pode.
    expect((await s().removeRain(s().data!.rain.find((r) => r.mm === 5)!.id)).ok).toBe(true);
    expect(rainOn(await onServer(), '2026-11-10')).toBe(40);
  });

  it('a leitura guardada sem sinal já é dele: dá para trocar antes de enviar', async () => {
    be.setOffline(true);
    await s().addRain({ date: '2026-11-12', mm: 5 }, 'somar');
    expect((await s().addRain({ date: '2026-11-12', mm: 8 }, 'substituir')).ok).toBe(true);
    be.setOffline(false);
    await s().flushOutbox();
    expect(s().outbox).toEqual([]);
    expect(s().outboxError).toBeNull();
    expect(rainOn(await onServer(), '2026-11-12')).toBe(8);
  });

  it('se o servidor recusar a troca feita sem sinal, a leitura do consultor volta para a tela', async () => {
    // O consultor anotou depois que este aparelho ficou sem sinal: aqui a tela ainda não sabe.
    be.setOffline(true);
    await s().addRain({ date: '2026-11-12', mm: 5 }, 'substituir');
    be.setOffline(false);
    await be.signInAs('ana@exemplo.test');
    await be.repo.recordRain(nf.farm.id, { id: crypto.randomUUID(), date: '2026-11-12', mm: 22, note: null }, { replace: false });
    await be.signInAs('bruno@exemplo.test');
    await vi.waitFor(() => expect(s().data).not.toBeNull());
    await s().flushOutbox();
    await vi.waitFor(() => expect(s().outbox).toEqual([]));
    await vi.waitFor(() => expect(rainOn(s().data!.rain, '2026-11-12')).toBe(22));
  });
});

describe('reenvio e leitura cruzada', () => {
  it('chuva gravada com a resposta perdida é reenviada sem duplicar nem dar erro', async () => {
    let lost = true;
    const repo: Repo = {
      ...be.repo,
      async recordRain(...args) {
        const out = await be.repo.recordRain(...args);
        if (lost) throw offline();
        return out;
      },
    };
    await enter('ana@exemplo.test', repo);
    expect((await s().addRain({ date: '2026-11-10', mm: 30 }, 'somar')).ok).toBe(true);
    expect(s().outbox).toHaveLength(1);
    lost = false;
    await s().flushOutbox();
    expect(s().outbox).toEqual([]);
    expect(s().outboxError).toBeNull();
    expect((await be.repo.loadFarm(nf.farm.id)).rain.map((r) => r.mm)).toEqual([30]);
  });

  it('gravação feita enquanto a fazenda está sendo lida não some da tela', async () => {
    let release: (() => void) | null = null;
    const repo: Repo = {
      ...be.repo,
      async loadFarm(id) {
        const old = await be.repo.loadFarm(id);
        // A primeira resposta demora: sai do servidor antes da gravação e chega depois dela.
        if (!release) await new Promise<void>((r) => (release = r));
        return old;
      },
    };
    await be.signInAs('ana@exemplo.test');
    store = newStore(repo);
    await s().init();
    await vi.waitFor(() => expect(release).not.toBeNull());
    expect(s().data).not.toBeNull();
    expect((await s().addRain({ date: '2026-11-10', mm: 30 }, 'somar')).ok).toBe(true);
    release!();
    await vi.waitFor(() => expect(s().loading).toBe(false));
    expect(rainOn(s().data!.rain, '2026-11-10')).toBe(30);
  });
});

describe('data com o ano errado', () => {
  it('é recusada em todo registro, antes de ir ao servidor', async () => {
    const old = 'Data antiga demais. Confira o ano.';
    const err = (r: { ok: boolean; error?: string }) => (r.ok ? 'gravou' : r.error);
    expect(err(await s().addRain({ date: '1026-11-10', mm: 5 }, 'somar'))).toBe(old);
    expect(err(await s().addEvent(lotId('Lote 1'), { type: 'pesagem', date: '1999-12-31', weightKg: 300 }))).toBe(old);
    expect(err(await s().createLot({ name: 'X', date: '0206-10-01', heads: 1, weightKg: 300, category: 'Vacas', weighed: false }))).toBe(old);
    expect(err(await s().addFertilization({ paddockId: pid('P01'), date: '1926-01-01', nKgHa: 40 }))).toBe(old);
    expect(err(await s().updatePaddock(pid('P01'), { initialLastExit: '1926-01-01' }))).toBe(old);
    expect(err(await s().addRain({ date: '2026-11-16', mm: 5 }, 'somar'))).toBe('A data não pode ser depois de hoje.');
  });
});

describe('diagnósticos', () => {
  const diag = (over: Partial<Diagnosis> = {}): Diagnosis => ({
    id: crypto.randomUUID(), paddockId: pid('P01'), date: '2026-05-10', at: '2026-05-10T10:00:00.000Z', condition: 'degradado', species: null,
    weeds: { broadleaf: null, shrubs: null, cabeca: null, capeta: null, tiririca: null }, note: null, position: null, ...over,
  });

  it('entram uma vez só, saem da tela ao apagar e voltam ao desfazer', async () => {
    const a = diag();
    const b = diag({ paddockId: pid('P02') });
    const r = await s().addDiagnoses([a, b]);
    expect(r).toEqual({ ok: true, value: [a.id, b.id] });
    expect(s().data!.diagnoses).toHaveLength(2);
    // A mesma cópia de novo, com ids novos: nada entra e nada é enviado.
    expect(await s().addDiagnoses([diag(), diag({ paddockId: pid('P02') })])).toEqual({ ok: true, value: [] });

    expect((await s().removeDiagnoses([a.id])).ok).toBe(true);
    expect(s().data!.diagnoses.map((d) => d.id)).toEqual([b.id]);
    expect((await s().restoreDiagnoses([a])).ok).toBe(true);
    await s().refresh();
    expect(s().data!.diagnoses.map((d) => d.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('piquete que não é da fazenda e data impossível ficam de fora; sem a tabela, a fazenda abre e avisa', async () => {
    expect(await s().addDiagnoses([diag({ paddockId: 'outro' }), diag({ date: '2027-01-01' }), diag({ date: '1998-01-01' })])).toEqual({ ok: true, value: [] });
    be.setDiagnosesMissing(true);
    await s().refresh();
    expect(s().data!.diagnosesReady).toBe(false);
    expect(await s().addDiagnoses([diag()])).toEqual({ ok: false, error: expect.stringContaining('O banco ainda não foi preparado') });
  });

  it('se parte já estava no servidor, a tela fica com o que o servidor tem', async () => {
    // Outra pessoa importou a mesma cópia: o do P01 já está lá, com outro id.
    const theirs = diag();
    await be.repo.recordDiagnoses(nf.farm.id, [theirs]);
    const [mine, fresh] = [diag(), diag({ paddockId: pid('P02') })];
    expect(await s().addDiagnoses([mine, fresh])).toEqual({ ok: true, value: [fresh.id] });
    expect(s().data!.diagnoses.map((d) => d.id).sort()).toEqual([theirs.id, fresh.id].sort());

    // A gravação chegou e a resposta se perdeu: repetir confirma, sem duplicar.
    const lost = diag({ paddockId: pid('P03') });
    await be.repo.recordDiagnoses(nf.farm.id, [lost]);
    expect(await s().addDiagnoses([lost])).toEqual({ ok: true, value: [lost.id] });
    expect(s().data!.diagnoses).toHaveLength(3);
  });

  it('o cliente vê e não grava', async () => {
    await s().addDiagnoses([diag()]);
    await s().addMember('bruno@exemplo.test', 'viewer');
    await s().signOut();
    await enter('bruno@exemplo.test');
    expect(s().data!.diagnoses).toHaveLength(1);
    expect((await s().addDiagnoses([diag({ paddockId: pid('P02') })])).ok).toBe(false);
    expect((await s().removeDiagnoses([s().data!.diagnoses[0].id])).ok).toBe(false);
    expect(s().data!.diagnoses).toHaveLength(1);
  });
});

