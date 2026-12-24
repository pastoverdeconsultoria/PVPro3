import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from './App';
import { createMemoryBackend, type MemoryBackend } from './data/memoryRepo';
import { copyBytes, exampleCopy } from './lib/diagnosis/copy.fixture';
import { compositionAt } from './lib/farm/modules';
import { exampleKml } from './lib/kml/exampleKml.fixture';
import { addDays, todayLocal } from './lib/lots/dates';
import { AppProvider } from './state/AppContext';
import { createAppStore, type AppStore } from './state/store';
import { exampleNewFarm } from './test/fixtures';

// Integração com o aplicativo de diagnóstico: abrir a fazenda pela cópia,
// importar as visitas seguintes e ver o estado do pasto junto com o manejo.

const LAZY_WAIT = { timeout: 15_000 };
let be: MemoryBackend;
let store: AppStore;
const s = () => store.getState();
const copyFile = (db: unknown, name = 'pv-diagnostico-copia_2026-05-10.json') => new File([copyBytes(db) as BlobPart], name, { type: 'application/json' });

function open(path: string) {
  return render(
    <AppProvider store={store} notebook={be.notebook}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </AppProvider>,
  );
}

beforeEach(async () => {
  localStorage.clear();
  be = createMemoryBackend();
  store = createAppStore({ repo: be.repo, auth: be.auth });
  await be.signInAs('ana@exemplo.test');
  await s().init();
});

