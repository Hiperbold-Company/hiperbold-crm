/**
 * As AÇÕES da campanha — preparar, iniciar, agendar, pausar, retomar, cancelar,
 * duplicar e testar.
 *
 * Moram aqui, e não em oito rotas, porque as oito fazem a mesma coisa em volta:
 * carregar a campanha da organização certa, perguntar à máquina de estados se a
 * transição vale, escrever, auditar. Espalhado, esse "em volta" diverge — e o
 * dia em que uma rota esquecer de conferir o estado é o dia em que uma campanha
 * cancelada volta a enviar.
 *
 * Cada função devolve `{ ok: false, codigo, mensagem, status }` em vez de lançar:
 * a rota traduz para `fail()` sem interpretar exceção, e o motivo chega ao
 * operador com o texto real (Regra nº 1).
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { ApiErrorCode } from "@/lib/api/errors";
import { isCampaignMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";
import { logger } from "@/lib/logger";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { beginServiceAtOrigin } from "@/lib/atendimento/origem";

import { baloesDaCampanha, enviarEmBaloes, pausaEntreBaloes } from "./baloes";
import { baseLegalValida, motivoParaExcluir, recusouMarketing } from "./elegibilidade";
import { enderecoEstaExcluido } from "./exclusoes";
import { ehStatusDaCampanha, podeTransitar } from "./maquina-de-estados";
import { prepararCampanha } from "./preparacao";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { camposDoDestinatario } from "./consulta-de-audiencia";
import { codigoDaPlataforma, fraseDaFalha } from "@/lib/channels/erro-da-plataforma";
import {
  camposDoNegocioUsados,
  type ConteudoDoEnvio,
  resolverValoresDaCampanha,
  textoDoModeloParaAConversa,
  variaveisDaCampanhaSchema,
} from "./modelo";
import {
  BUCKET_DA_IMAGEM_DA_CAMPANHA,
  extensaoDaImagem,
  legendaDoTextoPassaDoTeto,
  TETO_DA_LEGENDA,
  type MimeDaImagemDaCampanha,
} from "./imagem";
import { apagarImagemQueSaiu } from "./imagem-no-storage";
import {
  conteudoComCabecalhoDeImagem,
  imagemDaCampanha,
  linkDaImagemParaOCabecalho,
  pedidoDoBalao,
} from "./imagem-no-envio";
import { conferirModeloDaCampanha } from "./modelo-da-conexao";
import { erroDeObjetoInexistente } from "@/lib/inbox/midia-do-encaminhamento";
import type { ModeloPreparado } from "./preparacao";
import { renderizar } from "./renderizador";
import { mascararTelefoneDoTeste, type ImagemDoTeste, type PortasDoTesteParaMim } from "./teste-para-mim";
import type { ModoDaMensagem, StatusDaCampanha, VelocidadeDaCampanha } from "./tipos";

export interface CampanhaCarregada {
  id: string;
  organization_id: string;
  name: string;
  status: StatusDaCampanha;
  channel_session_id: string;
  message_body: string | null;
  base_legal: string;
  lia_ref: string | null;
  audience_filter: unknown;
  audience_version: number;
  content_version: number;
  scheduled_at: string | null;
  intervalo_segundos: number | null;
  janela_inicio_hora: number | null;
  janela_fim_hora: number | null;
  teto_diario: number | null;
  teto_horario: number | null;
  description: string | null;
  /** Migration 0710: `template` = modelo aprovado pelo número oficial. */
  message_mode: ModoDaMensagem;
  provider_template_name: string | null;
  provider_template_language: string | null;
  provider_template_variables: unknown;
  /** Migration 0711: `rapida` = rajada na rodada (só com modelo). */
  velocidade: VelocidadeDaCampanha;
  /** Migration 0765: texto sai em balões, um por parágrafo. */
  split_messages: boolean;
  /** Migration 1091: a faixa sorteada do intervalo (0 = fixo). */
  intervalo_variacao_segundos?: number;
  /** Migration 1091: a imagem da campanha (as quatro juntas ou nenhuma). */
  media_storage_path?: string | null;
  media_mime?: string | null;
  media_filename?: string | null;
  media_size_bytes?: number | null;
}

export type Recusa = {
  ok: false;
  codigo: ApiErrorCode;
  mensagem: string;
  status: number;
  /**
   * Só no teste para mim, e só quando o TRANSPORTE foi chamado: quantos balões
   * saíram antes da falha. Ausente = a recusa veio antes de qualquer envio, e a
   * rota devolve a vaga do limite (nada saiu). `> 0` = envio parcial, auditado.
   */
  baloesEnviados?: number;
};
export type Desfecho<T = unknown> = ({ ok: true } & T) | Recusa;

const COLUNAS =
  "id, organization_id, name, status, channel_session_id, message_body, base_legal, lia_ref, " +
  "audience_filter, audience_version, content_version, scheduled_at, description, " +
  "intervalo_segundos, janela_inicio_hora, janela_fim_hora, teto_diario, teto_horario, " +
  "message_mode, provider_template_name, provider_template_language, provider_template_variables, velocidade, split_messages, " +
  "intervalo_variacao_segundos, media_storage_path, media_mime, media_filename, media_size_bytes";

