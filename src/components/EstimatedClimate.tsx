import { useEffect } from 'react';
import { dayAt, HISTORY_YEARS } from '../lib/climate/openMeteo';
import { monthOffset } from '../lib/climate/water';
import { rainByMonth } from '../lib/farm/rain';
import { nf } from '../lib/format';
import { addDays, formatDayMonth, todayLocal } from '../lib/lots/dates';
import { useApp, useClimateModel } from '../state/AppContext';
import { RainMonthsChart } from './RainMonthsChart';

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const weekday = (date: string) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];

/**
 * Clima estimado pelo centroide (Open-Meteo): previsão dos próximos dias e a
 * chuva estimada de cada mês ao lado da chuva real registrada e da normal.
 */
export function EstimatedClimate() {
  const cm = useClimateModel();
  const state = useApp((s) => s.climateState);
  const error = useApp((s) => s.climateError);
  const stale = useApp((s) => s.climateStale);
  const loadClimate = useApp((s) => s.loadClimate);
  const rain = useApp((s) => s.data?.rain);

  useEffect(() => {
    void loadClimate();
  }, [loadClimate]);

  if (!cm) {
    return (
      <section className="card flex flex-col items-start gap-3" aria-label="Clima estimado" role={state === 'error' ? 'alert' : 'status'}>
        <h2 className="h2">Clima estimado pelo centroide</h2>
        <p className="k m-0">{state === 'error' ? error : 'Buscando chuva e temperatura do centroide…'}</p>
        {state === 'error' ? (
          <button type="button" className="btn" onClick={() => void loadClimate(true)}>
            Tentar de novo
          </button>
        ) : null}
      </section>
    );
  }

  const { series, scenarios } = cm;
  const today = todayLocal();
  const forecast = Array.from({ length: 7 }, (_, i) => addDays(series.forecastFrom, i))
    .map((date) => ({ date, w: dayAt(series, date) }))
    .filter((d) => d.w);
  const forecastTotal = forecast.reduce((s, d) => s + d.w!.rain, 0);

  const real = new Map(rainByMonth(rain ?? []).map((m) => [m.month, m]));
  const months = Array.from({ length: 12 }, (_, i) => i - 11).map((k) => {
    const r = monthOffset(today, k);
    let estimated = 0;
    for (let d = r.a; d < r.b && d <= today; d = addDays(d, 1)) estimated += dayAt(series, d)?.rain ?? 0;
    const key = `${r.year}-${String(r.month + 1).padStart(2, '0')}`;
    return { key, estimated, real: real.get(key) ?? null, normal: scenarios.normalRain[r.month] };
  });

  return (
    <>
      {stale ? <p className="note">Sem sinal: o clima estimado é a cópia guardada neste aparelho em {formatDayMonth(series.fetchedAt.slice(0, 10))}.</p> : null}

      <section className="card flex flex-col gap-3" aria-label="Previsão dos próximos dias">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="h2">Próximos {forecast.length} dias</h2>
          <span className="k text-xs">{nf(forecastTotal, 0)} mm previstos</span>
        </div>
        {forecast.length ? (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {forecast.map(({ date, w }) => (
              <li key={date} className="flex items-center justify-between gap-3 rounded-[12px] bg-bg px-3 py-2 text-sm">
                <span className="font-semibold">
                  {weekday(date)}, {formatDayMonth(date)}
                </span>
                <span className="flex items-baseline gap-3">
                  <span className={w!.rain >= 0.1 ? 'font-semibold text-lime' : 'text-muted'}>{w!.rain >= 0.1 ? `${nf(w!.rain, 1)} mm` : 'sem chuva'}</span>
                  <span className="k text-xs">
                    {nf(w!.tmin, 0)}° / {nf(w!.tmax, 0)}°
                  </span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="k m-0">Sem previsão disponível.</p>
        )}
      </section>

      <section className="card flex flex-col gap-3" aria-label="Chuva por mês">
        <h2 className="h2">Chuva por mês, 12 meses</h2>
        <RainMonthsChart months={months} />
        <p className="k m-0 text-xs">
          Toque no mês para ver os números. Em mm. Estimada: ERA5 pelo centroide ({nf(series.lat, 2)}; {nf(series.lon, 2)}), pelo Open-Meteo. Registrada: o que foi lido no pluviômetro. Linha branca: a normal, média dos últimos {HISTORY_YEARS} anos. No cálculo, a chuva registrada entra no lugar da estimada, dia a dia; mês com poucos dias de leitura fica quase todo na estimada.
        </p>
      </section>
    </>
  );
}
