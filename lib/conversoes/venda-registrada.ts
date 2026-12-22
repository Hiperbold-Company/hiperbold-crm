/**
 * A compra da Meta: o Ganho e cada venda registrada no negócio (`crm_lead_vendas`, 1305), sem repetir valor (1311).
 *
 * Quanto enviar, com qual id e quando esperar sai do BANCO, sob a trava do negócio: a reserva feita antes de o
 * evento sair é o que impede dois envios de contarem o mesmo dinheiro. Aqui só se chama e se lê a resposta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

const PADRAO = /^Venda:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function ehEventoDeVenda(nome: unknown): nome is `Venda:${string}` {
  return typeof nome === "string" && PADRAO.test(nome);
}

/** O que o banco respondeu. Só `enviar` e `sem_valor` seguem; as demais já são o desfecho, gravado por ele. */
export interface CompraReservada {
  acao: string;
  /** A linha do livro-razão: `Purchase`, `Purchase:2`... ou `Venda:<id>`. */
  evento: "Purchase" | `Purchase:${number}` | `Venda:${string}`;
  eventoId: string;
  valorCentavos: number | null;
  moeda: string;
  ocorridoEm: string | null;
  /** O evento já saiu uma vez sem resposta certa: este é o mesmo, com o mesmo id e o mesmo valor. */
  repetir: boolean;
  /** Desta tentativa: só a última pode soltar a reserva. */
  token: string;
  daConversa: boolean;
  /** A venda leva menos que o próprio valor. */
  parcial: boolean;
}

/** `reservar` só logo antes de enviar. LANÇA quando o banco falha: erro nunca autoriza um envio. */
export async function reservarCompra(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  vendaId: string | null,
  reservar: boolean,
  daConversa?: { valorCentavos: number; moeda: string },
  /** Quem recebe: o conjunto de dados ou o canal. Só o identificador. Mudou desde a reserva, não se repete. */
  destino?: string,
): Promise<CompraReservada> {
  const { data, error } = await admin.rpc("fn_reservar_compra_meta", {
    p_org: organizationId,
    p_lead: leadId,
    p_reservar: reservar,
    ...(destino ? { p_destino: destino } : {}),
    ...(vendaId ? { p_venda: vendaId } : {}),
    ...(daConversa
      ? { p_valor_conversa: daConversa.valorCentavos, p_moeda_conversa: daConversa.moeda }
      : {}),
  });
  const r = data as Record<string, unknown> | null;
  if (error || !r || typeof r.acao !== "string")
    throw new Error("Não foi possível calcular o valor a enviar.");
  return {
    acao: r.acao,
    evento: r.evento as CompraReservada["evento"],
    eventoId: String(r.evento_id),
    valorCentavos: r.valor_cents === null || r.valor_cents === undefined ? null : Number(r.valor_cents),
    moeda: String(r.moeda ?? "BRL"),
    ocorridoEm: typeof r.ocorrido_em === "string" ? r.ocorrido_em : null,
    repetir: r.repetir === true,
    token: String(r.token),
    daConversa: r.da_conversa === true,
    parcial: r.parcial === true,
  };
}

/** O desfecho de um envio reservado. `soltar`: a Meta com certeza não recebeu, e o valor volta a faltar. */
export async function concluirCompra(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  compra: CompraReservada,
  desfecho: {
    status: "sent" | "skipped" | "error";
    motivo: string | null;
    detalhe: string | null;
    soltar: boolean;
  },
): Promise<void> {
  const { error } = await admin.rpc("fn_concluir_compra_meta", {
    p_org: organizationId,
    p_lead: leadId,
    p_evento: compra.evento,
    p_status: desfecho.status,
    p_motivo: desfecho.motivo,
    p_detalhe: desfecho.detalhe,
    p_soltar: desfecho.soltar,
    p_repetido: compra.repetir,
    p_token: compra.token,
  });
  if (error) throw new Error("Não foi possível persistir o resultado da conversão.");
}
