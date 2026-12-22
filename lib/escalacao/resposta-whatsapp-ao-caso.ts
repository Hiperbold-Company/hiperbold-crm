/** Resposta do número interno ao caso da IA, sem criar contato/conversa. */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { checkRateLimit, devolverRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { hashDaColuna } from "@/lib/api/idempotency";
import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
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
import { lancarFalhaDeIngestao, type ErroDoBanco } from "@/lib/channels/falha-da-ingestao";
import { fraseDaConfirmacao, lerContextoDoCaso, type TipoDeConfirmacao } from "./confirmacao-do-comando";
import { codigoCurtoDoCaso } from "./codigo-curto-do-caso";

const RESPOSTA = /^(RESPONDER|PERGUNTAR)\s+([0-9a-f-]{36})\s+([\s\S]+)$/i;
const CasoId = z.string().uuid();

/**
 * O verbo, o código que o aviso mostra e o texto. O `#` é OBRIGATÓRIO: sem ele,
 * "Responder cada item da lista", de um membro que também é cliente, seria
 * comando (`cada` são quatro letras hexadecimais).
 */
const COMANDO_COM_CODIGO = /^(RESPONDER|PERGUNTAR)\s+#([0-9a-f]{4})\s+([\s\S]+)$/i;

/** "Parece comando": o verbo sozinho, com `#código` ou com id. Estreito pelo mesmo motivo. */
const TENTATIVA_DE_COMANDO =
  /^(RESPONDER|PERGUNTAR)(\s*$|\s+#[0-9a-f]{4}(\s|$)|\s+[0-9a-f]{8}-)/i;

/**
 * Tentativas de código SEM caso por número e janela. São 65 mil códigos: sem teto,
 * quem tem o número dos avisos varreria todos até acertar um caso aberto. Só conta
 * o que errou — acerto, reentrega e banco fora devolvem a vaga.
 */
export const TENTATIVAS_DE_CODIGO = 10;
const JANELA_DAS_TENTATIVAS_SEG = 10 * 60;

/**
 * De quantas entregas recentes do número o código é procurado: o comando
 * responde a um aviso recente, e sessenta cobrem semanas de um número movimentado.
 */
const ENTREGAS_NA_JANELA = 60;

export type ResultadoDeRespostaWhatsApp = "accepted" | "duplicate" | "unavailable" | "malformed" | "rate_limited" | null;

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

const opaco = (valor: string): string => createHash("sha256").update(valor).digest("hex").slice(0, 32);

const comoErroDoBanco = (err: unknown): ErroDoBanco => ({
  message: err instanceof Error ? err.message : String(err),
});

/** `ja_respondido`: o código é de caso avisado a este número, e nenhum espera a equipe. */
type CasoDoCodigo = ComandoDeRespostaDoSuporte | "ja_respondido" | null;

/**
 * O caso pelo código: sai das entregas que de fato chegaram a ESTE número, nesta
 * conexão e nesta organização. Quem espera a equipe tem preferência; código de
 * ninguém, ou de dois casos esperando (quatro caracteres colidem), não resolve:
 * escolher seria responder o caso errado.
 *
 * LANÇA quando o banco falha: "não consegui perguntar" não é "código errado".
 */
async function comandoPeloCodigo(
  admin: SupabaseClient,
  entrada: { organizationId: string; channelSessionId: string; phone: string },
  m: RegExpExecArray,
): Promise<CasoDoCodigo> {
  const body = m[3]!.trim();
  if (body.length === 0 || body.length > 4000) return null;
  const codigo = `#${m[2]!.toUpperCase()}`;
  const entregas = await lerDoBanco("caso_pelo_codigo.entregas", () =>
    admin
      .from("entregas_de_aviso_de_caso")
      .select("case_id")
      .eq("organization_id", entrada.organizationId)
      .eq("channel_session_id", entrada.channelSessionId)
      .eq("status", "enviado")
      .in("destino", phoneLookupVariants(entrada.phone))
      .order("created_at", { ascending: false })
      .limit(ENTREGAS_NA_JANELA),
  );
  const casos = [
    ...new Set(
      (entregas as Array<{ case_id: string }>)
        .map((linha) => linha.case_id)
        .filter((id) => codigoCurtoDoCaso(id) === codigo),
    ),
  ];
  if (casos.length === 0) return null;
  const abertos = await lerDoBanco("caso_pelo_codigo.casos", () =>
    admin
      .from("agent_cases")
      .select("id")
      .eq("organization_id", entrada.organizationId)
      .eq("status", "awaiting_human")
      .in("id", casos),
  );
  const esperando = (abertos as Array<{ id: string }>).map((linha) => linha.id);
  // Nenhum esperando e só um caso: segue para a RPC, que distingue a reentrega de
  // um comando já aceito (`duplicate`) de um caso já respondido.
  const candidatos = esperando.length > 0 ? esperando : casos;
  if (candidatos.length !== 1) return esperando.length > 0 ? null : "ja_respondido";
  return {
    caseId: candidatos[0]!,
    action: m[1]!.toUpperCase() === "PERGUNTAR" ? "need_lead_info" : "resolved",
    body,
  };
}

/** A lista, ou a falha de ingestão com a natureza do erro (passageira ou definitiva). */
async function lerDoBanco(
  etapa: string,
  consulta: () => PromiseLike<{ data: unknown; error: ErroDoBanco | null }>,
): Promise<unknown[]> {
  let resposta: { data: unknown; error: ErroDoBanco | null };
  try {
    resposta = await consulta();
  } catch (err) {
    resposta = { data: null, error: comoErroDoBanco(err) };
  }
  if (resposta.error) lancarFalhaDeIngestao(etapa, resposta.error);
  return Array.isArray(resposta.data) ? resposta.data : [];
}

/**
 * Intercepta apenas mensagens do telefone que recebeu avisos. Todo o resto
 * segue pelo ingestor normal. O RPC valida canal, destino e entrega do caso na
 * mesma transação em que grava a resposta e enfileira a retomada da IA.
 *
 * LANÇA `FalhaTransitoriaDeIngestao`/`FalhaPermanenteDeIngestao` quando o banco
 * falha num comando: quem chama pede a reentrega (ou arquiva), e a resposta da
 * equipe não some. A reentrega é segura: a RPC reconhece a mesma mensagem.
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

  // Comando só existe com o aviso e a resposta ligados, na conexão que envia os
  // avisos. Fora disso "Responder" de um membro que também é cliente segue como
  // mensagem dele.
  const aceitaComando =
    config.avisoLigado === true &&
    config.respostaWhatsappHabilitada === true &&
    config.sessaoId === entrada.channelSessionId;
  const texto = entrada.direction === "inbound" && aceitaComando ? (entrada.texto?.trim() ?? "") : "";
  const tentativaDeComando = TENTATIVA_DE_COMANDO.test(texto);

  // O id completo manda (avisos já entregues o trazem); sem ele, o código.
  let comando = parseComandoDeRespostaDoSuporte(texto);
  const comCodigo = !comando && phone && entrada.externalId ? COMANDO_COM_CODIGO.exec(texto) : null;
  if (comCodigo && phone) {
    // O bucket não leva o telefone: ele vai para o log quando o Redis falha.
    const balde = `caso-wa-codigo:${entrada.organizationId}:${opaco(canonicalPhoneBR(phone))}`;
    const vaga = await checkRateLimit(balde, TENTATIVAS_DE_CODIGO, JANELA_DAS_TENTATIVAS_SEG);
    if (!vaga.allowed) {
      logger.warn("[case-reply-whatsapp] tentativas de código acima do limite", {
        organizationId: entrada.organizationId,
        channelSessionId: entrada.channelSessionId,
      });
      // Uma vez por janela: quem varre não ganha uma resposta por tentativa.
      if (vaga.count === TENTATIVAS_DE_CODIGO + 1) {
        await enviarConfirmacao(admin, entrada, config, "rate_limited");
      }
      return { consumed: true, result: "rate_limited" };
    }
    const devolver = () => devolverRateLimit(balde, JANELA_DAS_TENTATIVAS_SEG, vaga.window_start);
    let caso: CasoDoCodigo;
    try {
      caso = await comandoPeloCodigo(
        admin,
        { organizationId: entrada.organizationId, channelSessionId: entrada.channelSessionId, phone },
        comCodigo,
      );
    } catch (err) {
      await devolver();
      throw err;
    }
    if (caso === null || caso === "ja_respondido") {
      if (caso === null) {
        await registrarMensagemIgnorada(admin, entrada.organizationId, {
          direction: entrada.direction,
          sessionId: entrada.channelSessionId,
        });
      }
      const tipo = caso === null ? "malformed" : "unavailable";
      const { repetida } = await enviarConfirmacao(admin, entrada, config, tipo);
      if (repetida) await devolver();
      return { consumed: true, result: tipo };
    }
    await devolver();
    comando = caso;
  }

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
  if (!aceitaComando) {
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
  let error: ErroDoBanco | null;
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
    error = comoErroDoBanco(err);
  }
  // LANÇA nos dois casos: a passageira pede a reentrega, e o RPC não registra a mesma
  // mensagem duas vezes (`p_message_key`); a definitiva fica arquivada como erro.
  // Consumir aqui perderia a resposta da equipe em silêncio.
  if (error) {
    logger.warn("[case-reply-whatsapp] RPC falhou; o webhook decide entre reentrega e arquivo", {
      organizationId: entrada.organizationId,
      channelSessionId: entrada.channelSessionId,
      causa: error.message,
    });
    lancarFalhaDeIngestao("fn_responder_caso_por_whatsapp", error);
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

/**
 * Uma resposta por mensagem recebida, gravada ANTES do envio no recibo único do
 * banco: a reentrega do webhook (outra réplica, depois de um restart) não repete a
 * frase, e um envio que falhou no meio não sai em dobro.
 *
 * A chave é um hash: o id da mensagem de alguns canais contém o telefone.
 */
async function reservarConfirmacao(
  admin: SupabaseClient,
  entrada: { organizationId: string; channelSessionId: string; externalId: string },
): Promise<boolean> {
  const hash = createHash("sha256")
    .update(`${entrada.channelSessionId}:${entrada.externalId}`)
    .digest("hex");
  const { error } = await admin.from("idempotency_keys").insert({
    organization_id: entrada.organizationId,
    key: hash,
    endpoint: "whatsapp:confirmacao-do-comando-de-caso",
    request_hash: hashDaColuna(hash),
    status_code: 200,
    response_body: {},
  } as never);
  if (!error) return true;
  if (error.code === "23505") return false;
  throw new Error(`recibo da confirmação não gravado: ${error.message}`);
}

async function enviarConfirmacao(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    identidade: ChatIdentidade;
    externalId: string;
  },
  config: { destino: string | null },
  tipo: TipoDeConfirmacao,
  detalhe?: { pergunta?: boolean; caseId?: string },
): Promise<{ repetida: boolean }> {
  try {
    if (!(await reservarConfirmacao(admin, entrada))) return { repetida: true };
    const [{ criarTransporteDoAviso }, { criarPacingDoCanal }] = await Promise.all([
      import("@/lib/escalacao/aviso-ao-suporte.handler"),
      import("@/lib/agent-engine/pacing/ledger-supabase"),
    ]);
    const telefone = config.destino;
    if (!telefone) return { repetida: false };
    const transporte = await criarTransporteDoAviso(admin as never);
    const agora = new Date();
    const canal = {
      id: entrada.channelSessionId,
      status: "WORKING",
      archived_at: null,
      aceitaMensagemLivre: true,
    } as Parameters<Awaited<ReturnType<typeof criarTransporteDoAviso>>["configurado"]>[1];
    if (!(await transporte.configurado(entrada.organizationId, canal))) return { repetida: false };
    const destino = await transporte.resolveDestino(
      entrada.organizationId,
      canal,
      telefone,
    );
    if (!destino) return { repetida: false };
    const pacing = await criarPacingDoCanal(admin);
    const decisao = await pacing.decide(entrada.organizationId, entrada.channelSessionId, agora);
    if (!decisao.liberado) return { repetida: false };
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
  return { repetida: false };
}
