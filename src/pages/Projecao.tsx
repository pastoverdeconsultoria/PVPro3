import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { Actions, ErrorText, Field, Sheet, useAction } from '../components/ui';
import { averageOver, capacityOf, headsPlan, nitrogenPlan, PROJECTION, projectScope, wetSeason, type HeadsPlan, type ProjScope, type ProjSeries } from '../lib/calc/projection';
import { HISTORY_YEARS } from '../lib/climate/openMeteo';
import { CAD_MM, HORIZON } from '../lib/climate/water';
import { CONDITION_LABEL, M_REF } from '../lib/farm/modules';
import { monthLabel } from '../lib/farm/rain';
import { nf, parseNum } from '../lib/format';
import { formatBr, todayLocal } from '../lib/lots/dates';
import { canShareFile, downloadFile, shareFile } from '../lib/report/deliver';
import { projectionPdfBlob, reportFileName, type ProjectionReport } from '../lib/report/projectionPdf';
import { useApp, useClimateModel, useFarmView, type FarmScreenData, useCanEdit } from '../state/AppContext';

const monthKey = (m: { year: number; month: number }) => `${m.year}-${String(m.month + 1).padStart(2, '0')}`;
/** 'nov' no ano corrente, 'jan/27' nos outros. */
const shortMonth = (m: { year: number; month: number }, currentYear: number) =>
  `${monthLabel(monthKey(m)).slice(0, 3)}${m.year === currentYear ? '' : `/${String(m.year).slice(2)}`}`;

/** Cores das curvas, com contraste de pelo menos 3:1 no cartão branco. */
const SERIES_COLOR: Record<ProjSeries['key'], string> = { extensiva: '#D55181', adubada: '#3987E5', calibrado: '#3987E5' };

const valueAt = (s: ProjSeries, k: number, scenario = 1) => s.capacity[scenario].get(k) ?? Number.NaN;
/** Número com casas, ou '—' quando o mês não tem dado. */
const fmt = (v: number, digits = 2) => (Number.isFinite(v) ? nf(v, digits) : '—');
const MONTH_SHORT = Array.from({ length: 12 }, (_, m) => monthLabel(`2000-${String(m + 1).padStart(2, '0')}`).slice(0, 3));
/** 'nov a abr' */
const seasonLabel = (months: number[]) => `${MONTH_SHORT[months[0]]} a ${MONTH_SHORT[months[months.length - 1]]}`;

const HEADS_NOTE = 'Contado em animais com o peso e o suplemento de hoje: se ganharem peso, cabem menos. Os meses não se somam: quem sai num mês não precisa sair de novo no outro.';

/** A conta em uma frase: quando começa a faltar e quantas tirar até o pior mês. */
function headsText(h: HeadsPlan, label: (m: HeadsPlan['rows'][number]['month']) => string): string {
  if (!h.firstShort || !h.worst) return `O pasto sustenta as ${nf(h.heads)} cabeças de hoje nos 12 meses, no cenário normal.`;
  const first = `Falta pasto já em ${label(h.firstShort.month)}: sobram ${nf(-h.firstShort.balance)} cabeças.`;
  return h.worst.k === h.firstShort.k ? first : `${first} No pior mês, ${label(h.worst.month)}, sobram ${nf(-h.worst.balance)}.`;
}

function Swatch({ color }: { color: string }) {
  return <i aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: color }} />;
}

/**
 * Projeção de capacidade de suporte e conta inversa de N. Tela de escritório.
 * Tudo aqui é hipótese ainda não validada com fazenda real, e a tela diz isso.
 */
