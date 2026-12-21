/**
 * O AVISO AO ATENDENTE NÃO ENTRA NO CHAT (D-261).
 *
 * A ação "Avisar atendente no WhatsApp" manda, pela conexão da empresa, uma
 * mensagem com o nome e o telefone do lead ao WhatsApp da atendente. Sem este
 * corte ela voltava pela ingestão nas duas pontas:
 *
 *   · na conexão que ENVIOU (canal por QR), como eco `fromMe` — o envio direto
 *     não grava linha em `messages`, então o dedup de eco não o reconhece;
 *   · na conexão da ATENDENTE, como mensagem recebida.
 *
 * Nos dois casos virava contato, conversa e uma linha em `messages` com dado do
 * lead que a anonimização dele (`fn_lgpd_cascade_redact_contact`) não alcança,
 * porque a linha pertence a OUTRO contato (a atendente ou o número da empresa).
 *
 * ## Como o aviso é reconhecido
 *
 * O envio registra impressões (sha256) em `automacao_avisos_enviados`; nada de
 * telefone nem de texto é gravado. A ingestão pergunta por elas ANTES de criar o
 * contato. Duas impressões, porque nenhuma sozinha cobre tudo:
 *
 *   · **id da mensagem no WhatsApp** — gravado logo DEPOIS do envio. O id que a
 *     plataforma devolve não é a mesma string nas duas pontas (uma ponte de QR compõe
 *     `true_<chat>_<id>`, a outra pode prefixar o dono com `:`, e o wamid da
 *     Meta embute o telefone da outra ponta em base64), mas todos carregam o
 *     MESMO id da mensagem no protocolo do WhatsApp (`key.id`), que é igual no
 *     aparelho que envia e no que recebe. `chaveDaMensagemNoWhatsapp` reduz
 *     cada formato a ele.
 *   · **conteúdo** — destino + texto, gravado ANTES do envio. Cobre o que o id
 *     não cobre: o eco que chega antes de o envio devolver o id, e o envio sem
 *     confirmação (prazo estourado), que pode ter saído sem id nenhum. Só no
 *     aviso em texto: o modelo aprovado chega renderizado pela plataforma.
 *     Trava estreita para não engolir mensagem de cliente: o texto tem de ser
 *     IGUAL ao aviso, endereçado ao número que foi o destino, dentro de
 *     `JANELA_DO_CONTEUDO_MS` — e, na saída (eco), pela MESMA conexão que
 *     enviou.
 *
 * Nenhuma das duas depende do REMETENTE: o caso do remetente que chega só como
 * `@lid`, sem telefone, fica coberto (a trava "conexão da empresa não vira
 * negócio" depende do telefone e não age ali).
 *
 * ## Falha de leitura NÃO descarta
 *
 * Mesma decisão de `lib/escalacao/numero-interno-de-aviso.ts`: na dúvida a
 * mensagem entra. A que passa indevidamente é o mundo de antes deste corte; a
 * descartada some para sempre.
 *
 * ⚠️ Service role: a organização vem da SESSÃO que recebeu o webhook (quem
 * chama), nunca do corpo. Log sem telefone e sem corpo.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { logger } from "@/lib/logger";

export const TABELA_DOS_AVISOS = "automacao_avisos_enviados";
/** Quanto o registro vive: a entrega chega em segundos ou minutos. */
export const RETENCAO_DOS_AVISOS_MS = 2 * 24 * 60 * 60 * 1000;
/** A impressão de conteúdo vale só nesta janela depois do envio. */
export const JANELA_DO_CONTEUDO_MS = 15 * 60 * 1000;

const resumo = (texto: string) => createHash("sha256").update(texto).digest("hex");

