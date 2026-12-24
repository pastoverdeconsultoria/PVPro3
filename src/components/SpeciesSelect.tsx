import { SPECIES } from '../lib/farm/species';

/**
 * Lista de capins. O capim atual aparece mesmo quando não é um dos oferecidos:
 * no diagnóstico dá para escrever o nome à mão.
 */
export function SpeciesSelect({ id, label, value, empty = 'Capim não informado', onChange }: { id?: string; label?: string; value: string | null; empty?: string; onChange: (species: string | null) => void }) {
  const custom = value && !(SPECIES as readonly string[]).includes(value) ? value : null;
  return (
    <select id={id} className="in" aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{empty}</option>
      {custom ? <option>{custom}</option> : null}
      {SPECIES.map((s) => (
        <option key={s}>{s}</option>
      ))}
    </select>
  );
}
