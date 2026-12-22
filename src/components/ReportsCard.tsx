import { useEffect, useState } from 'react';
import { buildScenarios } from '../lib/climate/water';
import { monthLabel } from '../lib/farm/rain';
import { SHEETS, sheetFile, type Sheet } from '../lib/report/csv';
import { canShareFile, downloadFile, shareFile } from '../lib/report/deliver';
import { buildMonthlyReport, reportMonths } from '../lib/report/monthly';
import { monthlyPdfFile } from '../lib/report/monthlyPdf';
import { useApp, type FarmScreenData } from '../state/AppContext';
import { Icon } from './Icon';
import { ErrorText, Field } from './ui';

/** Relatório do mês em PDF, para o cliente, e as planilhas com os dados da fazenda. */
export function ReportsCard({ fv }: { fv: FarmScreenData }) {
  const data = useApp((s) => s.data);
  const climate = useApp((s) => s.climate);
  const loadClimate = useApp((s) => s.loadClimate);
  const months = reportMonths(fv.view);
  const [month, setMonth] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Sem clima o relatório sai do mesmo jeito, só sem a chuva estimada e a normal.
  useEffect(() => {
    void loadClimate();
  }, [loadClimate]);
  if (!data || !months.length) return null;
  const chosen = months.includes(month) ? month : months[0];
  const coarse = typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

  const deliver = async (make: () => File | Promise<File>, share: boolean, title: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const file = await make();
      if (share && canShareFile(file)) await shareFile(file, title);
      else downloadFile(file);
      setDone(file.name);
    } catch {
      setError('Não deu para gerar o arquivo. Tente de novo.');
    } finally {
      setBusy(false);
    }
  };
  const pdf = () =>
    monthlyPdfFile(
      buildMonthlyReport({ data, view: fv.view, modules: fv.modules, month: chosen, climate, normalRain: climate ? buildScenarios(climate, fv.view.today).normalRain : null }),
    );
  const sheet = (key: Sheet) => () => sheetFile(key, data, fv.view, (id) => fv.moduleOf.get(id)?.name ?? null);

  return (
    <section className="card flex flex-col gap-3.5" aria-label="Relatório e planilhas">
      <h2 className="h2">Relatório do mês</h2>
      <p className="k m-0 max-w-[62ch]">Um PDF com a sua marca para mandar ao cliente: lotação, pastejos, mudanças, rebanho, chuva e produção.</p>
      <div className="flex flex-wrap items-end gap-2.5">
        <div className="min-w-[150px] flex-[1_1_150px] desk:max-w-[220px]">
          <Field label="Mês">
            {(id) => (
              <select id={id} className="in" value={chosen} onChange={(e) => setMonth(e.target.value)}>
                {months.map((m, i) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                    {i === 0 ? ' (até hoje)' : ''}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <button type="button" className="btn btn-pri" disabled={busy} onClick={() => void deliver(pdf, false, '')}>
          <Icon name="download" />
          {busy ? 'Gerando…' : 'Baixar relatório'}
        </button>
        {coarse ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void deliver(pdf, true, `Relatório de ${monthLabel(chosen)}`)}>
            Compartilhar
          </button>
        ) : null}
      </div>
      <ErrorText>{error}</ErrorText>
      {done ? (
        <p className="k m-0 break-all text-xs" role="status">
          Arquivo gerado: {done}
        </p>
      ) : null}
      <details className="border-t border-line pt-3">
        <summary className="flex min-h-[44px] cursor-pointer items-center font-display text-[16px] font-semibold">▸ Planilhas para o Excel</summary>
        <ul className="m-0 mt-1 flex list-none flex-col gap-2 p-0">
          {SHEETS.map((s) => (
            <li key={s.key} className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-semibold">{s.label}</span>
                <span className="k text-xs">{s.hint}</span>
              </span>
              <button type="button" className="btn shrink-0 px-3.5 text-[13px]" disabled={busy} aria-label={`Baixar planilha: ${s.label}`} onClick={() => void deliver(sheet(s.key), false, s.label)}>
                Baixar
              </button>
            </li>
          ))}
        </ul>
        <p className="k mb-0 mt-3 text-xs">Tem o histórico da fazenda aberta. Não substitui o backup do banco: o app ainda não lê essas planilhas de volta.</p>
      </details>
    </section>
  );
}
