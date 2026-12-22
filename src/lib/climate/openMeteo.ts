import { addDays, diffDays, type IsoDate } from '../lots/dates';

// Clima pelo centroide da fazenda, do Open-Meteo: histórico ERA5 (arquivo) mais
// os últimos dias e a previsão. Não depende de pluviômetro nem de chave de acesso.
// A chuva daqui é ESTIMADA; a chuva real registrada no app tem prioridade no dia.

/** Série diária contínua a partir de `start`. Posição i é o dia `start + i`. Null: sem dado. */
export interface ClimateSeries {
  /** Coordenadas usadas na consulta, já arredondadas. */
  lat: number;
  lon: number;
  start: IsoDate;
  tmax: (number | null)[];
  tmin: (number | null)[];
  rain: (number | null)[];
  /**
   * Evapotranspiração de referência FAO-56 (Penman-Monteith), mm/dia, calculada
   * pelo Open-Meteo com radiação, vento e umidade do ponto. Ausente nas cópias
   * guardadas antes de dez 2026: aí o balanço hídrico fica "sem dados".
   */
  et0?: (number | null)[];
  /** Primeiro dia que é previsão (depois de hoje). */
  forecastFrom: IsoDate;
  fetchedAt: string;
}

export interface DayWeather {
  tmax: number;
  tmin: number;
  rain: number;
  /** ET0 FAO-56 do dia, mm; null quando não veio. */
  et0: number | null;
}

export interface ClimateApi {
  fetch(lat: number, lon: number, today: IsoDate): Promise<ClimateSeries>;
}

/** Anos de histórico buscados: base dos cenários de chuva e da "normal". */
export const HISTORY_YEARS = 10;
const TIMEOUT_MS = 20_000;
const DAILY = 'temperature_2m_max,temperature_2m_min,precipitation_sum,et0_fao_evapotranspiration';

/**
 * A grade do ERA5 tem ~25 km, então duas casas decimais (~1 km) bastam. Também
 * evita mandar para um serviço de fora a posição exata da fazenda.
 */
export const roundCoord = (v: number) => Math.round(v * 100) / 100;

/** Dia da série, ou null se faltar temperatura. Chuva ausente conta como zero. */
export function dayAt(series: ClimateSeries, date: IsoDate): DayWeather | null {
  const i = diffDays(series.start, date);
  if (i < 0 || i >= series.tmax.length) return null;
  const tmax = series.tmax[i];
  const tmin = series.tmin[i];
  if (tmax == null || tmin == null) return null;
  return { tmax, tmin, rain: series.rain[i] ?? 0, et0: series.et0?.[i] ?? null };
}

export const seriesEnd = (series: ClimateSeries): IsoDate => addDays(series.start, series.tmax.length - 1);

interface Daily {
  time: string[];
  temperature_2m_max: (number | null)[];
  temperature_2m_min: (number | null)[];
  precipitation_sum: (number | null)[];
  et0_fao_evapotranspiration?: (number | null)[];
}

async function getDaily(url: string, fetchImpl: typeof fetch): Promise<Daily> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`Open-Meteo respondeu ${res.status}`);
    const json = (await res.json()) as { daily?: Daily };
    if (!json.daily?.time?.length) throw new Error('Resposta do clima sem dados.');
    return json.daily;
  } finally {
    clearTimeout(timer);
  }
}