describe('abrir a fazenda pela cópia do diagnóstico', () => {
  const upload = async (db: unknown, name?: string) => {
    const user = userEvent.setup();
    const view = open('/fazendas/nova');
    await user.upload(await screen.findByLabelText('Arquivo do mapa', undefined, LAZY_WAIT), copyFile(db, name));
    await screen.findByText(/13 piquetes, /);
    return { user, ...view };
  };

  it('traz nomes, capim, módulos, o que não é pasto e os diagnósticos', async () => {
    const { user } = await upload(exampleCopy());
    // O nome da fazenda vem da cópia.
    expect((screen.getByLabelText('Nome da fazenda') as HTMLInputElement).value).toBe('Fazenda da Cópia');
    expect(screen.getByText(/vêm também 2 módulos e 4 diagnósticos/)).toBeTruthy();
    expect(screen.getAllByText('Módulo 01 · Degradado em 10/05/2026')).toHaveLength(2);
    // Capim escrito à mão no diagnóstico aparece escolhido, mesmo fora da lista.
    expect((screen.getByRole('combobox', { name: 'Capim de Pasto do Açude' }) as HTMLSelectElement).value).toBe('Andropogon');
    expect(within(screen.getByRole('region', { name: 'Conferir e abrir' })).getByText('12 de 13')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Abrir fazenda' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Mapa' })).toBeTruthy();

    const d = s().data!;
    const nameOf = new Map(d.paddocks.map((p) => [p.id, p.name]));
    expect(d.paddocks.filter((p) => !p.isGrazing)).toHaveLength(1);
    expect(d.paddocks.find((p) => p.name === 'Pasto 03')!.species).toBe('Braquiária do brejo');
    expect(d.modules.map((m) => [m.name, m.color, m.condition, m.occupationDays, compositionAt(d.compositions, m.id, todayLocal()).map((id) => nameOf.get(id))])).toEqual([
      ['Módulo 01', '#1E88E5', 'extensiva', 5, ['Pasto 01', 'Pasto 02']],
      ['Módulo 02', '#E53935', 'extensiva', 5, ['Pasto 03']],
    ]);
    // E está no servidor, não só na tela.
    const saved = await be.repo.loadFarm(d.farm.id);
    expect(saved.diagnoses.map((x) => [nameOf.get(x.paddockId), x.condition]).sort()).toEqual([
      ['Pasto 01', 'degradado'],
      ['Pasto 02', 'degradado'],
      ['Pasto 03', 'bem_formado'],
      ['Pasto do Açude', 'falhas_pontuais'],
    ]);
    expect(saved.modules).toHaveLength(2);
  });

  it('cópia com várias fazendas: escolhe qual abrir, e o nome acompanha sem apagar o que foi digitado', async () => {
    const db = exampleCopy();
    const other = structuredClone(db.farms[0]);
    Object.assign(other, { id: 'faz2', name: 'Retiro' });
    db.farms.push(other);
    const { user } = await upload(db);
    const name = screen.getByLabelText('Nome da fazenda') as HTMLInputElement;
    await user.selectOptions(screen.getByLabelText('Fazenda da cópia'), 'Retiro (13 áreas)');
    expect(name.value).toBe('Retiro');
    expect(screen.getByText(/vêm também 2 módulos e 0 diagnósticos/)).toBeTruthy();
    await user.clear(name);
    await user.type(name, 'Meu nome');
    await user.selectOptions(screen.getByLabelText('Fazenda da cópia'), 'Fazenda da Cópia (13 áreas)');
    expect(name.value).toBe('Meu nome');
  });

  it('se o diagnóstico não entrar, a fazenda fica aberta uma vez só e dá para tentar de novo', async () => {
    be.setDiagnosesMissing(true);
    const { user } = await upload(exampleCopy());
    await user.click(screen.getByRole('button', { name: 'Abrir fazenda' }));
    const card = await screen.findByRole('region', { name: 'Faltou uma parte' });
    expect(within(card).getByText('4 diagnósticos')).toBeTruthy();
    expect(within(card).getByRole('alert').textContent).toMatch(/O banco ainda não foi preparado/);
    expect(s().data!.modules).toHaveLength(2);

    await user.click(within(card).getByRole('button', { name: 'Tentar de novo' }));
    expect(await within(card).findByRole('alert')).toBeTruthy();
    be.setDiagnosesMissing(false);
    await user.click(within(card).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Mapa' })).toBeTruthy();
    const saved = await be.repo.loadFarm(s().data!.farm.id);
    expect(saved.diagnoses).toHaveLength(4);
    expect(saved.modules).toHaveLength(2);
    expect(await be.repo.listFarms()).toHaveLength(1);
  });

  it('avisa quando já existe uma fazenda no mesmo lugar', async () => {
    const { user, unmount } = await upload(exampleCopy());
    await user.click(screen.getByRole('button', { name: 'Abrir fazenda' }));
    await screen.findByRole('heading', { level: 1, name: 'Mapa' });
    unmount();
    await upload(exampleCopy());
    expect(screen.getByText(/Você já tem uma fazenda neste lugar/).textContent).toMatch(/Fazenda da Cópia.*Análise → Diagnóstico → Importar/);
  });

  it('cópia sem a extensão certa também é lida; arquivo quebrado explica o que fazer; o KML continua igual', async () => {
    const { user } = await upload(exampleCopy(), 'copia.bin');
    const input = screen.getByLabelText('Arquivo do mapa');
    await user.upload(input, new File(['{"farms": ['], 'c.json', { type: 'application/json' }));
    expect(await screen.findByText('A cópia está incompleta ou corrompida. Exporte de novo pelo PV Diagnóstico.')).toBeTruthy();
    expect(screen.queryByText(/13 piquetes, /)).toBeNull();
    await user.upload(input, new File([exampleKml()], 'f.kml'));
    expect(await screen.findByText(/13 piquetes, /)).toBeTruthy();
    expect(screen.queryByText(/Da cópia do diagnóstico/)).toBeNull();
  });
});

