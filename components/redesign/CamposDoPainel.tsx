import type { ReactNode } from "react";

/** Campos do painel lateral no padrão v49: rótulo à esquerda, valor à direita. */
export function CamposDoPainel({ campos }: { campos: Array<{ rotulo: string; valor: ReactNode } | null | false> }) {
  return (
    <dl data-rd-painel="campos" className="m-0 flex flex-col">
      {campos.map((c) =>
        c ? (
          <div
            key={c.rotulo}
            className="flex items-center justify-between gap-4 border-b border-[var(--color-border)] py-2 text-sm last:border-b-0"
          >
            <dt className="text-[var(--color-text-muted)]">{c.rotulo}</dt>
            <dd className="m-0 text-right">{c.valor}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

/** Seção com título pequeno dentro do painel lateral. */
export function SecaoDoPainel({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <section data-rd-painel="secao" className="flex flex-col gap-2">
      <h3 className="m-0 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">{titulo}</h3>
      {children}
    </section>
  );
}
