import { describe, expect, it, vi } from 'vitest';
import { createPlaces, municipalityFrom } from './places';

const answer = { name: 'Itapetinga', address: { municipality: 'Itapetinga', state: 'Bahia', 'ISO3166-2-lvl4': 'BR-BA' } };
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe('município pela posição', () => {
  it('monta "Cidade, UF" com o campo que o serviço usar', () => {
    expect(municipalityFrom(answer)).toBe('Itapetinga, BA');
    expect(municipalityFrom({ address: { town: 'Itarantim', 'ISO3166-2-lvl4': 'BR-BA' } })).toBe('Itarantim, BA');
    expect(municipalityFrom({ address: { city: 'Salvador', state: 'Bahia' } })).toBe('Salvador, Bahia');
    expect(municipalityFrom({})).toBeNull();
  });

  it('manda a coordenada arredondada, só o endereço do site, e não repete a consulta', async () => {
    const fetcher = vi.fn(async () => ok(answer));
    const places = createPlaces(fetcher as unknown as typeof fetch);
    expect(await places.municipality({ lat: -15.248912, lon: -40.247789 })).toBe('Itapetinga, BA');
    expect(await places.municipality({ lat: -15.249, lon: -40.248 })).toBe('Itapetinga, BA');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('lat=-15.249&lon=-40.248&zoom=10');
    expect(init.referrerPolicy).toBe('origin');
  });

  it('sem sinal ou com recusa devolve null, sem estourar', async () => {
    const semSinal = createPlaces((async () => Promise.reject(new TypeError('rede'))) as unknown as typeof fetch);
    expect(await semSinal.municipality({ lat: 0, lon: 0 })).toBeNull();
    const recusa = createPlaces((async () => new Response('', { status: 429 })) as unknown as typeof fetch);
    expect(await recusa.municipality({ lat: 0, lon: 0 })).toBeNull();
  });
});
