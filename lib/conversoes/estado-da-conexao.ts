/**
 * O que a TELA precisa saber — e nada além.
 *
 * ⚠️ O TOKEN NUNCA SAI DAQUI. A leitura devolve apenas SE existe credencial
 * gravada, nunca o valor. É o mesmo contrato da tela do Google (0201): o campo
 * de segredo volta vazio e "vazio" significa "mantenha o que está lá". Devolver
 * o token para pré-preencher o input o colocaria no HTML de uma página que o
 * browser cacheia — e o segredo passaria a viver em disco de cliente.
 *
 * ─── Por que as pendências vêm junto ────────────────────────────────────────
 *
 * Invariante 6 da doutrina: "o que acontece quando falta configuração é
 * VISÍVEL". Uma tela que só mostrasse os campos do formulário responderia
 * "está conectado?" e deixaria a pergunta que importa sem resposta — "então por
 * que minhas vendas não aparecem no gerenciador?". As duas moram na mesma tela
 * porque são a mesma pergunta do ponto de vista de quem paga a mídia.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { PlataformaDeAnuncio } from "@/lib/plataformas-de-anuncio/types";
import { MOEDA_PADRAO } from "@/lib/money";
import { EVENTOS_DE_ETAPA_NO_CANAL, rotuloDoEventoDaMeta } from "./regras-meta";

export interface EstadoDaConexao {
  conectada: boolean;
  datasetId: string | null;
  temToken: boolean;
  habilitada: boolean;
  testEventCode: string | null;
}

export interface PendenciaDeEnvio {
  plataforma: string;
  leadId: string;
  evento: string;
  status: string;
  motivo: string | null;
  detalhe: string | null;
  valorCentavos: number | null;
  /** A moeda do valor gravado no envio; sem ela, a do negócio (`crm_leads.currency`). */
  moeda: string;
  tentadoEm: string;
  tituloDoLead: string | null;
}

export async function lerEstadoDaConexao(
  admin: SupabaseClient,
  organizationId: string,
  plataforma: PlataformaDeAnuncio = "meta_ads",
): Promise<EstadoDaConexao> {
  const { data } = await admin
    .from("ad_platform_connections")
    // `access_token_encrypted` NÃO entra no select: o que não é lido não vaza
    // por descuido de quem serializar a resposta depois.
    .select("dataset_id, test_event_code, enabled, access_token_encrypted")
    .eq("organization_id", organizationId)
    .eq("platform", plataforma)
    .maybeSingle();

  const linha = data as {
    dataset_id: string | null;
    test_event_code: string | null;
    enabled: boolean;
    access_token_encrypted: string | null;
  } | null;

  return {
    conectada: Boolean(linha),
    datasetId: linha?.dataset_id ?? null,
    // Booleano derivado, e o valor morre nesta função.
    temToken: Boolean(linha?.access_token_encrypted),
    habilitada: linha?.enabled ?? false,
    testEventCode: linha?.test_event_code ?? null,
  };
}

/** Desfechos em que nada falta enviar: ficam no histórico, não na lista de pendências (1311). */
export const SEM_NADA_A_ENVIAR = [
  "venda_excluida",
  "venda_excluida_envio_incerto",
  "ja_contada_no_ganho",
  "ja_enviado_nas_vendas",
  "sem_atribuicao",
] as const;

/** Venda que não existe mais, ou envio que não pode se repetir: aparece, mas sem botão. */
export function semReenvio(motivo: string | null): boolean {
  return motivo === "envio_sem_confirmacao" || (motivo ?? "").startsWith("venda_excluida");
}

/**
 * As vendas de anúncio que NÃO foram reportadas, mais recentes primeiro.
 *
 * Só linhas com atribuição chegam ao livro-razão (ver o cabeçalho de
 * `envio.handler.ts`), então tudo que aparece aqui é uma venda que DEVERIA ter
 * ido e não foi. Sem esse filtro na origem, a tela mostraria toda venda orgânica
 * como pendência e ninguém leria a lista duas vezes.
 */
export async function lerPendencias(
  admin: SupabaseClient,
  organizationId: string,
  limite = 20,
): Promise<PendenciaDeEnvio[]> {
  const { data } = await admin
    .from("ad_conversion_dispatches")
    .select(
      "lead_id, event_name, platform, status, reason, detail, value_cents, currency, attempted_at, crm_leads(title, currency)",
    )
    .eq("organization_id", organizationId)
    .neq("status", "sent")
    .or(`reason.is.null,reason.not.in.(${SEM_NADA_A_ENVIAR.join(",")})`)
    .order("attempted_at", { ascending: false })
    .limit(limite);

  return ((data ?? []) as unknown[]).map((linha) => {
    const l = linha as {
      lead_id: string;
      event_name: string;
      platform: string;
      status: string;
      reason: string | null;
      detail: string | null;
      value_cents: number | null;
      currency: string | null;
      attempted_at: string;
      crm_leads:
        | { title: string | null; currency: string | null }
        | { title: string | null; currency: string | null }[]
        | null;
    };
    const lead = Array.isArray(l.crm_leads) ? l.crm_leads[0] : l.crm_leads;
    return {
      leadId: l.lead_id,
      evento: l.event_name ?? "Purchase",
      plataforma: l.platform,
      status: l.status,
      motivo: l.reason,
      detalhe: l.detail,
      valorCentavos: l.value_cents,
      moeda: l.currency ?? lead?.currency ?? MOEDA_PADRAO,
      tentadoEm: l.attempted_at,
      tituloDoLead: lead?.title ?? null,
    };
  });
}

