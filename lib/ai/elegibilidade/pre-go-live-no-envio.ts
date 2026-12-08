/**
 * Quem a releitura do modo de teste/pausa da IA do canal (`pre_go_live`) alcança
 * no envio (`sendMessageHandler`).
 *
 * Decisão do dono do produto (08/12/2026): a pausa ou o modo de teste da IA vale
 * só para mensagem ESCRITA por agente de IA. Automação (inclusive o nó
 * "Mensagem"), follow-up de fluxo, integração por token e humano são caminhos
 * definidos por pessoas e não dependem da IA — bloqueá-los parou as automações
 * do Instagram de uma organização real, onde a lista de teste (por telefone)
 * nunca libera ninguém.
 *
 * A régua é a AUTORIA, a mesma de `origemDaMensagem`: a ação "Mensagem escrita
 * pela IA" de uma automação manda texto de agente e continua alcançada.
 * Campanha tem a própria regra (`lib/campanhas/modo-de-teste-do-canal.ts`) e
 * não passa por aqui.
 */
export type OrigemDoEnvio = "user" | "ai" | "automation" | "system";

export function releituraDoModoDeTesteAlcanca(origem: OrigemDoEnvio): boolean {
  return origem === "ai";
}
