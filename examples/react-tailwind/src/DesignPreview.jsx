import React from 'react';

const buttonVariants = {
  primary: 'bg-accent hover:brightness-95',
  secondary: 'bg-white hover:bg-white/80',
};

export function Button({ variant = 'primary', children, className = '', ...props }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-[53px] items-center justify-center gap-2 rounded-xl px-6 py-4 text-base leading-[1.3] text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-45 ${buttonVariants[variant] || buttonVariants.primary} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function DesignPreview({ primaryVariant = 'primary', primaryLabel = 'Počnimo zajedno', onStart, onInspect }) {
  return (
    <article data-design-preview data-figma-id="5:20" className="flex w-full max-w-[1040px] flex-col items-start gap-8 rounded-3xl bg-paper px-6 py-8 text-ink sm:px-10 lg:px-14 lg:py-12">
      <header className="flex w-full flex-wrap items-center justify-between gap-3">
        <p className="whitespace-pre text-base leading-[1.3] font-medium"><span aria-hidden="true">↔</span>{'  DESIGN BRIDGE'}</p>
        <p className="text-xs leading-[1.3] font-medium">01 / ZAJEDNIČKI RAD</p>
      </header>

      <div className="flex flex-col items-start gap-[18px]">
        <p className="text-xs leading-[1.3] font-medium text-muted">TVOJA IDEJA. NAŠ RADNI PROSTOR.</p>
        <h1 className="text-[clamp(2rem,5vw,3.25rem)] leading-[1.3] font-medium tracking-normal">Od ideje do dizajna.<br />U istom ritmu.</h1>
        <p className="text-base leading-[1.3] text-muted">Razgovaramo, kreiramo i doterujemo — direktno u Figmi.<br className="hidden sm:block" />{' '}Svaki element ostaje tvoj za sledeću ideju.</p>
      </div>

      <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap" data-figma-id="5:28">
        <Button variant={primaryVariant} onClick={onStart} data-figma-id="5:34"><span className="min-w-0 [overflow-wrap:anywhere]">{primaryLabel || 'Počnimo zajedno'}</span><span aria-hidden="true">↗</span></Button>
        <Button variant="secondary" onClick={onInspect} data-figma-id="5:36">Istraži komponente</Button>
      </div>

      <section aria-labelledby="toolkit-title" className="flex w-full flex-col items-start gap-4 rounded-toolkit bg-ink px-6 py-7 sm:px-8" data-figma-id="5:29">
        <p className="text-xs leading-[1.3] font-medium text-accent">JEDAN DOKUMENT. SVE NA SVOM MESTU.</p>
        <h2 id="toolkit-title" className="text-2xl leading-[1.3] font-medium text-white sm:text-[28px]">Komponente + stilovi + varijable</h2>
        <p className="text-base leading-[1.3] text-[#BCC8C0]">Pravi Figma elementi. Auto Layout. Spremno za naš sledeći projekat.</p>
      </section>

      <footer className="flex flex-wrap gap-x-3 gap-y-1 text-xs leading-[1.3] font-medium text-muted">
        <span>NAPRAVLJENO KROZ DESIGN BRIDGE</span><span aria-hidden="true">·</span><span>LOKALNO POVEZANO</span>
      </footer>
    </article>
  );
}