export async function carregarCampanha(
  admin: SupabaseClient,
  organizationId: string,
  campanhaId: string,
): Promise<Desfecho<{ campanha: CampanhaCarregada }>> {
  const { data } = await admin
    .from("campaigns")
    .select(COLUNAS)
    .eq("organization_id", organizationId)
    .eq("id", campanhaId)
    .maybeSingle();
  if (!data) {
    return {
      ok: false,
      codigo: "campanha_nao_encontrada",
      mensagem: "Campanha não encontrada.",
      status: 404,
    };
  }
  const campanha = data as unknown as CampanhaCarregada;
  if (!ehStatusDaCampanha(campanha.status)) {
    return {
      ok: false,
      codigo: "campanha_estado_invalido",
      mensagem: `A campanha está num estado que este sistema não conhece ("${campanha.status}").`,
      status: 409,
    };
  }
  return { ok: true, campanha };
}

function recusaDeTransicao(de: StatusDaCampanha, para: StatusDaCampanha): Recusa | null {
  const r = podeTransitar(de, para);
  return r.pode ? null : { ok: false, codigo: "campanha_estado_invalido", mensagem: r.motivo, status: 409 };
}

/**
 * O que toda campanha precisa ter antes de qualquer envio — inclusive o de teste.
 *
 * `conferirLegenda = false` só na RETOMADA (`paused → …`): a lista já foi
 * preparada e congelada, e quem passava do teto já saiu por `legenda_longa`.
 */
// Só "ready" ainda não passou pela régua da legenda ao iniciar/agendar. Agendada ou pausada já
// tem a lista congelada (ou é anterior à régua), e o cron promove a agendada sem conferir: barrar só
// o clique em "Iniciar agora" seria incoerente.
function listaAindaSemRegua(c: CampanhaCarregada): boolean {
  return c.status === "ready";
}

function faltaParaEnviar(c: CampanhaCarregada, conferirLegenda = true): Recusa | null {
  if (c.message_mode === "template") {
    if ((c.provider_template_name ?? "").trim() === "" || (c.provider_template_language ?? "").trim() === "") {
      return {
        ok: false,
        codigo: "campanha_conteudo_invalido",
        mensagem: "Escolha o modelo aprovado antes de preparar a campanha.",
        status: 422,
      };
    }
  } else if ((c.message_body ?? "").trim() === "") {
    return {
      ok: false,
      codigo: "campanha_conteudo_invalido",
      mensagem: "Escreva a mensagem antes de preparar a campanha.",
      status: 422,
    };
  } else if (
    // D-251: com imagem, o que vira legenda (o 1º balão, quando divide) vai até 1024.
    conferirLegenda &&
    c.media_storage_path &&
    legendaDoTextoPassaDoTeto(c.message_body ?? "", c.split_messages === true)
  ) {
    return {
      ok: false,
      codigo: "campanha_conteudo_invalido",
      mensagem: "Com imagem, o texto vira legenda e vai até 1024 caracteres.",
      status: 422,
    };
  }
  if (!baseLegalValida({ baseLegal: c.base_legal, liaRef: c.lia_ref })) {
    return {
      ok: false,
      codigo: "campanha_base_legal_invalida",
      mensagem:
        "Interesse legítimo exige a referência da avaliação (LIA). Sem ela não há como responder " +
        "a quem perguntar com base em quê recebeu a mensagem.",
      status: 422,
    };
  }
  return null;
}

/**
 * O modelo da campanha oficial, conferido AGORA — entre salvar e preparar a
 * plataforma pode ter pausado o modelo, ou alguém pode ter apagado a definição.
 * A mesma conferência de salvar (`conferirModeloDaCampanha`). Campanha de texto
 * devolve `{ ok: true }` sem modelo.
 */
export async function modeloDaCampanha(
  admin: SupabaseClient,
  c: CampanhaCarregada,
): Promise<Desfecho<{ modelo?: ModeloPreparado }>> {
  if (c.message_mode !== "template") return { ok: true };
  const variaveis = variaveisDaCampanhaSchema.safeParse(c.provider_template_variables ?? {});
  if (!variaveis.success) {
    return {
      ok: false,
      codigo: "campanha_modelo_variaveis",
      mensagem: "O mapa de variáveis do modelo está ilegível. Escolha as origens de novo.",
      status: 422,
    };
  }
  const conferencia = await conferirModeloDaCampanha(
    admin,
    {
      organizationId: c.organization_id,
      channelSessionId: c.channel_session_id,
      name: c.provider_template_name ?? "",
      language: c.provider_template_language ?? "",
    },
    variaveis.data,
    { cabecalhoPelaImagemDaCampanha: imagemDaCampanha(c) !== null },
  );
  if (!conferencia.ok) {
    return { ok: false, codigo: conferencia.codigo, mensagem: conferencia.mensagem, status: 422 };
  }
  return {
    ok: true,
    modelo: {
      definicao: conferencia.definicao,
      contrato: conferencia.contrato,
      variaveis: variaveis.data,
      cabecalhoPelaImagemDaCampanha: imagemDaCampanha(c) !== null,
    },
  };
}

