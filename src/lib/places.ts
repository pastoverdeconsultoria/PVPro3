/**
 * Município pela posição: pergunta ao Nominatim (OpenStreetMap) em que município
 * cai o centroide da fazenda. Uma consulta por fazenda, como pede a política de
 * uso do serviço. A coordenada vai arredondada para três casas (~100 m).
 */

export interface Places {
  /** "Itapetinga, BA", ou null quando não deu para descobrir agora. */
  municipality(centroid: { lat: number; lon: number }): Promise<string | null>;
}

const ENDPOINT = 'https://nominatim.openstreetmap.org/reverse';
const TIMEOUT_MS = 8000;

interface ReverseAnswer {
  name?: string;
  address?: { city?: string; town?: string; municipality?: string; village?: string; state?: string; 'ISO3166-2-lvl4'?: string };
}

export function municipalityFrom(answer: ReverseAnswer): string | null {
  const a = answer.address;
  if (!a) return null;
  const city = a.municipality ?? a.city ?? a.town ?? a.village ?? answer.name;
  if (!city) return null;
  const uf = /^BR-([A-Z]{2})$/.exec(a['ISO3166-2-lvl4'] ?? '')?.[1] ?? a.state;
  return uf ? `${city}, ${uf}` : city;
}

export function createPlaces(fetcher: typeof fetch = (...args) => fetch(...args)): Places {
  const seen = new Map<string, string>();
  return {
    async municipality({ lat, lon }) {
      const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
      const known = seen.get(key);
      if (known) return known;
      const query = new URLSearchParams({
        format: 'jsonv2',
        lat: lat.toFixed(3),
        lon: lon.toFixed(3),
        // Nível de município.
        zoom: '10',
        addressdetails: '1',
        'accept-language': 'pt-BR',
      });
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
      try {
        // O serviço exige saber qual site pergunta: vai só o endereço do site, sem o caminho.
        const r = await fetcher(`${ENDPOINT}?${query}`, { signal: abort.signal, referrerPolicy: 'origin' });
        if (!r.ok) return null;
        const found = municipalityFrom((await r.json()) as ReverseAnswer);
        if (found) seen.set(key, found);
        return found;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
