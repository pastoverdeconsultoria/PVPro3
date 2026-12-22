import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { createMemoryBackend, type MemoryBackend } from './data/memoryRepo';
import { MAP_COLORS, paddockStyle } from './lib/farm/paddockStyle';
import { deriveFarm } from './lib/farm/farmView';
import { addDays, todayLocal } from './lib/lots/dates';
import { AppProvider } from './state/AppContext';
import { createAppStore, type AppStore } from './state/store';
import { exampleNewFarm } from './test/fixtures';

let be: MemoryBackend;
let store: AppStore;
const s = () => store.getState();
const today = () => todayLocal();
const pid = (name: string) => s().data!.paddocks.find((p) => p.name === name)!.id;
const where = (name: string) => {
  const l = deriveFarm(s().data!, today()).lots.find((x) => x.lot.name === name)!;
  return l.location.kind === 'no_piquete' ? s().data!.paddocks.find((p) => p.id === (l.location as { paddockId: string }).paddockId)!.name : l.location.kind;
};

beforeEach(async () => {
  localStorage.clear();
  be = createMemoryBackend();
  store = createAppStore({ repo: be.repo, auth: be.auth });
  await be.signInAs('ana@exemplo.test');
  await s().init();
  await s().createFarm(exampleNewFarm());
  for (const name of ['Lote 1', 'Lote 2']) {
    await s().createLot({ name, date: addDays(today(), -10), heads: 100, weightKg: 300, category: 'Recria', weighed: false, paddockId: pid('P01') });
  }
  await s().saveModule(
    { id: crypto.randomUUID(), farmId: s().data!.farm.id, name: 'Módulo A', color: '#5B8DEF', occupationDays: 5, plannedLotId: null, condition: 'extensiva', mRef: 40 },
    { validFrom: addDays(today(), -10), paddockIds: ['P01', 'P02', 'P03'].map(pid) },
  );
});

const open = () =>
  render(
    <AppProvider store={store} notebook={be.notebook}>
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    </AppProvider>,
  );

describe('fila de trocas no Painel', () => {
  it('move juntos os dois lotes do piquete, e nenhum some da fila', async () => {
    const user = userEvent.setup();
    open();
    const fila = await screen.findByRole('region', { name: 'Fila de trocas' });
    expect(within(fila).getByText(/Lote 1 e Lote 2: P01 ➜ P02/)).toBeTruthy();
    await user.click(within(fila).getByRole('button', { name: 'Mover Lote 1 e Lote 2 para P02' }));
    const folha = screen.getByRole('dialog', { name: 'Mover o gado de P01' });
    expect(within(folha).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).checked)).toEqual([true, true]);
    await user.click(within(folha).getByRole('button', { name: 'Gravar mudança' }));
    await waitFor(() => expect([where('Lote 1'), where('Lote 2')]).toEqual(['P02', 'P02']));
  });

  it('desmarcando um lote, ele fica no piquete e continua na fila', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Mover Lote 1 e Lote 2 para P02' }));
    const folha = screen.getByRole('dialog', { name: 'Mover o gado de P01' });
    await user.click(within(folha).getByRole('checkbox', { name: /Lote 2/ }));
    await user.click(within(folha).getByRole('button', { name: 'Gravar mudança' }));
    await waitFor(() => expect([where('Lote 1'), where('Lote 2')]).toEqual(['P02', 'P01']));
    const fila = screen.getByRole('region', { name: 'Fila de trocas' });
    expect(within(fila).getByText(/Lote 2: P01 ➜ P03/)).toBeTruthy();
    expect(within(fila).getByText('Pela ordem seria P02, que está ocupado.')).toBeTruthy();
  });
});

describe('cor do descanso', () => {
  it('separa 15, 25 e 40 dias', async () => {
    const day = (rest: number) => {
      const data = { ...s().data!, paddocks: s().data!.paddocks.map((p) => (p.name === 'P05' ? { ...p, initialLastExit: addDays(today(), -rest) } : p)) };
      return paddockStyle(deriveFarm(data, today()).paddocks.find((p) => p.paddock.name === 'P05')!).fill;
    };
    expect([9, 15, 25, 29, 30, 40].map(day)).toEqual([MAP_COLORS.rest0, MAP_COLORS.rest10, MAP_COLORS.rest20, MAP_COLORS.rest20, MAP_COLORS.rest30, MAP_COLORS.rest30]);
  });
});
