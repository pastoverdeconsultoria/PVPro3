import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from './App';
import { createMemoryBackend, type MemoryBackend } from './data/memoryRepo';
import { arrobas } from './lib/calc/production';
import { nf } from './lib/format';
import { addDays, todayLocal } from './lib/lots/dates';
import { AppProvider } from './state/AppContext';
import { createAppStore, type AppStore } from './state/store';
import { fakeClimateApi } from './test/climateFixture';
import { exampleNewFarm } from './test/fixtures';

// Peso na venda, produção em @/ha, cabeças que cabem, relatório do mês e planilhas, na tela.

let be: MemoryBackend;
let store: AppStore;
const s = () => store.getState();
const today = () => todayLocal();
const paddock = (name: string) => s().data!.paddocks.find((p) => p.name === name)!;
const LAZY_WAIT = { timeout: 20_000 };
let files: { name: string; blob: Blob }[] = [];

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
  files = [];
  let blob: Blob | null = null;
  URL.createObjectURL = (b: Blob | MediaSource) => {
    blob = b as Blob;
    return 'blob:teste';
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.download && blob) files.push({ name: this.download, blob });
  });
  be = createMemoryBackend();
  store = createAppStore({ repo: be.repo, auth: be.auth, climate: fakeClimateApi() });
  await be.signInAs('ana@exemplo.test');
  await s().init();
  await s().createFarm(exampleNewFarm());
  await s().createLot({ name: 'Lote 1', date: addDays(today(), -40), heads: 100, weightKg: 400, category: 'Engorda', weighed: true, paddockId: paddock('P01').id });
});
afterEach(() => vi.restoreAllMocks());

const lot = () => s().data!.lots[0].id;

describe('peso na venda', () => {
  it('grava o peso de quem saiu na balança e mostra no histórico; na morte o campo não aparece', async () => {
    const user = userEvent.setup();
    open('/rebanho');
    await user.click(await screen.findByRole('button', { name: 'Alterar' }));
    const sheet = await screen.findByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: /sa[ií]/i }));
    await user.selectOptions(within(sheet).getByLabelText('Motivo'), 'morte');
    expect(within(sheet).queryByLabelText(/Peso médio de quem sai/)).toBeNull();
    await user.selectOptions(within(sheet).getByLabelText('Motivo'), 'venda');
    await user.type(within(sheet).getByLabelText('Cabeças que saem'), '20');
    await user.type(within(sheet).getByLabelText(/Peso médio de quem sai/), '480');
    await user.click(within(sheet).getByRole('button', { name: /salvar|registrar|gravar/i }));
    await waitFor(() => expect(s().data!.events.some((e) => e.type === 'animais_saida' && e.weightKg === 480 && e.heads === 20)).toBe(true));
  });
});

describe('produção por hectare', () => {
  it('sem duas pesagens diz o que falta; com elas mostra @/ha', async () => {
    const first = open('/analise');
    const empty = await screen.findByRole('region', { name: 'Produção por hectare' }, LAZY_WAIT);
    expect(empty.textContent).toMatch(/precisa de duas pesagens/);
    first.unmount();

    // 30 kg por cabeça em 40 dias: 3.000 kg vivos, 100 @.
    await s().addEvent(lot(), { type: 'pesagem', date: today(), weightKg: 430 });
    open('/analise');
    const card = await screen.findByRole('region', { name: 'Produção por hectare' }, LAZY_WAIT);
    const area = s().data!.paddocks.filter((p) => p.isGrazing).reduce((a, p) => a + p.areaHa, 0);
    expect(card.querySelector('.big')!.textContent).toBe(nf(arrobas(3000 / area), 2));
    expect(card.textContent).toContain('50% de rendimento');
  });
});

describe('relatório e planilhas', () => {
  it('gera o PDF do mês e a planilha dos registros', async () => {
    const user = userEvent.setup();
    open('/analise');
    const card = await screen.findByRole('region', { name: 'Relatório e planilhas' }, LAZY_WAIT);
    await user.click(within(card).getByRole('button', { name: 'Baixar relatório' }));
    await waitFor(() => expect(files).toHaveLength(1), LAZY_WAIT);
    expect(files[0].name).toBe(`relatorio-fazenda-exemplo-${today().slice(0, 7)}.pdf`);
    expect(files[0].blob.size).toBeGreaterThan(2000);
    await user.click(within(card).getByRole('button', { name: 'Baixar planilha: Registros do gado', hidden: true }));
    await waitFor(() => expect(files).toHaveLength(2), LAZY_WAIT);
    expect(files[1].name).toBe(`registros-fazenda-exemplo-${today()}.csv`);
  });
});

describe('quantas cabeças cabem', () => {
  it('mostra os 12 meses e a sobra quando o gado passa do que o pasto sustenta', async () => {
    const user = userEvent.setup();
    await s().addEvent(lot(), { type: 'animais_entrada', date: addDays(today(), -5), heads: 4900 });
    open('/analise');
    await user.click(await screen.findByRole('button', { name: 'Projeção' }, LAZY_WAIT));
    const card = await screen.findByRole('region', { name: 'Quantas cabeças cabem' }, LAZY_WAIT);
    expect(within(card).getAllByRole('listitem')).toHaveLength(12);
    expect(card.textContent).toMatch(/Falta pasto já em .* sobram [\d.]+ cabeças/);
    expect(card.textContent).toContain('Hoje são 5.000 cabeças');
    expect(card.textContent).not.toContain('NaN');
  });
});
