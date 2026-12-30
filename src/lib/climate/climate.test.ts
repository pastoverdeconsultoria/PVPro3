import { describe, expect, it } from 'vitest';
import type { FarmData, Lot } from '../../data/types';
import { BASE_RAIN, syntheticClimate } from '../../test/climateFixture';
import { exampleNewFarm } from '../../test/fixtures';
import { averageOver, calibrateM, capacityOf, nitrogenPlan, pprOf, projectFarm, projectScope, smoothGrowth, tbOf, wetSeason } from '../calc/projection';
import { deriveFarm } from '../farm/farmView';
import { moduleViews } from '../farm/modules';
import { addDays } from '../lots/dates';
import type { LotEvent } from '../lots/types';
import { climateCache, createOpenMeteoApi, dayAt, mergeDaily, roundCoord, type ClimateSeries } from './openMeteo';
import { buildScenarios, CAD_MM, climateMonths, HORIZON, KC_PASTURE, monthOffset, soilDay, type MonthClimate } from './water';

const TODAY = '2026-11-15';

describe('balanço do solo, dia a dia', () => {
  it('o pasto tira sem restrição até gastar metade da CAD; depois, proporcional à água que sobra', () => {
    // Solo cheio: ETR = ETP.
    expect(soilDay(CAD_MM, 0, 5)).toEqual({ soil: CAD_MM - 5, etr: 5 });
    // Metade da CAD ainda é sem restrição.
    expect(soilDay(CAD_MM / 2, 0, 4).etr).toBeCloseTo(4, 10);
    // Um quarto da CAD: tira metade da demanda.
    expect(soilDay(CAD_MM / 4, 0, 4).etr).toBeCloseTo(2, 10);
    // A chuva do dia entra antes e o excesso escorre (solo não passa da CAD).
    expect(soilDay(70, 50, 4).soil).toBe(CAD_MM);
    // Sem água, sem evapotranspiração.
    expect(soilDay(0, 0, 6)).toEqual({ soil: 0, etr: 0 });
  });

  it('o Kc do pasto é o mesmo o ano todo: ETP = ET0 FAO-56', () => {
    expect(KC_PASTURE).toBe(1);
  });
});

