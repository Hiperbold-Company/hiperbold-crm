"use client";
/**
 * As consultas e as ações da tela de Campanhas.
 *
 * Uma campanha `running` muda sozinha (o cron envia de minuto em minuto), então
 * a tela de detalhe RECONSULTA enquanto ela anda e para quando ela para — polling
 * eterno numa campanha concluída é bateria e banco gastos para ver o mesmo número.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import type { ContagemDaCampanha, TaxasDaCampanha } from "@/lib/campanhas/metricas";
import type { FonteDaCampanha } from "@/lib/campanhas/modelo";
import type { StatusDaCampanha } from "@/lib/campanhas/tipos";

export interface CampanhaDaLista {
  id: string;
  name: string;
  status: StatusDaCampanha;
  channel_session_id: string;
  snapshot_total: number;
  snapshot_eligible: number;
  snapshot_excluded: number;
  scheduled_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  created_by: string | null;
  /** Migration 0710: `template` = modelo aprovado pelo número oficial. */
  message_mode?: "text" | "template";
  provider_template_name?: string | null;
}

export interface CampanhaDetalhada extends CampanhaDaLista {
  /** Números EXTRAS do rodízio (migration 0377). O principal é channel_session_id. */
  channel_session_ids?: string[];
  /** Destino do card e quem atende (migration 0378). `null` = a regra do número. */
  pipeline_id?: string | null;
  stage_id?: string | null;
  agent_id?: string | null;
  description: string | null;
  message_body: string | null;
  base_legal: string;
  lia_ref: string | null;
  audience_filter: Record<string, unknown>;
  content_version: number;
  prepared_at: string | null;
  paused_at: string | null;
  failure_code: string | null;
  /** A frase do motivo, quando a campanha parou sozinha por uma falha do envio inteiro. */
  failure_detail?: string | null;
  provider_template_language?: string | null;
  provider_template_variables?: Record<string, FonteDaCampanha>;
  intervalo_segundos: number | null;
  /** Migration 1091: o intervalo é sorteado entre `intervalo_segundos` e `intervalo_segundos + variação`. */
  intervalo_variacao_segundos?: number | null;
  /** Migration 1091: a imagem da campanha (os quatro campos andam juntos). */
  media_storage_path?: string | null;
  media_mime?: string | null;
  media_filename?: string | null;
  media_size_bytes?: number | null;
  janela_inicio_hora: number | null;
  janela_fim_hora: number | null;
  teto_diario: number | null;
  teto_horario: number | null;
  /** Migration 0711: `rapida` = tudo de uma vez pelo número oficial; `gradual` = uma por minuto. */
  velocidade?: "gradual" | "rapida";
  /** Migration 0765: texto sai em balões, um por parágrafo. */
  split_messages?: boolean;
  /**
   * O modo de teste do número principal, ANTES de iniciar: quantos destinatários
   * ainda na fila a trava vai recusar. `null` = nada a avisar. Vem só em `ready`.
   * `mais_de: true` = a conta parou no teto e `vao_falhar` é um piso.
   * `nao_conferido: true` = não deu para conferir a fila inteira (`vao_falhar` 0): aviso sem número.
   */
  modo_de_teste?: { vao_falhar: number; mais_de?: boolean; nao_conferido?: boolean } | null;
}

export interface Destinatario {
  id: string;
  contact_id: string;
  /** Por qual número esta pessoa foi falada. `null` = ainda não saiu. */
  channel_session_id: string | null;
  status: string;
  eligibility_status: string;
  exclusion_reason: string | null;
  legenda_da_exclusao: string | null;
  /** A frase da falha (em português; a tela traduz), quando a plataforma disse por quê. */
  motivo_da_falha?: string | null;
  /**
   * O código da falha ao lado da frase: a tela decide o que oferecer sem
   * reinterpretar o texto. `pre_go_live` / `pre_go_live_indisponivel` são o modo
   * de teste do número; o resto segue mostrando `motivo_da_falha`.
   */
  codigo_da_falha?: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  replied_at: string | null;
  contacts: { name: string | null; display_name: string | null } | null;
}

export interface Metricas {
  contagem: ContagemDaCampanha;
  taxas: TaxasDaCampanha;
  progresso: number;
  parcial: boolean;
}

export interface PreviaDaAudiencia {
  total: number;
  elegiveis: number;
  excluidos: number;
  motivos: Record<string, number>;
  /** O recorte bateu o teto de 20.000 negócios e há linha além dele (#2404). */
  truncado: boolean;
  amostra: Array<{ nome: string | null; motivo: string | null }>;
  legenda: Record<string, string>;
}

/** Campanha que ainda vai mudar sozinha — é quem justifica reconsultar. */
const EM_MOVIMENTO: ReadonlySet<StatusDaCampanha> = new Set([
  "preparing",
  "running",
  "scheduled",
]);

export function useCampanhas(filtros: { status?: string; limit?: number }) {
  return useInfiniteQuery({
    queryKey: ["campanhas", filtros],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (filtros.status) qs.set("status", filtros.status);
      qs.set("limit", String(filtros.limit ?? 30));
      if (pageParam) qs.set("cursor", pageParam);
      try {
        return await apiClient.get<{ data: CampanhaDaLista[]; meta?: { cursor?: string; has_more?: boolean } }>(
          `/api/v1/campaigns?${qs.toString()}`,
        );
      } catch (err) {
        showApiError(err);
        throw err;
      }
    },
    getNextPageParam: (ultima) => (ultima.meta?.has_more ? ultima.meta.cursor : undefined),
  });
}

