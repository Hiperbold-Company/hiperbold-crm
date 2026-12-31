/**
 * QUEM LÊ A CONVERSA SEM SER O AGENTE DO TURNO — a opção "Ler PDF e documentos
 * que o cliente envia" vale por agente (`ai_agent_versions.document_reading_enabled`),
 * mas a extração do texto, o roteador e os classificadores rodam antes de haver
 * um agente, ou sem agente nenhum. Aqui mora a resposta deles.
 *
 *   'le'     — nenhum agente que pode atender a conversa desligou a leitura;
 *   'misto'  — algum desligou, outro não;
 *   'nao_le' — todos desligaram.
 *
 * Dois usos, com direções opostas de propósito:
 *   · quem ENTREGA ao modelo sem agente definido só lê com 'le' (basta um agente
 *     ter desligado para o documento não sair);
 *   · quem EXTRAI o texto só deixa de extrair com 'nao_le' (senão o agente que lê
 *     ficaria sem o texto por causa do outro).
 *
 * A garantia é sempre a entrada do turno (`corpoDaMensagem`, `buildNativeMediaParts`):
 * lá a opção é a do agente que responde. Falha ao ler a política = NÃO LÊ: perder o
 * texto de um PDF numa resposta tem conserto, entregá-lo a quem mandou não ler, não.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Queryable } from '../../queue/queue';
import { logger } from '@/lib/logger';

export type LeituraDeDocumentos = 'le' | 'misto' | 'nao_le';

function interpretar(valor: unknown): LeituraDeDocumentos {
  if (valor === 'le' || valor === 'misto' || valor === 'nao_le') return valor;
  throw new Error('leitura_de_documentos_invalida');
}

/** Pelo pool do motor. Lança quando a leitura falha: cada chamador decide a direção. */
export async function politicaDeDocumentos(
  db: Queryable,
  organizationId: string,
  conversationId: string,
): Promise<LeituraDeDocumentos> {
  const { rows } = await db.query<{ politica: string }>(
    'select public.fn_leitura_de_documentos_da_conversa($1, $2) as politica',
    [organizationId, conversationId],
  );
  return interpretar(rows[0]?.politica);
}

/** A mesma pergunta pelo client de serviço (workers e rotas). */
export async function politicaDeDocumentosPeloServico(
  admin: Pick<SupabaseClient, 'rpc'>,
  organizationId: string,
  conversationId: string,
): Promise<LeituraDeDocumentos> {
  const { data, error } = await admin.rpc('fn_leitura_de_documentos_da_conversa', {
    p_organization_id: organizationId,
    p_conversation_id: conversationId,
  });
  if (error) throw new Error(`leitura_de_documentos: ${error.message}`);
  return interpretar(data);
}

/** O `lerDocumentos` de `getLeadContext` para quem lê a conversa sem agente definido. */
export function documentosSemAgente(db: Queryable, organizationId: string) {
  return (conversationId: string): Promise<boolean> =>
    leitorSemAgenteLeDocumentos(() => politicaDeDocumentos(db, organizationId, conversationId), organizationId);
}

/** A opção da versão PUBLICADA de um agente, pelo client de serviço. Falha ou agente sem versão = não lê. */
export async function agenteLeDocumentos(
  admin: Pick<SupabaseClient, 'from'>,
  organizationId: string,
  agentId: string,
): Promise<boolean> {
  try {
    const { data: agente } = await admin
      .from('ai_agents')
      .select('published_version_id')
      .eq('organization_id', organizationId)
      .eq('id', agentId)
      .maybeSingle();
    const versao = (agente as { published_version_id?: string | null } | null)?.published_version_id;
    if (!versao) return false;
    const { data } = await admin
      .from('ai_agent_versions')
      .select('document_reading_enabled')
      .eq('organization_id', organizationId)
      .eq('id', versao)
      .maybeSingle();
    return (data as { document_reading_enabled?: boolean } | null)?.document_reading_enabled === true;
  } catch {
    return false;
  }
}

/** Leitor SEM agente: pode ler os documentos desta conversa? Falha = não. */
export async function leitorSemAgenteLeDocumentos(
  consulta: () => Promise<LeituraDeDocumentos>,
  organizationId: string,
): Promise<boolean> {
  try {
    return (await consulta()) === 'le';
  } catch (err) {
    logger.warn('leitura de documentos não consultada — documento do cliente fica fora do prompt', {
      organizationId,
      erro: (err instanceof Error ? err.message : String(err)).slice(0, 160),
    });
    return false;
  }
}
