/** Resposta do número interno ao caso da IA, sem criar contato/conversa. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import {
  destinoDoAvisoEhDeMembroDaEquipe,
  ehNumeroInternoDeAviso,
  lerNumeroInternoDeAviso,
  registrarMensagemIgnorada,
  type ChatIdentidade,
} from "./numero-interno-de-aviso";
import { logger } from "@/lib/logger";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { audit } from "@/lib/audit";
import { fraseDaConfirmacao, lerContextoDoCaso } from "./confirmacao-do-comando";
import { codigoCurtoDoCaso } from "./codigo-curto-do-caso";

const RESPOSTA = /^(RESPONDER|PERGUNTAR)\s+([0-9a-f-]{36})\s+([\s\S]+)$/i;
const CasoId = z.string().uuid();

/** O verbo, o código que o aviso mostra (o `#` é opcional) e o texto. */
const COMANDO_COM_CODIGO = /^(RESPONDER|PERGUNTAR)\s+#?([0-9a-f]{4})\s+([\s\S]+)$/i;

/**
 * "Parece comando": o verbo sozinho, com código ou com id. Estreito de propósito:
 * "responder depois, estou no trânsito", de um membro da equipe que também é
 * cliente, é conversa e segue para o CRM.
 */
const TENTATIVA_DE_COMANDO =
  /^(RESPONDER|PERGUNTAR)(\s*$|\s+#?[0-9a-f]{4}(\s|$)|\s+[0-9a-f]{8}-)/i;

/**
 * De quantas entregas recentes do número o código é procurado: o comando
 * responde a um aviso recente, e sessenta cobrem semanas de um número movimentado.
 */
const ENTREGAS_NA_JANELA = 60;

export type ResultadoDeRespostaWhatsApp = "accepted" | "duplicate" | "unavailable" | "malformed" | null;

export type ComandoDeRespostaDoSuporte = {
  caseId: string;
  action: "resolved" | "need_lead_info";
  body: string;
};

/** O formato é explícito para que uma mensagem não resolva o caso errado. */
export function parseComandoDeRespostaDoSuporte(
  texto: string | null | undefined,
): ComandoDeRespostaDoSuporte | null {
  if (!texto) return null;
  const m = RESPOSTA.exec(texto.trim());
  if (!m) return null;
  const caseId = CasoId.safeParse(m[2]);
  const action = m[1]?.toUpperCase();
  const body = m[3]?.trim() ?? "";
  if (!caseId.success || !action || body.length === 0 || body.length > 4000) return null;
  return {
    caseId: caseId.data,
    action: action === "PERGUNTAR" ? "need_lead_info" : "resolved",
    body,
  };
}

/**
 * O caso pelo código: sai das entregas que de fato chegaram a ESTE número, nesta
 * conexão e nesta organização. Código de ninguém, ou de dois casos (quatro
 * caracteres colidem), não resolve: escolher seria responder o caso errado.
 */
async function comandoPeloCodigo(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    texto: string | null;
    phone: string | null;
  },
): Promise<ComandoDeRespostaDoSuporte | null> {
  const m = COMANDO_COM_CODIGO.exec(entrada.texto?.trim() ?? "");
  if (!m || !entrada.phone) return null;
  const body = m[3]!.trim();
  if (body.length === 0 || body.length > 4000) return null;
  const codigo = `#${m[2]!.toUpperCase()}`;
  const { data, error } = await admin
    .from("entregas_de_aviso_de_caso")
    .select("case_id")
    .eq("organization_id", entrada.organizationId)
    .eq("channel_session_id", entrada.channelSessionId)
    .eq("status", "enviado")
    .in("destino", phoneLookupVariants(entrada.phone))
    .order("created_at", { ascending: false })
    .limit(ENTREGAS_NA_JANELA);
  if (error || !Array.isArray(data)) return null;
  const casos = new Set(
    (data as Array<{ case_id: string }>)
      .map((linha) => linha.case_id)
      .filter((id) => codigoCurtoDoCaso(id) === codigo),
  );
  const [caseId] = casos;
  if (casos.size !== 1 || !caseId) return null;
  return {
    caseId,
    action: m[1]!.toUpperCase() === "PERGUNTAR" ? "need_lead_info" : "resolved",
    body,
  };
}

/**
 * Intercepta apenas mensagens do telefone que recebeu avisos. Todo o resto
 * segue pelo ingestor normal. O RPC valida canal, destino e entrega do caso na
 * mesma transação em que grava a resposta e enfileira a retomada da IA.
 */
export async function consumirRespostaDoSuporteNoWhatsApp(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    identidade: ChatIdentidade;
    direction: "inbound" | "outbound";
    texto: string | null;
    externalId: string;
  },
): Promise<boolean> {
  const { consumed } = await consumirComResultado(admin, entrada);
  return consumed;
}

