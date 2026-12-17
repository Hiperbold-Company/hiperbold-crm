/**
 * O bloco de Mensagem/Pergunta ABRE a conversa quando o contato ainda não tem.
 *
 * Caso que motivou (MIIND, 17/12/2026): o lead chega pelo site, agenda direto no
 * Calendly e nunca escreve no WhatsApp. O lembrete da automação falhava com
 * `sem_conversa_na_conexao` (ou `sem_conversa_whatsapp`), porque só sabia enviar
 * por uma conversa que já existisse — e todo lead que agenda sem escrever perdia
 * os lembretes.
 *
 * A regra, e por que cada parte existe:
 *
 *  - só no canal que manda TEXTO LIVRE A QUALQUER HORA (`freeformOutsideWindow`,
 *    a conexão por QR). No canal oficial a primeira mensagem a quem nunca
 *    escreveu só sai por modelo aprovado: abrir a conversa ali criaria uma linha
 *    vazia e o envio seria recusado pela janela de 24h. Lá o comportamento segue
 *    o de antes (`sem_conversa_*`). A decisão é pela CAPACIDADE, nunca pelo nome
 *    do provedor (cerca `lint:channels`);
 *  - só canal que alcança TELEFONE (nunca rede social, que não tem número a
 *    discar) e só contato com telefone, que não seja pessoal nem grupo;
 *  - a conversa nasce SEM responsável: `ensureConversation` → `fn_service_begin`
 *    insere `status='open'` e nada mais, então o agente de IA segue livre para
 *    responder quando a pessoa escrever. Não passa por `assumirConversa`;
 *  - quem chama confere o opt-out e o teto por hora ANTES de abrir: contato que
 *    pediu para parar não ganha conversa vazia na caixa de entrada.
 *
 * Devolve o id da sessão onde a conversa pode ser aberta, ou `null` quando a
 * regra diz que não (o `sem_conversa_*` de sempre). Não escreve nada: quem abre
 * é `abrirConversaDoEnvio`, depois das recusas.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ensureConversation, sessaoProntaParaEnvio } from "@/lib/automation/start-conversation";
import { capabilitiesOf, ehCanalSocial, transportaMensagem } from "@/lib/channels/capabilities";
import type { ProviderDeMensagem } from "@/lib/channels/types";

/** O canal manda texto livre a quem nunca escreveu, e alcança um telefone? */
export function canalAbreConversaSozinho(provider: string | null | undefined): boolean {
  if (!transportaMensagem(provider) || ehCanalSocial(provider)) return false;
  try {
    return capabilitiesOf(provider as ProviderDeMensagem).freeformOutsideWindow === true;
  } catch {
    return false;
  }
}

/**
 * A sessão onde a conversa pode nascer: a conexão escolhida no bloco, ou — sem
 * ela — a sessão de telefone pronta da organização. `null` = não abre.
 * Lança em falha do banco (quem chama transforma em erro do passo).
 */
export async function sessaoParaAbrirConversa(
  admin: SupabaseClient,
  org: string,
  contatoId: string,
  conexao: string | undefined,
): Promise<string | null> {
  const { data: contato, error: errContato } = await admin
    .from("contacts")
    .select("phone_number, is_personal, kind")
    .eq("organization_id", org)
    .eq("id", contatoId)
    .maybeSingle();
  if (errContato) throw new Error("contato_indeterminado");
  const c = contato as { phone_number?: string | null; is_personal?: boolean; kind?: string | null } | null;
  if (!c || !c.phone_number || c.is_personal === true || c.kind === "whatsapp_group") return null;

  const sessao =
    conexao ?? (await sessaoProntaParaEnvio(admin, org, { preferirTelefone: true }));
  if (!sessao) return null;
  const { data: linha, error: errSessao } = await admin
    .from("channel_sessions")
    .select("provider")
    .eq("organization_id", org)
    .eq("id", sessao)
    .maybeSingle();
  if (errSessao) throw new Error("conversa_indeterminada");
  const provider = (linha as { provider?: string | null } | null)?.provider ?? null;
  return canalAbreConversaSozinho(provider) ? sessao : null;
}

/** Abre (ou reabre) a conversa do contato na sessão, sem atribuir a ninguém. */
export async function abrirConversaDoEnvio(
  admin: SupabaseClient,
  org: string,
  contatoId: string,
  sessao: string,
): Promise<void> {
  await ensureConversation(admin, org, contatoId, sessao);
}
