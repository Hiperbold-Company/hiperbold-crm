"use client";

/**
 * As leituras do modo TV: as mesmas rotas da tela Desempenho, uma vez por minuto.
 *
 * A chave é fixa (sem a janela) e a janela é calculada a cada leitura: na virada do dia ou
 * do mês a TV passa a pedir o período novo sozinha, e o último dado bom continua na tela
 * até a leitura seguinte dar certo. Com a aba oculta o intervalo não dispara (padrão do
 * react-query), e uma leitura em andamento nunca é repetida em paralelo.
 *
 * O cabeçalho da organização faz o servidor recusar a leitura (409) se outra aba trocou de
 * empresa. Essa recusa, a sessão encerrada (401) e a falta de acesso (403) param a TV e
 * apagam o que ela tinha lido. Falha de rede, 429 e 5xx mantêm o último dado bom.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { DesempenhoNegocios } from "@/hooks/metrics/useDesempenho";
import type { MetasDoMes } from "@/hooks/metrics/useMetasDoMes";
import { apiClient } from "@/lib/api/client";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { bloqueioDoErro, consultasDaTv, INTERVALO_DA_TV_MS, type BloqueioDaTv } from "@/lib/metrics/modo-tv";

const CHAVE = ["metrics", "modo-tv"] as const;

function useLeituraDaTv<T>(orgId: string, fuso: string, parte: "metas" | "negocios", ligada: boolean) {
  return useQuery({
    queryKey: [...CHAVE, parte, orgId, fuso],
    enabled: ligada,
    queryFn: async ({ signal }) => {
      const lidoEm = new Date();
      const resposta = await apiClient.get<{ data: T }>(
        `/api/v1/metrics/${parte}?${consultasDaTv(lidoEm, fuso)[parte]}`,
        { signal, headers: { [HEADER_ORG_DA_ABA]: orgId }, maxAttempts: 1 },
      );
      return { dados: resposta.data, lidoEm: lidoEm.getTime() };
    },
    // Uma tentativa por rodada: a rodada seguinte já é a repetição.
    retry: false,
    refetchInterval: INTERVALO_DA_TV_MS,
    refetchOnWindowFocus: true,
    // Sem rede a leitura tem de FALHAR, para a tela dizer que parou; o padrão a deixa em espera.
    networkMode: "always",
  });
}

export function useModoTv(orgId: string, fuso: string, impedida: BloqueioDaTv | null) {
  const qc = useQueryClient();
  const [recusa, setRecusa] = useState<BloqueioDaTv | null>(null);
  const ligada = impedida === null && recusa === null;
  const metas = useLeituraDaTv<MetasDoMes>(orgId, fuso, "metas", ligada);
  const negocios = useLeituraDaTv<DesempenhoNegocios>(orgId, fuso, "negocios", ligada);

  // Fica guardada: apagar o cache leva o erro junto, e sem ela a TV voltaria a pedir.
  const agora = bloqueioDoErro(metas.error) ?? bloqueioDoErro(negocios.error);
  if (agora !== null && recusa === null) setRecusa(agora);
  const bloqueio = impedida ?? recusa ?? agora;

  useEffect(() => {
    if (bloqueio === null) return;
    void qc.cancelQueries({ queryKey: CHAVE }).then(() => qc.removeQueries({ queryKey: CHAVE }));
  }, [bloqueio, qc]);

  return { metas, negocios, bloqueio };
}
