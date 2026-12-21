"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { liberarEcoLocal, marcarEcoLocal } from "@/lib/kanban/local-echo";
import { ApiError } from "@/lib/api/types";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { Lead } from "@/lib/types/leads";
import type { BoardData } from "@/lib/kanban/types";
import { mesclaNoQuadro } from "@/hooks/kanban/useUpdateLead";
import { idsDasEtapasDeFechamento } from "@/lib/kanban/ganhos-e-perdidos";

export interface MoveArgs {
  leadId: string;
  stageId: string;
  positionInStage: number;
  /**
   * Quem calcula a posição é o servidor (topo da etapa): o quadro não tem os
   * cartões do destino. `positionInStage` fica só como palpite da tela.
   */
  posicaoPeloServidor?: boolean;
  expectedUpdatedAt: string;
  /**
   * Os campos que o diálogo de campos obrigatórios coletou (issue #1536) —
   * viajam NA MESMA escrita que muda a etapa, nunca num PATCH anterior.
   */
  customFields?: Record<string, unknown>;
  /** O motivo do ganho coletado pelo mesmo diálogo, quando o destino fecha. */
  wonReason?: string;
  /** O motivo da perda, quando o destino é a etapa de perda — na MESMA escrita (#917). */
  lostReason?: string;
  /** O texto de "Outro motivo": à parte do vocabulário. */
  lostReasonDetail?: string;
}

/**
 * O arrasto que o servidor RECUSOU por `reabertura_cria_novo` (issue #1538) e
 * que tem porta: o funil é `novo_negocio`, o card encerrado continua encerrado,
 * e a saída é criar a nova tentativa. Guardada AQUI, no próprio hook do arrasto,
 * porque este é o único lugar que conhece os dois lados ao mesmo tempo — o card
 * que foi arrastado e a etapa que ele tentou alcançar (a retomada nasce justamente
 * na etapa em que o operador soltou o card).
 */
export interface RetomadaPendente {
  leadId: string;
  stageId: string;
}

/** O que a recusa `required_fields_missing` devolve para a tela abrir o diálogo. */
export interface RecusaDeCampos {
  /** Os argumentos originais do move — o diálogo só acrescenta o que coletou. */
  args: MoveArgs;
  faltando: { chave: string; rotulo: string; tipo?: string; opcoes?: { value: string; label: string }[]; moeda?: string }[];
}

interface OpcoesDeMove {
  /**
   * A recusa de campos obrigatórios vira DIÁLOGO, não toast (issue #1536):
   * toast diz "deu errado" sem o que fazer; o diálogo pede só o que falta e
   * reenvia o MESMO move. Quem não passa esta opção (outros consumidores do
   * hook) cai no `showApiError` de sempre.
   */
  onCamposFaltando?: (recusa: RecusaDeCampos) => void;
  /**
   * A recusa `reabertura_cria_novo` (issue #1538) também vira diálogo: o funil
   * retoma como novo negócio, e a tela oferece criar a nova tentativa na etapa
   * em que o card foi solto. Sem esta opção, cai no toast de sempre.
   */
  onRetomada?: (retomada: RetomadaPendente) => void;
}

