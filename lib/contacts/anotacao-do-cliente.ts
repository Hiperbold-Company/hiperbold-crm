/**
 * ANOTAÇÕES DO CLIENTE — o bloco de notas da equipe sobre o contato.
 *
 * Um texto livre por contato (dados da empresa, combinados, preferências de
 * entrega), editado na lateral do Inbox. Mora em `contacts.custom_fields`, na
 * chave `diag_observacoes` — a MESMA que o repositório oficial usa para
 * "Observações da equipe" —, sem coluna nem migration: é um texto lido e gravado
 * junto com a ficha.
 *
 * Não confundir com `conversation_notes`: aquelas são notas internas DA
 * CONVERSA, na linha do tempo do atendimento. Esta é uma anotação só, do
 * CLIENTE, que acompanha todas as conversas dele.
 *
 * ── Esquema central (anti-pattern 6) ─────────────────────────────────────────
 * Ninguém lê nem grava a chave pelo nome: tudo passa por `lerAnotacao` (leitura
 * tolerante: valor que não é texto vira vazio) e `aplicarAnotacao` (devolve o
 * `custom_fields` COMPLETO, porque o PATCH do contato SUBSTITUI o objeto inteiro).
 *
 * ── A IA não escreve aqui ────────────────────────────────────────────────────
 * A chave não é um campo personalizado declarado, e a ferramenta do agente que
 * grava campos do contato recusa chave não declarada (`campo_inexistente`,
 * `lib/mcp/tools/campo-personalizado.ts`).
 *
 * ── LGPD ─────────────────────────────────────────────────────────────────────
 * É `custom_fields`, que `trg_contacts_anonimizado_limpa_custom_fields` zera
 * por inteiro quando o contato é anonimizado, e que a cópia do titular já leva.
 */

export const CHAVE_DA_ANOTACAO = "diag_observacoes" as const;

/** Teto em caracteres. */
export const TETO_DA_ANOTACAO = 4000;

function objeto(customFields: unknown): Record<string, unknown> {
  return customFields && typeof customFields === "object" && !Array.isArray(customFields)
    ? { ...(customFields as Record<string, unknown>) }
    : {};
}

/** A anotação gravada, ou `""` quando não há (ou o valor não é texto). */
export function lerAnotacao(customFields: unknown): string {
  const valor = objeto(customFields)[CHAVE_DA_ANOTACAO];
  return typeof valor === "string" ? valor : "";
}

/**
 * O `custom_fields` completo com a anotação trocada. Texto vazio (ou só
 * espaços) REMOVE a chave, em vez de gravar string vazia. O resto do objeto
 * volta como estava — quem chama deve partir da ficha RELIDA, para não apagar o
 * que outra pessoa gravou nos outros campos nesse meio-tempo.
 */
export function aplicarAnotacao(customFields: unknown, texto: string): Record<string, unknown> {
  const saida = objeto(customFields);
  const limpo = texto.trim() ? Array.from(texto).slice(0, TETO_DA_ANOTACAO).join("") : "";
  if (limpo) saida[CHAVE_DA_ANOTACAO] = limpo;
  else delete saida[CHAVE_DA_ANOTACAO];
  return saida;
}
