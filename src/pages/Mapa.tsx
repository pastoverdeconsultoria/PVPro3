import { useEffect, useMemo, useRef, useState } from 'react';
import { DiagnosisNote } from '../components/DiagnosisNote';
import { FarmMap, type MapShape } from '../components/FarmMap';
import { MoveSheet } from '../components/LotSheets';
import { SpeciesSelect } from '../components/SpeciesSelect';
import { Actions, ErrorText, Field, Sheet, useAction } from '../components/ui';
import { CONDITIONS, latestByPaddock, type Diagnosis } from '../lib/diagnosis/diagnosis';
import { differs, type PaddockView, type PeriodView } from '../lib/farm/farmView';
import { CONDITION_COLORS, conditionStyle, MAP_COLORS, MAP_LEGEND, MAP_TEXT, moduleStyle, paddockStatusText, paddockStyle } from '../lib/farm/paddockStyle';
import { nf } from '../lib/format';
import { pointInPolygon } from '../lib/geo';
import { formatBr, formatDayMonth, todayLocal } from '../lib/lots/dates';
import { geoProblem, useGeolocation } from '../lib/useGeolocation';
import { useApp, useCanEdit, useFarmView, type FarmScreenData } from '../state/AppContext';

type ColorBy = 'modulo' | 'descanso' | 'estado';
const COLOR_BY: Record<ColorBy, string> = { modulo: 'Módulo', descanso: 'Descanso', estado: 'Estado' };