export function useMoveCard(pipelineId: string, opcoes: OpcoesDeMove = {}) {
  const qc = useQueryClient();
  const queryKey = ["board", pipelineId] as const;

  const lendoOQuadro = () => qc.isFetching({ queryKey, exact: true }) > 0;

  return useMutation({
    mutationFn: async (args: MoveArgs) => {
      // Minha própria ação não pulsa: o card já se moveu sob o cursor.
      marcarEcoLocal(args.leadId);
      return apiClient.post<{ data: Lead }>(`/api/v1/leads/${args.leadId}/move`, {
        stage_id: args.stageId,
        ...(args.posicaoPeloServidor ? {} : { position_in_stage: args.positionInStage }),
        expected_updated_at: args.expectedUpdatedAt,
        ...(args.customFields ? { custom_fields: args.customFields } : {}),
        ...(args.wonReason !== undefined ? { won_reason: args.wonReason } : {}),
        ...(args.lostReason !== undefined ? { lost_reason: args.lostReason } : {}),
        ...(args.lostReasonDetail ? { lost_reason_detail: args.lostReasonDetail } : {}),
      });
    },
    onMutate: async (args) => {
      // Cancelar evita que a leitura antiga devolva o cartão à etapa de antes,
      // mas joga fora o que ela traria de OUTRA pessoa: o `onSettled` relê.
      const leituraCancelada = lendoOQuadro();
      await qc.cancelQueries({ queryKey });
      const snapshot = qc.getQueryData<BoardData>(queryKey);
      if (snapshot) {
        qc.setQueryData<BoardData>(queryKey, {
          ...snapshot,
          leads: snapshot.leads.map((l) =>
            l.id === args.leadId
              ? { ...l, stage_id: args.stageId, position_in_stage: args.positionInStage }
              : l,
          ),
        });
      }
      return { snapshot, leituraCancelada };
    },
    onSuccess: (res, args) => {
      // A resposta é o lead como o servidor o deixou, com o `updated_at` final
      // (a rota relê a linha DEPOIS dos gatilhos). É ela que mantém o quadro
      // certo SEM baixar o funil inteiro de novo: o cartão, a etapa, a posição,
      // o status e o motivo vêm daqui; contagem e soma das colunas o cliente
      // calcula dos cartões. Sem gravá-la, o `expected_updated_at` do segundo
      // arrasto do mesmo cartão sairia velho → 409 (issue #916).
      qc.setQueryData<BoardData>(queryKey, (atual) => {
        if (!atual) return atual;
        // Colunas de Ganho/Perdido escondidas: o cartão que entrou numa delas
        // deixa o quadro (a rota não o traria numa leitura nova).
        const destinoFecha = idsDasEtapasDeFechamento(atual.stages).includes(args.stageId);
        if (atual.ganhos_e_perdidos_ocultos && destinoFecha) {
          return { ...atual, leads: atual.leads.filter((l) => l.id !== args.leadId) };
        }
        return {
          ...atual,
          leads: atual.leads.map((l) => (l.id === args.leadId && res.data ? mesclaNoQuadro(l, res.data) : l)),
        };
      });
    },
    onError: (err, args, ctx) => {
      if (ctx?.snapshot) qc.setQueryData(queryKey, ctx.snapshot);
      if (err instanceof ApiError && err.status === 409) {
        // Reconcile authoritative state — server already gave new updated_at.
        qc.invalidateQueries({ queryKey });
      }
      if (err instanceof ApiError && err.code === "reabertura_cria_novo" && opcoes.onRetomada) {
        // NÃO toast: um "erro" genérico mentiria sobre uma recusa que tem
        // porta. O diálogo É a resposta — e ele leva a etapa que o operador
        // alvejou, para a retomada nascer no lugar certo. Vem ANTES do ramo de
        // campos: o servidor recusa a reabertura antes da régua de campos.
        opcoes.onRetomada({ leadId: args.leadId, stageId: args.stageId });
        return;
      }
      // O DIAGNÓGOSTO em vez do toast (issue #1536): a recusa traz em
      // `details.faltando` chave e rótulo de cada campo — é a tela que sabe
      // transformar isso em formulário, então quem move é quem decide como
      // perguntar. O rollback acima já devolveu o card; o reenvio parte do
      // MESMO `expected_updated_at`, porque a recusa veio antes de qualquer
      // escrita — não há segundo carimbo para recolher.
      const faltando = (err instanceof ApiError ? err.details?.faltando : undefined) as
        | RecusaDeCampos["faltando"]
        | undefined;
      if (err instanceof ApiError && err.status === 422 && Array.isArray(faltando) && faltando.length > 0) {
        if (opcoes.onCamposFaltando) {
          opcoes.onCamposFaltando({ args, faltando });
          return;
        }
      }
      showApiError(err);
    },
    onSettled: (_data, err, args, ctx) => {
      // A marca fecha com a AÇÃO, não com o relógio: daqui em diante só a folga
      // curta do último evento da cascata (ver lib/kanban/local-echo.ts).
      liberarEcoLocal(args.leadId);
      // Sucesso NÃO relê o quadro: o `onSuccess` já gravou o retorno do servidor
      // (245 KB e ~1.000 negócios por arrasto num funil grande). Reconciliam: o
      // erro (depois de devolver o snapshot), a leitura que o arrasto cancelou e
      // a que está no ar agora, que pode ter lido o banco antes do movimento.
      if (err || ctx?.leituraCancelada || lendoOQuadro()) {
        qc.invalidateQueries({ queryKey });
        return;
      }
      // A visão Lista tem leitura própria, paginada: essa precisa se atualizar.
      qc.invalidateQueries({ queryKey: [...queryKey, "lista"] });
    },
  });
}
