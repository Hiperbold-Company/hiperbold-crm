import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { marcaDaIa } from "@/lib/redesign/ia";
import { EvolutionClient } from "./_client";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const dynamic = "force-dynamic";

/**
 * O intervalo padrão nasce AQUI, no servidor, e desce como prop. Calculá-lo no
 * cliente com `new Date()` faria o render do servidor e o da hidratação
 * discordarem na virada do dia UTC — o campo de data piscaria trocando sozinho.
 * São os mesmos 30 dias que a rota assume quando não recebe filtro.
 */
function ultimosTrintaDiasUtc(): { from: string; to: string } {
  const agora = new Date();
  const fim = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate()));
  const inicio = new Date(fim.getTime() - 29 * 86_400_000);
  return { from: inicio.toISOString().slice(0, 10), to: fim.toISOString().slice(0, 10) };
}

export default async function EvolutionPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect(await urlSemAcesso());
  }
  const idioma = user.idioma;
  const ligado = await redesignNaRequisicao();
  const rd = marcaDaIa(ligado);

  // Com o redesign, o cabeçalho (título, números e período) é do próprio painel.
  if (ligado) {
    return (
      <div className="flex h-full min-h-0 flex-col" data-rd-ia={rd("pagina")}>
        <EvolutionClient defaultRange={ultimosTrintaDiasUtc()} />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-6 p-6" data-rd-ia={rd("pagina")}>
      <header data-rd-ia={rd("cabecalho")}>
        <h1 className="text-2xl font-semibold tracking-tight" data-rd-ia={rd("titulo")}>{traduzir("Evolução da IA", idioma)}</h1>
        <p className="text-sm text-text-muted" data-rd-ia={rd("descricao")}>
          {traduzir(
            "O que seu agente aprendeu no período, o que ele fez com isso, o que mudou no seu resultado — e o que ainda está travando.",
            idioma,
          )}
        </p>
      </header>
      <EvolutionClient defaultRange={ultimosTrintaDiasUtc()} />
    </div>
  );
}
