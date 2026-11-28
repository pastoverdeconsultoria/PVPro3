import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from './App';
import { createMemoryBackend, type MemoryBackend } from './data/memoryRepo';
import { darken, MAP_COLORS } from './lib/farm/paddockStyle';
import { addDays, todayLocal } from './lib/lots/dates';
import { AppProvider } from './state/AppContext';
import { createAppStore, type AppStore } from './state/store';
import { exampleNewFarm } from './test/fixtures';

// Mapa: cor do módulo, tom escuro e boi no piquete ocupado.

const BLUE = '#5B8DEF';
let be: MemoryBackend;
let store: AppStore;
const s = () => store.getState();
const today = () => todayLocal();
const pid = (name: string) => s().data!.paddocks.find((p) => p.name === name)!.id;
const shape = (name: string) => within(screen.getByRole('group', { name: 'Piquetes da fazenda' })).getByRole('button', { name: new RegExp(`^${name}(,|$)`) });
const fill = (name: string) => shape(name).querySelector('path')!.getAttribute('fill');
const cows = () => document.querySelectorAll('[data-boi]');

function open() {
  return render(
    <AppProvider store={store} notebook={be.notebook}>
      <MemoryRouter initialEntries={['/mapa']}>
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
  await s().createFarm(exampleNewFarm());
  await s().createLot({ name: 'Lote 1', date: addDays(today(), -10), heads: 100, weightKg: 300, category: 'Recria', weighed: false, paddockId: pid('P01') });
});

async function createModule() {
  const farmId = s().data!.farm.id;
  const r = await s().saveModule(
    { id: crypto.randomUUID(), farmId, name: 'Módulo Azul', color: BLUE, occupationDays: 5, plannedLotId: null, condition: 'extensiva', mRef: 40 },
    { validFrom: today(), paddockIds: [pid('P01'), pid('P02')] },
  );
  expect(r.ok).toBe(true);
}

describe('tom do ocupado', () => {
  it('é a mesma cor, mais escura', () => {
    expect(darken('#5B8DEF')).toBe('#2E4778');
    expect(darken('#FFFFFF', 0.5)).toBe('#808080');
  });
});

describe('mapa por módulo', () => {
  it('pinta o módulo, escurece o ocupado e põe o boi só nele', async () => {
    await createModule();
    open();
    expect(fill('P02')).toBe(BLUE);
    expect(fill('P01')).toBe(darken(BLUE));
    expect(fill('P03')).toBe(MAP_COLORS.loose);
    expect(cows()).toHaveLength(1);
    expect(cows()[0].getAttribute('data-boi')).toBe(pid('P01'));
    expect(shape('P01').getAttribute('aria-label')).toMatch(/com gado$/);
    const legend = screen.getByRole('list', { name: 'Legenda' });
    expect(within(legend).getByText('Módulo Azul')).toBeTruthy();
    expect(within(legend).getByText('Sem módulo')).toBeTruthy();
    expect(within(legend).getByText('Com gado (tom escuro)')).toBeTruthy();
  });

  it('dá para voltar à cor por descanso, ainda com o boi', async () => {
    await createModule();
    const user = userEvent.setup();
    open();
    await user.click(within(screen.getByRole('group', { name: 'Cor do mapa' })).getByRole('button', { name: 'Descanso' }));
    expect(fill('P01')).toBe(MAP_COLORS.occupied);
    expect(fill('P02')).toBe(MAP_COLORS.unknown);
    expect(cows()).toHaveLength(1);
  });

  it('sem módulo cadastrado, o mapa segue por descanso e sem o seletor', () => {
    open();
    expect(screen.queryByRole('group', { name: 'Cor do mapa' })).toBeNull();
    expect(fill('P01')).toBe(MAP_COLORS.occupied);
    expect(cows()).toHaveLength(1);
  });
});
