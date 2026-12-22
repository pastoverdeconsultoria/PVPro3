import { arrobas, farmProduction } from '../lib/calc/production';
import { nf } from '../lib/format';
import { formatBr, type IsoDate } from '../lib/lots/dates';
import type { FarmScreenData } from '../state/AppContext';

const heads = (n: number) => `${nf(n)} ${n === 1 ? 'cabeça' : 'cabeças'}`;

/** Produção de peso vivo por hectare no período da Análise, da fazenda e por módulo. Só com o que foi pesado. */
export function ProductionCard({ fv, from, to }: { fv: FarmScreenData; from: IsoDate; to: IsoDate }) {
  const p = farmProduction(fv.view, from, to);
  const modules = fv.modules
    .map((m) => {
      const list = m.paddocks.filter((x) => x.paddock.isGrazing);
      const area = list.reduce((s, x) => s + x.paddock.areaHa, 0);
      const kg = list.reduce((s, x) => s + (p.byPaddock.get(x.paddock.id) ?? 0), 0);
      const measured = list.some((x) => p.byPaddock.has(x.paddock.id));
      return { module: m.module, kgHa: area > 0 ? kg / area : 0, measured };
    })
    .filter((m) => m.measured)
    .sort((a, b) => b.kgHa - a.kgHa);
  const max = Math.max(...modules.map((m) => m.kgHa), 0.0001);
  const names = (ids: string[]) => ids.map(fv.lotName).join(', ');

  return (
    <section className="card flex flex-col gap-3" aria-label="Produção por hectare">
      <h2 className="h2">Produção por hectare</h2>
      {p.measured.length ? (
        <>
          <p className="m-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className={`big text-[40px] ${p.kg < 0 ? 'text-warn' : 'text-brand'}`}>{nf(arrobas(p.kgHa), 2)}</span>
            <span className="font-display text-[18px] font-bold">@/ha</span>
            <span className="k">
              {nf(p.kgHa, 1)} kg de peso vivo por ha, de {formatBr(p.from!)} a {formatBr(p.to!)} ({p.days} {p.days === 1 ? 'dia' : 'dias'})
            </span>
          </p>
          {modules.length > 1 ? (
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0" aria-label="Produção por módulo">
              {modules.map((m) => (
                <li key={m.module.id} className="flex flex-col gap-1">
                  <span className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <i aria-hidden="true" className="h-3 w-3 shrink-0 rounded-[4px]" style={{ background: m.module.color }} />
                      <b className="truncate">{m.module.name}</b>
                    </span>
                    <span className={`whitespace-nowrap ${m.kgHa < 0 ? 'text-warn' : ''}`}>
                      <b>{nf(arrobas(m.kgHa), 2)} @/ha</b>
                    </span>
                  </span>
                  <span aria-hidden="true" className="h-2 rounded-full bg-line">
                    <i className="block h-2 rounded-full bg-brand" style={{ width: `${Math.max(0, Math.min(100, (m.kgHa / max) * 100))}%` }} />
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p className="k m-0 max-w-[62ch]">Ainda não dá para calcular: precisa de duas pesagens do mesmo lote, em dias diferentes. O peso do cadastro só conta se foi marcado como de balança.</p>
      )}
      {p.sales.heads ? (
        <p className="m-0 text-sm">
          Vendas: <b>{heads(p.sales.heads)}</b>, {nf(arrobas(p.sales.kg), 1)} @
          {p.sales.headsEstimated ? <span className="k"> ({nf(p.sales.headsEstimated)} pelo peso médio do lote, sem balança na saída)</span> : null}
        </p>
      ) : null}
      {p.deaths.heads ? <p className="m-0 text-sm text-warn">Mortes: {heads(p.deaths.heads)}</p> : null}
      {p.measured.length && p.missing.length ? (
        <p className="note">
          Fora da conta, sem duas pesagens: {names(p.missing)}. A produção da fazenda sai menor do que foi.
        </p>
      ) : null}
      <p className="k m-0 text-xs">
        Só o ganho medido na balança, dividido por igual pelos dias entre uma pesagem e outra e pelo piquete onde o lote estava. @ com 50% de rendimento de carcaça (30 kg vivos). O suplemento entra no ganho: não é produção só do pasto.
      </p>
    </section>
  );
}