export function Mapa() {
  const fv = useFarmView();
  const data = useApp((s) => s.data);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'editar' | 'mover' | null>(null);
  const [colorBy, setColorBy] = useState<ColorBy>('modulo');
  const latest = useMemo(() => latestByPaddock(data?.diagnoses ?? []), [data?.diagnoses]);

  const shapes: MapShape[] = useMemo(
    () => (data ? data.paddocks.map((p) => ({ id: p.id, name: p.name, rings: p.geom.coordinates })) : []),
    [data?.paddocks],
  );
  // GPS: onde o aparelho está, e em qual piquete isso cai.
  const [locating, setLocating] = useState(false);
  const gps = useGeolocation(locating);
  const here = useMemo(() => {
    if (!data || gps.lat == null || gps.lon == null) return null;
    return data.paddocks.find((p) => pointInPolygon([gps.lon!, gps.lat!], p.geom.coordinates)) ?? null;
  }, [data, gps.lat, gps.lon]);
  // Na primeira posição, abre o cartão do piquete onde a pessoa está.
  const opened = useRef(false);
  useEffect(() => {
    if (!locating) opened.current = false;
    else if (here && !opened.current) {
      opened.current = true;
      setSelectedId(here.id);
    }
  }, [locating, here]);

  if (!fv || !data) return null;

  const { view } = fv;
  const selected = selectedId ? view.paddockById.get(selectedId) ?? null : null;
  const hasLots = view.lots.some((l) => l.heads > 0);
  // Só aparece a cor que tem dado: sem módulo nem diagnóstico, é a do descanso.
  const options: ColorBy[] = [...(fv.modules.length ? (['modulo'] as const) : []), 'descanso', ...(latest.size ? (['estado'] as const) : [])];
  const mode: ColorBy = options.includes(colorBy) ? colorBy : options[0];
  const byModule = mode === 'modulo';
  const grazing = view.paddocks.filter((p) => p.paddock.isGrazing);
  const legend = {
    modulo: () => [
      ...fv.modules.filter((m) => m.paddocks.length).map((m) => ({ color: m.module.color, label: m.module.name })),
      ...(grazing.some((p) => !fv.moduleOf.has(p.paddock.id)) ? [{ color: MAP_COLORS.loose, label: 'Sem módulo' }] : []),
    ],
    descanso: () => MAP_LEGEND,
    estado: () => [
      ...CONDITIONS.map((c) => ({ color: CONDITION_COLORS[c.id], label: c.label })),
      ...(grazing.some((p) => !latest.get(p.paddock.id)?.condition) ? [{ color: MAP_COLORS.unknown, label: 'Sem diagnóstico' }] : []),
    ],
  }[mode]();

  return (
    <div className="flex flex-col gap-4 desk:gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="big m-0 text-[30px] desk:text-[34px]">Mapa</h1>
        <p className="k m-0">
          {view.totals.occupied} {view.totals.occupied === 1 ? 'piquete ocupado' : 'piquetes ocupados'} · {view.totals.resting} em descanso · {nf(view.totals.grazingAreaHa, 1)} ha úteis
        </p>
      </div>

      <section className="card flex flex-col gap-3 !p-3 desk:!p-5" aria-label="Mapa dos piquetes">
        {options.length > 1 ? (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Cor do mapa">
            <span className="k text-xs">Cor por</span>
            {options.map((v) => (
              <button key={v} type="button" className={`btn px-3 text-[13px] ${mode === v ? 'chip-on' : ''}`} aria-pressed={mode === v} aria-label={v === 'estado' ? 'Estado do pasto' : undefined} onClick={() => setColorBy(v)}>
                {COLOR_BY[v]}
              </button>
            ))}
          </div>
        ) : null}
        <ul className="m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0 text-xs text-muted" aria-label="Legenda">
          {legend.map((l) => (
            <li key={l.label} className="flex items-center gap-1.5">
              <i aria-hidden="true" className="h-3 w-3 rounded-[4px]" style={{ background: l.color }} />
              {l.label}
            </li>
          ))}
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true">🐮</span>
            {byModule ? 'Com gado (tom escuro)' : 'Com gado'}
          </li>
          {data.waterPoints.length ? (
            <li className="flex items-center gap-1.5">
              <i aria-hidden="true" className="h-3 w-3 rounded-full bg-proj" />
              Bebedouro
            </li>
          ) : null}
        </ul>
        <FarmMap
          label="Piquetes da fazenda"
          shapes={shapes}
          points={data.waterPoints}
          me={gps.status === 'ok' && gps.lat != null && gps.lon != null ? { lat: gps.lat, lon: gps.lon } : null}
          selectedId={selectedId}
          onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
          styleOf={(id) => {
            const p = view.paddockById.get(id);
            if (!p) return { fill: MAP_COLORS.unknown, text: MAP_TEXT };
            if (mode === 'estado') return conditionStyle(p, latest.get(id)?.condition ?? null);
            return byModule ? moduleStyle(p, fv.moduleOf.get(id)?.color ?? null) : paddockStyle(p);
          }}
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2" aria-label="Minha posição">
          <button type="button" className={`btn ${locating ? 'chip-on' : ''}`} aria-pressed={locating} onClick={() => setLocating((v) => !v)}>
            📍 {locating ? 'Parar de me localizar' : 'Onde estou'}
          </button>
          {locating ? (
            <span className="min-w-0 flex-1 text-sm" role="status">
              {gps.status === 'buscando'
                ? 'Procurando o sinal do GPS…'
                : gps.status === 'ok'
                  ? here
                    ? <>Você está em <b>{here.name}</b> <span className="k text-xs">(±{nf(gps.accuracyM ?? 0, 0)} m)</span></>
                    : <>Você está fora dos piquetes do mapa <span className="k text-xs">(±{nf(gps.accuracyM ?? 0, 0)} m)</span></>
                  : <span className="text-warn">{geoProblem(gps.status)}</span>}
            </span>
          ) : null}
        </div>
        {!selected ? <p className="k m-0 text-xs">Toque num piquete para ver se está ocupado e as últimas informações.</p> : null}
      </section>

      {selected ? (
        <PaddockCard p={selected} fv={fv} diagnosis={latest.get(selected.paddock.id) ?? null} canMove={hasLots} onEdit={() => setSheet('editar')} onMove={() => setSheet('mover')} />
      ) : null}

      <details className="card">
        <summary className="cursor-pointer font-display text-[17px] font-semibold">Lista de piquetes e áreas</summary>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="k text-left text-xs">
                <th className="py-1.5 pr-3 font-medium">Piquete</th>
                <th className="py-1.5 pr-3 text-right font-medium">ha</th>
                <th className="py-1.5 font-medium">Situação</th>
              </tr>
            </thead>
            <tbody>
              {view.paddocks.map((p) => (
                <tr key={p.paddock.id} className="border-t border-line">
                  <td className="pr-3">
                    <button type="button" className="min-h-[44px] cursor-pointer border-0 bg-transparent p-0 text-left text-text underline decoration-line2 underline-offset-4" onClick={() => setSelectedId(p.paddock.id)}>
                      {p.paddock.name}
                    </button>
                  </td>
                  <td className="py-2 pr-3 text-right">{nf(p.paddock.areaHa, 2)}</td>
                  <td className="k py-2">{p.paddock.isGrazing || p.occupants.length ? paddockStatusText(p) : 'fora do pastejo'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line2 font-semibold">
                <td className="py-2 pr-3">Área útil</td>
                <td className="py-2 pr-3 text-right">{nf(view.totals.grazingAreaHa, 2)}</td>
                <td className="k py-2 font-normal">total do mapa: {nf(view.totals.totalAreaHa, 2)} ha</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </details>

      {sheet === 'editar' && selected ? <PaddockSheet p={selected} onClose={() => setSheet(null)} /> : null}
      {sheet === 'mover' && selected ? <MoveSheet paddockId={selected.paddock.id} onClose={() => setSheet(null)} /> : null}
    </div>
  );
}

/** Lotação de um período em texto; mostra a versão "de pasto" só quando o suplemento muda o número. */
function stocking(p: Pick<PeriodView, 'uaHa' | 'uapHa'>): string {
  return `${nf(p.uaHa, 2)} UA/ha${differs(p.uaHa, p.uapHa) ? ` (${nf(p.uapHa, 2)} de pasto)` : ''}`;
}

const dias = (n: number) => `${n} ${n === 1 ? 'dia' : 'dias'}`;

/**
 * Cartão do piquete tocado. Regra do Lucas: só diz se está ocupado e as últimas
 * informações, entre elas o último diagnóstico do pasto. O acumulado do ano não
 * entra aqui (fica na Análise).
 */
function PaddockCard({ p, fv, diagnosis, canMove, onEdit, onMove }: { p: PaddockView; fv: FarmScreenData; diagnosis: Diagnosis | null; canMove: boolean; onEdit: () => void; onMove: () => void }) {
  const canEdit = useCanEdit();
  const occupied = p.occupants.length > 0;
  const module = fv.moduleOf.get(p.paddock.id);
  const meta = [`${nf(p.paddock.areaHa, 2)} ha`, p.paddock.species ?? 'capim não informado', module?.name ?? (p.paddock.isGrazing ? 'sem módulo' : null)].filter(Boolean);

  return (
    <section className="card flex flex-col gap-3.5" aria-label={`Piquete ${p.paddock.name}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="h2">{p.paddock.name}</h2>
          <span className="k">{meta.join(' · ')}</span>
        </div>
        <span className={`chip ${occupied ? 'chip-on' : ''}`}>{occupied ? 'Ocupado' : p.paddock.isGrazing ? 'Vazio' : 'Fora do pastejo'}</span>
      </div>

      {occupied ? (
        <>
          <p className="m-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className="big text-[38px] text-brand">{nf(p.instantUaHa ?? 0, 2)}</span>
            <span className="font-display text-[17px] font-bold">UA/ha</span>
            <span className="k">lotação instantânea · dia {p.dayOfUse} de uso</span>
          </p>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm">
            {p.occupants.map((o) => (
              <li key={o.lot.id}>
                <b>{o.lot.name}</b>: {nf(o.heads)} cabeças, {nf(o.ua, 0)} UA, desde {o.location.kind === 'no_piquete' ? formatBr(o.location.since) : ''}
              </li>
            ))}
          </ul>
          {p.current ? (
            <p className="k m-0 text-sm">
              Ocorrida até agora: <b className="text-text">{stocking(p.current)}</b>, em {dias(p.current.days)} de pastejo.
            </p>
          ) : null}
        </>
      ) : (
        <div className="flex flex-col gap-1.5 text-sm">
          {p.restDays != null && p.lastExit ? (
            <p className="m-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="big text-[38px]">{p.restDays}</span>
              <span className="font-display text-[17px] font-bold">{p.restDays === 1 ? 'dia de descanso' : 'dias de descanso'}</span>
              <span className="k">
                última saída em {formatBr(p.lastExit.date)}
                {p.lastExit.source === 'abertura' ? ' (informada na abertura)' : ''}
              </span>
            </p>
          ) : (
            <p className="k m-0">Sem dado de saída: nenhuma movimentação registrada neste piquete.</p>
          )}
          {p.lastPeriod ? (
            <>
              <p className="k m-0">
                Último pastejo: {p.lastPeriod.lotIds.map(fv.lotName).join(' e ')}, de {formatDayMonth(p.lastPeriod.start)} a {formatDayMonth(p.lastPeriod.end)} ({dias(p.lastPeriod.days)}).
              </p>
              <p className="m-0">
                Lotação ocorrida: <b>{stocking(p.lastPeriod)}</b>
              </p>
              {p.cycleUaHa != null && p.cycleUapHa != null ? (
                <p className="m-0">
                  Global do ciclo: <b>{stocking({ uaHa: p.cycleUaHa, uapHa: p.cycleUapHa })}</b> <span className="k">(pastejo mais descanso até hoje)</span>
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      )}

      {diagnosis ? (
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          <span className="k text-xs">Último diagnóstico do pasto</span>
          <DiagnosisNote d={diagnosis} />
        </div>
      ) : null}

      <Actions>
        {canMove ? (
          <button type="button" className="btn btn-pri" onClick={onMove}>
            Mover lote para cá
          </button>
        ) : null}
        {canEdit ? (
          <button type="button" className="btn" onClick={onEdit}>
            Editar piquete
          </button>
        ) : null}
      </Actions>
    </section>
  );
}

function PaddockSheet({ p, onClose }: { p: PaddockView; onClose: () => void }) {
  const updatePaddock = useApp((s) => s.updatePaddock);
  const [name, setName] = useState(p.paddock.name);
  const [species, setSpecies] = useState(p.paddock.species);
  const [grazing, setGrazing] = useState(p.paddock.isGrazing);
  const [lastExit, setLastExit] = useState(p.paddock.initialLastExit ?? '');
  const { busy, error, run } = useAction();

  const save = () =>
    void run(
      () => updatePaddock(p.paddock.id, { name, species, isGrazing: grazing, initialLastExit: lastExit || null }),
      onClose,
    );

  return (
    <Sheet title={`Editar ${p.paddock.name}`} onClose={onClose}>
      <Field label="Nome">{(id) => <input id={id} className="in" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Capim">{(id) => <SpeciesSelect id={id} value={species} empty="Não informado" onChange={setSpecies} />}</Field>
      <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm">
        <input type="checkbox" className="h-5 w-5 accent-brand" checked={grazing} onChange={(e) => setGrazing(e.target.checked)} />
        Área de pastejo (entra na área útil)
      </label>
      <Field label="Última saída de gado antes do app (opcional)" hint="Só vale enquanto não houver saída registrada aqui. Serve para o descanso não começar sem dado.">
        {(id) => <input id={id} className="in" type="date" max={todayLocal()} value={lastExit} onChange={(e) => setLastExit(e.target.value)} />}
      </Field>
      <p className="k m-0 text-xs">A área ({nf(p.paddock.areaHa, 2)} ha) vem do mapa e não é editada aqui.</p>
      <ErrorText>{error}</ErrorText>
      <Actions>
        <button type="button" className="btn btn-pri" disabled={busy} onClick={save}>
          {busy ? 'Gravando…' : 'Gravar'}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancelar
        </button>
      </Actions>
    </Sheet>
  );
}
