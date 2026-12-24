import { useMemo, useState, type ReactNode } from 'react';
import { AnalysisHeader, Bar } from '../components/analysisUi';
import { ConditionMark, weedsText } from '../components/DiagnosisNote';
import { DeleteDiagnosesSheet, ImportDiagnosisSheet } from '../components/DiagnosisSheets';
import { Icon } from '../components/Icon';
import { ErrorText, useAction } from '../components/ui';
import { analyzeFarm } from '../lib/calc/analysis';
import { changes, stateAreas, strongWeeds, useByCondition, useByTrend, type Change, type PastureUse, type Trend } from '../lib/diagnosis/analysis';
import { CONDITIONS, conditionLabel, latestByPaddock, visits, type Diagnosis, type PastureCondition } from '../lib/diagnosis/diagnosis';
import { differs, type PaddockView } from '../lib/farm/farmView';
import { byName } from '../lib/farm/names';
import { REST_TARGET_DAYS } from '../lib/farm/modules';
import { CONDITION_COLORS, MAP_COLORS, textOn } from '../lib/farm/paddockStyle';
import { nf, plural } from '../lib/format';
import { addDays, formatBr, formatDayMonth, type IsoDate } from '../lib/lots/dates';
import { useApp, useCanEdit, useFarmView, type FarmScreenData } from '../state/AppContext';

const shortDate = (d: IsoDate) => `${formatDayMonth(d)}/${d.slice(2, 4)}`;
const pastos = (n: number) => plural(n, 'pasto', 'pastos');
const TREND: Record<Trend, { label: string; mark: string; tone: string }> = {
  piorou: { label: 'Piorou', mark: '▼', tone: 'text-warn' },
  melhorou: { label: 'Melhorou', mark: '▲', tone: 'text-brand' },
  igual: { label: 'Igual', mark: '=', tone: 'text-muted' },
};
const isBad = (c: PastureCondition | null | undefined) => c === 'degradado' || c === 'muito_falhado';

/**
 * Diagnóstico: o estado dos pastos nas visitas, o que mudou de uma para outra e
 * a lotação e o descanso que cada um teve. Os diagnósticos vêm da cópia do
 * aplicativo de campo (PV Diagnóstico). Tela de escritório.
 */
export function Diagnostico() {
  const fv = useFarmView();
  const diagnoses = useApp((s) => s.data?.diagnoses);
  const ready = useApp((s) => s.data?.diagnosesReady !== false);
  const restoreDiagnoses = useApp((s) => s.restoreDiagnoses);
  const canEdit = useCanEdit();
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<{ list: Diagnosis[]; what: string } | null>(null);
  /** Últimos apagados nesta tela, para o Desfazer. */
  const [deleted, setDeleted] = useState<Diagnosis[]>([]);
  const undo = useAction();
  if (!fv || !diagnoses) return null;

  return (
    <div className="flex flex-col gap-4 desk:gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <AnalysisHeader lead="O estado dos pastos nas visitas, junto com a lotação e o descanso." />
        {canEdit && ready ? (
          <button
            type="button"
            className="btn btn-pri"
            onClick={() => {
              // A mesma visita pode voltar pela cópia: o Desfazer antigo já não serve.
              setDeleted([]);
              setImporting(true);
            }}
          >
            Importar diagnóstico
          </button>
        ) : null}
      </div>

      {ready || !canEdit ? null : (
        <section className="card flex flex-col gap-2 border-warn/60" role="alert">
          <h2 className="h2 text-warn">Falta preparar o banco para o diagnóstico</h2>
          <p className="k m-0 max-w-[70ch]">
            No Supabase, abra o SQL Editor, cole o arquivo <b>supabase/pendentes.sql</b> e rode uma vez. Depois atualize esta tela.
          </p>
        </section>
      )}

      {deleted.length ? (
        <div className="note flex flex-wrap items-center justify-between gap-3" role="status">
          <span>{plural(deleted.length, 'diagnóstico apagado', 'diagnósticos apagados')}.</span>
          <button type="button" className="btn min-h-[44px] px-3.5 text-[13px]" disabled={undo.busy} onClick={() => void undo.run(() => restoreDiagnoses(deleted), () => setDeleted([]))}>
            Desfazer
          </button>
        </div>
      ) : null}
      <ErrorText>{undo.error}</ErrorText>

      {diagnoses.length ? (
        <Results fv={fv} diagnoses={diagnoses} onDelete={canEdit ? setDeleting : null} />
      ) : ready || !canEdit ? (
        <section className="card flex flex-col gap-2.5">
          <h2 className="h2">Nenhum diagnóstico ainda</h2>
          <p className="k m-0 max-w-[62ch]">
            O diagnóstico é feito no pasto, pelo aplicativo PV Diagnóstico. {canEdit ? 'Importe a cópia dele depois de cada visita: aqui' : 'Quando o consultor importar uma visita, aqui'} aparece a área em cada estado, o que mudou de uma visita para outra e a lotação e o descanso que cada pasto teve.
          </p>
        </section>
      ) : null}

      {importing ? <ImportDiagnosisSheet onClose={() => setImporting(false)} /> : null}
      {deleting ? (
        <DeleteDiagnosesSheet
          {...deleting}
          onClose={() => setDeleting(null)}
          onDone={(list) => {
            setDeleted(list);
            setDeleting(null);
          }}
        />
      ) : null}
    </div>
  );
}