describe('série do Open-Meteo', () => {
  it('arredonda a coordenada e junta arquivo e previsão; dado ausente não apaga o que já havia', () => {
    expect(roundCoord(-12.556123)).toBe(-12.56);
    const arquivo = { time: ['2026-11-10', '2026-11-11', '2026-11-12'], temperature_2m_max: [30, 31, null], temperature_2m_min: [20, 21, null], precipitation_sum: [0, 5, null], et0_fao_evapotranspiration: [4, 4.2, null] };
    const recente = { time: ['2026-11-11', '2026-11-12', '2026-11-13'], temperature_2m_max: [31.5, 29, 28], temperature_2m_min: [21.5, 19, 18], precipitation_sum: [6, null, 12], et0_fao_evapotranspiration: [4.5, 3.9, null] };
    const s = mergeDaily(-14.86, -40.84, '2026-11-12', [arquivo, recente], 'agora');
    expect(s.start).toBe('2026-11-10');
    expect(s.forecastFrom).toBe('2026-11-13');
    expect(dayAt(s, '2026-11-10')).toEqual({ tmax: 30, tmin: 20, rain: 0, et0: 4 });
    expect(dayAt(s, '2026-11-11')).toEqual({ tmax: 31.5, tmin: 21.5, rain: 6, et0: 4.5 });
    expect(dayAt(s, '2026-11-12')).toEqual({ tmax: 29, tmin: 19, rain: 0, et0: 3.9 });
    // ET0 ausente fica nula: o balanço não inventa o valor.
    expect(dayAt(s, '2026-11-13')).toEqual({ tmax: 28, tmin: 18, rain: 12, et0: null });
    expect(dayAt(s, '2026-11-09')).toBeNull();
    expect(dayAt(s, '2026-11-14')).toBeNull();
  });

  it('ignora a cópia do IFS; a do ERA5 sem ET0 só serve até chegar a nova; salvar apaga as duas', () => {
    localStorage.clear();
    const old: ClimateSeries = { lat: -15.2, lon: -40.2, start: '2026-11-10', tmax: [30], tmin: [20], rain: [99], forecastFrom: '2026-11-11', fetchedAt: 'antes' };
    localStorage.setItem('pvpro3:clima:-15.2,-40.2', JSON.stringify(old));
    expect(climateCache.load(-15.2, -40.2)).toBeNull();
    localStorage.setItem('pvpro3:clima-era5:-15.2,-40.2', JSON.stringify({ ...old, rain: [7] }));
    expect(climateCache.load(-15.2, -40.2)?.rain).toEqual([7]);
    expect(climateCache.load(-15.2, -40.2)?.et0).toBeUndefined();
    climateCache.save({ ...old, rain: [1], et0: [4], fetchedAt: 'agora' });
    expect(climateCache.load(-15.2, -40.2)?.et0).toEqual([4]);
    expect(localStorage.getItem('pvpro3:clima:-15.2,-40.2')).toBeNull();
    expect(localStorage.getItem('pvpro3:clima-era5:-15.2,-40.2')).toBeNull();
  });

  it('pede o ERA5 ao arquivo e, onde os dois têm o dia, fica com o ERA5', async () => {
    const urls: string[] = [];
    const fakeFetch = (async (url: string) => {
      urls.push(url);
      const daily = url.includes('archive-api')
        ? { time: ['2026-11-05', '2026-11-06'], temperature_2m_max: [30, 31], temperature_2m_min: [20, 21], precipitation_sum: [1, 2], et0_fao_evapotranspiration: [4, 4.1] }
        : { time: ['2026-11-06', '2026-11-07'], temperature_2m_max: [35, 32], temperature_2m_min: [25, 22], precipitation_sum: [9, 3], et0_fao_evapotranspiration: [5, 4.3] };
      return new Response(JSON.stringify({ daily }), { status: 200 });
    }) as unknown as typeof fetch;
    const s = await createOpenMeteoApi(fakeFetch).fetch(-15.2, -40.2, '2026-11-12');
    const archive = urls.find((u) => u.includes('archive-api'))!;
    expect(new URL(archive).searchParams.get('models')).toBe('era5');
    // ET0 FAO-56 pedida nas duas chamadas, no mesmo ponto da chuva.
    for (const u of urls) expect(new URL(u).searchParams.get('daily')).toContain('et0_fao_evapotranspiration');
    expect(dayAt(s, '2026-11-05')).toEqual({ tmax: 30, tmin: 20, rain: 1, et0: 4 });
    expect(dayAt(s, '2026-11-06')).toEqual({ tmax: 31, tmin: 21, rain: 2, et0: 4.1 });
    expect(dayAt(s, '2026-11-07')).toEqual({ tmax: 32, tmin: 22, rain: 3, et0: 4.3 });
  });
});

describe('normal de chuva', () => {
  const series = syntheticClimate(TODAY);
  const sc = buildScenarios(series, TODAY);

  it('média de cada mês do ano, só com meses inteiros já passados', () => {
    expect(sc.years[0]).toBe(10);
    // Novembro corrente ainda não fechou e não entra: são os nove novembros anteriores.
    expect(sc.years[10]).toBe(9);
    expect(sc.normalRain[6]!).toBeGreaterThan(BASE_RAIN[6] * 0.6);
    expect(sc.normalRain[6]!).toBeLessThan(BASE_RAIN[6] * 1.4);
  });
});

