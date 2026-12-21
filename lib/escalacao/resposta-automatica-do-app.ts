/**
 * RESPOSTA AUTOMÁTICA DO APP — a "mensagem de saudação" (ou de ausência) do
 * WhatsApp Business não é uma pessoa atendendo.
 *
 * ## O defeito
 *
 * O número que está no CRM e também no app do celular responde sozinho, cerca de
 * 1 s depois da primeira mensagem do lead. O canal entrega essa resposta como
 * saída feita fora do CRM, igual à fala de uma pessoa, e
 * `pausarIaPorAtendimentoManual` calava a IA por 60 min: o lead de anúncio
 * recebia a saudação e mais nada.
 *
 * ## A regra
 *
 * O canal não marca a saudação, então o que a denuncia é o TEMPO. É automática a
 * saída de TEXTO que sai até 5 s depois de o cliente COMEÇAR a falar: a conversa
 * estava parada há 10 min e a mensagem que a retomou tem no máximo 5 s.
 *
 * Por que o começo da fala, e não só "a última mensagem tem até 5 s": uma pessoa
 * digitando a resposta da 1ª mensagem aperta enviar 2 s depois de o cliente
 * mandar a 2ª. Medir só a última chamaria essa pessoa de robô e a IA falaria por
 * cima dela. Contra o começo da fala, ela teria de ler, digitar e enviar em 5 s.
 *
 * Os dois instantes são os do PROVEDOR (`sent_at`), nunca o relógio do processo
 * nem a hora da gravação: a entrega do webhook atrasa por conta própria.
 *
 * Atendimento em curso não tem saudação: se uma PESSOA falou nesta conversa nas
 * últimas 24 h, a saída é dela. É o atendente com a conversa aberta que responde
 * "Combinado!" em 3 s quando o cliente volta.
 *
 * Na dúvida (mídia, instante ilegível, leitura que falhou, entrada que não
 * apareceu) a resposta é `false`, que é o comportamento de sempre: pausa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** Quanto depois do começo da fala do cliente a resposta ainda é do app. */
export const JANELA_DA_RESPOSTA_AUTOMATICA_MS = 5_000;

/** Conversa sem mensagem do cliente por este tempo estava parada: a próxima é um começo. */
export const PAUSA_QUE_SEPARA_AS_FALAS_MS = 10 * 60_000;

/** Pessoa que falou há menos que isto ainda está atendendo: a saída rápida é dela. */
export const ATENDIMENTO_EM_CURSO_MS = 24 * 60 * 60_000;

/** `messages.sent_via` de gente: a tela, o CRM e o celular conectado. */
const SENT_VIA_DE_GENTE = ["user", "crm", "external_device"];

/** Chave de `messages.metadata` que marca a saída como resposta automática do app. */
export const CHAVE_RESPOSTA_AUTOMATICA = "resposta_automatica_do_app";

/** A linha gravada é uma resposta automática do app? */
export function ehMarcadaComoRespostaAutomatica(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  return metadata?.[CHAVE_RESPOSTA_AUTOMATICA] === true;
}

/**
 * Das linhas, as que NÃO são resposta automática do app, na mesma ordem. É a
 * forma TS de "a saudação não conta como resposta" para as consultas do
 * PostgREST: lá, `.neq` na chave do jsonb descartaria a linha SEM a chave (NULL
 * no SQL), que é toda fala de gente.
 */
export function semRespostasAutomaticas<T extends { metadata?: Record<string, unknown> | null }>(
  linhas: readonly T[],
): T[] {
  return linhas.filter((l) => !ehMarcadaComoRespostaAutomatica(l.metadata));
}

/**
 * Quantas saídas a mais ler quando a consulta quer "a última resposta de gente"
 * e a saudação pode estar na frente. A saudação só nasce numa conversa sem
 * pessoa falando nas últimas 24 h, depois de 10 min sem o cliente escrever:
 * enfileirar mais que isto em cima da resposta de gente não acontece.
 */
export const FOLGA_PARA_PULAR_RESPOSTAS_AUTOMATICAS = 20;

/**
 * Predicado SQL "esta saída NÃO é resposta automática do app", para as consultas
 * que perguntam se o cliente já foi respondido. `alias` é o da tabela `messages`,
 * escrito no código, nunca vindo de fora.
 */
export function sqlNaoEhRespostaAutomatica(alias: string): string {
  return `coalesce(${alias}.metadata->>'${CHAVE_RESPOSTA_AUTOMATICA}', '') <> 'true'`;
}

