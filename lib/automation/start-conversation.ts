import { beginServiceAtOrigin } from "@/lib/atendimento/origem";
/**
 * Conversa programática p/ automação: acha a conversa aberta do contato na
 * sessão, REABRE a fechada, ou cria uma nova. Distinto da ingestão WAHA (que
 * usa RPCs de identidade) — aqui contato e sessão já são conhecidos.
 *
 * Por que reabrir: o índice uniq_conversations_1to1_per_contact_session é
 * único por (org, contato, sessão) SEM filtro de status — um contato cuja
 * única conversa está closed/archived tornaria o INSERT impossível (23505) e
 * o envio automatizado falharia pra sempre. Reabrir é também o comportamento
 * certo de produto: a conversa É o thread com aquele contato naquele número.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import {
  PROVIDERS_DE_MENSAGEM,
  PROVIDERS_DE_TELEFONE,
  capabilitiesOf,
  type ProviderDeMensagem,
} from "@/lib/channels/capabilities";


/** O que o CHAMADOR sabe sobre o destino e esta porta não pode adivinhar. */
export interface PreferenciaDeSessao {
  /**
   * O destino é um TELEFONE — o número que a pessoa deixou ou o `phone_number`
   * do contato. Só quem resolveu o telefone sabe disso; a organização pode ter
   * Instagram e WhatsApp ao mesmo tempo.
   */
  preferirTelefone?: boolean;
  /**
   * O que sai é TEXTO LIVRE: entre canais do mesmo degrau, vem primeiro o que o
   * aceita a qualquer hora. Só reordena; a data de conexão decide entre iguais.
   */
  preferirTextoLivre?: boolean;
}

/**
 * Os que alcançam um aparelho, para quem usa `escolherSessaoParaEnvio`. A
 * UAZAPI é WhatsApp por QR e falta em `PROVIDERS_DE_TELEFONE`; sem ela, empresa
 * que só tem UAZAPI seria lida como "só canal social".
 */
const ALCANCAM_TELEFONE: readonly ProviderDeMensagem[] = [...PROVIDERS_DE_TELEFONE, "uazapi"];

export interface EscolhaDeSessao {
  id: string | null;
  provider: string | null;
  /** `false` quando pediram telefone e só há canal que não disca número. */
  atendeuOPedido: boolean;
}

/** Provider fora da matriz desta imagem fica por último, nunca é removido. */
function aceitaTextoLivre(provider: string | null | undefined): boolean {
  try {
    return capabilitiesOf(provider as ProviderDeMensagem).freeformOutsideWindow;
  } catch {
    return false;
  }
}

/**
 * Sessão viva da org: WORKING primeiro; senão qualquer uma não arquivada.
 *
 * ─── A PREFERÊNCIA DO CHAMADOR (#3358) ───────────────────────────────────────
 * A regra sozinha escolhe a sessão de MENSAGEM `WORKING` mais ANTIGA da
 * organização. Isso está errado quando o destino é um TELEFONE: numa
 * organização que conectou o Instagram/Facebook antes do WhatsApp — a ordem em
 * que as conexões costumam ser feitas — a escolhida era a social, e a rede
 * social não tem telefone (o contato de lá é outro endereço, e o envio fora da
 * janela de 24h é recusado). O lembrete de tarefa saía pelo Instagram e não
 * chegava.
 *
 * Com `preferirTelefone`, os degraus passam a ser:
 *
 *   telefone WORKING → telefone qualquer → mensagem WORKING → mensagem qualquer
 *
 * A preferência vem ANTES do degrau de vivacidade de propósito: um canal social
 * `WORKING` continua sem alcançar telefone nenhum, então preferi-lo ali não é
 * escolher o melhor dos dois — é escolher o único que não pode funcionar, e
 * quem recebe a falha lê "confira a conexão" sem haver conexão a conferir.
 *
 * Sem sessão de WhatsApp na organização, a cadeia termina na regra de sempre (a
 * de mensagem mais antiga) — a preferência reordena, nunca inventa canal. E
 * quem não passa a opção continua escolhendo exatamente como antes. O `create`
 * de contato já passa (`lib/contacts/conversa-ao-criar.ts`). A conversa
 * compartilhada só cai neste fallback quando chega sem `channel_session_id`
 * (`POST /api/v1/conversations/open-with-contact`), e ali ainda chama sem a
 * opção (continuação do #3358). O MCP exige a sessão de quem chama e nunca
 * chega ao fallback.
 */