type OnDelete = ((x: { list: Diagnosis[]; what: string }) => void) | null;

function Results({ fv, diagnoses, onDelete }: { fv: FarmScreenData; diagnoses: Diagnosis[]; onDelete: OnDelete }) {
  const { view } = fv;
  const latest = useMemo(() => latestByPaddock(diagnoses), [diagnoses]);
  const a = useMemo(() => analyzeFarm(view), [view]);
  const moved = useMemo(() => changes(view, diagnoses), [view, diagnoses]);

  // Igual ao Histórico: com suplemento, a comparação entre pastos é pela lotação de pasto.
  const pasture = differs(a.uaDays, a.uapDays);
  const unit = pasture ? 'UA/ha de pasto' : 'UA/ha';
  const value = (u: Pick<PastureUse, 'uaHa' | 'uapHa'>) => (pasture ? u.uapHa : u.uaHa);
  const average = (pasture ? a.uapHa : a.uaHa) ?? 0;
  const stocking = a.empty ? null : new Map(a.paddocks.map((p) => [p.paddockId, value(p)]));
  /** Lotação do pasto quando passa da média da fazenda no que a tela mostra; senão null. */
  const above = (id: string) => {
    const v = stocking?.get(id) ?? 0;
    return Math.round(v * 100) > Math.round(average * 100) ? v : null;
  };

  const grazing = view.paddocks.filter((p) => p.paddock.isGrazing);
  const areas = stateAreas(view, latest);
  const bad = areas.rows.filter((r) => isBad(r.condition)).reduce((s, r) => s + r.areaHa, 0);
  const marked = areas.rows.reduce((s, r) => s + r.areaHa, 0);
  const visited = grazing.filter((p) => latest.has(p.paddock.id));
  const days = [...new Set(diagnoses.map((d) => d.date))].sort().reverse();
  const old = visited.filter((p) => latest.get(p.paddock.id)!.date < addDays(view.today, -365));

  return (
    <>
      <section aria-label="Resumo do diagnóstico" className="grid gap-5 hero p-5 desk:grid-cols-[minmax(260px,1fr)_2fr] desk:items-center desk:gap-8 desk:p-6">
        <div className="flex flex-col">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">Degradado ou muito falhado</span>
          <p className="m-0 mt-3 flex items-baseline gap-3">
            <span className="big text-[52px] desk:text-[68px]">{nf(bad, 1)}</span>
            <span className="font-display text-[22px] font-bold">ha</span>
          </p>
          <p className="m-0 mt-1 text-sm">de {nf(marked, 1)} ha com estado marcado</p>
        </div>
        <dl className="m-0 grid grid-cols-2 gap-2 desk:grid-cols-4 desk:gap-3">
          {[
            { label: 'Pastos vistos', value: nf(visited.length), unit: `de ${nf(grazing.length)}` },
            { label: 'Área vista', value: nf(visited.reduce((s, p) => s + p.paddock.areaHa, 0), 1), unit: 'ha' },
            { label: 'Última visita', value: shortDate(days[0]), unit: '' },
            { label: 'Visitas', value: nf(days.length), unit: days.length === 1 ? 'dia' : 'dias' },
          ].map((x) => (
            <div key={x.label} className="flex flex-col gap-1 rounded-[14px] bg-onbrand/[0.07] px-3.5 py-3">
              <dt className="text-xs font-semibold">{x.label}</dt>
              <dd className="m-0 flex items-baseline gap-1.5">
                <span className="big text-[24px] desk:text-[28px]">{x.value}</span>
                <span className="text-xs font-semibold">{x.unit}</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {old.length ? (
        <p className="note">
          {old.length === 1 ? 'Um pasto tem' : `${old.length} pastos têm`} o último diagnóstico com mais de um ano. Vale refazer a visita antes de decidir por ele.
        </p>
      ) : null}

      <div className="grid gap-4 desk:grid-cols-2 desk:items-start desk:gap-5">
        <StateCard areas={areas} weeds={strongWeeds(view, latest)} />

        <section className="card flex flex-col gap-3.5" aria-label="Lotação e descanso por estado">
          <h2 className="h2">Lotação e descanso de cada estado</h2>
          {a.empty ? (
            <p className="k m-0 max-w-[62ch]">Sem movimentação de gado registrada ainda. Depois da primeira entrada de um lote num piquete, aqui aparece quanto gado e quanto descanso os pastos de cada estado vêm recebendo.</p>
          ) : (
            <ManagementRows rows={useByCondition(view, latest, a.from, addDays(a.to, 1))} value={value} unit={unit} average={average} from={a.from} to={a.to} alerts={grazing.filter((p) => isBad(latest.get(p.paddock.id)?.condition) && above(p.paddock.id) != null)} />
          )}
        </section>
      </div>

      <ChangesCard list={moved} value={value} unit={unit} />

      <section className="card flex flex-col gap-3" aria-label="Pasto por pasto">
        <h2 className="h2">Pasto por pasto</h2>
        {[...CONDITIONS.map((c) => c.id), null].map((c) => {
          const list = visited.filter((p) => latest.get(p.paddock.id)!.condition === c).sort((x, y) => byName(x.paddock.name, y.paddock.name));
          return list.length ? (
            <Group key={c ?? 'sem'} title={conditionLabel(c)} condition={c} paddocks={list} open={isBad(c)}>
              {list.map((p) => (
                <PastureRow
                  key={p.paddock.id}
                  p={p}
                  list={visits(diagnoses, p.paddock.id)}
                  above={isBad(c) ? above(p.paddock.id) : null}
                  stocking={stocking?.get(p.paddock.id) ?? null}
                  average={average}
                  unit={unit}
                  // Anotações do mesmo dia são a mesma visita: saem juntas, senão a corrigida voltaria a valer.
                  onDelete={onDelete ? (last) => onDelete({ list: diagnoses.filter((d) => d.paddockId === last.paddockId && d.date === last.date), what: `o diagnóstico de ${p.paddock.name}, de ${formatBr(last.date)}` }) : null}
                />
              ))}
            </Group>
          ) : null;
        })}
        {visited.length < grazing.length ? (
          <Group title="Sem diagnóstico" condition={null} paddocks={grazing.filter((p) => !latest.has(p.paddock.id))}>
            <li className="k py-2.5 text-sm">
              {grazing
                .filter((p) => !latest.has(p.paddock.id))
                .map((p) => p.paddock.name)
                .sort(byName)
                .join(', ')}
            </li>
          </Group>
        ) : null}
      </section>

      <details className="card group">
        <summary className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 font-display text-[17px] font-semibold">
          Visitas registradas ({days.length})
          <Chevron />
        </summary>
        <ul className="m-0 mt-2 flex list-none flex-col p-0">
          {days.map((day) => {
            const list = diagnoses.filter((d) => d.date === day);
            const n = new Set(list.map((d) => d.paddockId)).size;
            return (
              <li key={day} className="flex items-center justify-between gap-3 border-t border-line py-1.5">
                <span className="text-sm">
                  <b>{formatBr(day)}</b> <span className="k">· {pastos(n)}</span>
                </span>
                {onDelete ? (
                  <button type="button" className="btn btn-danger shrink-0 px-3.5 text-[13px]" aria-label={`Apagar a visita de ${formatBr(day)}`} onClick={() => onDelete({ list, what: `os diagnósticos de ${pastos(n)}, da visita de ${formatBr(day)}` })}>
                    Apagar…
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </details>
    </>
  );
}

function StateCard({ areas, weeds }: { areas: ReturnType<typeof stateAreas>; weeds: ReturnType<typeof strongWeeds> }) {
  const total = areas.totalHa || 1;
  const parts = [
    ...areas.rows.map((r) => ({ key: r.condition as string, label: conditionLabel(r.condition), color: CONDITION_COLORS[r.condition] as string, ...r })),
    { key: 'sem_estado', label: conditionLabel(null), color: MAP_COLORS.looseOccupied as string, ...areas.unmarked },
    { key: 'sem', label: 'Sem diagnóstico', color: MAP_COLORS.unknown as string, ...areas.missing },
  ].filter((p) => p.paddocks > 0 || CONDITIONS.some((c) => c.id === p.key));
  const pct = (ha: number) => `${nf((ha / total) * 100)}%`;
  return (
    <section className="card flex flex-col gap-3.5" aria-label="Área em cada estado">
      <h2 className="h2">Área em cada estado</h2>
      <div className="flex h-7 gap-0.5" role="img" aria-label={parts.map((p) => `${p.label}: ${nf(p.areaHa, 1)} ha, ${pct(p.areaHa)}`).join('; ')}>
        {parts
          .filter((p) => p.areaHa > 0)
          .map((p) => (
            <span key={p.key} title={`${p.label}: ${nf(p.areaHa, 1)} ha (${pct(p.areaHa)})`} className="flex min-w-[4px] items-center justify-start rounded-[4px] text-xs font-semibold" style={{ flex: `${p.areaHa} 1 0`, background: p.color, color: textOn(p.color) }}>
              {p.areaHa / total >= 0.16 ? <span className="pl-2">{pct(p.areaHa)}</span> : null}
            </span>
          ))}
      </div>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="k text-right text-xs">
            <th className="py-1 text-left font-medium">Último diagnóstico</th>
            <th className="py-1 pl-2 font-medium">Pastos</th>
            <th className="py-1 pl-2 font-medium">ha</th>
            <th className="py-1 pl-2 font-medium">Área útil</th>
          </tr>
        </thead>
        <tbody>
          {parts.map((p) => (
            <tr key={p.key} className="border-t border-line text-right">
              <th scope="row" className="py-2 text-left font-semibold">
                <span className="flex items-center gap-2">
                  <i aria-hidden="true" className="h-3 w-3 shrink-0 rounded-[4px]" style={{ background: p.color }} />
                  {p.label}
                </span>
              </th>
              <td className="py-2 pl-2">{p.paddocks}</td>
              <td className="py-2 pl-2">{nf(p.areaHa, 1)}</td>
              <td className="py-2 pl-2">{pct(p.areaHa)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-col gap-2.5 border-t border-line pt-3.5">
        <h3 className="m-0 font-display text-[16px] font-semibold">Invasoras em nível importante ou pior</h3>
        {weeds.length ? (
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {weeds.map((w) => (
              <li key={w.key} className="flex flex-col gap-1">
                <span className="flex items-baseline justify-between gap-3 text-sm">
                  <b>{w.label}</b>
                  <span className="whitespace-nowrap">
                    <b>{nf(w.areaHa, 1)} ha</b> <span className="k text-xs">· {pastos(w.paddocks)}</span>
                  </span>
                </span>
                <Bar fraction={w.areaHa / total} tone="ramp" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="k m-0 text-sm">Nenhum pasto, na última visita de cada um.</p>
        )}
        {weeds.length ? <p className="k m-0 text-xs">Barra cheia: toda a área útil da fazenda. O mesmo pasto pode ter mais de uma invasora.</p> : null}
      </div>
    </section>
  );
}

const dias = (n: number) => plural(n, 'dia', 'dias');
const restText = (u: PastureUse) => (!u.grazedDays ? 'sem gado no período' : u.restDays == null ? 'descanso ainda sem medida' : `descanso médio de ${dias(Math.round(u.restDays))}`);

function ManagementRows({ rows, value, unit, average, from, to, alerts }: { rows: ReturnType<typeof useByCondition>; value: (u: PastureUse) => number; unit: string; average: number; from: IsoDate; to: IsoDate; alerts: PaddockView[] }) {
  const max = Math.max(...rows.map((r) => value(r.use)), average, 0.0001);
  return (
    <>
      <p className="k m-0 text-sm">
        De {formatBr(from)} a {formatBr(to)}, o mesmo período do Histórico. Média da fazenda: {nf(average, 2)} {unit}.
      </p>
      {alerts.length ? (
        <p className="note border-warn/60 text-text">
          <b className="text-warn">Degradado ou muito falhado, com lotação acima da média:</b> {alerts.map((p) => p.paddock.name).sort(byName).join(', ')}.
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((r) => (
          <li key={r.condition} className="flex flex-col gap-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2 text-sm font-bold">
                <ConditionMark condition={r.condition} />
                {conditionLabel(r.condition)}
              </span>
              <span className="whitespace-nowrap">
                <span className="big text-[20px]">{nf(value(r.use), 2)}</span> <span className="k text-xs">{unit}</span>
              </span>
            </span>
            <Bar fraction={value(r.use) / max} tone={isBad(r.condition) && value(r.use) > average ? 'warn' : 'brand'} mark={average / max} />
            <span className="k text-xs">
              {pastos(r.paddocks)} · {nf(r.areaHa, 1)} ha · {restText(r.use)}
            </span>
          </li>
        ))}
      </ul>
      <p className="k m-0 text-xs">
        Lotação do período, com o descanso na conta. Traço escuro: média da fazenda. Descanso: dias entre a saída e a volta do gado; o que está em andamento só entra se já for mais longo que a média do pasto, ou que {REST_TARGET_DAYS} dias se o gado ainda não voltou. É comparação, não prova de causa: solo, capim, adubação e chuva também mudam o pasto.
      </p>
    </>
  );
}

function ChangesCard({ list, value, unit }: { list: Change[]; value: (u: PastureUse) => number; unit: string }) {
  const order: Trend[] = ['piorou', 'melhorou', 'igual'];
  const sorted = [...list].sort((x, y) => order.indexOf(x.trend) - order.indexOf(y.trend) || byName(x.paddock.paddock.name, y.paddock.paddock.name));
  const groups = useByTrend(list);
  const late = list.find((c) => c.use && c.since > c.before.date);
  return (
    <section className="card flex flex-col gap-3.5" aria-label="Antes e depois">
      <h2 className="h2">Antes e depois</h2>
      {list.length ? (
        <>
          <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 desk:grid-cols-3">
            {order.map((t) => {
              const g = groups.find((x) => x.trend === t);
              return g ? (
                <li key={t} className="flex flex-col gap-1 rounded-[14px] bg-bg px-3.5 py-3">
                  <span className="flex items-baseline gap-2">
                    <span aria-hidden="true" className={`font-bold ${TREND[t].tone}`}>
                      {TREND[t].mark}
                    </span>
                    <b>{TREND[t].label}</b>
                    <span className="k text-sm">
                      {pastos(g.paddocks)}, {nf(g.areaHa, 1)} ha
                    </span>
                  </span>
                  <span className="k text-xs">
                    {!g.use
                      ? 'Sem registro de gado entre as visitas'
                      : g.use.grazedDays
                        ? `${nf(value(g.use), 2)} ${unit} entre as visitas, com descanso em ${nf((1 - g.use.grazedDays / g.use.days) * 100)}% dos dias`
                        : 'Sem gado entre as visitas'}
                  </span>
                </li>
              ) : null;
            })}
          </ul>
          <ul className="m-0 flex list-none flex-col p-0">
            {sorted.map((c) => (
              <li key={c.paddock.paddock.id} className="flex flex-col gap-1 border-t border-line py-2.5 text-sm">
                <span className="flex items-baseline justify-between gap-3">
                  <b className="min-w-0 truncate">{c.paddock.paddock.name}</b>
                  <span className={`whitespace-nowrap font-semibold ${TREND[c.trend].tone}`}>
                    <span aria-hidden="true">{TREND[c.trend].mark}</span> {TREND[c.trend].label}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <StateAt d={c.before} />
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-label="passou para">→</span>
                    <StateAt d={c.after} />
                  </span>
                </span>
                <span className="k text-xs">
                  {!c.use
                    ? 'Sem registro de gado entre as visitas'
                    : c.use.grazedDays
                      ? `${nf(value(c.use), 2)} ${unit} · ${dias(c.use.grazedDays)} com gado e ${c.use.days - c.use.grazedDays} de descanso`
                      : `Sem gado entre as visitas: ${dias(c.use.days)} de descanso`}
                </span>
              </li>
            ))}
          </ul>
          {late ? <p className="k m-0 text-xs">O registro de gado da fazenda começa em {formatBr(late.since)}. Onde a primeira visita é de antes, a conta começa nesse dia.</p> : null}
        </>
      ) : (
        <p className="k m-0 max-w-[62ch]">Nenhum pasto tem dois diagnósticos em dias diferentes. Depois da próxima visita, aqui aparece o que melhorou e o que piorou, com a lotação e o descanso entre as duas datas.</p>
      )}
    </section>
  );
}

/** Seta de abrir e fechar; gira com o `details` de classe `group` em volta. */
const Chevron = () => (
  <span aria-hidden="true" className="shrink-0 text-[20px] leading-none text-muted transition-transform group-open:rotate-90">
    ▸
  </span>
);

/** Estado e data de uma visita, sem quebrar entre a cor e o nome. */
function StateAt({ d }: { d: Diagnosis }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <ConditionMark condition={d.condition} />
      {conditionLabel(d.condition)} <span className="k text-xs">({shortDate(d.date)})</span>
    </span>
  );
}

function Group({ title, condition, paddocks, open = false, children }: { title: string; condition: PastureCondition | null; paddocks: PaddockView[]; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group rounded-[14px] border border-line2 px-3.5">
      <summary className="flex min-h-[48px] cursor-pointer items-center gap-2 text-sm">
        <ConditionMark condition={condition} />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <b className="font-display text-[16px] font-semibold">{title}</b>
          <span className="k text-xs">
            {pastos(paddocks.length)} · {nf(paddocks.reduce((s, p) => s + p.paddock.areaHa, 0), 1)} ha
          </span>
        </span>
        <Chevron />
      </summary>
      <ul className="m-0 flex list-none flex-col p-0 pb-1">{children}</ul>
    </details>
  );
}

function PastureRow({ p, list, above, stocking, average, unit, onDelete }: { p: PaddockView; list: Diagnosis[]; above: number | null; stocking: number | null; average: number; unit: string; onDelete: ((last: Diagnosis) => void) | null }) {
  const [last, ...before] = list;
  const weeds = weedsText(last);
  return (
    <li className="flex items-start justify-between gap-3 border-t border-line py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5 text-sm">
        <span>
          <b>{p.paddock.name}</b>{' '}
          <span className="k text-xs">
            {nf(p.paddock.areaHa, 1)} ha · {formatBr(last.date)}
            {last.species ? ` · ${last.species}` : ''}
          </span>
        </span>
        {weeds ? <span className="k text-xs">Invasoras: {weeds}</span> : null}
        {last.note ? <span className="k whitespace-pre-line break-words text-xs">“{last.note}”</span> : null}
        {before.length ? <span className="k text-xs">Antes: {before.map((d) => `${conditionLabel(d.condition).toLowerCase()} em ${shortDate(d.date)}`).join(', ')}</span> : null}
        {above != null ? (
          <span className="text-xs font-semibold text-warn">
            {nf(above, 2)} {unit}, acima da média da fazenda ({nf(average, 2)})
          </span>
        ) : stocking != null ? (
          <span className="k text-xs">
            {nf(stocking, 2)} {unit} no período
          </span>
        ) : null}
      </div>
      {onDelete ? (
        <button type="button" className="btn h-[44px] w-[44px] shrink-0 !border-transparent !px-0 text-muted" aria-label={`Apagar o diagnóstico de ${p.paddock.name} de ${formatBr(last.date)}`} title="Apagar" onClick={() => onDelete(last)}>
          <Icon name="trash" />
        </button>
      ) : null}
    </li>
  );
}
