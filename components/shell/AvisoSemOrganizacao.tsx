import Link from "next/link";

import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * Quem entrou sem empresa ativa (o provisionamento do primeiro acesso não rodou) via os hubs só com o
 * título: sem papel, nenhuma seção sobra. O link é a porta para fora desse estado, a mesma do Chat.
 */
export function AvisoSemOrganizacao({ idioma }: { idioma: Idioma }) {
  return (
    <div className="flex flex-col items-start gap-3 text-sm text-muted-foreground">
      <p>
        {traduzir(
          "Você não tem nenhuma organização ativa. Configure sua organização ou aceite um convite.",
          idioma,
        )}
      </p>
      <Link className="text-primary underline underline-offset-4" href="/get-started">
        {traduzir("Configurar minha organização", idioma)}
      </Link>
    </div>
  );
}
