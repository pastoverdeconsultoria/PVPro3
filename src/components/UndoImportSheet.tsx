import { useState } from 'react';
import type { Lot } from '../data/types';
import { importBatches } from '../lib/lots/importBatches';
import { useApp } from '../state/AppContext';
import { Actions, ErrorText, Sheet, useAction } from './ui';

const plural = (n: number) => `${n} ${n === 1 ? 'lote' : 'lotes'}`;

/** Dia e hora no fuso do aparelho, ex. "30/11/2026 às 14:02". */
export function whenText(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} às ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Confirmação de excluir vários lotes de uma vez: mostra quantos e quais antes.
 * A exclusão é suave: os lotes vão para "Lotes excluídos" e dá para restaurar.
 */
export function DeleteLotsConfirm({ lots, onDone, onCancel }: { lots: Lot[]; onDone: (n: number) => void; onCancel: () => void }) {
  const deleteLots = useApp((s) => s.deleteLots);
  const { busy, error, run } = useAction();
  return (
    <div className="flex flex-col gap-2.5 rounded-[14px] border border-warn p-3">
      <p className="m-0 text-sm">
        Excluir {plural(lots.length)}? Eles saem das telas e os piquetes ficam livres. Dá para restaurar todos de uma vez em Rebanho, em "Lotes excluídos".
      </p>
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Lotes que serão excluídos">
        {lots.map((l) => (
          <li key={l.id} className="chip">
            {l.name}
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
      <Actions>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run(() => deleteLots(lots.map((l) => l.id)), onDone)}>
          {busy ? 'Excluindo…' : `Excluir ${plural(lots.length)}`}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Não excluir
        </button>
      </Actions>
    </div>
  );
}

/** Desfaz uma importação feita antes: escolhe o grupo de lotes gravados juntos e exclui todos. */
export function UndoImportSheet({ onClose }: { onClose: () => void }) {
  const lots = useApp((s) => s.data?.lots);
  const [picked, setPicked] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const batches = importBatches(lots ?? []);

  return (
    <Sheet title="Desfazer importação" onClose={onClose}>
      {done != null ? (
        <p className="m-0 font-display text-[20px] font-bold text-brand" role="status">
          {plural(done)} {done === 1 ? 'excluído' : 'excluídos'}.
        </p>
      ) : null}
      {!batches.length ? (
        <p className="k m-0 text-sm">Nenhum grupo de lotes gravados juntos. Para tirar um lote só, use "Excluir lote" no histórico dele.</p>
      ) : (
        <>
          <p className="k m-0 text-sm">Lotes gravados juntos, como numa importação. Escolha o grupo para ver os lotes e excluir todos de uma vez.</p>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0" aria-label="Importações">
            {batches.map((b) => (
              <li key={b.at} className="flex flex-col gap-2.5">
                {picked === b.at ? (
                  <DeleteLotsConfirm
                    lots={b.lots}
                    onCancel={() => setPicked(null)}
                    onDone={(n) => {
                      setPicked(null);
                      setDone(n);
                    }}
                  />
                ) : (
                  <button type="button" className="btn h-auto w-full justify-between gap-3 !rounded-[14px] px-3.5 py-2.5 text-left" onClick={() => setPicked(b.at)}>
                    <span className="flex min-w-0 flex-col">
                      <span>{whenText(b.at)}</span>
                      <span className="k truncate text-xs font-normal">
                        {plural(b.lots.length)}: {b.lots.map((l) => l.name).join(', ')}
                      </span>
                    </span>
                    <span className="shrink-0 text-[13px] text-warn">Excluir…</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <Actions>
        <button type="button" className="btn" onClick={onClose}>
          Fechar
        </button>
      </Actions>
    </Sheet>
  );
}