export function useCampanha(id: string) {
  return useQuery({
    queryKey: ["campanha", id],
    queryFn: async () => (await apiClient.get<{ data: CampanhaDetalhada }>(`/api/v1/campaigns/${id}`)).data,
    refetchInterval: (q) => (q.state.data && EM_MOVIMENTO.has(q.state.data.status) ? 10_000 : false),
  });
}

export function useMetricasDaCampanha(id: string, status?: StatusDaCampanha) {
  return useQuery({
    queryKey: ["campanha-metricas", id],
    queryFn: async () =>
      (await apiClient.get<{ data: Metricas }>(`/api/v1/campaigns/${id}/metrics`)).data,
    refetchInterval: status && EM_MOVIMENTO.has(status) ? 10_000 : false,
  });
}

export function useDestinatarios(id: string, filtros: { status?: string }) {
  return useInfiniteQuery({
    queryKey: ["campanha-destinatarios", id, filtros],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (filtros.status) qs.set("status", filtros.status);
      qs.set("limit", "50");
      if (pageParam) qs.set("cursor", pageParam);
      return await apiClient.get<{
        data: Destinatario[];
        meta?: { cursor?: string; has_more?: boolean };
      }>(`/api/v1/campaigns/${id}/recipients?${qs.toString()}`);
    },
    getNextPageParam: (ultima) => (ultima.meta?.has_more ? ultima.meta.cursor : undefined),
  });
}

export type AcaoDeCampanha =
  | "preparar"
  | "iniciar"
  | "agendar"
  | "pausar"
  | "retomar"
  | "cancelar"
  | "duplicar"
  | "testar";

export function useAcaoDeCampanha(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (entrada: { acao: AcaoDeCampanha; corpo?: Record<string, unknown> }) =>
      await apiClient.post<{ data: Record<string, unknown> }>(
        `/api/v1/campaigns/${id}/${entrada.acao}`,
        entrada.corpo ?? {},
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["campanha", id] });
      void qc.invalidateQueries({ queryKey: ["campanha-metricas", id] });
      void qc.invalidateQueries({ queryKey: ["campanha-destinatarios", id] });
      void qc.invalidateQueries({ queryKey: ["campanhas"] });
    },
    onError: (err) => showApiError(err),
  });
}

/**
 * A prévia de audiência. `silencioso`: sem o aviso de erro (toast) — quem chama
 * mostra a falha na própria tela (o assistente conta sozinho a cada mudança, e
 * um toast por tentativa seria barulho).
 */
export function usePreviaDaAudiencia({ silencioso = false }: { silencioso?: boolean } = {}) {
  return useMutation({
    mutationFn: async (corpo: {
      audience_filter: Record<string, unknown>;
      message_body: string;
      campaign_id?: string;
      /** D-251: a campanha tem imagem — o texto é legenda e tem teto. */
      com_imagem?: boolean;
      /** D-251: a campanha divide em balões — só o 1º vira legenda. */
      dividir?: boolean;
      modelo?: {
        channel_session_id: string;
        name: string;
        language: string;
        variables: Record<string, FonteDaCampanha>;
      };
    }) => (await apiClient.post<{ data: PreviaDaAudiencia }>("/api/v1/campaigns/preview", corpo)).data,
    onError: (err) => {
      if (!silencioso) showApiError(err);
    },
  });
}

export function useCriarCampanha() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (corpo: Record<string, unknown>) =>
      (await apiClient.post<{ data: CampanhaDaLista }>("/api/v1/campaigns", corpo)).data,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["campanhas"] }),
    onError: (err) => showApiError(err),
  });
}

export function useEditarCampanha(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (corpo: Record<string, unknown>) =>
      (await apiClient.patch<{ data: CampanhaDetalhada }>(`/api/v1/campaigns/${id}`, corpo)).data,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["campanha", id] });
      void qc.invalidateQueries({ queryKey: ["campanhas"] });
    },
    onError: (err) => showApiError(err),
  });
}

/** Uma variável de um modelo, como a campanha a mostra (rota `campaigns/modelos`). */
export interface VariavelDoModelo {
  chave: string;
  rotulo: string;
  tipo: "texto" | "midia" | "sufixo_de_link" | "cupom" | "nao_suportada";
  origens: FonteDaCampanha["kind"][];
  contexto_antes: string;
  contexto_depois: string;
}

export interface ModeloParaCampanha {
  name: string;
  language: string;
  status: string;
  category: string | null;
  aprovado: boolean;
  parameter_format: string | null;
  components: unknown;
  saved_values: Record<string, string>;
  variaveis: VariavelDoModelo[];
}

/**
 * O que uma campanha pode mandar pelo número escolhido: o modo dele e, no
 * oficial, os modelos espelhados da conexão. `enabled` só com número escolhido.
 */
export function useModelosDaCampanha(channelSessionId: string) {
  return useQuery({
    queryKey: ["campanhas", "modelos", channelSessionId],
    enabled: channelSessionId !== "",
    queryFn: async () =>
      (
        await apiClient.get<{ data: { modo: "text" | "template" | null; modelos: ModeloParaCampanha[] } }>(
          `/api/v1/campaigns/modelos?channel_session_id=${encodeURIComponent(channelSessionId)}`,
        )
      ).data,
  });
}
