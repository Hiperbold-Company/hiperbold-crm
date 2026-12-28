"use client";

/**
 * As leituras do modo TV: as mesmas rotas da tela Desempenho, uma vez por minuto.
 *
 * A chave é fixa (sem a janela) e a janela é calculada a cada leitura: na virada do dia ou
 * do mês a TV passa a pedir o período novo sozinha, e o último dado bom continua na tela
 * até a leitura seguinte dar certo. Com a aba oculta o intervalo não dispara (padrão do
 * react-query), e uma leitura em andamento nunca é repetida em paralelo.
 *
 * O cabeçalho da organização faz o servidor recusar a leitura se outra aba trocou de
 * empresa: a TV fica com o último dado bom, em vez de mostrar os números da outra.
 */
import { useQuery } from "@tanstack/react-query";

import type { DesempenhoNegocios } from "@/hooks/metrics/useDesempenho";
import type { MetasDoMes } from "@/hooks/metrics/useMetasDoMes";
import { apiClient } from "@/lib/api/client";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { consultasDaTv, INTERVALO_DA_TV_MS } from "@/lib/metrics/modo-tv";

function useLeituraDaTv<T>(orgId: string, fuso: string, parte: "metas" | "negocios") {
  return useQuery({
    queryKey: ["metrics", "modo-tv", parte, orgId, fuso],
    queryFn: async ({ signal }) => {
      const lidoEm = new Date();
      const resposta = await apiClient.get<{ data: T }>(
        `/api/v1/metrics/${parte}?${consultasDaTv(lidoEm, fuso)[parte]}`,
        { signal, headers: { [HEADER_ORG_DA_ABA]: orgId } },
      );
      return { dados: resposta.data, lidoEm: lidoEm.getTime() };
    },
    refetchInterval: INTERVALO_DA_TV_MS,
    refetchOnWindowFocus: true,
    // Sem rede a leitura tem de FALHAR, para a tela dizer que parou; o padrão a deixa em espera.
    networkMode: "always",
  });
}

export function useModoTv(orgId: string, fuso: string) {
  return {
    metas: useLeituraDaTv<MetasDoMes>(orgId, fuso, "metas"),
    negocios: useLeituraDaTv<DesempenhoNegocios>(orgId, fuso, "negocios"),
  };
}