describe('balanço hídrico por mês e cenários', () => {
  const series = syntheticClimate(TODAY);
  const [seco, normal, chuvoso] = climateMonths(series, new Map(), TODAY);

  it('cobre de 24 meses atrás a 11 à frente: doze meses projetados, sem repetir o mês atual', () => {
    expect(HORIZON).toBe(11);
    expect([...normal.keys()]).toEqual(Array.from({ length: 36 }, (_, i) => i - 24));
    expect(normal.get(HORIZON)).toMatchObject({ month: 9, year: 2027 });
    expect(monthOffset(TODAY, 0)).toEqual({ a: '2026-11-01', b: '2026-12-01', month: 10, year: 2026 });
    expect(monthOffset(TODAY, -11)).toMatchObject({ a: '2025-12-01', month: 11, year: 2025 });
    expect(normal.get(-9)).toMatchObject({ month: 1, year: 2026, days: 28, incomplete: false });
  });

  it('FH = ETR/ETP, entre 0 e 1: alto nas águas, baixo na seca, sem degrau', () => {
    const jan = normal.get(2)!;
    const ago = normal.get(-3)!;
    expect(jan.month).toBe(0);
    expect(ago.month).toBe(7);
    expect(ago.FH).toBeCloseTo(ago.etr / ago.etp, 10);
    expect(ago.FH).toBeLessThan(0.5);
    expect(jan.FH).toBeGreaterThan(ago.FH);
    expect(jan.FH).toBeLessThanOrEqual(1);
    for (const m of normal.values()) {
      expect(m.FH).toBeGreaterThanOrEqual(0);
      expect(m.FH).toBeLessThanOrEqual(1);
    }
    // ETP é a ET0 FAO-56 somada no mês (Kc 1): agosto inventado tem 3 mm/dia.
    expect(ago.etp).toBeCloseTo(31 * 3, 6);
    expect(jan.T).toBeCloseTo(25.5, 6);
  });

  it('a faixa nunca se inverte e contém o central; só a água muda entre os cenários', () => {
    for (let k = 0; k <= HORIZON; k++) {
      const [d, n, w] = [seco.get(k)!, normal.get(k)!, chuvoso.get(k)!];
      expect(d.FH).toBeLessThanOrEqual(n.FH);
      expect(n.FH).toBeLessThanOrEqual(w.FH);
      expect(d.rain).toBeLessThanOrEqual(w.rain);
      expect(d.T).toBe(n.T);
      expect(w.T).toBe(n.T);
      expect(n.members).toBe(10);
    }
    // No passado os três são o mesmo mês.
    expect(seco.get(-5)).toEqual(chuvoso.get(-5));
  });

  it('a chuva real registrada entra no lugar da estimada, dia a dia, só até hoje', () => {
    const dia = '2026-08-10';
    const estimada = dayAt(series, dia)!.rain;
    const com = climateMonths(series, new Map([[dia, 80], [addDays(TODAY, 5), 500]]), TODAY)[1];
    expect(com.get(-3)!.rain).toBeCloseTo(normal.get(-3)!.rain - estimada + 80, 6);
    expect(com.get(-3)!.FH).toBeGreaterThan(normal.get(-3)!.FH);
  });

  it('o futuro parte da água no solo de hoje', () => {
    // Chuva forte registrada hoje enche o solo: o mês que vem fica com mais água.
    const molhado = climateMonths(series, new Map([[TODAY, 300]]), TODAY)[1];
    expect(molhado.get(1)!.FH).toBeGreaterThanOrEqual(normal.get(1)!.FH);
    expect(molhado.get(0)!.FH).toBeGreaterThan(normal.get(0)!.FH);
  });

  it('sem ET0 o mês sai sem dados, nunca com FH 1', () => {
    const et0 = [...series.et0!];
    const i = Math.round((Date.parse('2026-07-15') - Date.parse(series.start)) / 86_400_000);
    et0[i] = null;
    const [, n] = climateMonths({ ...series, et0 }, new Map(), TODAY);
    expect(Number.isNaN(n.get(-4)!.FH)).toBe(true);
    expect(n.get(-4)!.incomplete).toBe(true);
    expect(n.get(-5)!.incomplete).toBe(false);
    // Cópia antiga, sem ET0 nenhuma: nada é calculado.
    const [, sem] = climateMonths({ ...series, et0: undefined }, new Map(), TODAY);
    expect([...sem.values()].every((m) => Number.isNaN(m.FH))).toBe(true);
  });

  it('com menos de três anos de histórico os meses à frente ficam sem projeção', () => {
    const curta: ClimateSeries = { ...series, start: '2025-06-01', tmax: series.tmax.slice(-540), tmin: series.tmin.slice(-540), rain: series.rain.slice(-540), et0: series.et0!.slice(-540) };
    const [, n] = climateMonths(curta, new Map(), TODAY);
    expect(Number.isNaN(n.get(3)!.FH)).toBe(true);
    expect(n.get(3)!.members).toBeLessThan(3);
  });
});

