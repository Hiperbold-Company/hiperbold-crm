/**
 * Avatar redondo com as iniciais — a 1ª coluna das listas do v49 ("Quem").
 * Só é montado com o redesign ligado; as cores vêm dos tokens `--color-*`.
 */
export function iniciaisDe(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  const primeira = partes[0];
  const ultima = partes[partes.length - 1];
  if (!primeira || !ultima) return "?";
  if (partes.length === 1) return primeira.slice(0, 2).toUpperCase();
  return (primeira.charAt(0) + ultima.charAt(0)).toUpperCase();
}

export function AvatarIniciais({ nome }: { nome: string }) {
  return (
    <span
      aria-hidden
      data-rd-avatar="iniciais"
      className="rd-fs-11 inline-flex size-8 flex-none items-center justify-center rounded-full bg-[var(--color-accent)] font-bold text-[var(--color-accent-fg)]"
    >
      {iniciaisDe(nome)}
    </span>
  );
}
