// Mapas inventados para os testes de contorno e polígono repetido.

/** Retângulo em unidades de ~100 m a partir de um ponto de referência. */
export function rect(x0: number, y0: number, x1: number, y1: number): string {
  const p = (x: number, y: number) => `${-40.8 + x * 0.001},${-14.86 + y * 0.001},0`;
  return [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1), p(x0, y0)].join(' ');
}

export const polygonKml = (name: string, coords: string) =>
  `<Placemark><name>${name}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${coords}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;

export const wrapKml = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${body}</Document></kml>`;

/** Quatro piquetes e, por cima de todos, o polígono do contorno. */
export function outlineKml(outlineName: string): string {
  return wrapKml(
    polygonKml(outlineName, rect(0, 0, 20, 20)) +
      polygonKml('P1', rect(0, 0, 10, 10)) +
      polygonKml('P2', rect(10, 0, 20, 10)) +
      polygonKml('P3', rect(0, 10, 10, 20)) +
      polygonKml('P4', rect(10, 10, 20, 20)),
  );
}