/**
 * O id da mensagem no protocolo do WhatsApp (`key.id`), a partir do id que o
 * provedor entregou. `null` quando não há o que extrair.
 *
 *   wamid (Meta) — base64 de uma estrutura com o telefone da outra ponta e o id;
 *                  o id é o ÚLTIMO texto (`0x18 <tamanho> <bytes>`) dela.
 *   ponte de QR A — `{fromMe}_{chat}_{id}` ou só `{id}`: a cauda depois do `_`.
 *   ponte de QR B — `messageid` cru, ou `{dono}:{id}`: a cauda depois do `:`.
 */
export function chaveDaMensagemNoWhatsapp(externalId: string | null | undefined): string | null {
  const bruto = (externalId ?? "").trim();
  if (!bruto) return null;
  if (bruto.startsWith("wamid.")) return idDentroDoWamid(bruto.slice("wamid.".length));
  const semChat = bruto.slice(bruto.lastIndexOf("_") + 1);
  const semDono = semChat.slice(semChat.lastIndexOf(":") + 1);
  return /^[0-9A-Za-z]{6,64}$/.test(semDono) ? semDono.toUpperCase() : null;
}

function idDentroDoWamid(base64: string): string | null {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(base64, "base64");
  } catch {
    return null;
  }
  let ultimo: string | null = null;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] !== 0x18) continue;
    const tamanho = bytes[i + 1] ?? 0;
    const fim = i + 2 + tamanho;
    if (tamanho < 6 || fim > bytes.length) continue;
    const texto = bytes.subarray(i + 2, fim).toString("latin1");
    if (/^[0-9A-Za-z]+$/.test(texto)) {
      ultimo = texto;
      i = fim - 1;
    }
  }
  // O primeiro texto é o telefone (só dígitos); um wamid sem o segundo não serve.
  return ultimo && !/^\d+$/.test(ultimo) ? ultimo.toUpperCase() : null;
}

/** Impressão do id. `null` quando o id não tem a chave do WhatsApp. */
export function impressaoDoId(externalId: string | null | undefined): string | null {
  const chave = chaveDaMensagemNoWhatsapp(externalId);
  return chave ? resumo(`id:${chave}`) : null;
}

function textoNormalizado(texto: string): string {
  return texto.replace(/\r\n?/g, "\n").trim();
}

/**
 * Impressões do conteúdo: uma por grafia do número (com e sem o nono dígito),
 * para o destino cadastrado de um jeito e a conexão gravada do outro casarem.
 */
export function impressoesDoConteudo(telefone: string | null | undefined, texto: string | null | undefined): string[] {
  const corpo = textoNormalizado(texto ?? "");
  if (!corpo || !telefone) return [];
  return phoneLookupVariants(telefone).map((v) => resumo(`conteudo:${v.replace(/\D/g, "")}|${corpo}`));
}

type Admin = Pick<SupabaseClient, "from">;

async function gravar(
  admin: Admin,
  linhas: Array<{ organization_id: string; channel_session_id: string; impressao: string; tipo: "id" | "conteudo" }>,
  agora: Date,
): Promise<void> {
  if (linhas.length === 0) return;
  try {
    // `upsert`: o mesmo texto ao mesmo número de novo renova a janela.
    const { error } = await admin
      .from("automacao_avisos_enviados")
      .upsert(linhas.map((l) => ({ ...l, created_at: agora.toISOString() })), {
        onConflict: "organization_id,impressao",
      });
    if (error) {
      logger.warn("automacao: aviso não registrado para a ingestão", {
        organization_id: linhas[0]?.organization_id,
        codigo: error.code,
      });
    }
  } catch {
    // Best-effort: o envio não depende disto.
  }
}

/** Antes do envio em TEXTO: a impressão do conteúdo. Poda o vencido da organização. */
export async function registrarConteudoDoAviso(
  admin: Admin,
  input: { organizationId: string; channelSessionId: string; telefone: string; texto: string },
  agora = new Date(),
): Promise<void> {
  const linhas = impressoesDoConteudo(input.telefone, input.texto).map((impressao) => ({
    organization_id: input.organizationId,
    channel_session_id: input.channelSessionId,
    impressao,
    tipo: "conteudo" as const,
  }));
  await gravar(admin, linhas, agora);
  try {
    await admin
      .from("automacao_avisos_enviados")
      .delete()
      .eq("organization_id", input.organizationId)
      .lt("created_at", new Date(agora.getTime() - RETENCAO_DOS_AVISOS_MS).toISOString());
  } catch {
    // Poda é melhor esforço: o filtro de janela da leitura já ignora o vencido.
  }
}