export async function consumirComResultado(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    identidade: ChatIdentidade;
    direction: "inbound" | "outbound";
    texto: string | null;
    externalId: string;
  },
): Promise<{ consumed: boolean; result: ResultadoDeRespostaWhatsApp }> {
  const interno = await ehNumeroInternoDeAviso(
    admin,
    entrada.organizationId,
    entrada.identidade,
  );
  if (!interno) return { consumed: false, result: null };
  // `ehNumeroInternoDeAviso` já memoiza a leitura; reusar o valor permite
  // consultar o opt-in sem uma segunda ida ao banco e mantém os ingestores que
  // só precisam do corte compatíveis com seus mocks/integrações.
  const config = await lerNumeroInternoDeAviso(admin, entrada.organizationId);
  // O corte acima já provou que é o número de avisos. Em modo privacidade
  // (`@lid`) o telefone vem do `remoteJidAlt` do payload, que o ingestor põe em
  // `identidade.phone`; só quando ele falta e o `@lid` casou pelo `destino_jid`
  // gravado o remetente é tomado como o próprio número cadastrado. O transporte
  // do aviso resolve o destino por telefone, então esse segundo caminho é raro.
  const phone = entrada.identidade.phone ??
    (entrada.identidade.kind === "lid" ? config.destino : null);

  // O id completo manda (avisos já entregues o trazem); sem ele, o código. A
  // busca pelo código só acontece na conexão que envia os avisos.
  const aceitaComando =
    config.respostaWhatsappHabilitada && config.sessaoId === entrada.channelSessionId;
  // Sem comando aceito nesta conexão não há tentativa: "Responder" de um membro
  // que também é cliente segue como mensagem dele.
  const tentativaDeComando =
    entrada.direction === "inbound" && aceitaComando &&
    TENTATIVA_DE_COMANDO.test(entrada.texto?.trim() ?? "");
  const comando = entrada.direction === "inbound"
    ? (parseComandoDeRespostaDoSuporte(entrada.texto) ??
       (aceitaComando
         ? await comandoPeloCodigo(admin, {
             organizationId: entrada.organizationId,
             channelSessionId: entrada.channelSessionId,
             texto: entrada.texto,
             phone,
           })
         : null))
    : null;

  // ── O MEMBRO DA EQUIPE QUE TAMBÉM É CLIENTE (#3900) ─────────────────────
  //
  // Em `destino_modo = 'responsavel'` o destino do aviso é o WhatsApp PESSOAL de
  // quem atende — e essa pessoa pode ser cliente da própria empresa (agência em
  // que a equipe viaja pela agência). Cortar a mensagem dela é o defeito da
  // issue: ela viaja, escreve como cliente, e a mensagem não chega ao CRM.
  //
  // A exceção é ESTREITA de propósito, e são três condições:
  //   · só ENTRADA — o eco do aviso que acabou de sair continua cortado, senão
  //     cada aviso criaria uma conversa com o próprio destinatário;
  //   · só quando NÃO há comando nem tentativa de comando — `RESPONDER`/
  //     `PERGUNTAR` do número do aviso continuam sendo resposta de caso, e o que
  //     não resolveu recebe a frase de formato;
  //   · só quando o destino é o WhatsApp de um membro ATIVO — cliente comum
  //     segue cortado, e é o caso de todo mundo em modo `fixo`.
  //
  // A mensagem que passa não é "quase perdida": ela segue o caminho normal do
  // ingestor, vira contato e conversa como a de qualquer cliente.
  if (
    entrada.direction === "inbound" &&
    !comando &&
    !tentativaDeComando &&
    destinoDoAvisoEhDeMembroDaEquipe(config)
  ) {
    return { consumed: false, result: null };
  }

  // Comando só vale na conexão que ENVIA os avisos. Fora dela (o número de
  // vendas, por exemplo) a mensagem segue o corte de antes: ignorada e contada,
  // sem RPC e sem resposta — uma confirmação ali gastaria o ritmo anti-banimento
  // do número de clientes e ensinaria o comando a quem não devia.
  if (!config.respostaWhatsappHabilitada || config.sessaoId !== entrada.channelSessionId) {
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
    return { consumed: true, result: null };
  }

  if (!comando || !phone || !entrada.externalId) {
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
    if (entrada.direction === "inbound" && phone && entrada.externalId &&
        /^(RESPONDER|PERGUNTAR)(?:\s|$)/i.test(entrada.texto?.trim() ?? "")) {
      await enviarConfirmacao(admin, entrada, config, "malformed");
    }
    return {
      consumed: true,
      result: entrada.direction === "inbound" && /^(RESPONDER|PERGUNTAR)(?:\s|$)/i.test(entrada.texto?.trim() ?? "")
        ? "malformed"
        : null,
    };
  }

  let data: unknown;
  let error: { message: string } | null;
  try {
    const resposta = await admin.rpc("fn_responder_caso_por_whatsapp" as never, {
      p_org: entrada.organizationId,
      p_case: comando.caseId,
      p_session: entrada.channelSessionId,
      p_phone_variants: phoneLookupVariants(phone),
      p_action: comando.action,
      p_body: comando.body,
      p_message_key: `${entrada.channelSessionId}:${entrada.externalId}`,
    } as never);
    data = resposta.data;
    error = resposta.error;
  } catch (err) {
    data = null;
    error = { message: err instanceof Error ? err.message : String(err) };
  }
  if (error) {
    logger.warn("[case-reply-whatsapp] RPC falhou; ingestão segue e a mensagem interna não vira conversa", {
      organizationId: entrada.organizationId,
      channelSessionId: entrada.channelSessionId,
      causa: error.message,
    });
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
    return { consumed: true, result: null };
  }

  const resultado = typeof data === "string" ? data : null;
  if (resultado === "accepted") {
    // Sem usuário: quem respondeu não tem login no CRM. A origem vai no metadata.
    await audit({
      action: "ai.case_replied",
      actorUserId: null,
      organizationId: entrada.organizationId,
      resourceType: "agent_case",
      resourceId: comando.caseId,
      metadata: {
        case_action: comando.action,
        source: "whatsapp",
        channel_session_id: entrada.channelSessionId,
      },
    });
    await enviarConfirmacao(admin, entrada, config, "accepted", {
      pergunta: comando.action === "need_lead_info",
      caseId: comando.caseId,
    });
    return { consumed: true, result: "accepted" };
  } else if (resultado === "case_unavailable") {
    await enviarConfirmacao(admin, entrada, config, "unavailable");
    return { consumed: true, result: "unavailable" };
  } else if (resultado !== "duplicate") {
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
  }
  return { consumed: true, result: resultado === "duplicate" ? "duplicate" : null };
}