/** Quantas vendas foram reportadas com sucesso — o contraponto da lista acima. */
export async function contaEnviadas(
  admin: SupabaseClient,
  organizationId: string,
): Promise<number> {
  const { count } = await admin
    .from("ad_conversion_dispatches")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("status", "sent");
  return count ?? 0;
}

/** Os rótulos da tela, da MESMA lista que o envio usa, unidos com "ou" no fim. */
const EVENTOS_QUE_O_CANAL_REPASSA = EVENTOS_DE_ETAPA_NO_CANAL.map(
  (e) => `"${rotuloDoEventoDaMeta(e)}"`,
)
  .join(", ")
  .replace(/, ([^,]*)$/, " ou $1");

/**
 * O texto que o operador lê. O banco guarda slug estável; a tradução mora aqui,
 * para a contagem não depender do idioma de quem salvou — e para cada motivo
 * dizer O QUE FAZER, não só o que houve. "sem_valor" sem a instrução seguinte
 * manda a pessoa procurar um defeito que não existe.
 */
export const MOTIVO_LEGIVEL: Record<string, string> = {
  google_sem_clique_sem_telefone:
    "A origem é do Google, mas não há identificador de clique nem telefone para enviar. Ative o envio do telefone na conexão do Google, confira o telefone do contato e reprocesse.",
  aguardando_processamento:
    "A plataforma recebeu o envio. A confirmação será consultada automaticamente.",
  processamento_demorado:
    "A plataforma não concluiu em 24 horas. Consulte o gerenciador e use o botão para verificar novamente.",
  reprocessamento_solicitado: "Reprocessamento agendado. Acompanhe o resultado nesta tela.",
  nova_tentativa_agendada: "Falha temporária. Uma nova tentativa foi agendada automaticamente.",
  evento_de_teste:
    "Evento recebido em modo de teste. Desative o teste antes de reportar conversões reais.",
  sem_valor:
    "A venda fechou sem valor preenchido. A Meta exige valor e moeda em uma compra — preencha o valor do negócio e use o botão de reprocessamento. No Google, você também pode escolher enviar a venda sem valor em \"Valor do negócio\".",
  sem_conexao:
    "Nenhuma conta de anúncios conectada nesta organização. Preencha o formulário acima.",
  evento_fora_do_canal: `Este evento de etapa não sai pelo canal da conversa. Para esta etapa, escolha ${EVENTOS_QUE_O_CANAL_REPASSA}, ou configure a conexão direta da Meta no formulário acima.`,
  conexao_desabilitada: "A conexão existe mas está desligada. Ligue o envio no formulário acima.",
  credencial_incompleta:
    "Falta o identificador do destino ou o token. Complete o formulário acima.",
  cifra_indisponivel:
    "Esta instalação está sem a chave mestra de criptografia — quem instalou o sistema precisa configurá-la. Reconectar pela tela não resolve.",
  plataforma_sem_transporte:
    "O lead veio de uma plataforma para a qual ainda não sabemos reportar conversão.",
  venda_antiga:
    "A Meta só aceita compras dos últimos 7 dias. Esta venda tem data mais antiga e não foi enviada. Se o negócio ainda for ganho, o valor dela vai junto.",
  venda_excluida: "A venda foi excluída antes do envio. Nada foi enviado.",
  venda_excluida_envio_incerto:
    "A venda foi excluída durante o envio e a Meta não confirmou se recebeu. O valor continua contado como enviado, para não ir em dobro.",
  envio_sem_confirmacao:
    "A Meta não confirmou se recebeu este envio, e o prazo para repetir sem contar em dobro acabou. O valor fica contado como enviado. O que ainda faltar do negócio vai em outro envio.",
  moeda_trocada:
    "A moeda deste negócio mudou depois de um envio à Meta. Para não contar em dobro, o valor na moeda nova não é enviado sozinho. Se a moeda estiver errada, corrija no negócio e use o botão de reprocessamento.",
  na_fila: "Aguardando o envio automático. Se a empresa estava parada, use o botão de reprocessamento.",
  fila_indisponivel:
    "A venda foi registrada, mas o envio automático não entrou na fila. Use o botão de reprocessamento.",
  sem_atribuicao: "O contato não tem mais a origem do anúncio. Nada foi enviado.",
  venda_excluida_apos_envio:
    "A venda foi excluída depois do envio. A Meta não desfaz a compra: ela continua contada lá.",
  ja_contada_no_ganho: "O valor desta venda já tinha sido enviado à Meta neste negócio.",
  ja_enviado_nas_vendas: "O valor deste negócio já foi enviado à Meta pelas vendas registradas nele.",
  recusado_pela_plataforma: "A plataforma recusou o envio. O detalhe ao lado é a resposta dela.",
};