/** Já saiu alguma mensagem desta campanha? Reconstruir snapshot depois disso é proibido. */
async function jaEnviou(admin: SupabaseClient, campanhaId: string): Promise<boolean> {
  const { count } = await admin
    .from("campaign_recipients")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campanhaId)
    .not("sent_at", "is", null);
  return (count ?? 0) > 0;
}

export async function prepararAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  agora: Date,
): Promise<Desfecho<{ resumo: { total: number; elegiveis: number; excluidos: number } }>> {
  const recusa = recusaDeTransicao(c.status, "preparing") ?? faltaParaEnviar(c);
  if (recusa) return recusa;
  const doModelo = await modeloDaCampanha(admin, c);
  if (!doModelo.ok) return doModelo;
  if (await jaEnviou(admin, c.id)) {
    return {
      ok: false,
      codigo: "campanha_nao_editavel",
      mensagem: "Esta campanha já enviou mensagens; refazer a lista mudaria o que já foi dito.",
      status: 409,
    };
  }

  // Compare-and-set: dois cliques simultâneos, e só um entra em `preparing`.
  const { data: entrou } = await admin
    .from("campaigns")
    .update({ status: "preparing" })
    .eq("id", c.id)
    .eq("status", "draft")
    .select("id");
  if ((entrou ?? []).length === 0) {
    return {
      ok: false,
      codigo: "campanha_preparando",
      mensagem: "A preparação desta campanha já está em andamento.",
      status: 409,
    };
  }

  try {
    const resumo = await prepararCampanha(admin, {
      campanhaId: c.id,
      organizationId: c.organization_id,
      filtro: c.audience_filter,
      corpo: c.message_body ?? "",
      contentVersion: c.content_version,
      agora,
      ...(doModelo.modelo ? { modelo: doModelo.modelo } : {}),
      // D-251: campanha de texto com imagem — o texto de cada contato é legenda.
      ...(c.message_mode !== "template" && c.media_storage_path
        ? { tetoDoTexto: TETO_DA_LEGENDA, dividir: c.split_messages === true }
        : {}),
    });
    if (resumo.total === 0) {
      await voltarAoRascunho(admin, c.id, "audiencia_vazia");
      return {
        ok: false,
        codigo: "campanha_sem_audiencia",
        mensagem: "O recorte não encontrou nenhum contato. Ajuste o filtro.",
        status: 422,
      };
    }
    if (resumo.elegiveis === 0) {
      await voltarAoRascunho(admin, c.id, "sem_elegiveis");
      return {
        ok: false,
        codigo: "campanha_sem_elegiveis",
        mensagem:
          "O recorte encontrou contatos, mas nenhum pode receber — veja os motivos na prévia.",
        status: 422,
      };
    }

    await admin
      .from("campaigns")
      .update({
        status: "ready",
        prepared_at: agora.toISOString(),
        snapshot_total: resumo.total,
        snapshot_eligible: resumo.elegiveis,
        snapshot_excluded: resumo.excluidos,
        audience_version: c.audience_version + 1,
      })
      .eq("id", c.id)
      .eq("status", "preparing");

    return { ok: true, resumo };
  } catch (err) {
    // A campanha não pode ficar presa em `preparing`: quem tentou preparar
    // precisa poder corrigir o filtro e tentar de novo.
    await voltarAoRascunho(admin, c.id, "erro_na_preparacao");
    return {
      ok: false,
      codigo: "campanha_sem_audiencia",
      mensagem: err instanceof Error ? err.message : String(err),
      status: 422,
    };
  }
}

async function voltarAoRascunho(admin: SupabaseClient, id: string, codigo: string): Promise<void> {
  await admin
    .from("campaigns")
    .update({ status: "draft", failure_code: codigo })
    .eq("id", id)
    .eq("status", "preparing");
}

