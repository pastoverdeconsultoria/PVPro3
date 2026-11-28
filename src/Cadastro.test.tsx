import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from './App';
import { createMemoryBackend, type MemoryBackend } from './data/memoryRepo';
import { outlineKml } from './lib/kml/outlineKml.fixture';
import { AppProvider } from './state/AppContext';
import { createAppStore, type AppStore } from './state/store';
import { exampleNewFarm } from './test/fixtures';

// Cadastro: contorno fora da conta e município pelo centroide.

const LAZY_WAIT = { timeout: 10_000 };
let be: MemoryBackend;
let store: AppStore;
const municipality = vi.fn<(c: { lat: number; lon: number }) => Promise<string | null>>();
const s = () => store.getState();

beforeEach(async () => {
  localStorage.clear();
  municipality.mockReset().mockResolvedValue('Itapetinga, BA');
  be = createMemoryBackend();
  store = createAppStore({ repo: be.repo, auth: be.auth, places: { municipality } });
  await be.signInAs('consultor@exemplo.test');
  await s().init();
});

describe('cadastro pelo KML com contorno', () => {
  async function openWithFile() {
    const user = userEvent.setup();
    render(
      <AppProvider store={store} notebook={be.notebook}>
        <MemoryRouter initialEntries={['/fazendas/nova']}>
          <App />
        </MemoryRouter>
      </AppProvider>,
    );
    await user.type(await screen.findByLabelText('Nome da fazenda', undefined, LAZY_WAIT), 'Fazenda Contorno');
    await user.upload(screen.getByLabelText('Arquivo KML ou KMZ'), new File([outlineKml('Perímetro')], 'f.kml'));
    await screen.findByText(/4 piquetes/);
    return user;
  }

  it('o perímetro não soma, não vira piquete, e o município vem sozinho', async () => {
    const user = await openWithFile();
    expect(screen.queryByRole('textbox', { name: /Município/ })).toBeNull();
    expect(screen.getByText(/Um polígono ficou de fora/)).toBeTruthy();
    const out = screen.getByRole('list', { name: 'Fora da área' });
    expect(within(out).getByText(/Perímetro ·/)).toBeTruthy();
    expect(screen.queryByText(/um por cima do outro/)).toBeNull();
    expect(await screen.findByText('Itapetinga, BA')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Abrir fazenda' }));
    await waitFor(() => expect(s().data?.farm.name).toBe('Fazenda Contorno'));
    expect(s().data!.paddocks.map((p) => p.name)).toEqual(['P1', 'P2', 'P3', 'P4']);
    expect(s().data!.farm.municipality).toBe('Itapetinga, BA');
  });

  it('dá para incluir o que ficou de fora (e o app avisa a sobreposição) e tirar um piquete à mão', async () => {
    const user = await openWithFile();
    await user.click(screen.getByRole('button', { name: 'Incluir Perímetro como piquete' }));
    expect(screen.getByText(/5 piquetes, /)).toBeTruthy();
    expect(screen.getByText(/um por cima do outro/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Deixar Perímetro de fora' }));
    await user.click(screen.getByRole('button', { name: 'Deixar P4 de fora' }));
    expect(screen.getByText(/3 piquetes, /)).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Fora da área' })).getByText('Tirado por você')).toBeTruthy();
  });
});

describe('município de fazenda já aberta', () => {
  it('fazenda sem município ganha o da posição, uma consulta só', async () => {
    await s().createFarm(exampleNewFarm('Sem Cidade'));
    const farm = s().data!.farm;
    await waitFor(() => expect(s().data!.farm.municipality).toBe('Itapetinga, BA'));
    await s().renameFarm({ name: farm.name, municipality: '' });
    // Recarrega o app do zero, como quem abre de novo.
    store = createAppStore({ repo: be.repo, auth: be.auth, places: { municipality } });
    municipality.mockClear();
    await s().init();
    await s().openFarm(farm.id);
    await waitFor(() => expect(s().data!.farm.municipality).toBe('Itapetinga, BA'));
    await s().renameFarm({ name: farm.name, municipality: '' });
    await s().openFarm(farm.id);
    expect(municipality).toHaveBeenCalledTimes(1);
  });

  it('município já preenchido não é trocado nem consultado', async () => {
    const nova = exampleNewFarm('Com Cidade');
    nova.farm.municipality = 'Poções, BA';
    await s().createFarm(nova);
    expect(municipality).not.toHaveBeenCalled();
    expect(s().data!.farm.municipality).toBe('Poções, BA');
  });
});
