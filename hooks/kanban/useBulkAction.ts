"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { BulkLeadActionInput } from "@/lib/schemas/leads";
import { liberarEcoLocal, marcarEcoLocal } from "@/lib/kanban/local-echo";
import { avisoDeLoteInterrompido, lotesDeIds } from "@/lib/kanban/selecao";
import { liberarExclusaoPendente, marcarExclusaoPendente } from "@/lib/kanban/exclusao-pendente";
import { chaveDoQuadro } from "@/hooks/kanban/useBoard";
import type { BoardData } from "@/lib/kanban/types";

export function useBulkAction(pipelineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: BulkLeadActionInput) => {
      // O terceiro caminho de mutação — e o que eu tinha esquecido: sem marcar
      // aqui, a aba de quem executou a ação em massa pulsava junto com as
      // outras, como se a própria ação fosse novidade vinda de fora.
      for (const leadId of input.lead_ids) marcarEcoLocal(leadId);

      // A rota recusa acima de 50 ids por chamada, e "selecionar a etapa
      // inteira" passou a tornar isso comum: sem a quebra, uma etapa de 80
      // cards devolvia `bulk_too_large` — um erro sobre um limite que a tela
      // nunca mostrou. Quebrar no cliente mantém as MESMAS validações e o mesmo
      // gate de papel no servidor, uma vez por lote.
      //
      // O preço é honesto e está declarado na mensagem abaixo: cada lote é
      // atômico, o conjunto de lotes não. Um erro no terceiro de cinco deixa
      // dois aplicados — e quem executou fica sabendo QUANTOS, em vez de
      // receber só "deu erro" e ter de contar os cards na mão.
      const lotes = lotesDeIds(input.lead_ids);
      let aplicados = 0;
      for (const lead_ids of lotes) {
        try {
          const resposta = await apiClient.post<{ data: { updated_count: number } }>(
            "/api/v1/leads/bulk",
            { ...input, lead_ids } as BulkLeadActionInput,
          );
          aplicados += resposta.data.updated_count;
        } catch (erro) {
          // Só quando ALGUM lote entrou: com zero, o motivo real é o do erro
          // (o toast de `showApiError`), e somar "0 de N…" o escondia.
          const aviso = avisoDeLoteInterrompido(aplicados, input.lead_ids.length);
          if (aviso) toast.warning(aviso);
          throw erro;
        }
      }
      return { data: { updated_count: aplicados } };
    },
    // EXCLUIR TIRA O CARD NA HORA. Antes o card ficava no quadro, com o diálogo
    // aberto e o botão desligado, até o servidor responder — e quando o DELETE
    // estourava o prazo do banco a resposta era um erro genérico, e o card
    // seguia lá como se nada tivesse sido pedido. Agora ele sai no clique; se a
    // exclusão falhar, volta e o erro aparece com a mensagem.
    //
    // Vive AQUI, e não no `onSuccess` de quem chama: tirar o card desmonta o
    // menu dele (e a barra de seleção se limpa), e callback passado ao `mutate`
    // de um componente desmontado não roda mais. Os do `useMutation` rodam.
    onMutate: async (input) => {
      if (input.action !== "delete") return {};
      const queryKey = chaveDoQuadro(pipelineId);
      marcarExclusaoPendente(input.lead_ids);
      await qc.cancelQueries({ queryKey });
      const snapshot = qc.getQueryData<BoardData>(queryKey);
      if (snapshot) {
        const saem = new Set(input.lead_ids);
        qc.setQueryData<BoardData>(queryKey, {
          ...snapshot,
          leads: snapshot.leads.filter((l) => !saem.has(l.id)),
        });
      }
      return { snapshot };
    },
    onError: (erro, input, ctx) => {
      if (input.action === "delete") {
        // Libera ANTES de devolver: a leitura que o `onSettled` dispara precisa
        // enxergar os cards que o banco manteve.
        liberarExclusaoPendente(input.lead_ids);
        if (ctx?.snapshot) qc.setQueryData(chaveDoQuadro(pipelineId), ctx.snapshot);
      }
      showApiError(erro);
    },
    onSuccess: (_data, input) => {
      if (input.action === "delete") liberarExclusaoPendente(input.lead_ids);
    },
    onSettled: (_data, _err, input) => {
      for (const leadId of input.lead_ids) liberarEcoLocal(leadId);
      // Lote parcial (erro no terceiro de cinco) deixa parte apagada de verdade:
      // a releitura é quem tira do quadro o que o snapshot devolveu a mais.
      qc.invalidateQueries({ queryKey: chaveDoQuadro(pipelineId) });
    },
  });
}
