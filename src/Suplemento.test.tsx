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

// Botão Suplemento direto no cartão do lote.

let be: MemoryBackend;
let store: AppStore;
const s = () => store.getState();

beforeEach(async () => {
  localStorage.clear();
  be = createMemoryBackend();
  store = createAppStore({ repo: be.repo, auth: be.auth });
  await be.signInAs('ana@exemplo.test');
  await s().init();
  await s().createFarm(exampleNewFarm());
  await s().createLot({ name: 'Lote 1', date: addDays(todayLocal(), -10), heads: 100, weightKg: 450, category: 'Vacas', weighed: false });
});

describe('suplemento no cartão do lote', () => {
  it('abre direto no suplemento, grava e mostra kg e UA de pasto, sem percentual de capim', async () => {
    const user = userEvent.setup();
    render(
      <AppProvider store={store} notebook={be.notebook}>
        <MemoryRouter initialEntries={['/rebanho']}>
          <App />
        </MemoryRouter>
      </AppProvider>,
    );
    const card = await screen.findByRole('region', { name: 'Lote 1' });
    const button = within(card).getByRole('button', { name: /^Suplemento/ });
    expect(button.textContent).toContain('nenhum registrado');
    await user.click(button);

    const dialog = screen.getByRole('dialog', { name: 'Suplemento do Lote 1' });
    expect(within(dialog).queryByRole('button', { name: 'Entrada' })).toBeNull();
    await user.type(within(dialog).getByLabelText('Suplemento (% do peso vivo por dia)'), '1');
    // 1% de 450 kg = 4,50 kg; acima de 0,3% substitui 28% do capim: 100 UA viram 72.
    expect(dialog.textContent).toContain('4,50 kg por cabeça por dia');
    expect(dialog.textContent).toContain('72 UA de pasto');
    await user.click(within(dialog).getByRole('button', { name: 'Gravar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deriveFarm(s().data!, todayLocal()).lots[0].supplPct).toBe(1);
    expect(card.textContent).toContain('4,50 kg por cabeça por dia · 72 UA de pasto');
    expect(card.textContent).not.toContain('28%');
  });
});
