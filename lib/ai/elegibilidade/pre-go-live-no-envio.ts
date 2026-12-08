/**
 * Quem a releitura do modo de teste/pausa da IA do canal (`pre_go_live`) alcança
 * no envio (`sendMessageHandler`).
 *
 * Decisão do dono do produto (08/12/2026): a pausa ou o modo de teste vale para
 * o que age pelo CRM sem uma pessoa decidindo aquela mensagem:
 *   - mensagem ESCRITA por agente de IA ("ai"), inclusive a ação "Mensagem
 *     escrita pela IA" de uma automação;
 *   - chave da organização / integração externa ("system", `api_token`): uma IA
 *     externa que usa a chave também respeita a pausa.
 * NÃO alcança: humano ("user"), automação e follow-up de fluxo com texto de
 * pessoa ("automation") e campanha (também "automation"; campanha ignora o modo
 * de teste do canal, decisão de 08/12). Bloquear automação parou as automações
 * do Instagram de uma organização real, onde a lista de teste (por telefone)
 * nunca libera ninguém.
 *
 * A régua é a AUTORIA, a mesma de `origemDaMensagem`.
 */
export type OrigemDoEnvio = "user" | "ai" | "automation" | "system";

export function releituraDoModoDeTesteAlcanca(origem: OrigemDoEnvio): boolean {
  return origem === "ai" || origem === "system";
}