async function enviarConfirmacao(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    identidade: ChatIdentidade;
  },
  config: { destino: string | null },
  tipo: "accepted" | "unavailable" | "malformed",
  detalhe?: { pergunta?: boolean; caseId?: string },
): Promise<void> {
  try {
    const [{ criarTransporteDoAviso }, { criarPacingDoCanal }] = await Promise.all([
      import("@/lib/escalacao/aviso-ao-suporte.handler"),
      import("@/lib/agent-engine/pacing/ledger-supabase"),
    ]);
    const telefone = config.destino;
    if (!telefone) return;
    const transporte = await criarTransporteDoAviso(admin as never);
    const agora = new Date();
    const canal = {
      id: entrada.channelSessionId,
      status: "WORKING",
      archived_at: null,
      aceitaMensagemLivre: true,
    } as Parameters<Awaited<ReturnType<typeof criarTransporteDoAviso>>["configurado"]>[1];
    if (!(await transporte.configurado(entrada.organizationId, canal))) return;
    const destino = await transporte.resolveDestino(
      entrada.organizationId,
      canal,
      telefone,
    );
    if (!destino) return;
    const pacing = await criarPacingDoCanal(admin);
    const decisao = await pacing.decide(entrada.organizationId, entrada.channelSessionId, agora);
    if (!decisao.liberado) return;
    const { data: idiomaData } = await admin
      .from("organizations")
      .select("locale")
      .eq("id", entrada.organizationId)
      .maybeSingle();
    const idioma = normalizarIdioma((idiomaData as { locale?: string | null } | null)?.locale ?? null);
    // Contexto só depois do pacing liberar: a leitura é enfeite da confirmação,
    // e não se paga banco por mensagem que não vai sair.
    const contexto = detalhe?.caseId
      ? await lerContextoDoCaso(admin, {
          organizationId: entrada.organizationId,
          caseId: detalhe.caseId,
        })
      : null;
    // `accepted` leva o contexto do caso (cliente e assunto) para a pessoa
    // reconhecer o que foi registrado; sem contexto legível, a frase genérica.
    const body = fraseDaConfirmacao({
      tipo,
      pergunta: detalhe?.pergunta ?? false,
      idioma,
      contexto,
    });
    await transporte.envia(entrada.organizationId, canal, destino, body);
    await pacing.registraEnvio(entrada.organizationId, entrada.channelSessionId, agora);
  } catch (err) {
    logger.warn("[case-reply-whatsapp] não foi possível enviar confirmação", {
      organizationId: entrada.organizationId,
      channelSessionId: entrada.channelSessionId,
      causa: err instanceof Error ? err.message : String(err),
    });
  }
}
