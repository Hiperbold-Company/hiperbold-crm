/**
 * QUEM RECEBE ATENDIMENTO (`user_organizations.recebe_atendimento`, migration 1322).
 *
 * Desligada, a pessoa usa o CRM com o papel dela, mas nada NOVO fica no nome dela. O que já está no nome dela
 * continua e segue editável: a pergunta só se faz quando o responsável MUDA.
 *
 * No banco a régua é `fn_pode_receber_atendimento`, nas portas que já recusam quem saiu da equipe. Aqui ficam a
 * leitura para as portas que gravam direto na tabela e a tradução da recusa do banco em frase de tela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** O `detail` com que as funções do banco dizem o motivo; a `message` continua a de sempre. */
export const DETALHE_NAO_RECEBE = "recebe_atendimento_desligado";

/** Quem tentou ficar com o atendimento é a própria pessoa. */
export const EU_NAO_RECEBO =
  "Você está marcado para não receber atendimento nesta empresa. Você pode responder, mas não ficar como responsável.";

/** Quem só enxerga os próprios negócios tentou criar um sem dizer de quem é. */
export const EU_NAO_RECEBO_NEGOCIO = "Você não recebe atendimento. Peça a um gerente para criar o negócio.";

/** `meta.avisos`: a chave de integração pediu um responsável que não recebe, e o negócio nasceu sem dono. */
export const AVISO_RESPONSAVEL_NAO_RECEBE = "responsavel_nao_recebe_atendimento";

/** Tentaram deixar com outra pessoa. */
export const PESSOA_NAO_RECEBE =
  "Esta pessoa não recebe atendimento. Escolha outra, ou ligue “Recebe atendimento” em Configurações > Equipe.";

export function recusouPorNaoReceber(erro: unknown): boolean {
  if (!erro || typeof erro !== "object") return false;
  return (erro as { details?: unknown }).details === DETALHE_NAO_RECEBE;
}

/**
 * A pessoa está DESLIGADA nesta organização? Vínculo ausente responde `false`: quem decide se ela é da equipe é
 * a conferência de cada porta, que vem antes.
 *
 * `client` precisa enxergar o vínculo de colegas (service role, com a organização de fonte confiável): a RLS só
 * mostra a um atendente a própria linha.
 */
export async function naoRecebeAtendimento(
  client: Pick<SupabaseClient, "from">,
  organizationId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("user_organizations")
    .select("recebe_atendimento")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { recebe_atendimento?: boolean } | null)?.recebe_atendimento === false;
}

interface PessoaDaEscolha {
  user_id: string;
  recebe_atendimento?: boolean;
}

/**
 * As pessoas que uma LISTA DE ESCOLHA de responsável oferece. Quem não recebe sai, menos quem JÁ é o responsável
 * do registro aberto: sem isso o campo mostraria "ninguém" e salvar trocaria o dono sem ninguém pedir.
 * Filtro de relatório e nome de dono antigo usam a lista inteira, sem passar por aqui.
 */
export function quemPodeSerEscolhido<T extends PessoaDaEscolha>(
  pessoas: readonly T[] | undefined,
  atuais: string | null | undefined | readonly (string | null | undefined)[] = null,
): T[] {
  const mantidos = new Set(Array.isArray(atuais) ? atuais : [atuais]);
  return (pessoas ?? []).filter((p) => p.recebe_atendimento !== false || mantidos.has(p.user_id));
}
