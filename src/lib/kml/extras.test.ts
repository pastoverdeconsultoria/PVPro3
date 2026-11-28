import { describe, expect, it } from 'vitest';
import { buildNewFarm, draftsFromImport, draftTotals } from '../farm/newFarm';
import { coveredAreaHa, findExtras } from './extras';
import { outlineKml, polygonKml, rect, wrapKml } from './outlineKml.fixture';
import { parseKml } from './parseKml';

const reasons = (kml: string) => {
  const r = parseKml(kml);
  return Object.fromEntries(findExtras(r.paddocks).map((x, i) => [r.paddocks[i].name, x]));
};

describe('contorno da fazenda', () => {
  it('o perímetro por cima dos piquetes fica fora, e a área não dobra', () => {
    const imp = parseKml(outlineKml('Área total (400 ha)'));
    expect(findExtras(imp.paddocks)).toEqual(['contorno', null, null, null, null]);
    const drafts = draftsFromImport(imp);
    const t = draftTotals(drafts);
    const four = imp.paddocks.slice(1).reduce((s, p) => s + p.areaHa, 0);
    expect(t.count).toBe(4);
    expect(t.totalHa).toBeCloseTo(four, 6);
    expect(t.grazingHa).toBeCloseTo(four, 6);
    const built = buildNewFarm({ name: 'F', municipality: '', drafts, waterPoints: [] });
    expect(built.ok && built.value.paddocks.map((p) => p.name)).toEqual(['P1', 'P2', 'P3', 'P4']);
  });

  it('é reconhecido pelo desenho, mesmo sem nome de perímetro', () => {
    expect(reasons(outlineKml('Medida do polígono'))['Medida do polígono']).toBe('contorno');
  });

  it('com nome de perímetro, vale mesmo com pouca área já dividida', () => {
    const kml = wrapKml(polygonKml('Perímetro', rect(0, 0, 10, 10)) + polygonKml('P1', rect(1, 1, 3, 3)));
    expect(reasons(kml)).toEqual({ Perímetro: 'contorno', P1: null });
  });

  it('perímetro sozinho no arquivo continua sendo piquete', () => {
    expect(reasons(wrapKml(polygonKml('Perímetro', rect(0, 0, 10, 10))))).toEqual({ Perímetro: null });
  });

  it('pasto com reserva e represa desenhadas dentro não é contorno', () => {
    const kml = wrapKml(
      polygonKml('Pasto Grande', rect(0, 0, 10, 10)) +
        polygonKml('Reserva', rect(0, 0, 10, 4)) +
        polygonKml('Represa', rect(0, 5, 4, 8)) +
        polygonKml('P2', rect(10, 0, 20, 10)),
    );
    expect(Object.values(reasons(kml))).toEqual([null, null, null, null]);
  });

  it('piquetes vizinhos, que só se encostam, ficam todos', () => {
    const kml = wrapKml(polygonKml('A', rect(0, 0, 5, 5)) + polygonKml('B', rect(5, 0, 10, 5)) + polygonKml('C', rect(0, 5, 10, 10)));
    expect(Object.values(reasons(kml))).toEqual([null, null, null]);
  });
});

describe('desenho repetido e sobreposição', () => {
  it('o segundo desenho do mesmo piquete fica fora', () => {
    const kml = wrapKml(polygonKml('A', rect(0, 0, 5, 5)) + polygonKml('B', rect(5, 0, 10, 5)) + polygonKml('A de novo', rect(0, 0, 5, 5.05)));
    expect(reasons(kml)).toEqual({ A: null, B: null, 'A de novo': 'repetido' });
  });

  it('a área coberta conta uma vez só o que está um por cima do outro', () => {
    const imp = parseKml(wrapKml(polygonKml('A', rect(0, 0, 10, 10)) + polygonKml('B', rect(5, 0, 15, 10))));
    const sum = imp.paddocks[0].areaHa + imp.paddocks[1].areaHa;
    expect(coveredAreaHa(imp.paddocks) / sum).toBeCloseTo(0.75, 1);
  });
});
