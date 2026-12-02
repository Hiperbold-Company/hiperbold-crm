/**
 * QUANTOS DESTINATÁRIOS VÃO FALHAR POR CAUSA DO MODO DE TESTE DO NÚMERO.
 *
 * A trava já existe e é do canal: no `pre_go_live`, só os números da lista de
 * teste recebem envio automático — e campanha é envio automático (a rodada e o
 * "Enviar teste" falam como `webhook_source`, nunca como pessoa). Cada mensagem
 * fora da lista nasce `failed` com o texto "Envio automático bloqueado pelo
 * modo de teste do canal." (`app/api/v1/messages/_handler.ts`). Sem este aviso,
 * o operador aperta "Iniciar envio" numa campanha de 800 e vê 800 falhas.
 *
 * ─── O MESMO SINAL DA TRAVA, nunca uma cópia ────────────────────────────────
 *
 * A trava do fork (`decidirPreGoLiveDoCanalViaSupabase`) pergunta
 * `preGoLiveAtivo(metadata)` e depois `numeroPodeTestar(telefone do contato,
 * lerNumerosDeTeste(metadata))`. A contagem faz a MESMA pergunta, com o MESMO
 * telefone (`contacts.phone_number`), antes do envio. Repetir a regra aqui
 * faria a tela prometer um número que a trava não cumpre no dia em que ela
 * mudasse.
 *
 * ─── Por que só a fila PENDENTE ─────────────────────────────────────────────
 *
 * "Vão falhar" é futuro: quem já saiu, já falhou ou foi excluído não entra na
 * conta. O aviso some sozinho quando não há mais ninguém a perder.
 *
 * ─── O número é o PRINCIPAL ─────────────────────────────────────────────────
 *
 * Com rodízio (`campaign_channel_sessions`), cada destinatário sai pelo número
 * que a rodada escolher, e cada número tem a própria lista de teste — a conta
 * exata por destinatário só existe no despacho. Aqui a conta é do número
 * principal (`campaigns.channel_session_id`), e a tela diz isso quando há
 * rodízio. Depois do envio, a frase por destinatário nomeia o número por onde
 * ele saiu.
 *
 * ─── A conta tem TETO ───────────────────────────────────────────────────────
 *
 * A tela da campanha chama isto a cada abertura, e a regra é em JS (cada linha
 * vem do banco). Contar uma fila de 200 mil para dizer "200 mil vão falhar" não
 * muda a decisão de ninguém: passando de `TETO_DA_CONTAGEM` falhas, a leitura
 * para e a frase diz "mais de N". `LIMITE_DE_LINHAS_LIDAS` segura o caso
 * improvável de uma fila quase toda dentro da lista de teste. Se esse limite
 * chega sem ninguém fora da lista, a conta NÃO conclui "nada a avisar" (o resto
 * da fila não foi lido): devolve `nao_conferido` e a tela mostra o aviso
 * genérico do modo de teste, sem número.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerNumerosDeTeste, numeroPodeTestar, preGoLiveAtivo } from "@/lib/ai/elegibilidade/pre-go-live";

/** Teto de linhas por página da leitura de destinatários (o mesmo do PostgREST). */
const PAGINA = 1000;

/** Acima deste número de falhas a conta para e a tela diz "mais de N". */
export const TETO_DA_CONTAGEM = 1000;

/** Teto de linhas lidas numa conta, mesmo que poucas falhem (fila quase toda na lista de teste). */
export const LIMITE_DE_LINHAS_LIDAS = 5 * PAGINA;

export interface AvisoDoModoDeTeste {
  /**
   * Destinatários ainda na fila que a trava vai recusar. Maior que zero, salvo
   * com `nao_conferido`. Com `mais_de: true`, é um piso: vão falhar MAIS do que este número.
   */
  vao_falhar: number;
  /** A conta parou no teto: a tela diz "mais de {vao_falhar}". */
  mais_de: boolean;
  /**
   * O limite de linhas lidas chegou sem ninguém fora da lista e a fila não
   * acabou: não deu para conferir tudo. `vao_falhar` é 0 e a tela diz, sem
   * número, que quem estiver fora da lista de teste vai falhar.
   */
  nao_conferido?: true;
}

type LinhaDaFila = { contacts: { phone_number: string | null } | null };

/**
 * O aviso para a tela, ou `null` quando não há o que avisar: número fora do
 * modo de teste ou fila inteira (lida) dentro da lista de teste. Falha de leitura
 * também devolve `null` — o aviso é informação; não pode derrubar a tela da
 * campanha.
 */
export async function avisoDoModoDeTesteDoCanal(
  db: SupabaseClient,
  entrada: { organizationId: string; channelSessionId: string | null; campaignId: string },
): Promise<AvisoDoModoDeTeste | null> {
  if (!entrada.channelSessionId) return null;

  const { data: canal, error: erroDoCanal } = await db
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", entrada.organizationId)
    .eq("id", entrada.channelSessionId)
    .maybeSingle();
  if (erroDoCanal || !canal) return null;

  const metadata = (canal as { metadata: unknown }).metadata;
  if (!preGoLiveAtivo(metadata)) return null;
  const numerosDeTeste = lerNumerosDeTeste(metadata);

  let vaoFalhar = 0;
  for (let de = 0; ; de += PAGINA) {
    if (de >= LIMITE_DE_LINHAS_LIDAS) {
      // Leu o limite sem esgotar a fila: há mais gente além do que foi contado. Sem nenhuma falha
      // contada, "nada a avisar" seria afirmar o que não foi lido — o aviso fica, sem número.
      return vaoFalhar > 0
        ? { vao_falhar: vaoFalhar, mais_de: true }
        : { vao_falhar: 0, mais_de: false, nao_conferido: true };
    }
    const { data, error } = await db
      .from("campaign_recipients")
      .select("contacts(phone_number)")
      .eq("organization_id", entrada.organizationId)
      .eq("campaign_id", entrada.campaignId)
      .eq("status", "pending")
      .order("id", { ascending: true })
      .range(de, de + PAGINA - 1);
    if (error) return null;

    const linhas = (data ?? []) as unknown as LinhaDaFila[];
    for (const linha of linhas) {
      if (!numeroPodeTestar(linha.contacts?.phone_number ?? null, numerosDeTeste)) vaoFalhar++;
      if (vaoFalhar > TETO_DA_CONTAGEM) return { vao_falhar: TETO_DA_CONTAGEM, mais_de: true };
    }
    if (linhas.length < PAGINA) break;
  }

  return vaoFalhar > 0 ? { vao_falhar: vaoFalhar, mais_de: false } : null;
}
