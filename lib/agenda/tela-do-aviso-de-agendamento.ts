/**
 * O ESTADO da tela "Agenda › Avisos no WhatsApp" — o que o GET e o PUT de
 * `/api/v1/agenda/aviso` devolvem.
 *
 * ## Por que o aviso de caso aparece aqui
 *
 * O padrão da configuração é "usar o mesmo número do aviso de caso". Para a
 * pessoa saber o que isso significa ANTES de ligar, a tela precisa mostrar
 * qual número e qual conexão são esses — mascarado, porque ela não está
 * editando aquele número aqui. Quando o aviso de caso não está configurado, a
 * tela diz isso e oferece o número próprio.
 *
 * ## Leitura pelo client de SESSÃO
 *
 * As duas configurações têm RLS `admin`, e o histórico `manager`. A rota já
 * exigiu `admin`; ler pela sessão mantém a RLS como segunda cerca.
 *
 * Nenhuma leitura lança: falhar a tela inteira por um histórico que não veio
 * deixaria a pessoa sem conseguir desligar o aviso.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { listSelectableChannels } from "@/lib/channels/selectable";
import { mascara } from "@/lib/escalacao/aviso-ao-suporte";
import { logger } from "@/lib/logger";

/** Quantas entregas a lista mostra — responde "está saindo?" sem paginar. */
const ENTREGAS_NA_LISTA = 20;

export interface ConexaoDoAvisoDeAgendamento {
  id: string;
  nome: string;
  /** `WORKING` é o único que envia agora. */
  status: string;
  /** Capacidade, nunca provedor (`lib/channels/selectable.ts`). */
  aceitaMensagemLivre: boolean;
}

export interface ConfigDoAvisoDeAgendamentoNaTela {
  usa_numero_do_aviso_de_caso: boolean;
  channel_session_id: string | null;
  /** O número inteiro: é o campo que a pessoa está editando. */
  telefone: string | null;
  /** Os quatro últimos dígitos — o que a LISTA mostra de "para quem vai". */
  telefone_mascarado: string | null;
  /** O `chatId` do grupo que também recebe os avisos (migration 9060). */
  grupo: string | null;
  ligado: boolean;
  atualizado_em: string;
}

export interface AvisoDeCasoNaTela {
  /** Os quatro últimos dígitos — este número não é editado aqui. */
  destino_mascarado: string;
  channel_session_id: string | null;
}

export interface EntregaDeAgendamentoNaTela {
  id: string;
  tipo: string;
  evento: string | null;
  dia: string | null;
  destino_mascarado: string;
  status: string;
  erro_codigo: string | null;
  enviado_em: string | null;
  created_at: string;
}

/**
 * Avisos ENVIADOS nos últimos 7 dias, por aviso. A configuração é uma só, mas
 * cada entrega diz o que avisou (`evento` / `tipo`), então a contagem separa os
 * quatro avisos da lista. `null` = a contagem não veio (a tela mostra "—").
 */
export interface EnviadosNaSemana {
  marcado: number | null;
  remarcado: number | null;
  cancelado: number | null;
  resumo: number | null;
}

export interface EstadoDaTelaDoAvisoDeAgendamento {
  config: ConfigDoAvisoDeAgendamentoNaTela | null;
  aviso_de_caso: AvisoDeCasoNaTela | null;
  conexoes: ConexaoDoAvisoDeAgendamento[];
  entregas: EntregaDeAgendamentoNaTela[];
  enviados_na_semana: EnviadosNaSemana;
  /** `organizations.timezone` — o relógio do resumo das 7h. */
  fuso: string;
}

export async function lerEstadoDaTelaDoAvisoDeAgendamento(
  db: SupabaseClient,
  organizationId: string,
  agora: Date = new Date(),
): Promise<EstadoDaTelaDoAvisoDeAgendamento> {
  const [config, avisoDeCaso, conexoes, entregas, fuso, enviados] = await Promise.all([
    lerConfig(db, organizationId),
    lerAvisoDeCaso(db, organizationId),
    lerConexoes(db, organizationId),
    lerEntregas(db, organizationId),
    lerFuso(db, organizationId),
    contarEnviadosNaSemana(db, organizationId, agora),
  ]);
  return { config, aviso_de_caso: avisoDeCaso, conexoes, entregas, enviados_na_semana: enviados, fuso };
}

