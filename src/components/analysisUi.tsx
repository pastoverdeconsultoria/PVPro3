/** Título das abas da Análise. */
export function AnalysisHeader({ lead }: { lead: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="big m-0 text-[30px] desk:text-[34px]">Análise</h1>
      <p className="k m-0">{lead}</p>
    </div>
  );
}

/** Barra de comparação. `mark` é o traço da média do grupo. */
export function Bar({ fraction, tone, mark }: { fraction: number; tone: 'brand' | 'ramp' | 'warn'; mark?: number }) {
  const color = tone === 'brand' ? 'bg-brand' : tone === 'warn' ? 'bg-warn' : 'bg-ramp-3';
  return (
    <div className="relative h-2 rounded-full bg-line" aria-hidden="true">
      <i className={`absolute inset-y-0 left-0 rounded-full ${color}`} style={{ width: `${Math.min(100, Math.max(0, fraction * 100))}%` }} />
      {mark != null ? <i className="absolute -inset-y-0.5 w-0.5 bg-text" style={{ left: `${Math.min(100, Math.max(0, mark * 100))}%` }} /> : null}
    </div>
  );
}
