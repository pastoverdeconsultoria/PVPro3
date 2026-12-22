import { useEffect, useRef, useState } from 'react';
import { monthLabel } from '../lib/farm/rain';
import { nf } from '../lib/format';

export type RainMonth = { key: string; estimated: number; real: { mm: number; days: number } | null; normal: number | null };

const GREEN = '#8DB593';
const GREEN_DEEP = '#6F9F79';
const BRAND = '#2F4538';
const TEXT = '#1F2E25';
const MUTED = '#5C6B61';
const GRID = '#E2DED2';
const CARD = '#FFFFFF';
/** Linha da normal: passa por cima das barras verdes. */
const NORMAL = '#B08A2E';

/** Passo redondo para a escala: 3 a 5 linhas até o maior valor. */
export function rainScale(max: number): { top: number; step: number } {
  const step = [10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => max / s <= 4) ?? 1000;
  return { top: Math.max(step, Math.ceil(max / step) * step), step };
}

/** Barra com os cantos de cima arredondados. */
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(5, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * Chuva de cada mês em barras verticais: verde a estimada, verde-escuro a
 * registrada, e a normal como uma linha contínua por cima. Tocar no mês mostra
 * os números dele.
 */
export function RainMonthsChart({ months }: { months: RainMonth[] }) {
  // Desenhado em pixels da largura real: escalar um desenho fixo deixaria o texto ilegível no celular.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(340);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setW(Math.max(260, Math.round(el.clientWidth)));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [picked, setPicked] = useState(months.length - 1);
  const sel = Math.min(picked, months.length - 1);
  const m = months[sel];

  const H = W >= 640 ? 260 : 220;
  const left = 30;
  const top = 18;
  const bottom = 24;
  const base = H - bottom;
  const slot = (W - left) / months.length;
  const { top: max, step } = rainScale(Math.max(...months.flatMap((x) => [x.estimated, x.real?.mm ?? 0, x.normal ?? 0]), 1));
  const y = (v: number) => base - (base - top) * (Math.max(0, v) / max);
  const cx = (i: number) => left + slot * (i + 0.5);
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  // Os números sobre as barras só entram quando o mês tem largura para eles.
  const showValues = slot >= 21;
  const barWidth = (both: boolean) => Math.max(5, Math.min(both ? 28 : 44, slot * (both ? 0.4 : 0.64)));
  // Número acima da barra; se a bolinha da normal cair em cima dele, sobe para cima dela.
  const labelY = (peak: number, normalMm: number | null) => {
    const ly = y(peak) - 6;
    if (normalMm == null) return ly;
    const dot = y(normalMm);
    return dot > ly - 14 && dot < ly + 5 ? dot - 8 : ly;
  };
  const normal = months.map((x, i) => (x.normal == null ? null : [cx(i), y(x.normal)] as const)).filter((p) => p != null);

  const diff = m.normal == null ? null : (m.real?.mm ?? m.estimated) - m.normal;
  const current = sel === months.length - 1;

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" aria-hidden="true">
        <span className="flex items-center gap-1.5">
          <i className="h-3 w-3 rounded-[4px] bg-ramp-3" />
          estimada
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-3 w-3 rounded-[4px] bg-brand" />
          registrada
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="18" height="8">
            <line x1="0" y1="4" x2="18" y2="4" stroke={NORMAL} strokeWidth="2" />
            <circle cx="9" cy="4" r="3" fill={CARD} stroke={NORMAL} strokeWidth="1.5" />
          </svg>
          normal
        </span>
      </div>

      <div ref={box} className="relative w-full">
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full" aria-hidden="true">
          <defs>
            <linearGradient id="chuva-est" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={GREEN} />
              <stop offset="1" stopColor={GREEN_DEEP} />
            </linearGradient>
            <linearGradient id="chuva-reg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#47735A" />
              <stop offset="1" stopColor={BRAND} />
            </linearGradient>
          </defs>

          <rect x={left + slot * sel + 1} y={4} width={slot - 2} height={H - 6} rx={10} fill={TEXT} opacity={0.06} />

          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={W} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} />
              <text x={left - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill={MUTED}>
                {t}
              </text>
            </g>
          ))}

          {months.map((x, i) => {
            const both = x.real != null;
            const bw = barWidth(both);
            const bars = both
              ? [
                  { v: x.estimated, x: cx(i) - bw - 1, fill: 'url(#chuva-est)', id: 'estimada' },
                  { v: x.real!.mm, x: cx(i) + 1, fill: 'url(#chuva-reg)', id: 'registrada' },
                ]
              : [{ v: x.estimated, x: cx(i) - bw / 2, fill: 'url(#chuva-est)', id: 'estimada' }];
            return (
              <g key={x.key}>
                {bars.map((b) =>
                  b.v > 0 ? <path key={b.id} data-barra={b.id} d={barPath(b.x, y(b.v), bw, Math.max(1.5, base - y(b.v)))} fill={b.fill} /> : null,
                )}
                <text x={cx(i)} y={H - 8} textAnchor="middle" fontSize={slot >= 30 ? 12 : 10} fontWeight={i === sel ? 700 : 400} fill={i === sel ? BRAND : MUTED}>
                  {monthLabel(x.key).slice(0, 3)}
                </text>
              </g>
            );
          })}

          <polyline points={normal.map((p) => p!.join(',')).join(' ')} fill="none" stroke={NORMAL} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" opacity={0.85} />
          {normal.map((p, i) => (
            <circle key={i} cx={p![0]} cy={p![1]} r={3} fill={CARD} stroke={NORMAL} strokeWidth={1.5} />
          ))}

          {/* Um número por mês, o que vale no cálculo (a registrada, quando há), em cima da barra dela. */}
          {showValues
            ? months.map((x, i) => (
                <text
                  key={x.key}
                  x={x.real ? cx(i) + 1 + barWidth(true) / 2 : cx(i)}
                  y={labelY(x.real ? x.real.mm : x.estimated, x.normal)}
                  textAnchor="middle"
                  fontSize={slot >= 34 ? 12 : 10}
                  fontWeight={700}
                  fill={x.real ? BRAND : TEXT}
                  stroke={CARD}
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {nf(x.real ? x.real.mm : x.estimated, 0)}
                </text>
              ))
            : null}
        </svg>

        {/* Área de toque de cada mês, por cima do desenho. */}
        <ul className="absolute inset-y-0 right-0 m-0 flex list-none p-0" style={{ left }}>
          {months.map((x, i) => (
            <li key={x.key} className="flex min-w-0 flex-1">
              <button type="button" aria-pressed={i === sel} onClick={() => setPicked(i)} className="min-w-0 flex-1 cursor-pointer rounded-[10px] border-0 bg-transparent p-0">
                <span className="sr-only">
                  {monthLabel(x.key)}: estimada {nf(x.estimated, 0)} mm, registrada{' '}
                  {x.real ? `${nf(x.real.mm, 0)} mm, ${x.real.days} ${x.real.days === 1 ? 'dia' : 'dias'} com leitura` : '—'}, normal{' '}
                  {x.normal == null ? '—' : `${nf(x.normal, 0)} mm`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-2 rounded-[14px] bg-bg p-3" role="status">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <b className="font-display text-[16px]">{monthLabel(m.key)}</b>
          <span className="k text-xs">
            {current
              ? 'mês em andamento'
              : diff == null
                ? ''
                : Math.abs(diff) < 0.5
                  ? 'igual à normal'
                  : `${nf(Math.abs(diff), 0)} mm ${diff > 0 ? 'acima' : 'abaixo'} da normal`}
          </span>
        </div>
        <dl className="m-0 grid grid-cols-3 gap-2">
          <div className="flex flex-col">
            <dt className="k text-xs">estimada</dt>
            <dd className="big m-0 text-[22px] text-ramp-4">
              {nf(m.estimated, 0)} <span className="text-xs font-normal">mm</span>
            </dd>
          </div>
          <div className="flex flex-col">
            <dt className="k text-xs">registrada</dt>
            <dd className={`big m-0 text-[22px] ${m.real ? 'text-brand' : 'text-unk'}`}>
              {m.real ? (
                <>
                  {nf(m.real.mm, 0)} <span className="text-xs font-normal">mm</span>
                </>
              ) : (
                '—'
              )}
            </dd>
            {m.real ? (
              <span className="k text-xs">
                {m.real.days} {m.real.days === 1 ? 'dia' : 'dias'} com leitura
              </span>
            ) : null}
          </div>
          <div className="flex flex-col">
            <dt className="k text-xs">normal</dt>
            <dd className="big m-0 text-[22px]">
              {m.normal == null ? (
                '—'
              ) : (
                <>
                  {nf(m.normal, 0)} <span className="text-xs font-normal">mm</span>
                </>
              )}
            </dd>
          </div>
        </dl>
      </div>
    </>
  );
}