async function lerConfig(db: SupabaseClient, orgId: string): Promise<ConfigDoAvisoDeAgendamentoNaTela | null> {
  const { data, error } = await db
    .from("config_aviso_de_agendamento")
    .select("usa_numero_do_aviso_de_caso, channel_session_id, telefone_destino, grupo_destino, ligado, updated_at")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) {
    logger.warn("[aviso-de-agendamento] configuração não lida", { organizationId: orgId, causa: error.message });
    return null;
  }
  const linha = data as {
    usa_numero_do_aviso_de_caso: boolean;
    channel_session_id: string | null;
    telefone_destino: string | null;
    grupo_destino: string | null;
    ligado: boolean;
    updated_at: string;
  } | null;
  if (!linha) return null;
  return {
    usa_numero_do_aviso_de_caso: linha.usa_numero_do_aviso_de_caso,
    channel_session_id: linha.channel_session_id,
    telefone: linha.telefone_destino,
    telefone_mascarado: linha.telefone_destino ? mascara(linha.telefone_destino) : null,
    grupo: linha.grupo_destino,
    ligado: linha.ligado,
    atualizado_em: linha.updated_at,
  };
}

async function lerAvisoDeCaso(db: SupabaseClient, orgId: string): Promise<AvisoDeCasoNaTela | null> {
  const { data, error } = await db
    .from("config_aviso_de_caso")
    .select("telefone_destino, channel_session_id")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) {
    logger.warn("[aviso-de-agendamento] aviso de caso não lido", { organizationId: orgId, causa: error.message });
    return null;
  }
  const linha = data as { telefone_destino: string | null; channel_session_id: string | null } | null;
  if (!linha?.telefone_destino) return null;
  return { destino_mascarado: mascara(linha.telefone_destino), channel_session_id: linha.channel_session_id };
}

async function lerConexoes(db: SupabaseClient, orgId: string): Promise<ConexaoDoAvisoDeAgendamento[]> {
  try {
    const canais = await listSelectableChannels(db, orgId);
    return canais.map((c) => ({
      id: c.id,
      nome: c.display_name,
      status: c.status,
      aceitaMensagemLivre: c.aceitaMensagemLivre,
    }));
  } catch (err) {
    logger.warn("[aviso-de-agendamento] conexões não lidas", {
      organizationId: orgId,
      causa: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

async function lerEntregas(db: SupabaseClient, orgId: string): Promise<EntregaDeAgendamentoNaTela[]> {
  const { data, error } = await db
    .from("entregas_de_aviso_de_agendamento")
    .select("id, tipo, evento, dia, destino, status, erro_codigo, enviado_em, created_at")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .limit(ENTREGAS_NA_LISTA);
  if (error) {
    logger.warn("[aviso-de-agendamento] histórico não lido", { organizationId: orgId, causa: error.message });
    return [];
  }
  return ((data ?? []) as Array<Omit<EntregaDeAgendamentoNaTela, "destino_mascarado"> & { destino: string | null }>).map(
    ({ destino, ...resto }) => ({ ...resto, destino_mascarado: destino ? mascara(destino) : "" }),
  );
}

async function lerFuso(db: SupabaseClient, orgId: string): Promise<string> {
  const { data } = await db.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  return (data as { timezone?: string | null } | null)?.timezone || "America/Sao_Paulo";
}

const DIA_EM_MS = 24 * 60 * 60 * 1000;
const SEM_CONTAGEM: EnviadosNaSemana = { marcado: null, remarcado: null, cancelado: null, resumo: null };

/**
 * Quantos avisos SAÍRAM (`status = 'enviado'`) nos últimos 7 dias, por aviso.
 * `count` com `head: true`: o teto de 1000 linhas do PostgREST não conta, e a
 * linha em si nunca trafega. Uma contagem que falha vira `null` e log — um
 * número acessório nunca derruba a tela de configuração.
 */
export async function contarEnviadosNaSemana(
  db: SupabaseClient,
  orgId: string,
  agora: Date,
): Promise<EnviadosNaSemana> {
  const desde = new Date(agora.getTime() - 7 * DIA_EM_MS).toISOString();
  const contar = async (chave: keyof EnviadosNaSemana, filtro: { tipo: string; evento?: string }) => {
    try {
      let q = db
        .from("entregas_de_aviso_de_agendamento")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("status", "enviado")
        .eq("tipo", filtro.tipo)
        .gte("enviado_em", desde);
      if (filtro.evento) q = q.eq("evento", filtro.evento);
      const { count, error } = await q;
      if (error) throw new Error(error.message);
      return count ?? null;
    } catch (err) {
      logger.warn("[aviso-de-agendamento] contagem da semana não lida", {
        organizationId: orgId,
        aviso: chave,
        causa: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };
  try {
    const [marcado, remarcado, cancelado, resumo] = await Promise.all([
      contar("marcado", { tipo: "aviso", evento: "appointment.created" }),
      contar("remarcado", { tipo: "aviso", evento: "appointment.rescheduled" }),
      contar("cancelado", { tipo: "aviso", evento: "appointment.cancelled" }),
      contar("resumo", { tipo: "resumo" }),
    ]);
    return { marcado, remarcado, cancelado, resumo };
  } catch {
    return SEM_CONTAGEM;
  }
}
