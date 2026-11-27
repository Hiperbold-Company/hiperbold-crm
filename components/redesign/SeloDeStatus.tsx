/**
 * Selo de status do padrão de lista do v49: bolinha + texto numa pílula com o
 * fundo do tom. Só é montado com o redesign ligado; as cores vêm dos tokens
 * `--color-success/warning/error` (nada de hex solto).
 */
export type TomDoSelo = "ok" | "atencao" | "erro" | "neutro";

const CLASSES: Record<TomDoSelo, string> = {
  ok: "bg-[var(--color-success-bg)] text-[var(--color-success-fg)]",
  atencao: "bg-[var(--color-warning-bg)] text-[var(--color-warning-fg)]",
  erro: "bg-[var(--color-error-bg)] text-[var(--color-error-fg)]",
  neutro: "bg-[var(--color-surface-elevated)] text-[var(--color-text-muted)]",
};

export function SeloDeStatus({ tom, children }: { tom: TomDoSelo; children: string }) {
  return (
    <span
      data-rd-selo={tom}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${CLASSES[tom]}`}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}