export async function iniciarAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  agora: Date,
): Promise<Desfecho<{ retomada: boolean; agendada?: boolean }>> {
  const recusa = recusaDeTransicao(c.status, "running") ?? faltaParaEnviar(c, listaAindaSemRegua(c));
  if (recusa) return recusa;
  // O modelo pode ter sido pausado pela plataforma desde a preparação — e é
  // exatamente o motivo mais comum de uma campanha oficial ter parado sozinha.
  const doModelo = await modeloDaCampanha(admin, c);
  if (!doModelo.ok) return doModelo;

  const { count } = await admin
    .from("campaign_recipients")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", c.id)
    .eq("eligibility_status", "eligible");
  if ((count ?? 0) === 0) {
    return {
      ok: false,
      codigo: "campanha_sem_elegiveis",
      mensagem: "Nenhum destinatário elegível. Prepare a campanha antes de iniciar.",
      status: 422,
    };
  }

  const retomada = c.status === "paused";

  // Retomar uma campanha que foi pausada ANTES da hora marcada devolve a agenda:
  // quem agendou para amanhã às 9h e pausou não pediu "envie agora" ao retomar.
  // Só vale para `paused` — "Iniciar agora" sobre `scheduled` continua indo a `running`.
  if (retomada && c.scheduled_at && new Date(c.scheduled_at).getTime() > agora.getTime()) {
    const recusaDaAgenda = recusaDeTransicao(c.status, "scheduled");
    if (recusaDaAgenda) return recusaDaAgenda;
    const { data: agendou } = await admin
      .from("campaigns")
      .update({ status: "scheduled", paused_at: null, failure_code: null, failure_detail: null })
      .eq("id", c.id)
      .eq("status", c.status)
      .select("id");
    if ((agendou ?? []).length === 0) return conflitoDeCorrida();
    return { ok: true, retomada: true, agendada: true };
  }

  const { data } = await admin
    .from("campaigns")
    .update({
      status: "running",
      started_at: agora.toISOString(),
      paused_at: null,
      scheduled_at: null,
      // Retomar é a decisão de quem corrigiu a causa: o motivo da pausa
      // automática (`pausarPorFalha`, na rodada) sai da tela junto.
      failure_code: null,
      failure_detail: null,
    })
    .eq("id", c.id)
    .eq("status", c.status)
    .select("id");
  if ((data ?? []).length === 0) return conflitoDeCorrida();
  return { ok: true, retomada };
}

/** A antecedência mínima do agendamento — a mesma regra da tela, conferida aqui. */
export const ANTECEDENCIA_MINIMA_DO_AGENDAMENTO_MS = 15 * 60_000;

export async function agendarAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  quando: Date,
  agora: Date,
): Promise<Desfecho<{ repetida?: boolean }>> {
  // O MESMO instante sobre uma campanha já agendada é a retomada da tela depois
  // de uma resposta perdida, não erro: 200 sem escrever (e sem auditar de novo).
  // Vem antes da regra dos 15 minutos — a repetição pode chegar a 14min58s.
  // Compara o instante, nunca a string: o PostgREST devolve `+00:00`, a tela `Z`.
  if (c.status === "scheduled" && c.scheduled_at && new Date(c.scheduled_at).getTime() === quando.getTime()) {
    return { ok: true, repetida: true };
  }
  const recusa = recusaDeTransicao(c.status, "scheduled") ?? faltaParaEnviar(c, listaAindaSemRegua(c));
  if (recusa) return recusa;
  if (quando.getTime() <= agora.getTime()) {
    return {
      ok: false,
      codigo: "campanha_agenda_invalida",
      mensagem: "Escolha uma data no futuro — para enviar agora, use Iniciar.",
      status: 422,
    };
  }
  if (quando.getTime() < agora.getTime() + ANTECEDENCIA_MINIMA_DO_AGENDAMENTO_MS) {
    return {
      ok: false,
      codigo: "campanha_agenda_invalida",
      mensagem: "Agende com pelo menos 15 minutos de antecedência.",
      status: 422,
    };
  }
  const { data } = await admin
    .from("campaigns")
    .update({ status: "scheduled", scheduled_at: quando.toISOString(), paused_at: null })
    .eq("id", c.id)
    .eq("status", c.status)
    .select("id");
  if ((data ?? []).length === 0) return conflitoDeCorrida();
  return { ok: true };
}

export async function pausarAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  agora: Date,
): Promise<Desfecho> {
  const recusa = recusaDeTransicao(c.status, "paused");
  if (recusa) return recusa;
  const { data } = await admin
    .from("campaigns")
    .update({ status: "paused", paused_at: agora.toISOString() })
    .eq("id", c.id)
    .eq("status", c.status)
    .select("id");
  if ((data ?? []).length === 0) return conflitoDeCorrida();
  // Quem já estava `sending` NÃO é desfeito: a mensagem pode estar na borda
  // externa neste instante, e prometer cancelamento do que já saiu é mentir.
  return { ok: true };
}

export async function cancelarAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  agora: Date,
): Promise<Desfecho<{ cancelados: number }>> {
  const recusa = recusaDeTransicao(c.status, "cancelled");
  if (recusa) return recusa;
  const { data } = await admin
    .from("campaigns")
    .update({ status: "cancelled", cancelled_at: agora.toISOString() })
    .eq("id", c.id)
    .eq("status", c.status)
    .select("id");
  if ((data ?? []).length === 0) return conflitoDeCorrida();

  // A campanha já está cancelada quando esta linha roda: a rodada não escolhe
  // mais esta campanha, então não há corrida com o worker por estes pendentes.
  const { data: cancelados } = await admin
    .from("campaign_recipients")
    .update({ status: "cancelled", cancelled_at: agora.toISOString() })
    .eq("campaign_id", c.id)
    .in("status", ["pending", "queued"])
    .select("id");
  return { ok: true, cancelados: (cancelados ?? []).length };
}

