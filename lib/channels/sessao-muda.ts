/**
 * O NÚMERO QUE DIZ "CONECTADO" E ESTÁ MUDO (oficial #5557).
 *
 * O transporte segue respondendo `WORKING`, nada chega e nada do que sai é confirmado. Para o
 * vigia de conexões está tudo bem; para o cliente, ninguém responde. Uma sessão ficou assim por
 * cerca de 12 horas no projeto de origem.
 *
 * Aqui o sistema SÓ AVISA a equipe na Central. O projeto de origem também reinicia a sessão; o
 * dono deste produto decidiu que não, porque religar sozinho pode agravar um bloqueio.
 *
 * Só é conexão muda com envio sem confirmação para DOIS contatos ou mais, e sem nenhuma entrada
 * na última hora: um contato só costuma ser o celular dele desligado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { STATUS_SAUDAVEL } from "@/lib/channels/health";
import {
  envioSemAck,
  inicioDoEpisodio,
  JANELA_DO_SINAL_MS,
  medirEnvioSemAck,
  type EnvioNoSinal,
} from "@/lib/channels/sinal-do-envio-sem-ack";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { FUSO_PADRAO, fusoUtilizavel } from "@/lib/tempo/fusos";

export const MINIMO_DE_CONTATOS_SEM_ACK = 2;
/** O mesmo tipo dos outros alertas do número; o começo do título separa este na hora de fechar. */
export const KIND_DO_AVISO = "channel_number_alert" as const;
export const PREFIXO_DO_AVISO = "Mensagens sem entrega:" as const;

export interface SessaoVigiada {
  id: string;
  organization_id: string;
  /** O que o transporte afirma AGORA, ou `null` quando não deu para perguntar. */
  status: string | null;
  apelido: string;
  /** Epoch ms da última mudança de status: reconectar abre episódio novo. `NaN` = sem registro. */
  mudancaDeStatusEm: number;
}

type Envio = EnvioNoSinal & { contact_id: string };

/** Lê, decide e avisa, para UMA sessão. LANÇA se o banco falhar: o cron isola cada sessão. */
export async function vigiarSessaoMuda(
  admin: SupabaseClient,
  sessao: SessaoVigiada,
  agoraMs: number = Date.now(),
): Promise<"avisado" | "resolvido" | "sem_mudanca"> {
  // Fora de `WORKING` quem avisa é o vigia de sempre, com o motivo certo.
  if ((sessao.status ?? "").toUpperCase() !== STATUS_SAUDAVEL) return "sem_mudanca";
  const desde = new Date(agoraMs - JANELA_DO_SINAL_MS).toISOString();

  const { data: envios, error: erroDosEnvios } = await admin
    .from("messages")
    .select("status, ack, created_at, error_code, contact_id")
    .eq("organization_id", sessao.organization_id)
    .eq("channel_session_id", sessao.id)
    .eq("direction", "outbound")
    .in("status", ["sending", "sent", "failed", "delivered", "read"])
    .gte("created_at", desde)
    .order("created_at", { ascending: false })
    .limit(200);
  if (erroDosEnvios) throw new Error(`sessao_muda_envios: ${erroDosEnvios.message}`);

  const linhas = (envios ?? []) as Envio[];
  const sinal = medirEnvioSemAck(linhas, { agoraMs, mudancaDeStatusEm: sessao.mudancaDeStatusEm });
  const inicio = inicioDoEpisodio({
    agoraMs,
    ultimaConfirmacaoEm: sinal.ultimaConfirmacaoEm,
    mudancaDeStatusEm: sessao.mudancaDeStatusEm,
  });
  const contatos = new Set(
    linhas.filter((e) => envioSemAck(e, { agoraMs }) && Date.parse(e.created_at ?? "") >= inicio).map((e) => e.contact_id),
  );
  const semEntrega = contatos.size >= MINIMO_DE_CONTATOS_SEM_ACK;

  const avisoAberto = () =>
    admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", sessao.organization_id)
      .eq("kind", KIND_DO_AVISO)
      .eq("status", "open")
      .eq("ref_id", sessao.id)
      .like("title", `${PREFIXO_DO_AVISO}%`)
      .limit(1)
      .maybeSingle();

  const { data: entrada, error: erroDaEntrada } = await admin
    .from("messages")
    .select("created_at")
    .eq("organization_id", sessao.organization_id)
    .eq("channel_session_id", sessao.id)
    .eq("direction", "inbound")
    .gte("created_at", desde)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (erroDaEntrada) throw new Error(`sessao_muda_entrada: ${erroDaEntrada.message}`);

  // Recebeu ou confirmou algo neste episódio: voltou a funcionar.
  if (entrada || (sinal.ultimaConfirmacaoEm !== null && !semEntrega)) {
    const { data: aberto, error } = await avisoAberto();
    if (error) throw new Error(`sessao_muda_aviso: ${error.message}`);
    if (!aberto) return "sem_mudanca";
    const { error: erroAoFechar } = await admin
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date(agoraMs).toISOString() })
      .eq("organization_id", sessao.organization_id)
      .eq("id", (aberto as { id: string }).id)
      .eq("status", "open");
    if (erroAoFechar) throw new Error(`sessao_muda_fechar: ${erroAoFechar.message}`);
    return "resolvido";
  }
  if (!semEntrega) return "sem_mudanca";

  const { data: aberto, error: erroDoAviso } = await avisoAberto();
  if (erroDoAviso) throw new Error(`sessao_muda_aviso: ${erroDoAviso.message}`);
  if (aberto) return "sem_mudanca";

  const { data: org } = await admin.from("organizations").select("timezone").eq("id", sessao.organization_id).maybeSingle();
  const hora = new Intl.DateTimeFormat(tagDeIdioma(IDIOMA_PADRAO), {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: fusoUtilizavel((org as { timezone?: string | null } | null)?.timezone ?? FUSO_PADRAO),
  }).format(new Date(sinal.desdeEm ?? agoraMs));
  const { error } = await admin.from("agent_inbox_items").insert({
    organization_id: sessao.organization_id,
    kind: KIND_DO_AVISO,
    severity: "critical",
    title: `${PREFIXO_DO_AVISO} WhatsApp "${sessao.apelido}" aparece conectado`,
    body:
      `As mensagens enviadas desde ${hora} não foram confirmadas pelo WhatsApp e nenhum cliente escreveu na última hora. ` +
      "Confira se o celular está com internet. Se continuar assim, reconecte o número em Conexões.",
    ref_kind: "channel_session",
    ref_id: sessao.id,
  });
  if (error) throw new Error(`sessao_muda_avisar: ${error.message}`);
  return "avisado";
}
