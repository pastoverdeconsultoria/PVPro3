/** O boi do logo da Pasto Verde, em branco: só sobre o verde da marca. */
export function BrandMark() {
  return <img src="/marca/boi.png" alt="" width={56} height={44} className="h-[44px] w-[56px] shrink-0" />;
}

/** Logo completo, no quadro verde, para as telas de entrada. */
export function BrandLogo() {
  return (
    <span className="inline-flex self-start rounded-card border-b-4 border-gold bg-brand p-3.5">
      <img src="/marca/logo.png" alt="Pasto Verde Consultoria" width={128} height={126} />
    </span>
  );
}

/** Situação do sinal, para o topo verde. */
export function SignalPill({ online, className = '' }: { online: boolean; className?: string }) {
  return (
    <span
      role="status"
      className={`inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-[13px] font-semibold text-onbrand ${online ? 'border-onbrand/30' : 'border-warn bg-warn'} ${className}`}
    >
      <i aria-hidden="true" className={`h-2 w-2 rounded-full ${online ? 'bg-ramp-3' : 'bg-onbrand'}`} />
      {online ? 'Online' : 'Sem sinal'}
    </span>
  );
}
