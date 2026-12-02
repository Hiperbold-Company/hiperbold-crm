/**
 * QUAIS FERRAMENTAS PODEM PEDIR CONFIRMAÇÃO HUMANA (Leva 4, migration 1049).
 *
 * Só ferramenta de ESCRITA do catálogo do CRM, que o agente de fato monta no turno:
 *
 * - `category === "write"`: leitura não tem efeito a confirmar, e a passagem para a equipe
 *   (`handoff`) não pode esperar ninguém aprovar;
 * - fora `apenasHumano` (o agente nunca a tem) e fora as do harness (enviar e passar a conversa
 *   são do motor, não do modelo — `ferramentas-do-harness.ts`);
 * - fora a administração (o agente não a alcança — `eToolDeAdministracao`);
 * - fora a AGENDA: marcar, remarcar e cancelar horário rodam presos à fronteira do turno que os
 *   pediu (`ctx.meetingBooking`, recibos do turno). Executados minutos depois, fora do turno,
 *   perderiam essas guardas. Ficam fora até terem um caminho próprio.
 *
 * As ferramentas nativas do motor (`send_message`, `update_lead_state`, `save_lead_note`,
 * `schedule_followup`...) e as de servidores MCP externos (`mcp_*`) não passam por aqui: o
 * nome não está no catálogo, então a resposta é `false`.
 *
 * CLIENT-SAFE: só metadado do catálogo. A tela e o servidor usam a MESMA regra.
 */
import { catalogEntry, eToolDeAdministracao } from "@/lib/mcp/tools/catalog";
import { TOOLS_AGENDAMENTO } from "@/lib/mcp/tools/catalogo/agendamento";
import { IDS_DO_HARNESS } from "@/lib/mcp/tools/ferramentas-do-harness";

const DA_AGENDA: ReadonlySet<string> = new Set(TOOLS_AGENDAMENTO.map((t) => t.name));

export function podePedirConfirmacao(nome: string): boolean {
  const entrada = catalogEntry(nome);
  if (!entrada) return false;
  if (entrada.category !== "write") return false;
  if (entrada.apenasHumano) return false;
  if (IDS_DO_HARNESS.has(nome)) return false;
  if (eToolDeAdministracao(nome)) return false;
  if (DA_AGENDA.has(nome)) return false;
  return true;
}

/** O nome legível da ferramenta para a tela ("Mover oportunidade de etapa"); o id se não houver. */
export function rotuloDaFerramenta(nome: string): string {
  return catalogEntry(nome)?.rotulo ?? nome;
}

/**
 * A pendente VENCE em 7 dias: aprovada depois disso ela não roda (vira `failed` com o código
 * `vencida`), porque o que a IA pediu já não reflete a conversa. A tela mostra "Vencida".
 * A regra é de aplicação (sem coluna nova): o turno marca as vencidas do mesmo contato e da
 * mesma ferramenta antes de gravar outra, e a rota de decisão recusa aprovar a vencida.
 */
export const PRAZO_DA_PENDENTE_MS = 7 * 24 * 60 * 60 * 1000;

export function pendenteVencida(proposedAt: string, agora: Date = new Date()): boolean {
  const t = Date.parse(proposedAt);
  return Number.isFinite(t) && agora.getTime() - t > PRAZO_DA_PENDENTE_MS;
}

/** Teto de pendentes por contato + ferramenta: acima dele o turno não grava outra. */
export const TETO_DE_PENDENTES_POR_CONTATO = 5;
