/**
 * Capins oferecidos na abertura, no piquete e na importação. São os mesmos do
 * aplicativo de diagnóstico. O Tb da projeção depende do capim (decumbens e
 * humidícola: 15,5 °C; os demais: 16,5 °C).
 */
export const SPECIES = [
  'Marandu',
  'Mombaça',
  'Tanzânia',
  'Decumbens',
  'Humidícola',
  'Piatã',
  'Xaraés',
  'Ruziziensis',
  'Braquiária do brejo',
  'Tamani',
  'Zuri',
  'Quênia',
  'Miyagui',
  'Massai',
  'Pangola',
  'Tifton 85',
  'Outro',
] as const;

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Nome da lista quando é um dos oferecidos escrito de outro jeito ("marandú"); senão, como veio. */
export function knownSpecies(name: string | null | undefined): string | null {
  if (!name?.trim()) return null;
  return SPECIES.find((s) => plain(s) === plain(name)) ?? name.trim();
}