export async function sessaoProntaParaEnvio(
  supabase: SupabaseClient,
  organizationId: string,
  preferencia: PreferenciaDeSessao = {},
): Promise<string | null> {
  return (await escolher(supabase, organizationId, preferencia, PROVIDERS_DE_TELEFONE)).id;
}

/** A mesma escolha, dizendo também por qual provider sai e se alcança o destino pedido. */
export function escolherSessaoParaEnvio(
  supabase: SupabaseClient,
  organizationId: string,
  preferencia: PreferenciaDeSessao = {},
): Promise<EscolhaDeSessao> {
  return escolher(supabase, organizationId, preferencia, ALCANCAM_TELEFONE);
}

async function escolher(
  supabase: SupabaseClient,
  organizationId: string,
  preferencia: PreferenciaDeSessao,
  porTelefone: readonly ProviderDeMensagem[],
): Promise<EscolhaDeSessao> {
  const listar = (
    providers: readonly ProviderDeMensagem[],
    soWorking: boolean,
    ignorarArquivadas: boolean,
  ) => {
    let q = supabase
      .from("channel_sessions")
      .select("id, provider")
      .eq("organization_id", organizationId);
    // Voz não manda texto: escolher a linha de chamada aqui faria a automação
    // "enviar" por um canal sem transporte de mensagem (spec 18).
    q = q.in("provider", [...providers]);
    if (soWorking) q = q.eq("status", "WORKING");
    if (ignorarArquivadas) q = q.is(ARCHIVED_AT, null);
    const ordenada = q.order("created_at", { ascending: true });
    // Para preferir texto livre é preciso ver todas as do degrau.
    return preferencia.preferirTextoLivre ? ordenada : ordenada.limit(1);
  };
  const tentar = async (
    providers: readonly ProviderDeMensagem[],
    soWorking: boolean,
  ) => {
    const { data } = await queryTolerantToMissingArchived(
      () => listar(providers, soWorking, true),
      () => listar(providers, soWorking, false),
    );
    const linhas = (data as Array<{ id: string; provider?: string | null }> | null) ?? [];
    // `sort` é estável: dentro de cada grupo, a mais antiga continua primeiro.
    const ordenadas = preferencia.preferirTextoLivre
      ? [...linhas].sort((a, b) => Number(aceitaTextoLivre(b.provider)) - Number(aceitaTextoLivre(a.provider)))
      : linhas;
    return ordenadas[0] ?? null;
  };

  // Sem a preferência a lista tem UMA entrada e os degraus são os mesmos de
  // antes desta issue: WORKING, senão qualquer uma não arquivada.
  const filtros: ReadonlyArray<readonly ProviderDeMensagem[]> = preferencia.preferirTelefone
    ? [porTelefone, PROVIDERS_DE_MENSAGEM]
    : [PROVIDERS_DE_MENSAGEM];

  for (const providers of filtros) {
    for (const soWorking of [true, false]) {
      const escolhida = await tentar(providers, soWorking);
      if (!escolhida) continue;
      const alcancaTelefone = (porTelefone as readonly string[]).includes(escolhida.provider ?? "");
      return {
        id: escolhida.id,
        provider: escolhida.provider ?? null,
        atendeuOPedido: !preferencia.preferirTelefone || alcancaTelefone,
      };
    }
  }
  return { id: null, provider: null, atendeuOPedido: !preferencia.preferirTelefone };
}

export async function ensureConversation(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
  channelSessionId: string,
): Promise<string> {
  return (await beginServiceAtOrigin(admin, organizationId, contactId, channelSessionId)).conversation_id;
}