describe('aba Diagnóstico', () => {
  const user = userEvent.setup();
  const today = () => todayLocal();
  const at = (back: number) => `${addDays(today(), -back)}T13:30:00.000Z`;
  const pid = (name: string) => s().data!.paddocks.find((p) => p.name === name)!.id;
  const nameOf = (id: string) => s().data!.paddocks.find((p) => p.id === id)!.name;
  const saved = async () => (await be.repo.loadFarm(s().data!.farm.id)).diagnoses.map((d) => [nameOf(d.paddockId), d.condition, d.date].join(' ')).sort();

  beforeEach(async () => {
    await s().createFarm(exampleNewFarm('Fazenda Nova'));
    await s().updatePaddock(pid('P01'), { species: null });
    await s().updatePaddock(pid('P02'), { species: 'Mombaça' });
  });

  const openTab = async () => {
    const view = open('/analise');
    await user.click(await screen.findByRole('button', { name: 'Diagnóstico' }, LAZY_WAIT));
    return view;
  };
  const openSheet = async (db: unknown, name?: string) => {
    await user.click(screen.getByRole('button', { name: 'Importar diagnóstico' }));
    const sheet = screen.getByRole('dialog', { name: 'Importar diagnóstico' });
    await user.upload(within(sheet).getByLabelText('Cópia do PV Diagnóstico (.json)'), db instanceof File ? db : copyFile(db, name));
    return sheet;
  };
  /** O botão do pé; o X do alto tem o mesmo nome. */
  const close = (sheet: HTMLElement) => user.click(within(sheet).getAllByRole('button', { name: 'Fechar' })[1]);
  const doImport = async (db: unknown) => {
    const sheet = await openSheet(db);
    await user.click(await within(sheet).findByRole('button', { name: /^Importar \d/ }));
    await within(sheet).findByRole('status');
    return sheet;
  };

  it('importa pela posição no mapa, preenche só o capim que falta, e a mesma cópia não entra duas vezes', async () => {
    await openTab();
    expect(screen.getByText('Nenhum diagnóstico ainda')).toBeTruthy();
    // Na cópia os pastos têm outros nomes ("Pasto 01", "Pasto do Açude").
    const sheet = await openSheet(exampleCopy({ at: at(20) }));
    expect(await within(sheet).findByText('4 diagnósticos novos')).toBeTruthy();
    expect((within(sheet).getByLabelText('Piquete que recebe Pasto do Açude') as HTMLSelectElement).selectedOptions[0].textContent).toBe('P04');
    expect(within(sheet).getByText(/sem capim/).textContent).toMatch(/1 piquete que está sem capim/);
    await user.click(within(sheet).getByRole('button', { name: 'Importar 4 diagnósticos' }));
    expect((await within(sheet).findByRole('status')).textContent).toBe('4 diagnósticos importados');
    expect(within(sheet).getByText('Capim preenchido em 1 piquete.')).toBeTruthy();
    expect(s().data!.paddocks.find((p) => p.name === 'P01')!.species).toBe('Decumbens');
    expect(s().data!.paddocks.find((p) => p.name === 'P02')!.species).toBe('Mombaça');
    const day = addDays(today(), -20);
    expect(await saved()).toEqual([`P01 degradado ${day}`, `P02 degradado ${day}`, `P03 bem_formado ${day}`, `P04 falhas_pontuais ${day}`]);
    await close(sheet);

    const area = (n: string) => s().data!.paddocks.find((p) => p.name === n)!.areaHa;
    const br = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    expect(within(screen.getByRole('region', { name: 'Resumo do diagnóstico' })).getByText(br(area('P01') + area('P02')))).toBeTruthy();
    const row = within(screen.getByRole('region', { name: 'Área em cada estado' })).getByRole('row', { name: /^Degradado/ });
    expect(row.textContent).toMatch(/^Degradado2/);
    expect(screen.getByText(/Sem movimentação de gado registrada ainda/)).toBeTruthy();
    expect(screen.getByText(/Nenhum pasto tem dois diagnósticos em dias diferentes/)).toBeTruthy();

    const again = await openSheet(exampleCopy({ at: at(20) }));
    expect(await within(again).findByText(/Tudo o que está nesta cópia já foi importado/)).toBeTruthy();
    expect(within(again).queryByRole('button', { name: /^Importar/ })).toBeNull();
    expect(await saved()).toHaveLength(4);
  }, 20_000);

  it('desfazer a importação tira os diagnósticos e devolve o capim como estava', async () => {
    await openTab();
    const sheet = await doImport(exampleCopy({ at: at(20) }));
    await user.click(within(sheet).getByRole('button', { name: 'Desfazer esta importação' }));
    expect(await within(sheet).findByText('Importação desfeita')).toBeTruthy();
    expect(await saved()).toEqual([]);
    expect(s().data!.paddocks.find((p) => p.name === 'P01')!.species).toBeNull();
    expect(s().data!.paddocks.find((p) => p.name === 'P02')!.species).toBe('Mombaça');
  });

  it('pasto sem par no mapa fica para escolher; piquete já ligado não aparece de novo na lista', async () => {
    const db = exampleCopy({ at: at(20) });
    const p3 = (db.farms[0].pastures as { name: string; outer: number[][] }[]).find((p) => p.name === 'Pasto 03')!;
    p3.outer = p3.outer.map(([lat, lng]) => [lat + 0.05, lng]);
    await openTab();
    const sheet = await openSheet(db);
    const loose = await within(sheet).findByRole('region', { name: 'Pastos sem piquete no mesmo lugar' });
    expect(within(sheet).getByText('3 diagnósticos novos')).toBeTruthy();
    const select = within(loose).getByLabelText('Piquete que recebe Pasto 03') as HTMLSelectElement;
    const names = [...select.options].map((o) => o.textContent);
    expect(names).toContain('P03');
    expect(names).not.toContain('P01');
    await user.selectOptions(select, 'P03');
    await user.click(within(sheet).getByRole('button', { name: 'Importar 4 diagnósticos' }));
    await within(sheet).findByRole('status');
    expect((await saved()).some((x) => x.startsWith('P03 bem_formado'))).toBe(true);
  });

  it('cópia de outra fazenda, KML e falta de sinal explicam o que houve e não gravam nada', async () => {
    await openTab();
    const far = exampleCopy({ at: at(20) });
    for (const p of far.farms[0].pastures as { outer: number[][] }[]) p.outer = p.outer.map(([lat, lng]) => [lat + 1, lng]);
    const sheet = await openSheet(far);
    expect((await within(sheet).findByRole('alert')).textContent).toMatch(/Nenhuma fazenda desta cópia fica no lugar de Fazenda Nova/);
    await user.upload(within(sheet).getByLabelText('Cópia do PV Diagnóstico (.json)'), new File([exampleKml()], 'f.json', { type: 'application/json' }));
    await waitFor(() => expect(within(sheet).getByRole('alert').textContent).toMatch(/não é uma cópia do PV Diagnóstico/));
    await user.upload(within(sheet).getByLabelText('Cópia do PV Diagnóstico (.json)'), copyFile(exampleCopy({ at: at(20) })));
    be.setOffline(true);
    await user.click(await within(sheet).findByRole('button', { name: 'Importar 4 diagnósticos' }));
    expect((await within(sheet).findByRole('alert')).textContent).toMatch(/sinal/i);
    expect(s().data!.diagnoses).toHaveLength(0);
    be.setOffline(false);
    await user.click(within(sheet).getByRole('button', { name: 'Importar 4 diagnósticos' }));
    await within(sheet).findByRole('status');
    expect(await saved()).toHaveLength(4);
  });

  it('segunda visita: mostra o que melhorou e piorou, com a lotação entre as datas, e avisa do pasto ruim muito usado', async () => {
    await s().createLot({ name: 'Lote 1', date: addDays(today(), -40), heads: 90, weightKg: 450, category: 'Vacas', weighed: true });
    const lot = s().data!.lots[0].id;
    await s().moveLot(lot, pid('P03'), addDays(today(), -40));
    await s().moveLot(lot, pid('P02'), addDays(today(), -10));
    await openTab();
    let sheet = await doImport(exampleCopy({ at: at(35) }));
    await close(sheet);
    const db = exampleCopy({ at: at(5) });
    const d = db.diags.faz1 as Record<string, { estado: string }>;
    d.p1.estado = 'Falhas pontuais';
    d.p3.estado = 'Degradado';
    sheet = await doImport(db);
    await close(sheet);

    const card = screen.getByRole('region', { name: 'Antes e depois' });
    const items = within(card).getAllByRole('listitem').map((li) => li.textContent!.replace(/\s+/g, ' '));
    const find = (name: string) => items.find((t) => t.startsWith(name))!;
    expect(find('P01')).toMatch(/P01▲ Melhorou.*Degradado.*→.*Falhas pontuais.*Sem gado entre as visitas: 30 dias de descanso/);
    // P03: 25 dos 30 dias com 90 UA. P02: 5 dias.
    const uaHa = (name: string, days: number) => ((90 * days) / s().data!.paddocks.find((p) => p.name === name)!.areaHa / 30).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    expect(find('P03')).toContain(`${uaHa('P03', 25)} UA/ha · 25 dias com gado e 5 de descanso`);
    expect(find('P03')).toMatch(/Piorou/);
    expect(find('P02')).toContain(`${uaHa('P02', 5)} UA/ha · 5 dias com gado e 25 de descanso`);
    expect(find('P02')).toMatch(/= Igual/);
    expect(items[0]).toMatch(/^▼Piorou1 pasto/);
    // P02 e P03 estão degradados e foram os únicos usados.
    expect(within(screen.getByRole('region', { name: 'Lotação e descanso por estado' })).getByText(/Degradado ou muito falhado, com lotação acima da média/).parentElement!.textContent).toMatch(/P02, P03\.$/);
  }, 20_000);

  it('apaga um diagnóstico, ou a visita inteira, com confirmação e desfazer', async () => {
    await openTab();
    const sheet = await doImport(exampleCopy({ at: at(20) }));
    await close(sheet);
    const day = addDays(today(), -20);
    const br = `${day.slice(8)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
    await user.click(screen.getByRole('button', { name: `Apagar o diagnóstico de P01 de ${br}` }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Não apagar' }));
    expect(await saved()).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: `Apagar o diagnóstico de P01 de ${br}` }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apagar 1 diagnóstico' }));
    await waitFor(async () => expect(await saved()).toHaveLength(3));
    await user.click(screen.getByText('Visitas registradas (1)'));
    await user.click(screen.getByRole('button', { name: `Apagar a visita de ${br}` }));
    expect(screen.getByRole('dialog').textContent).toMatch(/os diagnósticos de 3 pastos/);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apagar 3 diagnósticos' }));
    expect(await screen.findByText('Nenhum diagnóstico ainda')).toBeTruthy();
    expect(await saved()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(s().data!.diagnoses).toHaveLength(3));
    expect(await saved()).toHaveLength(3);
  }, 20_000);

  it('banco sem a tabela nova: avisa e não oferece importar; o resto da Análise segue funcionando', async () => {
    be.setDiagnosesMissing(true);
    await s().refresh();
    await openTab();
    expect(screen.getByRole('alert').textContent).toMatch(/Falta preparar o banco para o diagnóstico.*supabase\/pendentes\.sql/);
    expect(screen.queryByRole('button', { name: 'Importar diagnóstico' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Histórico' }));
    expect(screen.getByText('Sem histórico ainda')).toBeTruthy();
  });

  it('no mapa: cor por estado só com diagnóstico, e o cartão do piquete mostra o último', async () => {
    const first = open('/mapa');
    // Sem módulo nem diagnóstico não há o que escolher.
    expect(screen.queryByRole('group', { name: 'Cor do mapa' })).toBeNull();
    first.unmount();
    const p1 = pid('P01');
    const none = { broadleaf: null, shrubs: null, cabeca: null, capeta: 'importante', tiririca: 'ausente' } as const;
    await s().addDiagnoses([
      { id: crypto.randomUUID(), paddockId: p1, date: addDays(today(), -60), at: at(60), condition: 'bem_formado', species: null, weeds: none, note: null, position: null },
      { id: crypto.randomUUID(), paddockId: p1, date: addDays(today(), -5), at: at(5), condition: 'muito_falhado', species: null, weeds: none, note: 'voltar em março', position: null },
    ]);
    open('/mapa');
    const group = screen.getByRole('group', { name: 'Cor do mapa' });
    await user.click(within(group).getByRole('button', { name: 'Estado do pasto' }));
    expect(within(screen.getByRole('list', { name: 'Legenda' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(expect.arrayContaining(['Degradado', 'Muito falhado', 'Falhas pontuais', 'Bem formado', 'Sem diagnóstico']));
    await user.click(screen.getByRole('button', { name: 'P01, Muito falhado' }));
    const card = screen.getByRole('region', { name: 'Piquete P01' });
    expect(within(card).getByText('Muito falhado')).toBeTruthy();
    expect(card.textContent).toMatch(/Invasoras: Capim-capeta \(importante\)“voltar em março”/);
    expect(card.textContent).not.toMatch(/Bem formado/);
  });

  it('quem tem leitura + campo vê o diagnóstico, sem importar nem apagar', async () => {
    await s().addDiagnoses([{ id: crypto.randomUUID(), paddockId: pid('P01'), date: addDays(today(), -5), at: at(5), condition: 'degradado', species: null, weeds: { broadleaf: null, shrubs: null, cabeca: null, capeta: null, tiririca: null }, note: null, position: null }]);
    const farmId = s().data!.farm.id;
    await s().addMember('cliente@exemplo.test');
    await s().signOut();
    await be.auth.signUp('cliente@exemplo.test', 'senha-forte-1');
    await waitFor(() => expect(s().data?.farm.id).toBe(farmId));
    expect(s().data!.myRole).toBe('viewer');
    await openTab();
    expect(screen.getByRole('region', { name: 'Pasto por pasto' }).textContent).toMatch(/P01/);
    expect(screen.queryByRole('button', { name: 'Importar diagnóstico' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Apagar/ })).toBeNull();
  });
});
