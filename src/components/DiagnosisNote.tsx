import { conditionLabel, presentWeeds, weedLabel, type Diagnosis, type PastureCondition } from '../lib/diagnosis/diagnosis';
import { CONDITION_COLORS, MAP_COLORS } from '../lib/farm/paddockStyle';
import { formatBr } from '../lib/lots/dates';

/** Quadradinho na cor do estado. O nome vai sempre escrito ao lado. */
export function ConditionMark({ condition }: { condition: PastureCondition | null }) {
  return <i aria-hidden="true" className="inline-block h-3 w-3 shrink-0 rounded-[4px]" style={{ background: condition ? CONDITION_COLORS[condition] : MAP_COLORS.unknown }} />;
}

/** Invasoras acima de "Ausente", num texto só: "Capim-capeta (importante), Folha larga (moderado)". */
export const weedsText = (d: Diagnosis): string =>
  presentWeeds(d)
    .map((w) => `${w.label} (${weedLabel(w.level).toLowerCase()})`)
    .join(', ');

/** O que foi visto num pasto numa visita: estado, invasoras e observação. */
export function DiagnosisNote({ d }: { d: Diagnosis }) {
  const weeds = weedsText(d);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="flex flex-wrap items-center gap-x-2">
        <ConditionMark condition={d.condition} />
        <b>{conditionLabel(d.condition)}</b>
        <span className="k">em {formatBr(d.date)}</span>
      </span>
      {weeds ? <span className="k">Invasoras: {weeds}</span> : null}
      {d.note ? <span className="k whitespace-pre-line break-words">“{d.note}”</span> : null}
    </div>
  );
}