export function Projecao() {
  const fv = useFarmView();
  const cm = useClimateModel();
  const state = useApp((s) => s.climateState);
  const error = useApp((s) => s.climateError);
  const stale = useApp((s) => s.climateStale);
  const loadClimate = useApp((s) => s.loadClimate);
  const useCalibrated = useApp((s) => s.useCalibratedM);
  const setUseCalibrated = useApp((s) => s.setUseCalibratedM);
  const [scope, setScope] = useState('farm');
  const [target, setTarget] = useState('');
  const [adding, setAdding] = useState(false);
  const farmName = useApp((s) => s.data?.farm.name ?? 'Fazenda');
  const [pdf, setPdf] = useState<{ busy: boolean; error: string | null; file: File | null }>({ busy: false, error: null, file: null });

  useEffect(() => {
    void loadClimate();
  }, [loadClimate]);

  if (!fv) return null;
  if (!cm) {
    return (
      <section className="card flex flex-col items-start gap-3" role={state === 'error' ? 'alert' : 'status'}>
        <h2 className="h2">Projeção</h2>
        <p className="k m-0">{state === 'error' ? error : 'Buscando o clima do centroide da fazenda…'}</p>
        {state === 'error' ? (
          <button type="button" className="btn btn-pri" onClick={() => void loadClimate(true)}>
            Tentar de novo
          </button>
        ) : null}
      </section>
    );
  }

  const { model, scenarios } = cm;
  const sc = projectScope(model, scope) ?? projectScope(model, 'farm');
  if (!sc) {
    return (
      <section className="card flex flex-col gap-2">
        <h2 className="h2">Projeção</h2>
        <p className="k m-0">Não há piquete de pastejo para projetar.</p>
      </section>
    );
  }

  const now = sc.months.get(0)!;
  const year = now.year;
  const two = sc.series.length > 1;
  // Doze meses: o atual e os 11 seguintes.
  const future = Array.from({ length: HORIZON + 1 }, (_, k) => k);
  /** Gráfico: 11 meses passados, o atual e 11 à frente. */
  const chartKs = Array.from({ length: 11 + HORIZON + 1 }, (_, i) => i - 11);
  const capNow = (k: number) => sc.capacity[1].get(k) ?? Number.NaN;
  // O pior mês e o aviso usam o pasto como está marcado (ou o calibrado). Mês sem dado não entra.
  const worst = future.filter((k) => Number.isFinite(capNow(k))).reduce((a, k) => (a < 0 || capNow(k) < capNow(a) ? k : a), -1);
  const worstCap = worst >= 0 ? capNow(worst) : Number.NaN;
  const worstLabel = worst >= 0 ? shortMonth(sc.months.get(worst)!, year) : '—';
  const daysOf = (k: number) => sc.months.get(k)?.days ?? 0;
  // Médias ponderadas pelos dias de cada mês: o ano, as águas e a seca.
  const avgOver = (s: ProjSeries, ks: number[]) => averageOver(ks.map((k) => ({ v: valueAt(s, k), days: daysOf(k) })));
  const yearAvg = (s: ProjSeries) => avgOver(s, future);
  const wet = wetSeason(scenarios.normalRain);
  const dry = wet ? Array.from({ length: 6 }, (_, i) => (wet[5] + 1 + i) % 12) : null;
  const seasonKs = (months: number[]) => future.filter((k) => months.includes(sc.months.get(k)!.month));
  const seasons = wet && dry ? [
    { label: `Águas (${seasonLabel(wet)})`, ks: seasonKs(wet) },
    { label: `Seca (${seasonLabel(dry)})`, ks: seasonKs(dry) },
  ] : [];
  const excessUa = Number.isFinite(worstCap) ? Math.max(0, (sc.current - worstCap) * sc.areaHa) : 0;
  const asIs = new Set(sc.units.map((u) => u.condition));
  const asIsText = !two ? 'pelo M calibrado' : asIs.size > 1 ? 'com cada módulo na condição marcada' : asIs.has('adubada') ? 'como pasto adubado' : 'como pasto sem adubação';
  const hasObserved = chartKs.some((k) => k <= 0 && (sc.observed.get(k) ?? 0) > 0);
  const missing = future.filter((k) => Number.isNaN(sc.months.get(k)?.FH ?? Number.NaN));
  const herd = headsPlan(sc);
  const anyCalibrated = model.units.some((u) => u.mCalibrated != null);

  const targetValue = target.trim() ? parseNum(target) : sc.current;
  const plan = targetValue > 0 ? nitrogenPlan(model, sc.units.length === model.units.length ? 'farm' : scope, targetValue) : [];
  const totalKg = plan.reduce((s, r) => s + r.kgN, 0);
  const totalHa = plan.reduce((s, r) => s + r.kgNHa, 0);

  const disclaimer = `Hipótese, ainda não validada com fazenda real. O M de cada módulo, a eficiência de pastejo de ${PROJECTION.efficiency * 100}%, a água do solo de ${CAD_MM} mm e o consumo de 2,5% do PV são pontos de partida. Use como referência para planejar, não como garantia.`;
  // A faixa é do seco ao chuvoso; min e max só por garantia (por construção já vêm em ordem).
  const range = (s: ProjSeries, k: number) => {
    const a = valueAt(s, k, 0);
    const b = valueAt(s, k, 2);
    return { dry: Math.min(a, b), normal: valueAt(s, k), wet: Math.max(a, b) };
  };
  const report = (): ProjectionReport => ({
    farmName,
    scopeName: sc.name,
    areaHa: sc.areaHa,
    generatedAt: new Date(),
    monthNow: shortMonth(now, year),
    yearRange: `${shortMonth(now, year)} a ${shortMonth(sc.months.get(HORIZON)!, year)}`,
    current: sc.current,
    series: sc.series.map((s) => ({
      label: s.label,
      color: SERIES_COLOR[s.key],
      now: valueAt(s, 0),
      yearAvg: yearAvg(s),
      worst: worst >= 0 ? valueAt(s, worst) : Number.NaN,
      seasons: seasons.map((x) => ({ label: x.label, value: avgOver(s, x.ks) })),
    })),
    worstMonth: worstLabel,
    alert:
      sc.current > 0 && excessUa > 0.5
        ? `Mantida a lotação de hoje, o pasto não sustenta em ${worstLabel}. Contando ${asIsText}, sobram ${nf(excessUa, 0)} UA: vender, suplementar, diferir ou adubar.`
        : null,
    months: future.map((k) => {
      const m = sc.months.get(k)!;
      return { label: shortMonth(m, year), rain: m.rain, T: m.T, etp: m.etp, ppr: sc.ppr.get(k) ?? Number.NaN, fh: m.FH, values: sc.series.map((s) => range(s, k)) };
    }),
    chart: chartKs.map((k) => ({
      label: shortMonth(sc.months.get(k)!, year).slice(0, 3),
      observed: k <= 0 ? (sc.observed.get(k) ?? 0) : null,
      values: sc.series.map((s) => range(s, k)),
    })),
    heads: herd
      ? { now: herd.heads, text: `${headsText(herd, (m) => shortMonth(m, year))} ${HEADS_NOTE}`, months: herd.rows.map((h) => ({ label: shortMonth(h.month, year), fits: h.fits, balance: h.balance })) }
      : null,
    plan:
      targetValue > 0
        ? {
            target: targetValue,
            totalKg,
            totalHa,
            rows: plan.map((r) => {
              const lack = r.noData ? 0 : Math.max(0, targetValue - r.capacity);
              const notes = [
                r.noData ? 'sem dados de clima' : '',
                r.blocked && lack > 0.005 ? `déficit hídrico: N não responde · ${nf(r.deficitUa, 0)} UA por outra via` : '',
                r.ceiling ? `meta acima do teto físico do pasto (M ${PROJECTION.mCeiling})` : '',
              ].filter(Boolean);
              return { label: shortMonth(r.month, year), capacity: r.capacity, lack, kgNHa: r.kgNHa, note: notes.join(' · ') };
            }),
          }
        : null,
    units: sc.units.map((u) => ({
      name: u.name,
      color: u.color,
      line1: `${nf(u.areaHa, 1)} ha · Tb ${nf(u.tb, 1)} °C · ${
        u.calibrationUsed
          ? `M calibrado em uso: ${nf(u.m, 0)} kg MS/ha/dia`
          : `sem adubação: M ${nf(u.curves.extensiva.m, 0)} · adubado: M ${nf(u.curves.adubada.m, 0)} · marcado como ${CONDITION_LABEL[u.condition].toLowerCase()}`
      }`,
      line2:
        u.mCalibrated != null
          ? `M calibrado no histórico: ${nf(u.mCalibrated, 0)} (${u.observedMonths} meses, erro médio ${u.error == null ? '-' : `${nf(u.error * 100, 0)}%`}). M de referência: ${nf(u.mRef, 0)}.`
          : `Sem calibração: precisa de 6 meses de lotação registrada, tem ${u.observedMonths}.`,
    })),
    disclaimer,
    hasObserved,
    sources: `Fontes: chuva, temperatura e ET0 FAO-56 (Penman-Monteith) do ERA5 e da previsão pelo Open-Meteo, no centroide da fazenda (${nf(cm.series.lat, 2)}; ${nf(cm.series.lon, 2)}), com a chuva registrada no app no lugar da estimada. Modelo de produção de Tonato, Barioni e Pedreira (Embrapa); resposta ao N de Martha Jr.`,
    notes: [
      `P = M × PPR × FH + N × RN (kg MS/ha/dia); capacidade = P × ${PROJECTION.efficiency * 100}% ÷ 11,25 (450 kg × 2,5% do PV). Tótima ${PROJECTION.tOpt} °C · água do solo ${CAD_MM} mm · resposta ao N ${PROJECTION.rn} kg MS/kg · teto de M ${PROJECTION.mCeiling}. M em kg de MS por ha por dia, sem limitação de clima: 40 sem adubação e 105 adubado, salvo o M editado no módulo.`,
      `Fator hídrico (FH) = ETR/ETP do balanço hídrico diário do solo (água disponível de ${CAD_MM} mm; ETP = ET0 FAO-56). À frente, a partir da água no solo de hoje, cada um dos últimos ${HISTORY_YEARS} anos é repetido dia a dia: normal é a mediana, seco o quantil 20% e chuvoso o 80%, com a mesma temperatura nos três.${seasons.length ? ` ${seasons.map((x) => x.label).join(' e ')}: os seis meses de maior e de menor chuva normal no centroide.` : ''}`,
    ],
    stale: stale ? `Sem sinal: clima da cópia guardada no aparelho em ${formatBr(cm.series.fetchedAt.slice(0, 10))}.` : null,
  });

  const exportPdf = async (share: boolean) => {
    if (pdf.busy) return;
    setPdf({ busy: true, error: null, file: null });
    try {
      const r = report();
      const file = new File([await projectionPdfBlob(r)], reportFileName(r), { type: 'application/pdf' });
      if (share && canShareFile(file)) await shareFile(file, `Projeção · ${r.scopeName}`);
      else downloadFile(file);
      setPdf({ busy: false, error: null, file });
    } catch {
      setPdf({ busy: false, error: 'Não deu para gerar o PDF. Tente de novo.', file: null });
    }
  };
  const mobileShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

  return (
    <div className="flex flex-col gap-4 desk:gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="big m-0 text-[30px] desk:text-[34px]">Projeção</h1>
          <p className="k m-0 max-w-[70ch]">Lotação de pasto sustentável, calculada com a chuva e a temperatura de cada mês: P = M × PPR × FH, convertida em UA/ha.</p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Exportar relatório">
          <button type="button" className="btn" disabled={pdf.busy} onClick={() => void exportPdf(false)}>
            <Icon name="download" />
            {pdf.busy ? 'Gerando…' : 'Baixar PDF'}
          </button>
          {mobileShare ? (
            <button type="button" className="btn" disabled={pdf.busy} onClick={() => void exportPdf(true)}>
              Compartilhar PDF
            </button>
          ) : null}
        </div>
      </div>
      {pdf.error ? <p className="err" role="alert">{pdf.error}</p> : null}
      {pdf.file ? <p className="k m-0 text-xs" role="status">PDF de {sc.name} gerado: {pdf.file.name}{targetValue > 0 ? `, com a dose de N para ${nf(targetValue, 2)} UA/ha` : ''}.</p> : null}

      <p className="note border-warn/50 text-text" role="note">
        <b className="text-warn">Hipótese, ainda não validada com fazenda real.</b> O M de cada módulo, a eficiência de pastejo de {PROJECTION.efficiency * 100}%, a água do solo de {CAD_MM} mm e o consumo de 2,5% do PV são pontos de partida. Use como referência para planejar, não como garantia.
      </p>
      {stale ? <p className="note">Sem sinal: o clima é a cópia guardada neste aparelho em {formatBr(cm.series.fetchedAt.slice(0, 10))}.</p> : null}
      {missing.length ? (
        <p className="err">
          Faltou dado de clima (chuva, temperatura ou ET0) em {missing.length === 1 ? '1 mês' : `${missing.length} meses`}: {missing.map((k) => shortMonth(sc.months.get(k)!, year)).join(', ')}. Esses meses ficam sem projeção, em vez de supor que havia água. Com sinal, toque em Clima para buscar de novo.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Projetar o quê">
        <button type="button" className={`chip min-h-[44px] cursor-pointer ${sc.name === 'Fazenda' ? 'chip-on' : 'bg-transparent'}`} aria-pressed={sc.name === 'Fazenda'} onClick={() => setScope('farm')}>
          Fazenda
        </button>
        {model.units.map((u) => (
          <button key={u.id} type="button" className={`chip min-h-[44px] cursor-pointer ${scope === u.id ? 'chip-on' : 'bg-transparent'}`} aria-pressed={scope === u.id} onClick={() => setScope(u.id)}>
            {u.name}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-3 desk:gap-4">
        <section aria-label="Capacidade sustentável do mês" className="min-w-0 flex-[2_1_300px] hero p-5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">
            Sustentável em {shortMonth(now, year)} · {sc.name}
          </span>
          <div className="mt-2.5 flex flex-wrap gap-x-8 gap-y-2">
            {sc.series.map((s) => (
              <p key={s.key} className="m-0 flex flex-col" data-serie={s.key}>
                <span className="text-sm font-semibold">{s.label}</span>
                <span className="flex items-baseline gap-1.5">
                  <span className={`big ${two ? 'text-[40px] desk:text-[52px]' : 'text-[48px] desk:text-[60px]'}`}>{fmt(valueAt(s, 0))}</span>
                  <span className="font-display text-[15px] font-bold">UA/ha</span>
                </span>
              </p>
            ))}
          </div>
          <p className="m-0 mt-2.5 text-sm">
            lotação de pasto hoje: <b>{nf(sc.current, 2)} UA/ha</b>
          </p>
        </section>
        {/* No celular cada cartão ocupa a linha inteira, com as duas projeções lado a lado. */}
        <section aria-label="Situação hoje" className="card flex flex-[1_1_100%] flex-col gap-1 desk:flex-[1_1_150px]">
          <span className="k">Situação hoje</span>
          <div className="mt-auto flex flex-wrap gap-x-8 gap-y-2 pt-3">
            {sc.series.map((s) => {
              const cap = valueAt(s, 0);
              const over = cap > 0 ? sc.current / cap - 1 : 0;
              return (
                <p key={s.key} className="m-0 flex flex-col">
                  <span className="k flex items-center gap-1.5 text-xs">
                    <Swatch color={SERIES_COLOR[s.key]} />
                    {s.label}
                  </span>
                  <span className={`big whitespace-nowrap text-[24px] ${over > 0.05 ? 'text-warn' : ''}`}>
                    {sc.current <= 0 || !(cap > 0) ? '—' : `${nf(Math.abs(over) * 100, 0)}% ${over >= 0 ? 'acima' : 'abaixo'}`}
                  </span>
                </p>
              );
            })}
          </div>
          <span className="k text-xs">da capacidade do mês, cenário normal</span>
        </section>
        <section aria-label="Média do ano" className="card flex flex-[1_1_100%] flex-col gap-1 desk:flex-[1_1_150px]">
          <span className="k">Média do ano</span>
          <div className="mt-auto flex flex-wrap gap-x-8 gap-y-2 pt-3">
            {sc.series.map((s) => {
              const avg = yearAvg(s);
              const balance = avg - sc.current;
              return (
                <p key={s.key} className="m-0 flex flex-col" data-serie={s.key}>
                  <span className="k flex items-center gap-1.5 text-xs">
                    <Swatch color={SERIES_COLOR[s.key]} />
                    {s.label}
                  </span>
                  <span className="flex items-baseline gap-1.5 whitespace-nowrap">
                    <span className="big text-[24px]">{fmt(avg)}</span>
                    <span className="k text-xs">UA/ha</span>
                  </span>
                  {seasons.map((x) => (
                    <span key={x.label} className="k whitespace-nowrap text-xs">
                      {x.label.split(' ')[0].toLowerCase()} {fmt(avgOver(s, x.ks))}
                    </span>
                  ))}
                  {sc.current > 0 && Number.isFinite(avg) ? (
                    <span className={`text-[12px] font-semibold ${balance < 0 ? 'text-warn' : 'text-brand'}`}>
                      {balance < 0 ? '−' : '+'}
                      {nf(Math.abs(balance), 2)} sobre hoje
                    </span>
                  ) : null}
                </p>
              );
            })}
          </div>
          <span className="k text-xs">
            {shortMonth(now, year)} a {shortMonth(sc.months.get(HORIZON)!, year)}, cenário normal{seasons.length ? ` · ${seasons.map((x) => x.label.toLowerCase()).join(', ')}` : ''}
          </span>
        </section>
        <section aria-label="Pior mês" className="card flex flex-[1_1_100%] flex-col gap-1 desk:flex-[1_1_150px]">
          <span className="k">Pior mês</span>
          <span className="big mt-auto pt-3 text-[28px]">{worstLabel}</span>
          <div className="flex flex-wrap gap-x-8 gap-y-2">
            {sc.series.map((s) => (
              <p key={s.key} className="m-0 flex flex-col">
                <span className="k flex items-center gap-1.5 text-xs">
                  <Swatch color={SERIES_COLOR[s.key]} />
                  {s.label}
                </span>
                <span className="whitespace-nowrap font-display text-[16px] font-semibold">{worst >= 0 ? fmt(valueAt(s, worst)) : '—'} UA/ha</span>
              </p>
            ))}
          </div>
        </section>
      </div>

      {sc.current > 0 && excessUa > 0.5 ? (
        <p className="err" role="alert">
          <b>Mantida a lotação de hoje, o pasto não sustenta em {worstLabel}.</b> Contando {asIsText}, sobram {nf(excessUa, 0)} UA: vender, suplementar, diferir ou adubar.
        </p>
      ) : null}

      {herd ? (
        <section className="card flex flex-col gap-3" aria-label="Quantas cabeças cabem">
          <h2 className="h2">Quantas cabeças cabem</h2>
          <p className={`m-0 text-sm ${herd.firstShort ? 'text-warn' : ''}`}>
            <b>{headsText(herd, (m) => shortMonth(m, year))}</b>
          </p>
          <ul className="m-0 grid list-none grid-cols-3 gap-2 p-0 min-[520px]:grid-cols-4 desk:grid-cols-6">
            {herd.rows.map((h) => (
              <li key={h.k} className="flex min-w-0 flex-col rounded-[12px] bg-bg px-2.5 py-2">
                <span className="k text-xs">{shortMonth(h.month, year)}</span>
                <span className="big text-[20px]">{fmt(h.fits, 0)}</span>
                {Number.isFinite(h.balance) ? (
                  <span className={`text-[12px] font-semibold ${h.balance < 0 ? 'text-warn' : 'text-brand'}`}>
                    {h.balance < 0 ? `sobram ${nf(-h.balance)}` : `folga ${nf(h.balance)}`}
                  </span>
                ) : (
                  <span className="text-[12px] text-warn">sem dados</span>
                )}
                <span className="k text-[11px]">seco: {fmt(h.fitsDry, 0)}</span>
              </li>
            ))}
          </ul>
          <p className="k m-0 text-xs">
            Hoje são {nf(herd.heads)} cabeças nos piquetes, {asIsText}. {HEADS_NOTE}
          </p>
        </section>
      ) : null}

      <section className="card flex flex-col gap-3" aria-label="Ocorrido e projetado">
        <h2 className="h2">Ocorrido e projetado</h2>
        <Chart sc={sc} year={year} ks={chartKs} />
        {/* Só entra na legenda o que está desenhado. */}
        <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-muted">
          {hasObserved ? <li className="flex items-center gap-1.5"><i aria-hidden="true" className="h-3 w-3 rounded-[3px] bg-brand" />Lotação de pasto ocorrida</li> : null}
          {sc.series.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5"><i aria-hidden="true" className="h-[3px] w-4" style={{ background: SERIES_COLOR[s.key] }} />{two ? s.label : `Capacidade (${s.label})`}</li>
          ))}
          <li className="flex items-center gap-1.5"><i aria-hidden="true" className="h-3 w-3 rounded-[3px] bg-muted/30" />Faixa: seco a chuvoso</li>
          {sc.current > 0 ? <li className="flex items-center gap-1.5"><i aria-hidden="true" className="h-0.5 w-4 border-t-2 border-dashed border-warn" />Lotação de hoje</li> : null}
        </ul>
        {!hasObserved || !(sc.current > 0) ? (
          <p className="k m-0 text-xs">
            {!hasObserved && !(sc.current > 0)
              ? 'Sem lotação ocorrida nem gado nos piquetes de pastejo: registre a entrada dos lotes nos piquetes (Rebanho ou Mapa) para comparar o que ocorreu com o que o pasto sustenta.'
              : !hasObserved
                ? 'Sem lotação ocorrida nos últimos 12 meses neste escopo.'
                : 'Sem gado nos piquetes de pastejo deste escopo hoje.'}
          </p>
        ) : null}
      </section>

      <section className="card flex flex-col gap-3" aria-label="Mês a mês">
        <h2 className="h2">Mês a mês</h2>
        <ul className="m-0 flex list-none flex-col p-0">
          {future.map((k) => {
            const m = sc.months.get(k)!;
            return (
              <li key={k} className="flex items-center justify-between gap-2 border-t border-line py-2 first:border-t-0">
                <span className="flex min-w-0 flex-col">
                  <span className="font-display text-[16px] font-semibold">{shortMonth(m, year)}</span>
                  {/* Uma informação por linha: ao lado das duas colunas, a 360 px, juntas quebravam no meio. */}
                  {Number.isNaN(m.FH) ? (
                    <span className="whitespace-nowrap text-xs text-warn">sem dados</span>
                  ) : (
                    <>
                      <span className="k whitespace-nowrap text-xs">
                        {fmt(m.rain, 0)} mm · {Number.isNaN(m.T) ? '—' : `${nf(m.T, 1)}°`}
                      </span>
                      <span className="k whitespace-nowrap text-xs">ETP {fmt(m.etp, 0)} mm</span>
                      <span className="k whitespace-nowrap text-xs">PPR {fmt(sc.ppr.get(k) ?? Number.NaN)}</span>
                      <span className={`whitespace-nowrap text-xs ${m.FH < 0.5 ? 'font-semibold text-warn' : 'k'}`}>FH {fmt(m.FH)}</span>
                    </>
                  )}
                </span>
                <span className="flex shrink-0 gap-3">
                  {sc.series.map((s) => {
                    const cap = valueAt(s, k);
                    const balance = cap - sc.current;
                    const band = range(s, k);
                    return (
                      <span key={s.key} className="flex min-w-[78px] flex-col items-end">
                        <span className="k flex items-center gap-1 text-[11px]">
                          <Swatch color={SERIES_COLOR[s.key]} />
                          {two ? s.label : 'capacidade'}
                        </span>
                        <span className="big text-[19px]">{fmt(cap)}</span>
                        {sc.current > 0 && Number.isFinite(cap) ? <span className={`text-[12px] font-semibold ${balance < 0 ? 'text-warn' : 'text-brand'}`}>{balance < 0 ? '−' : '+'}{nf(Math.abs(balance), 2)}</span> : null}
                        <span className="k text-[11px]" title="cenário seco a chuvoso">
                          {Number.isFinite(cap) ? `${fmt(band.dry)} a ${fmt(band.wet)}` : ''}
                        </span>
                      </span>
                    );
                  })}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="k m-0 text-xs">
          Capacidade em UA/ha de pasto. Número grande: cenário normal; embaixo dele, o saldo sobre a lotação de pasto de hoje e a faixa do seco ao chuvoso. FH = ETR/ETP do balanço hídrico diário (ETP = ET0 FAO-56, água do solo {CAD_MM} mm); em laranja, abaixo de 0,5. À frente, partindo da água no solo de hoje, os últimos {HISTORY_YEARS} anos repetidos dia a dia: normal é a mediana, seco o quantil 20% e chuvoso o 80%; chuva do mês na mediana. A temperatura é a mesma nos três cenários, então a faixa só mostra o efeito da chuva.
        </p>
      </section>

      <section className="card flex flex-col gap-3" aria-label="Meta de lotação e dose de N">
        <h2 className="h2">Meta de lotação → dose de N</h2>
        <Field label={`Meta de lotação de pasto (UA/ha) · ${sc.name}`} hint="Em branco: a lotação de pasto de hoje.">
          {(id) => <input id={id} className="in max-w-[220px]" inputMode="decimal" placeholder={nf(sc.current, 2)} value={target} onChange={(e) => setTarget(e.target.value)} />}
        </Field>
        {!(targetValue > 0) ? (
          <p className="k m-0">Informe uma meta para calcular a dose.</p>
        ) : (
          <>
            <ul className="m-0 flex list-none flex-col p-0">
              {plan.map((r) => {
                const lack = r.noData ? 0 : Math.max(0, targetValue - r.capacity);
                return (
                  <li key={r.k} className="flex items-start justify-between gap-3 border-t border-line py-2 first:border-t-0">
                    <span className="flex min-w-0 flex-col">
                      <span className="font-display text-[16px] font-semibold">{shortMonth(r.month, year)}</span>
                      <span className="k text-xs">
                        {r.noData ? (
                          <span className="text-warn">sem dados de clima</span>
                        ) : (
                          <>
                            sem adubação nova: {nf(r.capacity, 2)}
                            {lack > 0.005 ? <span className="text-warn"> · falta {nf(lack, 2)}</span> : ' · cabe'}
                          </>
                        )}
                      </span>
                      {r.blocked && lack > 0.005 ? <span className="text-xs text-warn">déficit hídrico: N não responde · {nf(r.deficitUa, 0)} UA por outra via</span> : null}
                      {r.ceiling ? <span className="text-xs text-warn">meta acima do teto físico do pasto (M {PROJECTION.mCeiling})</span> : null}
                    </span>
                    <span className="flex shrink-0 flex-col items-end">
                      <span className={`big text-[19px] ${r.kgNHa > 0 ? '' : 'text-unk'}`}>{r.kgNHa > 0 ? nf(r.kgNHa, 0) : '—'}</span>
                      <span className="k text-xs">kg N/ha</span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <dl className="m-0 grid grid-cols-3 gap-2 rounded-[14px] bg-bg p-3">
              <div>
                <dd className="big m-0 text-[20px] text-brand">{nf(totalKg / 1000, 1)} t</dd>
                <dt className="k text-xs">N em 12 meses</dt>
              </div>
              <div>
                <dd className="big m-0 text-[20px]">{nf(totalHa, 0)}</dd>
                <dt className="k text-xs">kg N/ha no ano</dt>
              </div>
              <div>
                <dd className="big m-0 text-[20px]">{nf(totalKg / 0.45 / 1000, 1)} t</dd>
                <dt className="k text-xs">em ureia (45% N)</dt>
              </div>
            </dl>
            <p className="k m-0 text-xs">
              Conta inversa: produção que a meta exige (meta × 11,25 kg MS ÷ {PROJECTION.efficiency * 100}% de eficiência) menos o que o pasto dá {two ? 'sem adubação (M da projeção sem adubação, mais o N já registrado)' : 'pelo M calibrado, com o N já registrado'}, dividida pela resposta ao N ({PROJECTION.rn} kg MS/kg N × FH). Com FH abaixo de 0,5 a dose não é calculada: sem água o adubo não responde.
            </p>
          </>
        )}
      </section>

      <section className="card flex flex-col gap-3" aria-label="Parâmetros">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="h2">Parâmetros</h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Qual M usar">
            <button type="button" className={`chip min-h-[44px] cursor-pointer ${!model.calibratedView ? 'chip-on' : 'bg-transparent'}`} aria-pressed={!model.calibratedView} onClick={() => setUseCalibrated(false)}>
              Sem adubação e adubado
            </button>
            <button type="button" className={`chip min-h-[44px] cursor-pointer ${model.calibratedView ? 'chip-on' : 'bg-transparent'}`} aria-pressed={useCalibrated && anyCalibrated} disabled={!anyCalibrated} onClick={() => setUseCalibrated(true)}>
              M calibrado
            </button>
          </div>
        </div>
        <ul className="m-0 flex list-none flex-col p-0">
          {model.units.map((u) => (
            <li key={u.id} className="flex flex-col gap-0.5 border-t border-line py-2 first:border-t-0">
              <span className="flex items-baseline justify-between gap-3">
                <span className="flex items-center gap-2 font-display text-[16px] font-semibold">
                  <i aria-hidden="true" className="h-3 w-3 rounded-[4px]" style={{ background: u.color }} />
                  {u.name}
                </span>
                <span className="k text-xs">
                  {nf(u.areaHa, 0)} ha · Tb {nf(u.tb, 1)}°
                </span>
              </span>
              {u.calibrationUsed ? (
                <span className="text-sm">
                  M calibrado em uso: <b>{nf(u.m, 0)}</b> kg MS/ha/dia · teto sem limitação: {nf(capacityOf(u.m), 2)} UA/ha
                </span>
              ) : (
                <span className="text-sm">
                  Sem adubação: M <b>{nf(u.curves.extensiva.m, 0)}</b> · Adubado: M <b>{nf(u.curves.adubada.m, 0)}</b> · marcado como {CONDITION_LABEL[u.condition].toLowerCase()}
                </span>
              )}
              <span className="k text-xs">
                {u.mCalibrated != null
                  ? `M calibrado no histórico: ${nf(u.mCalibrated, 0)} (${u.observedMonths} meses, erro médio ${u.error == null ? '—' : `${nf(u.error * 100, 0)}%`}). M de referência: ${nf(u.mRef, 0)}.`
                  : `Sem calibração: precisa de 6 meses de lotação registrada, tem ${u.observedMonths}.`}
              </span>
            </li>
          ))}
        </ul>
        <p className="k m-0 text-xs">
          M em kg de MS por ha por dia, sem limitação de clima: {M_REF.extensiva} sem adubação e {M_REF.adubada} adubado. O M do módulo, editado em Módulos, substitui o padrão na condição marcada nele, que é a usada no pior mês e no aviso do Painel. O M calibrado é ajustado à lotação praticada, então mede o manejo, não o limite do pasto: fazenda sublotada sai com M baixo. Tótima {PROJECTION.tOpt} °C · eficiência {PROJECTION.efficiency * 100}% · água do solo {CAD_MM} mm · ETP = ET0 FAO-56 · resposta ao N {PROJECTION.rn} kg MS/kg · teto de M {PROJECTION.mCeiling}.
        </p>
      </section>

      <Fertilizations fv={fv} onAdd={() => setAdding(true)} />
      {adding ? <FertilizationSheet fv={fv} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

/** Trechos seguidos de meses com dado: uma linha não atravessa um mês sem dado. */
function runs(ks: number[], ok: (k: number) => boolean): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  for (const k of ks) {
    if (ok(k)) cur.push(k);
    else if (cur.length) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Barras da lotação ocorrida (12 meses) e linha da capacidade (23 meses), com a faixa seco a chuvoso à frente. */
function Chart({ sc, year, ks }: { sc: ProjScope; year: number; ks: number[] }) {
  // O desenho usa a largura real em pixels: com largura fixa de 480 encolhida
  // para o celular, os meses saíam com ~6 px de altura, ilegíveis.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(480);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setW(Math.max(240, Math.round(el.clientWidth)));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 180;
  const top = 10;
  const bottom = 22;
  const slot = W / ks.length;
  const first = ks[0];
  const all = [sc.current, ...ks.flatMap((k) => [sc.observed.get(k) ?? 0, ...sc.series.flatMap((s) => [valueAt(s, k, 2), valueAt(s, k)])])].filter(Number.isFinite);
  const max = Math.max(...all, 0.1) * 1.08;
  const y = (v: number) => top + (H - top - bottom) * (1 - v / max);
  const x = (k: number) => (k - first) * slot + slot / 2;
  const point = (s: ProjSeries, k: number, scenario = 1) => `${x(k).toFixed(1)},${y(valueAt(s, k, scenario)).toFixed(1)}`;
  const has = (s: ProjSeries) => (k: number) => Number.isFinite(valueAt(s, k)) && Number.isFinite(valueAt(s, k, 0)) && Number.isFinite(valueAt(s, k, 2));
  const ahead = ks.filter((k) => k >= 0);
  const band = (s: ProjSeries, part: number[]) => [...part.map((k) => point(s, k, 2)), ...[...part].reverse().map((k) => point(s, k, 0))].join(' ');
  // Um rótulo a cada 2 meses quando cabe; no celular, a cada 3 (sempre marcando o mês atual).
  const every = slot * 2 >= 34 ? 2 : 3;
  const summary = `Lotação de pasto ocorrida e capacidade projetada de ${sc.name}. Hoje ${nf(sc.current, 2)} UA/ha; capacidade do mês: ${sc.series.map((s) => `${s.label.toLowerCase()} ${fmt(valueAt(s, 0))}`).join(', ')}.`;

  return (
    <div ref={box} className="w-full">
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={summary}>
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <line key={f} x1={0} x2={W} y1={y((max / 1.08) * f)} y2={y((max / 1.08) * f)} stroke="#E2DED2" strokeWidth={1} />
      ))}
      {sc.series.flatMap((s) =>
        runs(ahead, has(s)).map((part) => <polygon key={`${s.key}-${part[0]}`} points={band(s, part)} fill={SERIES_COLOR[s.key]} opacity={0.22} />),
      )}
      {ks.filter((k) => k <= 0).map((k) => {
        const v = sc.observed.get(k) ?? 0;
        return v > 0 ? <rect key={k} data-ocorrida={k} x={x(k) - slot * 0.32} width={slot * 0.64} y={y(v)} height={H - bottom - y(v)} rx={2} fill="#2F4538" opacity={k === 0 ? 0.6 : 1} /> : null;
      })}
      <line x1={x(0) + slot / 2} x2={x(0) + slot / 2} y1={top} y2={H - bottom} stroke="#5C6B61" strokeWidth={1} />
      {sc.current > 0 ? <line data-hoje="" x1={x(0)} x2={W} y1={y(sc.current)} y2={y(sc.current)} stroke="#B04A0E" strokeWidth={2} strokeDasharray="6 5" /> : null}
      {sc.series.flatMap((s) =>
        runs(ks, (k) => Number.isFinite(valueAt(s, k))).map((part) => (
          <polyline key={`${s.key}-${part[0]}`} data-serie={s.key} points={part.map((k) => point(s, k)).join(' ')} fill="none" stroke={SERIES_COLOR[s.key]} strokeWidth={2.5} strokeLinejoin="round" />
        )),
      )}
      {ks.map((k) =>
        ((k % every) + every) % every === 0 ? (
          <text key={k} x={Math.min(x(k), W - 2)} y={H - 6} textAnchor={x(k) + 14 > W ? 'end' : 'middle'} fontSize={12} fill={k === 0 ? '#1F2E25' : '#5C6B61'} fontWeight={k === 0 ? 700 : 400}>
            {shortMonth(sc.months.get(k)!, year).slice(0, 3)}
          </text>
        ) : null,
      )}
      <text x={4} y={top + 10} fontSize={12} fill="#5C6B61">
        {nf(max / 1.08, 1)} UA/ha
      </text>
    </svg>
    </div>
  );
}

function Fertilizations({ fv, onAdd }: { fv: FarmScreenData; onAdd: () => void }) {
  const list = useApp((s) => s.data?.fertilizations);
  const ready = useApp((s) => s.data?.fertilizationReady !== false);
  const remove = useApp((s) => s.removeFertilization);
  const canEdit = useCanEdit();
  const { busy, error, run } = useAction();
  const sorted = [...(list ?? [])].sort((a, b) => (a.date < b.date ? 1 : -1));

  return (
    <section className="card flex flex-col gap-3" aria-label="Adubações nitrogenadas">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="h2">Adubações nitrogenadas</h2>
        {ready && canEdit ? (
          <button type="button" className="btn btn-pri" onClick={onAdd}>
            Registrar adubação
          </button>
        ) : null}
      </div>
      {!ready ? (
        <p className="err" role="alert">
          Falta preparar o banco para a adubação. No Supabase, abra o SQL Editor, cole o arquivo <b>supabase/migrations/20261117120000_adubacao_membros.sql</b> e rode uma vez.
        </p>
      ) : sorted.length ? (
        <ul className="m-0 flex list-none flex-col p-0">
          {sorted.map((f) => {
            const p = fv.view.paddockById.get(f.paddockId);
            return (
              <li key={f.id} className="flex items-center justify-between gap-3 border-t border-line py-2 first:border-t-0">
                <span className="flex min-w-0 flex-col">
                  <span className="k text-xs">{formatBr(f.date)}</span>
                  <span className="text-sm">
                    <b>{fv.paddockName(f.paddockId)}</b> · {nf(f.nKgHa, 0)} kg N/ha{p ? ` · ${nf(f.nKgHa * p.paddock.areaHa, 0)} kg N` : ''}
                  </span>
                </span>
                {canEdit ? (
                  <button type="button" className="btn shrink-0 px-3 text-[13px]" disabled={busy} aria-label={`Apagar adubação de ${fv.paddockName(f.paddockId)} em ${formatBr(f.date)}`} onClick={() => void run(() => remove(f.id))}>
                    Apagar
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="k m-0">Nenhuma adubação registrada.</p>
      )}
      <ErrorText>{error}</ErrorText>
      <p className="k m-0 text-xs">
        As adubações registradas não mudam as curvas sem adubação e adubado, para não contar o adubo duas vezes. Entram na conta da dose (abatem o que já foi aplicado, nos {PROJECTION.nDays} dias seguintes) e no M calibrado.
      </p>
    </section>
  );
}

function FertilizationSheet({ fv, onClose }: { fv: FarmScreenData; onClose: () => void }) {
  const add = useApp((s) => s.addFertilization);
  const [paddockId, setPaddockId] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [dose, setDose] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Sheet title="Registrar adubação" onClose={onClose}>
      <Field label="Piquete">
        {(id) => (
          <select id={id} className="in" value={paddockId} onChange={(e) => setPaddockId(e.target.value)}>
            <option value="">Escolha…</option>
            {fv.view.paddocks
              .filter((p) => p.paddock.isGrazing)
              .map((p) => (
                <option key={p.paddock.id} value={p.paddock.id}>
                  {p.paddock.name} · {nf(p.paddock.areaHa, 1)} ha
                </option>
              ))}
          </select>
        )}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Data">{(id) => <input id={id} className="in" type="date" max={todayLocal()} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Dose (kg N/ha)" hint="De nitrogênio, não de ureia.">
          {(id) => <input id={id} className="in" inputMode="decimal" value={dose} onChange={(e) => setDose(e.target.value)} />}
        </Field>
      </div>
      <ErrorText>{error}</ErrorText>
      <Actions>
        <button type="button" className="btn btn-pri" disabled={busy} onClick={() => void run(() => add({ paddockId, date, nKgHa: parseNum(dose) }), onClose)}>
          {busy ? 'Gravando…' : 'Gravar adubação'}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancelar
        </button>
      </Actions>
    </Sheet>
  );
}