/**
 * A regra, pura. `inicioDaFalaEm` é a mensagem recebida mais ANTIGA dos 10 min
 * anteriores à saída (até o próprio instante dela, inclusive).
 */
export function ehRespostaAutomaticaDoApp(fatos: {
  tipo: string;
  enviadaEm: Date;
  inicioDaFalaEm: string | null | undefined;
}): boolean {
  if (fatos.tipo !== "text" || !fatos.inicioDaFalaEm) return false;
  const saida = fatos.enviadaEm.getTime();
  const entrada = Date.parse(fatos.inicioDaFalaEm);
  // `> 0`: webhook sem carimbo vira 1970 no parser, e dois carimbos ausentes
  // pareceriam simultâneos.
  if (!(saida > 0) || !(entrada > 0)) return false;
  const atraso = saida - entrada;
  return atraso >= 0 && atraso <= JANELA_DA_RESPOSTA_AUTOMATICA_MS;
}

/** Até que idade a saída ainda pode ter chegado ANTES da mensagem que a provocou. */
const SAIDA_RECENTE_MS = 10_000;

export interface SaidaForaDoCrm {
  organizationId: string;
  conversationId: string;
  tipo: string;
  /** Instante do provedor. `null` = o canal não informou. */
  enviadaEm: Date | null;
  /**
   * Canal em que a entrada e o eco chegam em webhooks simultâneos: sem entrada
   * nenhuma na janela, espera este tempo e lê UMA vez mais antes de concluir.
   * Só para saída recém-enviada — nas outras a entrada já teria chegado.
   */
  relerDepoisDeMs?: number;
  /** Injetado pelo teste. */
  esperar?: (ms: number) => Promise<void>;
}

/** Lê o começo da fala do cliente e aplica a regra. Nunca lança. */
export async function saidaEhRespostaAutomaticaDoApp(
  admin: SupabaseClient,
  saida: SaidaForaDoCrm,
): Promise<boolean> {
  const enviadaEm = saida.enviadaEm;
  if (saida.tipo !== "text" || enviadaEm === null || !(enviadaEm.getTime() > 0)) return false;

  const inicioDaFala = async (): Promise<string | null> => {
    const { data, error } = await admin
      .from("messages")
      .select("sent_at")
      .eq("organization_id", saida.organizationId)
      .eq("conversation_id", saida.conversationId)
      .eq("direction", "inbound")
      .gte("sent_at", new Date(enviadaEm.getTime() - PAUSA_QUE_SEPARA_AS_FALAS_MS).toISOString())
      .lte("sent_at", enviadaEm.toISOString())
      .order("sent_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as { sent_at?: string | null } | null)?.sent_at ?? null;
  };

  const pessoaAtendendo = async (): Promise<boolean> => {
    const { data, error } = await admin
      .from("messages")
      .select("metadata")
      .eq("organization_id", saida.organizationId)
      .eq("conversation_id", saida.conversationId)
      .eq("direction", "outbound")
      .in("sent_via", SENT_VIA_DE_GENTE)
      .gte("sent_at", new Date(enviadaEm.getTime() - ATENDIMENTO_EM_CURSO_MS).toISOString())
      .lte("sent_at", enviadaEm.toISOString())
      .order("sent_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(error.message);
    return ((data ?? []) as { metadata: Record<string, unknown> | null }[]).some(
      (m) => !ehMarcadaComoRespostaAutomatica(m.metadata),
    );
  };

  try {
    let inicioDaFalaEm = await inicioDaFala();
    if (
      inicioDaFalaEm === null &&
      saida.relerDepoisDeMs &&
      // O relógio do processo só decide se vale ESPERAR; a regra não o usa. `abs`:
      // com o relógio atrasado, toda saída pareceria recente.
      Math.abs(Date.now() - enviadaEm.getTime()) < SAIDA_RECENTE_MS
    ) {
      await (saida.esperar ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(
        saida.relerDepoisDeMs,
      );
      inicioDaFalaEm = await inicioDaFala();
    }
    if (!ehRespostaAutomaticaDoApp({ tipo: saida.tipo, enviadaEm, inicioDaFalaEm })) return false;
    return !(await pessoaAtendendo());
  } catch (err) {
    logger.warn("[resposta-automatica] leitura da entrada falhou — vale como resposta de pessoa", {
      organization_id: saida.organizationId,
      conversation_id: saida.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "erro",
    });
    return false;
  }
}