/** Junta as partes numa série contínua. Onde duas partes têm o dia, vale a que vem depois na lista. */
export function mergeDaily(lat: number, lon: number, today: IsoDate, parts: Daily[], fetchedAt: string): ClimateSeries {
  const first = parts.map((p) => p.time[0]).sort()[0];
  const last = parts.map((p) => p.time[p.time.length - 1]).sort().pop()!;
  const n = diffDays(first, last) + 1;
  const series: ClimateSeries = {
    lat,
    lon,
    start: first,
    tmax: new Array<number | null>(n).fill(null),
    tmin: new Array<number | null>(n).fill(null),
    rain: new Array<number | null>(n).fill(null),
    et0: new Array<number | null>(n).fill(null),
    forecastFrom: addDays(today, 1),
    fetchedAt,
  };
  for (const p of parts) {
    p.time.forEach((date, k) => {
      const i = diffDays(first, date);
      if (p.temperature_2m_max[k] != null) series.tmax[i] = p.temperature_2m_max[k];
      if (p.temperature_2m_min[k] != null) series.tmin[i] = p.temperature_2m_min[k];
      if (p.precipitation_sum[k] != null) series.rain[i] = p.precipitation_sum[k];
      const e = p.et0_fao_evapotranspiration?.[k];
      if (e != null) series.et0![i] = e;
    });
  }
  return series;
}

export function createOpenMeteoApi(fetchImpl: typeof fetch = (...a) => fetch(...a)): ClimateApi {
  return {
    async fetch(latRaw, lonRaw, today) {
      const lat = roundCoord(latRaw);
      const lon = roundCoord(lonRaw);
      const where = `latitude=${lat}&longitude=${lon}&daily=${DAILY}&timezone=auto`;
      // `models=era5` é obrigatório: sem ele o arquivo entrega o "melhor modelo", que a
      // partir de 2017 é o ECMWF IFS. Na validação contra a estação ANA 01439006 (dez 2026)
      // o IFS deu chuva 45% acima da estação; o ERA5, cerca de 14%.
      const archive = `https://archive-api.open-meteo.com/v1/archive?${where}&models=era5&start_date=${addDays(today, -365 * HISTORY_YEARS - 3)}&end_date=${addDays(today, -6)}`;
      // O ERA5 chega com alguns dias de atraso; a previsão cobre esses últimos dias e os próximos.
      const recent = `https://api.open-meteo.com/v1/forecast?${where}&past_days=92&forecast_days=8`;
      const [a, r] = await Promise.all([getDaily(archive, fetchImpl), getDaily(recent, fetchImpl)]);
      // Onde os dois têm o dia, vale o ERA5 (vem por último); a previsão só preenche o que ele ainda não tem.
      return mergeDaily(lat, lon, today, [r, a], new Date().toISOString());
    },
  };
}

// A cada mudança do que se busca, a chave muda e o aparelho busca de novo:
// 'clima:' era o IFS (antes de dez 2026), 'clima-era5:' não tinha ET0 FAO-56.
const CACHE_PREFIX = 'pvpro3:clima-et0:';
const IFS_PREFIX = 'pvpro3:clima:';
const NO_ET0_PREFIX = 'pvpro3:clima-era5:';
const cacheKey = (lat: number, lon: number, prefix = CACHE_PREFIX) => `${prefix}${roundCoord(lat)},${roundCoord(lon)}`;

/** Apaga cópias dos formatos antigos, para não ocupar espaço do aparelho à toa. */
function dropOldCopies(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(IFS_PREFIX) || k?.startsWith(NO_ET0_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    /* sem acesso ao armazenamento: nada a limpar */
  }
}

/** Cópia do clima no aparelho: abre sem sinal e evita baixar dez anos a cada visita. */
export const climateCache = {
  load(lat: number, lon: number): ClimateSeries | null {
    try {
      // Sem a cópia nova, a do ERA5 sem ET0 ainda serve sem sinal: chuva e
      // temperatura aparecem, o balanço hídrico fica "sem dados" até buscar de novo.
      const raw = localStorage.getItem(cacheKey(lat, lon)) ?? localStorage.getItem(cacheKey(lat, lon, NO_ET0_PREFIX));
      return raw ? (JSON.parse(raw) as ClimateSeries) : null;
    } catch {
      return null;
    }
  },
  save(series: ClimateSeries): void {
    dropOldCopies();
    try {
      localStorage.setItem(cacheKey(series.lat, series.lon), JSON.stringify(series));
    } catch {
      /* sem espaço: segue sem cópia */
    }
  },
};