describe('projeção de capacidade de suporte', () => {
  it('temperatura base por capim, PPR limitado em 1 e conversão para UA/ha', () => {
    expect(tbOf('Decumbens')).toBe(15.5);
    expect(tbOf('Humidícola')).toBe(15.5);
    expect(tbOf('Marandu')).toBe(16.5);
    expect(tbOf(null)).toBe(16.5);
    expect(pprOf(30, 16.5)).toBe(1);
    expect(pprOf(35, 16.5)).toBe(1);
    expect(pprOf(23.25, 16.5)).toBeCloseTo(0.5, 10);
    expect(pprOf(10, 16.5)).toBe(0);
    // M 55 sem limitação: 55 × 50% ÷ 11,25 = 2,44 UA/ha. Adubada (M 105): 4,67.
    expect(capacityOf(55)).toBeCloseTo(2.4444, 4);
    expect(capacityOf(105)).toBeCloseTo(4.6667, 4);
  });

  it('a memória do crescimento amortece a virada de estação', () => {
    const raw = new Map(Array.from({ length: 36 }, (_, i) => [i - 24, i - 24 < 0 ? 0 : 1] as [number, number]));
    const g = smoothGrowth(raw, 0.4);
    expect(g.get(-1)).toBe(0);
    expect(g.get(0)).toBeCloseTo(0.4, 10);
    expect(g.get(1)).toBeCloseTo(0.64, 10);
    expect(smoothGrowth(raw, 1).get(0)).toBe(1);
  });

  it('M calibrado recupera o M que gerou a lotação observada, e só com seis meses', () => {
    const raw = new Map(Array.from({ length: 36 }, (_, i) => [i - 24, 0.3 + 0.05 * ((i * 7) % 11)] as [number, number]));
    const zero = new Map<number, number>();
    const g = smoothGrowth(raw, 0.5);
    const months = [-7, -6, -5, -4, -3, -2, -1];
    const observed = new Map(months.map((k) => [k, capacityOf(72 * g.get(k)!)] as [number, number]));
    const best = calibrateM(raw, zero, observed, months)!;
    expect(best.m).toBeCloseTo(72, 6);
    expect(best.w).toBe(0.5);
    expect(calibrateM(raw, zero, observed, months.slice(0, 5))).toBeNull();
  });

  // Fazenda de exemplo com clima fabricado à mão, para as contas saírem exatas.
  function setup(over: Partial<MonthClimate> = {}) {
    const nf = exampleNewFarm();
    const data: FarmData = { farm: nf.farm, paddocks: nf.paddocks, waterPoints: [], lots: [], modules: [], compositions: [], events: [], reports: [], rain: [], fertilizations: [], diagnoses: [] };
    const month = (k: number): MonthClimate => ({ k, ...monthOffset(TODAY, k), days: 30, rain: 100, T: 30, etp: 120, etr: 120, FH: 1, members: 10, incomplete: false, ...over });
    const climate = [0, 1, 2].map(() => new Map(Array.from({ length: 36 }, (_, i) => [i - 24, month(i - 24)] as [number, MonthClimate])));
    const p = (name: string) => nf.paddocks.find((x) => x.name === name)!;
    return { data, climate, p };
  }
  const project = (data: FarmData, climate: Map<number, MonthClimate>[], useCalibrated = true) => {
    const view = deriveFarm(data, TODAY);
    return projectFarm({ view, modules: moduleViews(data.modules, data.compositions, view), fertilizations: data.fertilizations, climate, useCalibrated });
  };

  it('sem limitação de clima a capacidade é M × 50% ÷ 11,25, por módulo e ponderada na fazenda', () => {
    const { data, climate, p } = setup();
    data.modules = [{ id: 'm1', farmId: data.farm.id, name: 'Módulo A', color: '#fff', occupationDays: 5, plannedLotId: null, condition: 'adubada', mRef: 105 }];
    data.compositions = [{ id: 'c1', moduleId: 'm1', paddockId: p('P01').id, ord: 0, validFrom: '2026-01-01' }];
    const model = project(data, climate);
    expect(model.units.map((u) => u.name)).toEqual(['Módulo A', 'Avulsos']);
    const [a, loose] = model.units;
    expect(a.capacity[1].get(0)).toBeCloseTo(capacityOf(105), 8);
    expect(loose.capacity[1].get(6)).toBeCloseTo(capacityOf(55), 8);
    expect(a.calibrationUsed).toBe(false);
    expect(a.m).toBe(105);

    const farm = projectScope(model, 'farm')!;
    const expected = (capacityOf(105) * a.areaHa + capacityOf(55) * loose.areaHa) / (a.areaHa + loose.areaHa);
    expect(farm.capacity[1].get(0)).toBeCloseTo(expected, 8);
    expect(projectScope(model, 'm1')!.name).toBe('Módulo A');
    expect(projectScope(model, 'nao-existe')).toBeNull();
  });

  it('frio e seca reduzem a capacidade pelo PPR e pelo fator hídrico', () => {
    const { data, climate } = setup({ T: 23.25, FH: 0.5 });
    const u = project(data, climate).units[0];
    // PPR 0,5 × FH 0,5 = 0,25 do potencial.
    expect(u.capacity[1].get(0)).toBeCloseTo(capacityOf(55 * 0.25), 8);
    expect(u.ppr.get(0)).toBeCloseTo(0.5, 10);
  });

  it('duas projeções: sem adubação (M 55) e adubado (M 105), seja qual for a condição do módulo', () => {
    const { data, climate, p } = setup({ T: 23.25, FH: 0.5 });
    data.modules = [
      { id: 'm1', farmId: data.farm.id, name: 'Adubado', color: '#fff', occupationDays: 5, plannedLotId: null, condition: 'adubada', mRef: 105 },
      { id: 'm2', farmId: data.farm.id, name: 'Próprio', color: '#fff', occupationDays: 5, plannedLotId: null, condition: 'extensiva', mRef: 60 },
    ];
    data.compositions = [
      { id: 'c1', moduleId: 'm1', paddockId: p('P01').id, ord: 0, validFrom: '2026-01-01' },
      { id: 'c2', moduleId: 'm2', paddockId: p('P02').id, ord: 0, validFrom: '2026-01-01' },
    ];
    const model = project(data, climate);
    const unit = (name: string) => model.units.find((u) => u.name === name)!;
    // As duas seguem o clima pelo mesmo PPR × FH (aqui 0,25).
    expect(unit('Adubado').curves.extensiva.capacity[1].get(0)).toBeCloseTo(capacityOf(55 * 0.25), 8);
    expect(unit('Adubado').curves.adubada.capacity[1].get(0)).toBeCloseTo(capacityOf(105 * 0.25), 8);
    // O M do módulo substitui o padrão só na condição marcada nele.
    expect(unit('Próprio').curves.extensiva.m).toBe(60);
    expect(unit('Próprio').curves.adubada.m).toBe(105);

    expect(model.calibratedView).toBe(false);
    const scope = projectScope(model, 'm1')!;
    expect(scope.series.map((s) => s.label)).toEqual(['Sem adubação', 'Adubado']);
    expect(scope.series[0].capacity[1].get(0)).toBeCloseTo(capacityOf(55 * 0.25), 8);
    // O pasto como está é a curva da condição marcada.
    expect(scope.capacity[1].get(0)).toBeCloseTo(scope.series[1].capacity[1].get(0)!, 8);

    // A dose parte do pasto sem adubo, também no módulo marcado como adubado.
    const [row] = nitrogenPlan(model, 'm1', capacityOf(55 * 0.25) + 1);
    expect(row.capacity).toBeCloseTo(capacityOf(55 * 0.25), 8);
    expect(row.kgNHa).toBeCloseTo((22.5 * 30) / (26 * 0.5), 6);
  });

  it('o N responde nos 60 dias seguintes: abate a dose e não muda as curvas', () => {
    const { data, climate, p } = setup();
    // 60 kg N/ha em todos os piquetes de pastejo, no primeiro dia de dezembro (k = 1).
    data.fertilizations = data.paddocks.filter((x) => x.isGrazing).map((x, i) => ({ id: `f${i}`, paddockId: x.id, date: '2026-12-01', nKgHa: 60, note: null }));
    const u = project(data, climate).units[0];
    // Dezembro tem 31 dias de calendário, todos dentro dos 60: 60 × 26 × (31/60) ÷ 30 dias do mês fabricado.
    const extra = (60 * 26 * (31 / 60)) / 30;
    expect(u.nitrogen[1].get(1)).toBeCloseTo(extra, 6);
    expect(u.nitrogen[1].get(0)).toBe(0);
    expect(u.nitrogen[1].get(4)).toBe(0);
    // Para não contar o adubo duas vezes, o registro não soma em nenhuma das duas curvas.
    expect(u.production[1].get(1)).toBeCloseTo(55, 8);
    expect(u.curves.extensiva.production[1].get(1)).toBeCloseTo(55, 8);
    expect(u.curves.adubada.production[1].get(1)).toBeCloseTo(105, 8);
    const rows = nitrogenPlan(project(data, climate), 'farm', capacityOf(55) + 2);
    expect(rows[1].capacity).toBeCloseTo(capacityOf(55 + extra), 6);
    expect(rows[1].kgNHa).toBeLessThan(rows[4].kgNHa);

    // Só um piquete adubado: o efeito na unidade é proporcional à área dele.
    data.fertilizations = [{ id: 'f', paddockId: p('P01').id, date: '2026-12-01', nKgHa: 60, note: null }];
    const one = project(data, climate).units[0];
    expect(one.nitrogen[1].get(1)).toBeCloseTo((extra * p('P01').areaHa) / one.areaHa, 6);
  });

  it('a lotação de pasto ocorrida entra como observado, mês a mês', () => {
    const { data, climate, p } = setup();
    const lot: Lot = { id: 'l1', farmId: data.farm.id, name: 'L', deletedAt: null };
    data.lots = [lot];
    const events: LotEvent[] = [
      { id: 'e1', lotId: 'l1', date: '2026-01-01', seq: 1, type: 'inicio', heads: 100, weightKg: 450, category: 'Vacas' },
      { id: 'e2', lotId: 'l1', date: '2026-10-01', seq: 2, type: 'piquete_entrada', paddockId: p('P01').id },
    ];
    data.events = events;
    const u = project(data, climate).units[0];
    expect(u.observed.get(-1)).toBeCloseTo(100 / u.areaHa, 8);
    expect(u.observed.get(0)).toBeCloseTo(100 / u.areaHa, 8);
    expect(u.observed.get(-2)).toBe(0);
    expect(u.current).toBeCloseTo(100 / u.areaHa, 8);
    // Dois meses observados não bastam para calibrar: fica o M de referência.
    expect(u.mCalibrated).toBeNull();
    expect(u.observedMonths).toBe(2);
  });

  it('conta inversa de N: dose proporcional ao déficit; sem água não há dose; meta impossível é avisada', () => {
    const { data, climate } = setup();
    const model = project(data, climate);
    const cap = capacityOf(55);
    expect(nitrogenPlan(model, 'farm', cap - 0.1).every((r) => r.kgN === 0 && !r.blocked)).toBe(true);

    // Meta 1 UA/ha acima: faltam 22,5 kg MS/ha/dia; em 30 dias, 22,5 × 30 ÷ 26 = 25,96 kg N/ha.
    const [row] = nitrogenPlan(model, 'farm', cap + 1);
    expect(row.kgNHa).toBeCloseTo((22.5 * 30) / 26, 6);
    expect(row.kgN).toBeCloseTo(row.kgNHa * model.units[0].areaHa, 4);
    expect(row.ceiling).toBe(false);
    expect(row.capacity).toBeCloseTo(cap, 8);
    // Meta além do teto físico (M 250).
    expect(nitrogenPlan(model, 'farm', capacityOf(260))[0].ceiling).toBe(true);

    const seca = setup({ FH: 0.4 });
    const dry = project(seca.data, seca.climate);
    const [blocked] = nitrogenPlan(dry, 'farm', 2);
    expect(blocked).toMatchObject({ blocked: true, kgN: 0 });
    expect(blocked.deficitUa).toBeCloseTo((2 - capacityOf(55 * 0.4)) * dry.units[0].areaHa, 6);
  });

  it('mês sem dado de clima fica sem capacidade e sem dose, e não entra na memória dos outros', () => {
    const { data, climate } = setup();
    for (const c of climate) c.set(3, { ...c.get(3)!, FH: Number.NaN, incomplete: true });
    const model = project(data, climate, false);
    const u = model.units[0];
    expect(model.incomplete).toBe(true);
    expect(Number.isNaN(u.capacity[1].get(3)!)).toBe(true);
    expect(u.capacity[1].get(4)).toBeCloseTo(capacityOf(55), 8);
    const rows = nitrogenPlan(model, 'farm', 3);
    expect(rows).toHaveLength(12);
    expect(rows[3]).toMatchObject({ noData: true, kgN: 0 });
    expect(rows[4].noData).toBe(false);
    const g = smoothGrowth(new Map([[-1, 1], [0, Number.NaN], [1, 0]]), 0.5);
    expect(Number.isNaN(g.get(0)!)).toBe(true);
    expect(g.get(1)).toBeCloseTo(0.5, 10);
  });

  it('águas são os seis meses seguidos de maior chuva normal; médias só com meses que têm dado', () => {
    // Normal de um ponto no sul da Bahia pelo ERA5 (2016 a 2026), jan a dez.
    expect(wetSeason([91, 96, 117, 103, 65, 48, 52, 50, 44, 69, 128, 110])).toEqual([10, 11, 0, 1, 2, 3]);
    expect(wetSeason([91, null, 117, 103, 65, 48, 52, 50, 44, 69, 128, 110])).toBeNull();
    expect(averageOver([{ v: 1, days: 30 }, { v: 2, days: 10 }, { v: Number.NaN, days: 31 }])).toBeCloseTo(1.25, 10);
    expect(Number.isNaN(averageOver([{ v: Number.NaN, days: 30 }]))).toBe(true);
  });
});
