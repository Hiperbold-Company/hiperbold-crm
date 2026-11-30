import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * O cartão "quem pode liberar" da página 403 do redesign: só o NOME dos
 * administradores da empresa ativa. Sem nomes, não desenha nada.
 */
export function QuemPodeLiberar({ nomes, idioma }: { nomes: readonly string[]; idioma: Idioma }) {
  if (nomes.length === 0) return null;
  return (
    <div data-rd-sistema="aviso" data-rd-motivo="quem-pode-liberar">
      <strong>{traduzir("Quem pode liberar", idioma)}</strong>
      <ul className="m-0 list-none p-0">
        {nomes.map((nome) => (
          <li key={nome}>{nome}</li>
        ))}
      </ul>
    </div>
  );
}
