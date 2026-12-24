import { useState, type ChangeEvent } from 'react';
import { CopyError, looksLikeCopy, readCopy, type CopyFarm } from '../lib/diagnosis/copy';
import { conditionLabel, type Diagnosis } from '../lib/diagnosis/diagnosis';
import { farmsHere, type PastureMatch } from '../lib/diagnosis/match';
import { byName } from '../lib/farm/names';
import { knownSpecies } from '../lib/farm/species';
import { plural } from '../lib/format';
import { formatBr } from '../lib/lots/dates';
import { readBytes } from '../lib/readBytes';
import { useApp } from '../state/AppContext';
import { ConditionMark } from './DiagnosisNote';
import { Actions, ErrorText, Field, Sheet, useAction } from './ui';

const many = (n: number) => plural(n, 'diagnóstico', 'diagnósticos');

/** Quantos piquetes são alterados ao mesmo tempo ao preencher o capim. */
const AT_ONCE = 5;

/**
 * Traz para a fazenda aberta os diagnósticos de uma cópia do PV Diagnóstico. Cada
 * pasto da cópia vai para o piquete que ocupa o mesmo lugar no mapa. Dá para
 * repetir com cópias mais novas: o que já entrou não entra de novo.
 */
export function ImportDiagnosisSheet({ onClose }: { onClose: () => void }) {
  const data = useApp((s) => s.data);
  const addDiagnoses = useApp((s) => s.addDiagnoses);
  const removeDiagnoses = useApp((s) => s.removeDiagnoses);
  const updatePaddock = useApp((s) => s.updatePaddock);
  const [readError, setReadError] = useState<string | null>(null);
  /** Fazendas da cópia que ficam no lugar da fazenda aberta, da que mais bate para a que menos bate. */
  const [here, setHere] = useState<{ farm: CopyFarm; matches: PastureMatch[] }[]>([]);
  const [index, setIndex] = useState(0);
  /** Pasto da cópia → piquete escolhido ('' = não importar). Começa pelo que casou no mapa. */
  const [links, setLinks] = useState<Record<string, string>>({});
  const [fill, setFill] = useState(true);
  const [done, setDone] = useState<{ ids: string[]; filled: string[]; problem: string | null } | null>(null);
  const [undone, setUndone] = useState(false);
  const { busy, error, setError, run } = useAction();
  if (!data) return null;

  const choose = (list: typeof here, i: number) => {
    setIndex(i);
    setLinks(Object.fromEntries(list[i].matches.map((m) => [m.pasture.ref, m.paddockId ?? ''])));
  };

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setHere([]);
    setReadError(null);
    setError(null);
    try {
      const bytes = await readBytes(file);
      if (!looksLikeCopy(bytes)) throw new CopyError('Este arquivo não é uma cópia do PV Diagnóstico. O KML da fazenda entra em Fazendas → Abrir fazenda.');
      const list = farmsHere(readCopy(bytes), data.paddocks);
      if (!list.length) {
        setReadError(`Nenhuma fazenda desta cópia fica no lugar de ${data.farm.name}. Se é outra fazenda, abra-a em Fazendas → Abrir fazenda, com este mesmo arquivo.`);
        return;
      }
      setHere(list);
      choose(list, 0);
    } catch (err) {
      setReadError(err instanceof CopyError ? err.message : 'Não deu para ler o arquivo.');
    }
  };

  const farm = here[index]?.farm;
  const rows = (farm?.pastures ?? []).flatMap((pasture) => (pasture.diagnosis ? [{ pasture, diagnosis: pasture.diagnosis, paddockId: links[pasture.ref] ?? '' }] : []));
  const have = new Set(data.diagnoses.map((d) => `${d.paddockId} ${d.at}`));
  const linked = rows.filter((r) => r.paddockId);
  const fresh = linked.filter((r) => !have.has(`${r.paddockId} ${r.diagnosis.at}`));
  const loose = rows.length - linked.length;
  const byId = new Map(data.paddocks.map((p) => [p.id, p]));
  const blanks = fresh.flatMap((r) => {
    const species = knownSpecies(r.diagnosis.species);
    return species && !byId.get(r.paddockId)?.species ? [{ paddockId: r.paddockId, species }] : [];
  });

  const setSpecies = async (list: { paddockId: string; species: string | null }[]) => {
    const ok: string[] = [];
    let problem: string | null = null;
    for (let i = 0; i < list.length && !problem; i += AT_ONCE) {
      const part = list.slice(i, i + AT_ONCE);
      const results = await Promise.all(part.map((x) => updatePaddock(x.paddockId, { species: x.species })));
      results.forEach((r, k) => {
        if (r.ok) ok.push(part[k].paddockId);
        else problem ??= r.error;
      });
    }
    return { ok, problem: problem as string | null };
  };

  const save = () =>
    void run(async () => {
      const r = await addDiagnoses(fresh.map((x) => ({ ...x.diagnosis, id: crypto.randomUUID(), paddockId: x.paddockId })));
      if (!r.ok) return r;
      const species = fill ? await setSpecies(blanks) : { ok: [], problem: null };
      setDone({ ids: r.value, filled: species.ok, problem: species.problem && `Os diagnósticos entraram, mas faltou preencher o capim de ${plural(blanks.length - species.ok.length, 'piquete', 'piquetes')}. ${species.problem}` });
      return r;
    });

  const undo = () =>
    void run(async () => {
      if (!done) return { ok: true as const, value: undefined };
      const r = await removeDiagnoses(done.ids);
      if (!r.ok) return r;
      const cleared = await setSpecies(done.filled.map((paddockId) => ({ paddockId, species: null })));
      if (cleared.problem) {
        // Guarda só o que falta, para o botão continuar de onde parou.
        setDone({ ids: [], filled: done.filled.filter((id) => !cleared.ok.includes(id)), problem: null });
        return { ok: false as const, error: `Os diagnósticos saíram, mas o capim preenchido ficou em parte dos piquetes. ${cleared.problem}` };
      }
      setUndone(true);
      return r;
    });

  if (done) {
    return (
      <Sheet title="Importar diagnóstico" onClose={onClose}>
        <p className="m-0 font-display text-[22px] font-bold text-brand" role="status">
          {undone ? 'Importação desfeita' : `${many(done.ids.length)} ${done.ids.length === 1 ? 'importado' : 'importados'}`}
        </p>
        {!undone && done.filled.length ? <p className="k m-0 text-sm">Capim preenchido em {plural(done.filled.length, 'piquete', 'piquetes')}.</p> : null}
        <ErrorText>{error ?? done.problem}</ErrorText>
        <Actions>
          <button type="button" className="btn btn-pri" onClick={onClose}>
            Fechar
          </button>
          {!undone && (done.ids.length || done.filled.length) ? (
            <button type="button" className="btn btn-danger" disabled={busy} onClick={undo}>
              {busy ? 'Desfazendo…' : 'Desfazer esta importação'}
            </button>
          ) : null}
        </Actions>
      </Sheet>
    );
  }

  const taken = new Set(linked.map((r) => r.paddockId));
  const options = [...data.paddocks].sort((a, b) => byName(a.name, b.name));
  const row = ({ pasture, diagnosis, paddockId }: (typeof rows)[number]) => (
    <li key={pasture.ref} className="flex flex-col gap-1.5 rounded-[14px] border border-line p-3">
      <span className="flex flex-wrap items-center gap-x-2 text-sm">
        <b className="min-w-0 break-words">{pasture.name}</b>
        <span className="flex items-center gap-1.5">
          <ConditionMark condition={diagnosis.condition} />
          <span className="k text-xs">
            {conditionLabel(diagnosis.condition)}, {formatBr(diagnosis.date)}
          </span>
        </span>
      </span>
      <select className="in" aria-label={`Piquete que recebe ${pasture.name}`} value={paddockId} onChange={(e) => setLinks((cur) => ({ ...cur, [pasture.ref]: e.target.value }))}>
        <option value="">Não importar</option>
        {options
          .filter((p) => p.id === paddockId || !taken.has(p.id))
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
      </select>
    </li>
  );
  // Quem não casou no mapa fica à vista, mesmo depois de escolhido, para a lista não pular.
  const matched = new Set(here[index]?.matches.filter((m) => m.paddockId).map((m) => m.pasture.ref));
  const unmatched = rows.filter((r) => !matched.has(r.pasture.ref));
  const paired = rows.filter((r) => matched.has(r.pasture.ref));

  return (
    <Sheet title="Importar diagnóstico" onClose={onClose}>
      <p className="note">
        No PV Diagnóstico, toque em <b>Menu → Cópia de segurança → SALVAR CÓPIA</b> e escolha aqui o arquivo que ele gerar. Cada pasto vai para o piquete que está no mesmo lugar do mapa, mesmo com outro nome.
      </p>
      <Field label="Cópia do PV Diagnóstico (.json)">
        {(id) => (
          <input
            id={id}
            type="file"
            accept=".json,application/json,application/octet-stream"
            onChange={(e) => void pick(e)}
            className="in py-2.5 file:mr-3 file:rounded-full file:border-0 file:bg-brand file:px-3.5 file:py-1.5 file:text-sm file:font-semibold file:text-onbrand"
          />
        )}
      </Field>
      <ErrorText>{readError}</ErrorText>

      {farm ? (
        <>
          {here.length > 1 ? (
            <Field label="Fazenda da cópia" hint="Mais de uma fazenda da cópia fica neste lugar. A primeira é a que mais bate com o mapa.">
              {(id) => (
                <select id={id} className="in" value={index} onChange={(e) => choose(here, Number(e.target.value))}>
                  {here.map((x, i) => (
                    <option key={x.farm.ref} value={i}>
                      {x.farm.name || 'Sem nome'}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : null}

          <p className="m-0 text-sm" aria-live="polite">
            <b>{farm.name || 'Fazenda sem nome'}</b>: <strong className="text-brand">{plural(fresh.length, 'diagnóstico novo', 'diagnósticos novos')}</strong>
            {linked.length > fresh.length ? ` · ${linked.length - fresh.length} já ${linked.length - fresh.length === 1 ? 'estava' : 'estavam'} aqui` : ''}
            {loose ? <span className="text-warn"> · {loose} sem piquete</span> : null}
          </p>
          {farm.skipped.diagnoses ? <p className="k m-0 text-xs">{many(farm.skipped.diagnoses)} da cópia com data impossível {farm.skipped.diagnoses === 1 ? 'ficou' : 'ficaram'} de fora.</p> : null}
          {!rows.length ? <p className="k m-0 text-sm">Esta fazenda ainda não tem nenhum pasto diagnosticado na cópia.</p> : null}
          {rows.length && linked.length && !fresh.length ? <p className="k m-0 text-sm">Tudo o que está nesta cópia já foi importado.</p> : null}

          {unmatched.length ? (
            <section className="flex flex-col gap-2" aria-label="Pastos sem piquete no mesmo lugar">
              <p className="m-0 text-sm">
                {unmatched.length === 1 ? 'Um pasto não tem' : `${unmatched.length} pastos não têm`} piquete no mesmo lugar do mapa. Se o desenho mudou, escolha qual é:
              </p>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">{unmatched.map(row)}</ul>
            </section>
          ) : null}
          {paired.length ? (
            <details className="rounded-[14px] border border-line2 p-3">
              <summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-semibold">▸ Conferir os {paired.length} ligados pelo mapa</summary>
              <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">{paired.map(row)}</ul>
            </details>
          ) : null}

          {blanks.length ? (
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm">
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand" checked={fill} onChange={(e) => setFill(e.target.checked)} />
              Preencher também o capim de {plural(blanks.length, 'piquete que está', 'piquetes que estão')} sem capim
            </label>
          ) : null}
          <ErrorText>{error}</ErrorText>
          <Actions>
            {fresh.length ? (
              <button type="button" className="btn btn-pri" disabled={busy} onClick={save}>
                {busy ? 'Importando…' : `Importar ${many(fresh.length)}`}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={onClose}>
              {fresh.length ? 'Cancelar' : 'Fechar'}
            </button>
          </Actions>
        </>
      ) : null}
    </Sheet>
  );
}

/** Confirma antes de apagar um diagnóstico ou todos os de um dia. A exclusão é suave e a tela oferece o desfazer. */
export function DeleteDiagnosesSheet({ list, what, onClose, onDone }: { list: Diagnosis[]; what: string; onClose: () => void; onDone: (deleted: Diagnosis[]) => void }) {
  const removeDiagnoses = useApp((s) => s.removeDiagnoses);
  const { busy, error, run } = useAction();
  return (
    <Sheet title="Apagar diagnóstico" onClose={onClose}>
      <p className="m-0">
        Apagar <b>{what}</b>? {list.length === 1 ? 'Ele sai' : 'Eles saem'} das telas e das contas. Dá para desfazer logo em seguida.
      </p>
      <ErrorText>{error}</ErrorText>
      <Actions>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run(() => removeDiagnoses(list.map((d) => d.id)), () => onDone(list))}>
          {busy ? 'Apagando…' : `Apagar ${many(list.length)}`}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Não apagar
        </button>
      </Actions>
    </Sheet>
  );
}