/**
 * Copia o arquivo da imagem para a pasta da campanha nova. `"inexistente"` = o
 * arquivo de origem não existe mais; `null` = qualquer outra falha.
 */
async function copiarImagemDaCampanha(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  novoId: string,
): Promise<string | null | "inexistente"> {
  const origem = c.media_storage_path!;
  if (!isCampaignMediaPathOwnedBy(origem, c.organization_id, c.id)) return null;
  const extensao = extensaoDaImagem(c.media_mime as MimeDaImagemDaCampanha);
  const destino = `${c.organization_id}/campanhas/${novoId}/${randomUUID()}.${extensao}`;
  try {
    const { error } = await admin.storage.from(BUCKET_DA_IMAGEM_DA_CAMPANHA).copy(origem, destino);
    if (!error) return destino;
    logger.warn("[campanha] imagem não copiada na duplicação", { campanha: c.id, erro: error.message });
    if (erroDeObjetoInexistente(error)) return "inexistente";
  } catch (erro) {
    logger.warn("[campanha] imagem não copiada na duplicação", {
      campanha: c.id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
  return null;
}

export async function duplicarAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  autorId: string,
): Promise<Desfecho<{ id: string; sem_imagem?: true }>> {
  // A IMAGEM é um ARQUIVO PRÓPRIO da cópia: o CHECK da 1091 prende o caminho à
  // pasta da campanha dona, e a poda de uma não pode apagar a imagem da outra.
  // Copiado antes do insert: se falhar, nada foi gravado.
  const novoId = randomUUID();
  let imagem: Pick<
    CampanhaCarregada,
    "media_storage_path" | "media_mime" | "media_filename" | "media_size_bytes"
  > = {};
  // Arquivo que não existe mais não volta: a cópia nasce sem a imagem (e a tela
  // avisa). Falha passageira recusa, porque tentar de novo resolve.
  let semImagem = false;
  if (c.media_storage_path) {
    const destino = await copiarImagemDaCampanha(admin, c, novoId);
    if (!destino) {
      return {
        ok: false,
        // Código sem frase fixa em `ApiErrorToast`: a tela mostra esta.
        codigo: "campanha_estado_invalido",
        mensagem: "Não foi possível copiar a imagem da campanha, então a cópia não foi criada. Tente novamente.",
        status: 422,
      };
    }
    if (destino === "inexistente") {
      semImagem = true;
    } else {
      imagem = {
        media_storage_path: destino,
        media_mime: c.media_mime,
        media_filename: c.media_filename,
        media_size_bytes: c.media_size_bytes,
      };
    }
  }

  const { data, error } = await admin
    .from("campaigns")
    .insert({
      ...imagem,
      id: novoId,
      organization_id: c.organization_id,
      name: `${c.name} (cópia)`.slice(0, 160),
      description: c.description,
      channel_session_id: c.channel_session_id,
      message_body: c.message_body,
      message_mode: c.message_mode,
      provider_template_name: c.provider_template_name,
      provider_template_language: c.provider_template_language,
      provider_template_variables: c.provider_template_variables ?? {},
      base_legal: c.base_legal,
      lia_ref: c.lia_ref,
      audience_filter: c.audience_filter,
      intervalo_segundos: c.intervalo_segundos,
      janela_inicio_hora: c.janela_inicio_hora,
      janela_fim_hora: c.janela_fim_hora,
      teto_diario: c.teto_diario,
      teto_horario: c.teto_horario,
      velocidade: c.velocidade,
      split_messages: c.split_messages,
      intervalo_variacao_segundos: c.intervalo_variacao_segundos ?? 0,
      created_by: autorId,
      // Nada de destinatário, resultado, agenda ou carimbo de execução: a cópia
      // é uma INTENÇÃO nova, e herdar números faria a tela mostrar entrega de
      // mensagem que esta campanha nunca mandou.
    })
    .select("id")
    .single();
  if (error || !data) {
    if (imagem.media_storage_path) {
      await apagarImagemQueSaiu(admin, imagem.media_storage_path, novoId);
    }
    return {
      ok: false,
      codigo: "campanha_estado_invalido",
      mensagem: error?.message ?? "Não foi possível duplicar a campanha.",
      status: 422,
    };
  }
  return { ok: true, id: (data as { id: string }).id, ...(semImagem ? { sem_imagem: true as const } : {}) };
}

/**
 * O teste: a MESMA conexão, o MESMO renderizador, a MESMA camada de envio.
 *
 * Um teste que passasse por outro caminho provaria o outro caminho. E ele não
 * toca nos contadores da execução oficial — não cria destinatário, não gasta
 * fila —, mas gasta o ritmo do número, porque para o WhatsApp é uma mensagem
 * como qualquer outra.
 */
export async function testarAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  contactId: string,
  agora: Date,
  fuso: string,
): Promise<Desfecho<{ status: string }>> {
  const recusa = faltaParaEnviar(c);
  if (recusa) return recusa;

  const { data: contato } = await admin
    .from("contacts")
    .select("id, name, display_name, phone_number, is_blocked, is_personal, is_anonymized, consent")
    .eq("organization_id", c.organization_id)
    .eq("id", contactId)
    .maybeSingle();
  if (!contato) {
    return {
      ok: false,
      codigo: "campanha_nao_encontrada",
      mensagem: "Contato de teste não encontrado nesta organização.",
      status: 404,
    };
  }
  const linha = contato as {
    id: string;
    name: string | null;
    display_name: string | null;
    phone_number: string | null;
    is_blocked: boolean;
    is_personal: boolean;
    is_anonymized: boolean;
    consent: unknown;
  };

  // O teste respeita os MESMOS vetos: mandar teste para quem pediu para parar
  // seria furar o opt-out pela porta dos fundos.
  const motivo = motivoParaExcluir({
    contactId: linha.id,
    telefone: linha.phone_number,
    bloqueado: linha.is_blocked,
    pessoal: linha.is_personal === true,
    anonimizado: linha.is_anonymized,
    recusouMarketing: recusouMarketing(linha.consent),
  });
  if (motivo) {
    return {
      ok: false,
      codigo: "campanha_conteudo_invalido",
      mensagem: `Este contato não pode receber: ${motivo}.`,
      status: 422,
    };
  }

  // D-131: a lista de exclusão da operação vale para o teste também. Sem isto o
  // teste furava a lista que a rodada oficial respeita ("este número é do
  // contador", "este cliente a gente fala por telefone"). Erro na consulta
  // recusa o envio: não saber não é o mesmo que "não está na lista".
  const endereco = (linha.phone_number ?? "").trim();
  if (endereco !== "") {
    let excluido: boolean;
    try {
      excluido = await enderecoEstaExcluido(admin, c.organization_id, endereco);
    } catch {
      return {
        ok: false,
        codigo: "unavailable",
        mensagem: "Não foi possível conferir a lista de exclusão agora. Tente o teste de novo em instantes.",
        status: 503,
      };
    }
    if (excluido) {
      return {
        ok: false,
        codigo: "campanha_conteudo_invalido",
        mensagem: "Este contato está na lista de exclusão de campanhas: escolha outro para o teste.",
        status: 422,
      };
    }
  }

  const doModelo = await modeloDaCampanha(admin, c);
  if (!doModelo.ok) return doModelo;
  const modelo = doModelo.modelo;

  // Os campos personalizados que o TEXTO usa entram aqui pelo MESMO caminho da
  // prévia: teste que não resolvia `{{lead.gancho}}` reprovaria o texto que o
  // envio manda certo. Com modelo, quem diz se o negócio entra é o mapa.
  const campos = await camposDoDestinatario(admin, {
    organizationId: c.organization_id,
    contactId: linha.id,
    corpo: modelo ? "" : (c.message_body ?? ""),
    lerCamposDoNegocio: modelo ? camposDoNegocioUsados(modelo.variaveis).length > 0 : false,
  });

  let conteudo: ConteudoDoEnvio;
  if (modelo) {
    // O MESMO resolvedor da preparação: o teste manda o que o despacho mandaria.
    const r = resolverValoresDaCampanha(
      modelo.contrato,
      modelo.variaveis,
      {
        nomeDoContato: nomeDoContato(linha),
        camposDoNegocio: (campos.lead ?? {}) as Record<string, unknown>,
      },
      { cabecalhoPelaImagemDaCampanha: modelo.cabecalhoPelaImagemDaCampanha === true },
    );
    if (!r.ok) {
      return {
        ok: false,
        codigo: "campanha_conteudo_invalido",
        mensagem: `Este contato não preenche o modelo (${r.problemas.join("; ")}) — escolha outro para o teste.`,
        status: 422,
      };
    }
    conteudo = {
      type: "template",
      template_name: modelo.definicao.name,
      template_language: modelo.definicao.language,
      template_values: r.values,
      body: textoDoModeloParaAConversa(modelo.definicao, r.values),
    };
  } else {
    const render = renderizar(
      c.message_body ?? "",
      { nome: nomeDoContato(linha), ...campos },
      { agora, fuso },
    );
    if (render.faltando.length > 0) {
      return {
        ok: false,
        codigo: "campanha_conteudo_invalido",
        mensagem: `Falta ${render.faltando.join(", ")} no cadastro deste contato — escolha outro para o teste.`,
        status: 422,
      };
    }
    conteudo = { type: "text", body: render.texto };
  }

  // A imagem sai no teste como sai na rodada (`imagem-no-envio.ts`): legenda no
  // QR, cabeçalho por link assinado na hora no oficial.
  const imagem = imagemDaCampanha(c);
  conteudo = await conteudoComCabecalhoDeImagem(admin, conteudo, imagem);
  const boundary = await beginServiceAtOrigin(admin, c.organization_id, linha.id, c.channel_session_id);
  // O teste divide como a rodada divide (`baloes.ts`): quem testa precisa ver
  // no aparelho os mesmos balões que o destinatário vai receber.
  const baloes = conteudo.type === "text" ? baloesDaCampanha(conteudo.body, c.split_messages === true) : [conteudo.body];
  const { desfecho: mensagem } = await enviarEmBaloes(baloes, {
    enviar: (texto, i) =>
      sendMessageHandler(
        admin,
        {
          organization_id: c.organization_id,
          serviceBoundary: boundary,
          proactiveContext: { organizationId: c.organization_id, contactId: linha.id },
          actor: { type: "webhook_source", id: `campaign-test:${c.id}` },
          requestId: `campaign-test:${c.id}:${randomUUID()}`,
          ...(imagem ? { midiaDaCampanha: { campaignId: c.id } } : {}),
        } as Parameters<typeof sendMessageHandler>[1],
        {
          conversation_id: boundary.conversation_id,
          ...pedidoDoBalao(conteudo, texto, i, imagem),
          metadata: { source: "campaign_test", campaign_id: c.id },
        } as Parameters<typeof sendMessageHandler>[2],
      ),
    esperar: () => new Promise((ok) => setTimeout(ok, pausaEntreBaloes(PACING_DEFAULTS))),
  });

  const status = (mensagem as { status?: string }).status ?? "desconhecido";
  if (status === "failed") {
    // O motivo da plataforma, quando há: "falhou no canal" não diz ao operador
    // se o problema é o modelo, o número ou este contato.
    const m = mensagem as { error_code?: string | null; error_message?: string | null };
    const frase = fraseDaFalha(codigoDaPlataforma(m.error_code, m.error_message), m.error_message);
    return {
      ok: false,
      codigo: "campanha_canal_indisponivel",
      mensagem: frase
        ? `O envio de teste falhou: ${frase}`
        : "O envio de teste falhou no canal. Verifique a conexão antes de iniciar a campanha.",
      status: 409,
    };
  }
  return { ok: true, status };
}

/**
 * "Enviar um teste para mim": o destino é o WhatsApp do PERFIL de quem clicou,
 * nesta organização — `usuario` vem da sessão, nunca do corpo.
 *
 * Sem contato e sem conversa (ver o cabeçalho de `teste-para-mim.ts`): o nome
 * de quem clicou preenche `{{nome}}`/`{{primeiro_nome}}`, e os campos do negócio
 * ficam vazios — vale o texto de reserva; sem reserva, recusa com `teste_falhou`.
 *
 * Recusas: `perfil_sem_whatsapp` (422), `numero_desconectado` (409) e
 * `teste_falhou` para todo o resto do caminho de envio. Só a falha do
 * transporte leva `baloesEnviados` — as outras recusas vêm antes de qualquer
 * envio, e a rota devolve a vaga do limite.
 */
export async function testarParaMimAcao(
  admin: SupabaseClient,
  c: CampanhaCarregada,
  usuario: { id: string; nome: string | null },
  agora: Date,
  fuso: string,
  portas: PortasDoTesteParaMim,
): Promise<Desfecho<{ status: string; destino_mascarado: string }>> {
  const recusa = faltaParaEnviar(c);
  if (recusa) return recusa;
  const org = c.organization_id;

  let whatsapp: string | null;
  try {
    whatsapp = await portas.whatsappDoUsuario(org, usuario.id);
  } catch {
    return falhaDoTeste("Não foi possível ler o WhatsApp do seu perfil agora. Tente de novo em instantes.", 503);
  }
  if (!whatsapp) {
    return {
      ok: false,
      codigo: "perfil_sem_whatsapp",
      mensagem: "Seu WhatsApp não está cadastrado. Um administrador cadastra em Agente de IA › Aviso no WhatsApp.",
      status: 422,
    };
  }

  // Os MESMOS vetos do teste por contato: a lista de exclusão da operação e o
  // contato com este telefone que pediu para parar. O número de quem opera
  // também pode estar ali, e o teste não fura nenhum dos dois. Erro na consulta
  // recusa: não saber não é o mesmo que "pode mandar".
  let vetado: boolean;
  try {
    vetado = await portas.numeroVetado(org, whatsapp);
  } catch {
    return falhaDoTeste("Não foi possível conferir a lista de exclusão agora. Tente de novo em instantes.", 503);
  }
  if (vetado) {
    return falhaDoTeste("Seu número está na lista de exclusão ou pediu para não receber.", 422);
  }

  // A MESMA régua de prontidão do envio (`_handler`): arquivado, pausado pelo
  // operador ou fora de `WORKING` não envia.
  let canal: Awaited<ReturnType<PortasDoTesteParaMim["carregaCanal"]>>;
  try {
    canal = await portas.carregaCanal(org, c.channel_session_id);
  } catch {
    return falhaDoTeste("Não foi possível conferir o número da campanha agora. Tente de novo em instantes.", 503);
  }
  if (!canal || canal.archived_at || canal.desativado === true || canal.status !== "WORKING") {
    return {
      ok: false,
      codigo: "numero_desconectado",
      mensagem: "O número desta campanha não está conectado. Conecte-o em Conexões e tente de novo.",
      status: 409,
    };
  }
  if (!(await portas.transporte.configurado(org, canal))) {
    return falhaDoTeste("O envio deste número não está configurado nesta instalação.", 422);
  }
  // Número que só aceita modelo aprovado (oficial fora da janela de 24h) recusa
  // texto livre: dizer isso antes é melhor que gastar uma do teto num envio
  // que a plataforma vai devolver.
  if (c.message_mode !== "template" && !canal.aceitaMensagemLivre) {
    return falhaDoTeste("Este número só envia modelo aprovado agora.", 422);
  }

  const doModelo = await modeloDaCampanha(admin, c);
  if (!doModelo.ok) return doModelo;
  const modelo = doModelo.modelo;
  const imagem = imagemDaCampanha(c);

  let conteudo: ConteudoDoEnvio;
  if (modelo) {
    const r = resolverValoresDaCampanha(
      modelo.contrato,
      modelo.variaveis,
      { nomeDoContato: (usuario.nome ?? "").trim() || null, camposDoNegocio: {} },
      { cabecalhoPelaImagemDaCampanha: modelo.cabecalhoPelaImagemDaCampanha === true },
    );
    if (!r.ok) {
      return falhaDoTeste(
        `O modelo precisa de um dado que você não tem (${r.problemas.join("; ")}). Use o teste com um contato.`,
        422,
      );
    }
    conteudo = {
      type: "template",
      template_name: modelo.definicao.name,
      template_language: modelo.definicao.language,
      template_values: r.values,
      body: textoDoModeloParaAConversa(modelo.definicao, r.values),
    };
  } else {
    const render = renderizar(c.message_body ?? "", { nome: usuario.nome }, { agora, fuso });
    if (render.faltando.length > 0) {
      return falhaDoTeste(
        `O texto usa ${render.faltando.join(", ")}, que não existe para você. Ponha um texto de reserva ou use o teste com um contato.`,
        422,
      );
    }
    conteudo = { type: "text", body: render.texto };
  }

  const decisao = await portas.pacing.decide(org, c.channel_session_id, agora);
  if (!decisao.liberado) {
    return falhaDoTeste(
      decisao.motivo === "teto_diario"
        ? "O número já chegou ao limite de mensagens de hoje."
        : "O número acabou de enviar uma mensagem. Tente de novo em instantes.",
      409,
    );
  }

  const to = await portas.transporte.resolveDestino(org, canal, whatsapp);
  if (!to) return falhaDoTeste("O WhatsApp do seu perfil não pode ser endereçado por este número.", 422);

  let imagemDoTexto: ImagemDoTeste | null = null;
  try {
    conteudo = await conteudoComCabecalhoDeImagem(admin, conteudo, imagem);
    if (conteudo.type === "text" && imagem) {
      imagemDoTexto = {
        url: await linkDaImagemParaOCabecalho(admin, imagem.storage_path),
        mime: imagem.mime,
        filename: imagem.filename,
      };
    }
  } catch {
    return falhaDoTeste("Não foi possível preparar a imagem da campanha para o teste.", 422);
  }

  const canalPronto = canal;
  const baloes = conteudo.type === "text" ? baloesDaCampanha(conteudo.body, c.split_messages === true) : [conteudo.body];
  const enviado = conteudo;
  const { desfecho, indiceDoDesfecho } = await enviarEmBaloes<{ status: string; erro?: string }>(baloes, {
    enviar: async (texto, i) => {
      try {
        if (enviado.type === "template") {
          await portas.transporte.enviaModelo(org, canalPronto, to, {
            name: enviado.template_name,
            language: enviado.template_language,
            values: enviado.template_values,
          });
        } else {
          await portas.transporte.enviaTexto(org, canalPronto, to, texto, i === 0 ? imagemDoTexto : null);
        }
      } catch (err) {
        return { status: "failed", erro: err instanceof Error ? err.message : String(err) };
      }
      // Saiu: o número pagou por ela (falha aberta, como no aviso de teste).
      await portas.pacing.registraEnvio(org, c.channel_session_id, agora).catch(() => undefined);
      return { status: "sent" };
    },
    esperar: () => new Promise((ok) => setTimeout(ok, portas.pausaEntreBaloes())),
  });

  if (desfecho.status === "failed") {
    const frase = fraseDaFalha(codigoDaPlataforma(null, desfecho.erro), desfecho.erro);
    return {
      ...falhaDoTeste(frase ? `O envio de teste falhou: ${frase}` : "O envio de teste falhou no canal.", 422),
      // O balão do desfecho é o que falhou: os anteriores saíram.
      baloesEnviados: indiceDoDesfecho,
    };
  }
  return { ok: true, status: desfecho.status, destino_mascarado: mascararTelefoneDoTeste(whatsapp) };
}

function falhaDoTeste(mensagem: string, status: number): Recusa {
  return { ok: false, codigo: "teste_falhou", mensagem, status };
}

function conflitoDeCorrida(): Recusa {
  return {
    ok: false,
    codigo: "campanha_estado_invalido",
    mensagem: "O estado da campanha mudou enquanto esta ação era processada. Recarregue a tela.",
    status: 409,
  };
}
