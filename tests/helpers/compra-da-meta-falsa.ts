/**
 * As duas funções do banco que o envio da compra à Meta chama (1311), para teste sem Postgres: um negócio sem
 * venda registrada, em que falta enviar o valor inteiro. A conta de verdade é provada em
 * `tests/invariants/venda-registrada-vai-a-meta.test.ts`.
 */
type Linha = Record<string, unknown>;

export function compraDaMetaFalsa(lead: () => Linha | null, gravar: (linha: Linha) => void) {
  let reservada: Linha = {};
  /** `null` quando a função pedida não é da compra. */
  return (nome: string, args: Linha = {}): { data: unknown; error: null } | null => {
    const l = lead() ?? {};
    if (nome === "fn_reservar_compra_meta") {
      const doNegocio = Number(l.value_cents ?? 0) > 0;
      const valor = doNegocio ? l.value_cents : (args.p_valor_conversa ?? null);
      const moeda = doNegocio ? l.currency : (args.p_moeda_conversa ?? l.currency);
      reservada = { value_cents: valor, currency: moeda, event_id: `${String(args.p_lead)}:Purchase` };
      return {
        data: {
          acao: valor === null ? "sem_valor" : "enviar",
          evento: "Purchase",
          evento_id: reservada.event_id,
          valor_cents: valor,
          moeda,
          ocorrido_em: l.closed_at ?? null,
          repetir: false,
          da_conversa: !doNegocio && valor !== null,
          parcial: false,
        },
        error: null,
      };
    }
    if (nome === "fn_concluir_compra_meta") {
      gravar({
        organization_id: args.p_org,
        lead_id: args.p_lead,
        platform: "meta_ads",
        event_name: args.p_evento,
        status: args.p_status,
        reason: args.p_motivo,
        detail: args.p_detalhe,
        ...reservada,
      });
      return { data: null, error: null };
    }
    return null;
  };
}