/** Depois do envio: a impressão do id que a plataforma devolveu. */
export async function registrarIdDoAviso(
  admin: Admin,
  input: { organizationId: string; channelSessionId: string; externalId: string | null },
  agora = new Date(),
): Promise<void> {
  const impressao = impressaoDoId(input.externalId);
  if (!impressao) return;
  await gravar(
    admin,
    [{ organization_id: input.organizationId, channel_session_id: input.channelSessionId, impressao, tipo: "id" }],
    agora,
  );
}

export interface MensagemNaIngestao {
  organizationId: string;
  /** A conexão que recebeu o webhook. */
  channelSessionId: string;
  direction: "inbound" | "outbound";
  externalId: string | null | undefined;
  texto: string | null | undefined;
  /**
   * O número que foi o DESTINO do aviso: na saída (eco), o do chat; na entrada,
   * o da própria conexão — quando ausente, é lido de `channel_sessions`.
   */
  telefoneDoDestino?: string | null;
}

/**
 * A mensagem é um aviso desta organização ao atendente? Nunca lança; falha de
 * leitura responde `false` (a mensagem entra).
 */
export async function ehAvisoAoAtendente(
  admin: Admin,
  m: MensagemNaIngestao,
  agora = new Date(),
): Promise<boolean> {
  try {
    const doId = impressaoDoId(m.externalId);
    let destino = m.telefoneDoDestino ?? null;
    const temTexto = textoNormalizado(m.texto ?? "").length > 0;
    if (!destino && temTexto && m.direction === "inbound") {
      const { data, error } = await admin
        .from("channel_sessions")
        .select("phone_number")
        .eq("organization_id", m.organizationId)
        .eq("id", m.channelSessionId)
        .maybeSingle();
      if (!error) destino = (data as { phone_number: string | null } | null)?.phone_number ?? null;
    }
    const doConteudo = impressoesDoConteudo(destino, m.texto);
    const procuradas = [...(doId ? [doId] : []), ...doConteudo];
    if (procuradas.length === 0) return false;

    const { data, error } = await admin
      .from("automacao_avisos_enviados")
      .select("impressao, tipo, created_at, channel_session_id")
      .eq("organization_id", m.organizationId)
      .in("impressao", procuradas)
      .gte("created_at", new Date(agora.getTime() - RETENCAO_DOS_AVISOS_MS).toISOString());
    if (error) {
      logger.warn("automacao: leitura dos avisos enviados falhou; a mensagem entra", {
        organization_id: m.organizationId,
        codigo: error.code,
      });
      return false;
    }
    const linhas = (data ?? []) as Array<{
      impressao: string;
      tipo: string;
      created_at: string;
      channel_session_id: string | null;
    }>;
    const casou = linhas.some((l) => {
      if (l.impressao === doId && l.tipo === "id") return true;
      if (l.tipo !== "conteudo" || !doConteudo.includes(l.impressao)) return false;
      // O eco só existe na conexão que ENVIOU: o mesmo texto ao mesmo número por
      // outra conexão da empresa é uma pessoa da equipe escrevendo, e entra.
      if (m.direction === "outbound" && l.channel_session_id !== m.channelSessionId) return false;
      const quando = Date.parse(l.created_at);
      return Number.isFinite(quando) && agora.getTime() - quando <= JANELA_DO_CONTEUDO_MS;
    });
    if (casou) {
      logger.info("[ingest] aviso da automação ao atendente não entra no chat", {
        organizationId: m.organizationId,
        sessionId: m.channelSessionId,
        direction: m.direction,
      });
    }
    return casou;
  } catch {
    return false;
  }
}
