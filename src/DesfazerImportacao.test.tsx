import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from './App';
import { createMemoryBackend, type MemoryBackend } from './data/memoryRepo';
import { deriveFarm } from './lib/farm/farmView';
import { addDays, todayLocal } from './lib/lots/dates';
import { AppProvider } from './state/AppContext';
import { createAppStore, type AppStore } from './state/store';
import { exampleNewFarm } from './test/fixtures';

// Renomear lote e desfazer uma importação de rebanho, na tela Rebanho.

let be: MemoryBackend;
let store: AppStore;
const s = () => store.getState();
const today = () => todayLocal();
const pid = (name: string) => s().data!.paddocks.find((p) => p.name === name)!.id;
const active = () => s().data!.lots.filter((l) => !l.deletedAt).map((l) => l.name).sort();
const lotByName = (name: string) => deriveFarm(s().data!, today()).lots.find((l) => l.lot.name === name);

function open(path: string) {
  return render(
    <AppProvider store={store} notebook={be.notebook}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </AppProvider>,
  );
}

const row = (line: number, name: string, paddock: string | null) => ({ line, name, heads: 20, weightKg: 300, category: 'Recria', paddockId: paddock ? pid(paddock) : null, date: today(), weighed: false });

beforeEach(async () => {
  localStorage.clear();
  be = createMemoryBackend();
  store = createAppStore({ repo: be.repo, auth: be.auth });
  await be.signInAs('consultor@exemplo.test');
  await s().init();
  await s().createFarm(exampleNewFarm('Fazenda Desfazer'));
  await waitFor(() => expect(s().data).not.toBeNull());
});

describe('desfazer importação', () => {
  it('logo depois de importar: exclui os lotes da importação, libera os piquetes e volta tudo de uma vez', async () => {
    await s().createLot({ name: 'Antigo', date: addDays(today(), -30), heads: 10, weightKg: 400, category: 'Vacas', weighed: false });
    const user = userEvent.setup();
    open('/rebanho');
    await user.click(await screen.findByRole('button', { name: 'Importar' }));
    const dialog = screen.getByRole('dialog', { name: 'Importar rebanho' });
    const csv = ['Lote;Cabeças;Peso médio (kg);Categoria;Piquete;Data;Pesado na balança', 'Errado 1;20;300;Recria;P01;;', 'Errado 2;20;300;Recria;P02;;'].join('\n');
    await user.upload(within(dialog).getByLabelText('Arquivo CSV'), new File([csv], 'r.csv', { type: 'text/csv' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Importar 2 lotes' }));
    expect(await within(dialog).findByText('2 lotes importados')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Desfazer esta importação…' }));
    const list = within(dialog).getByRole('list', { name: 'Lotes que serão excluídos' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Errado 1', 'Errado 2']);
    await user.click(within(dialog).getByRole('button', { name: 'Excluir 2 lotes' }));
    expect(await within(dialog).findByText(/Importação desfeita: 2 lotes excluídos/)).toBeTruthy();

    // O lote que já existia não foi tocado, e os piquetes ficaram livres.
    expect(active()).toEqual(['Antigo']);
    const view = deriveFarm(s().data!, today());
    expect(view.lots.some((l) => l.location.kind === 'no_piquete')).toBe(false);

    // Os dois voltam juntos.
    await user.click(within(dialog).getAllByRole('button', { name: 'Fechar' }).find((b) => b.textContent === 'Fechar')!);
    await user.click(screen.getByText(/Lotes excluídos \(2\)/));
    await user.click(screen.getByRole('button', { name: 'Restaurar os 2' }));
    await waitFor(() => expect(active()).toEqual(['Antigo', 'Errado 1', 'Errado 2']));
    expect(lotByName('Errado 1')!.location).toMatchObject({ kind: 'no_piquete', paddockId: pid('P01') });
  });

  it('depois, pela tela Rebanho: escolhe o grupo de lotes gravados juntos', async () => {
    await s().importLots([row(2, 'Errado 1', 'P01'), row(3, 'Errado 2', null), row(4, 'Errado 3', 'P03')]);
    const user = userEvent.setup();
    open('/rebanho');
    await user.click(await screen.findByRole('button', { name: 'Desfazer importação' }));
    const dialog = screen.getByRole('dialog', { name: 'Desfazer importação' });
    const groups = within(dialog).getByRole('list', { name: 'Importações' });
    await user.click(within(groups).getByRole('button', { name: /3 lotes: Errado 1, Errado 2, Errado 3/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Excluir 3 lotes' }));
    expect(await within(dialog).findByText('3 lotes excluídos.')).toBeTruthy();
    expect(active()).toEqual([]);

    // A exclusão ficou gravada, não só na tela.
    await s().openFarm(s().farmId!);
    expect(active()).toEqual([]);
  });

  it('sem lotes gravados juntos, o botão não aparece', async () => {
    await s().createLot({ name: 'Sozinho', date: today(), heads: 10, weightKg: 400, category: 'Vacas', weighed: false });
    open('/rebanho');
    await screen.findByRole('region', { name: 'Sozinho' });
    expect(screen.queryByRole('button', { name: 'Desfazer importação' })).toBeNull();
  });

  it('não restaura o grupo se um nome já foi usado de novo', async () => {
    await s().importLots([row(2, 'Lote A', null), row(3, 'Lote B', null)]);
    const ids = s().data!.lots.map((l) => l.id);
    expect(await s().deleteLots(ids)).toEqual({ ok: true, value: 2 });
    await s().createLot({ name: 'Lote A', date: today(), heads: 5, weightKg: 300, category: 'Recria', weighed: false });
    const r = await s().restoreLots(ids);
    expect(r).toEqual({ ok: false, error: 'Já existe lote com o nome: Lote A. Renomeie ou exclua antes de restaurar.' });
    expect(active()).toEqual(['Lote A']);
  });
});

describe('renomear lote', () => {
  it('troca o nome pelo histórico do lote, sem mexer nos registros', async () => {
    await s().createLot({ name: 'Lote Erado', date: addDays(today(), -10), heads: 40, weightKg: 320, category: 'Recria', weighed: true, paddockId: pid('P02') });
    await s().createLot({ name: 'Vacas', date: today(), heads: 10, weightKg: 450, category: 'Vacas', weighed: false });
    const before = lotByName('Lote Erado')!;
    const user = userEvent.setup();
    open('/rebanho');
    const card = await screen.findByRole('region', { name: 'Lote Erado' });
    await user.click(within(card).getByRole('button', { name: 'Histórico' }));
    const dialog = screen.getByRole('dialog', { name: 'Histórico de Lote Erado' });
    const input = within(dialog).getByLabelText('Nome do lote');

    // Nome repetido é recusado.
    await user.clear(input);
    await user.type(input, 'vacas');
    await user.click(within(dialog).getByRole('button', { name: 'Renomear' }));
    expect(await within(dialog).findByText('Já existe um lote chamado vacas.')).toBeTruthy();

    await user.clear(input);
    await user.type(input, '  Lote Errado  ');
    await user.click(within(dialog).getByRole('button', { name: 'Renomear' }));
    expect(await screen.findByRole('dialog', { name: 'Histórico de Lote Errado' })).toBeTruthy();
    expect(screen.getByText('Nome alterado.')).toBeTruthy();

    const after = lotByName('Lote Errado')!;
    expect(after.lot.id).toBe(before.lot.id);
    expect(after.events).toEqual(before.events);
    expect(after.location).toEqual(before.location);

    await s().openFarm(s().farmId!);
    expect(active()).toEqual(['Lote Errado', 'Vacas']);
  });
});
