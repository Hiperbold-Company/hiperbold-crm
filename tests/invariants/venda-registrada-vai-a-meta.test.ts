import { beforeAll, describe, expect, it } from "vitest";

import { GOV_LEAD, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";

/**
 * A venda registrada vai à Meta (1311): a fila, a conta do que falta enviar e o reenvio, no Postgres real.
 * Cada caso roda numa transação desfeita. O envio em si é provado em
 * `tests/unit/venda-registrada-vai-a-meta.test.ts`.
 */

const V1 = "13111311-0000-4000-8000-000000000001";
const V2 = "13111311-0000-4000-8000-000000000002";
const V3 = "13111311-0000-4000-8000-000000000003";

const negocio = (status: string, valor: number | null) =>
  `update public.crm_leads set status = '${status}', value_cents = ${valor ?? "null"},
     closed_at = ${status === "won" ? "now()" : "null"} where id = '${GOV_LEAD}';`;
/** Cada venda com um `created_at` próprio: na mesma transação o `now()` é um só, e a ordem importa. */
const vender = (id: string, valor: number, ordem = 1, diasAtras = 0) =>
  `insert into public.crm_lead_vendas (id, organization_id, lead_id, valor_cents, data, created_at)
   values ('${id}', '${GOV_ORG}', '${GOV_LEAD}', ${valor}, current_date - ${diasAtras}, now() + interval '${ordem} seconds');`;
const excluir = (id: string) => `delete from public.crm_lead_vendas where id = '${id}';`;
const envio = (evento: string, status: string, valor: number, idade = "0 seconds", motivo = "nova_tentativa_agendada") =>
  `insert into public.ad_conversion_dispatches (organization_id, lead_id, platform, event_name, status, reason, value_cents, attempted_at)
   values ('${GOV_ORG}', '${GOV_LEAD}', 'meta_ads', '${evento}', '${status}', ${status === "sent" ? "null" : `'${motivo}'`}, ${valor}, clock_timestamp() - interval '${idade}')
   on conflict (organization_id, lead_id, event_name) do update set status = excluded.status, reason = excluded.reason, value_cents = excluded.value_cents;`;
const falta = (venda: string | null = null) =>
  `select concat_ws('|', r->>'valor_cents', r->>'aguardar', r->>'coberto_por_vendas')
     from public.fn_valor_a_enviar_da_compra('${GOV_ORG}', '${GOV_LEAD}'${venda ? `, '${venda}'` : ""}) r;`;
/** A última linha do que os comandos devolvem. Sem `commit`: a sessão termina e tudo é desfeito. */
const caso = (...comandos: string[]) => lastLine(sql(`begin; ${comandos.join("\n")}`).trim());

beforeAll(seedGov);

describe("a fila", () => {
  it("venda em negócio ABERTO põe um pedido só, o da conversão, e nenhum evento de ganho", () => {
    expect(
      caso(
        negocio("open", null),
        "delete from public.event_log;",
        vender(V1, 500),
        `select string_agg(event_type || ' ' || coalesce(payload->>'event_name', '-'), ',' order by event_type)
           from public.event_log
          where event_type like 'ad_conversion.%' or event_type in ('lead.won','lead.lost','lead.reopened','lead.stage_changed');`,
      ),
    ).toBe(`ad_conversion.retry_requested Venda:${V1}`);
  });

  it("o valor do fechamento não entra na fila; a venda nova, sim", () => {
    expect(
      caso(
        negocio("won", 1000),
        "delete from public.event_log;",
        vender(V1, 300),
        "select count(*) || ' de ' || (select count(*) from public.crm_lead_vendas) from public.event_log where event_type = 'ad_conversion.retry_requested';",
      ),
    ).toBe("1 de 2");
  });

  it("excluir cancela o que não saiu e, no que já saiu, só registra", () => {
    expect(
      caso(
        negocio("open", null),
        vender(V1, 500),
        vender(V2, 700, 2),
        envio(`Venda:${V1}`, "error", 500),
        envio(`Venda:${V2}`, "sent", 700),
        excluir(V1),
        excluir(V2),
        "select string_agg(status || ':' || reason, ',' order by event_name) from public.ad_conversion_dispatches where event_name like 'Venda:%';",
      ),
    ).toBe("skipped:venda_excluida,sent:venda_excluida_apos_envio");
  });

  it("excluir o negócio inteiro com venda e envio funciona", () => {
    expect(
      caso(
        negocio("open", null),
        vender(V1, 500),
        envio(`Venda:${V1}`, "sent", 500),
        `delete from public.crm_leads where id = '${GOV_LEAD}';`,
        `select count(*) from public.ad_conversion_dispatches where lead_id = '${GOV_LEAD}';`,
      ),
    ).toBe("0");
  });
});

describe("a conta do que falta enviar", () => {
  it("sem venda: o Ganho envia o valor do negócio, e sem valor continua sem valor", () => {
    expect(caso(negocio("won", 1000), falta())).toBe("1000|false|false");
    expect(caso(negocio("won", null), falta())).toBe("0|false|false");
  });

  it("vendas antes do Ganho: cada uma vai inteira e o Ganho não envia nada", () => {
    const antes = [negocio("open", null), vender(V1, 500), vender(V2, 700, 2)];
    expect(caso(...antes, falta(V2))).toBe("700|false");
    expect(caso(...antes, `update public.crm_leads set status = 'won', closed_at = now() where id = '${GOV_LEAD}';`, falta())).toBe("0|false|true");
  });

  it("Ganho e depois venda: a venda vai inteira; o Ganho ainda na fila envia só o valor do fechamento", () => {
    const base = [negocio("won", 1000), vender(V1, 300)];
    expect(caso(...base, falta())).toBe("1000|false|false");
    expect(caso(...base, falta(V1))).toBe("300|false");
    expect(caso(negocio("won", 1000), envio("Purchase", "sent", 1000), vender(V1, 300), falta(V1))).toBe("300|false");
  });

  it("valor editado depois do envio do Ganho não encolhe a venda nova", () => {
    expect(caso(negocio("won", 1000), envio("Purchase", "sent", 1000), negocio("won", 400), vender(V1, 300), falta(V1))).toBe("300|false");
  });

  it("Ganho enviado, reaberto e vendido: só vai o que passa do que já foi, na ordem das vendas", () => {
    const base = [negocio("won", 1000), envio("Purchase", "sent", 1000), negocio("open", 1000), vender(V1, 300), vender(V2, 900, 2), vender(V3, 50, 3)];
    expect(caso(...base, falta(V1))).toBe("0|false");
    expect(caso(...base, falta(V2))).toBe("200|false");
    expect(caso(...base, falta(V3))).toBe("50|false");
  });

  it("venda com mais de 7 dias não sai sozinha: o Ganho leva o valor dela, e a recente continua inteira", () => {
    const base = [negocio("open", null), vender(V1, 300, 1, 10), vender(V2, 500, 2)];
    const ganhar = `update public.crm_leads set status = 'won', closed_at = now() where id = '${GOV_LEAD}';`;
    expect(caso(...base, ganhar, falta())).toBe("300|false|false");
    expect(caso(...base, ganhar, envio("Purchase", "sent", 300), falta(V2))).toBe("500|false");
    // Já enviada quando era recente: não volta no Ganho.
    expect(caso(...base, envio(`Venda:${V1}`, "sent", 300), ganhar, falta())).toBe("0|false|true");
  });

  it("venda enviada e depois excluída é descontada do Ganho", () => {
    expect(
      caso(negocio("open", 1000), vender(V1, 300), envio(`Venda:${V1}`, "sent", 300), excluir(V1), negocio("won", 1000), falta()),
    ).toBe("700|false|false");
  });

  it("Ganho no meio do envio: a venda espera; reserva velha não a segura", () => {
    const reaberto = (idade: string) =>
      caso(negocio("won", 1000), envio("Purchase", "skipped", 1000, idade), negocio("open", 1000), vender(V1, 300), falta(V1));
    expect(reaberto("10 seconds")).toBe("300|true");
    expect(reaberto("5 minutes")).toBe("300|false");
  });

  it("o Ganho deixa a reserva antes de sair, e nunca rebaixa o que já foi enviado", () => {
    const linha = "select status || ' ' || value_cents from public.ad_conversion_dispatches where event_name = 'Purchase';";
    expect(caso(negocio("won", 1000), falta(), linha)).toBe("skipped 1000");
    expect(caso(negocio("won", 1000), envio("Purchase", "sent", 900), falta(), linha)).toBe("sent 900");
  });

  it("outra empresa não lê nem reserva", () => {
    expect(
      caso(
        negocio("won", 1000),
        `select (public.fn_valor_a_enviar_da_compra('00000000-0000-4000-8000-000000000000', '${GOV_LEAD}')->>'valor_cents') is null;`,
      ),
    ).toBe("t");
  });
});

describe("portas", () => {
  it("só o servidor calcula; o reenvio vale para a venda que existe e não foi enviada", () => {
    for (const papel of ["anon", "authenticated"])
      expect(
        caso(`select has_function_privilege('${papel}', 'public.fn_valor_a_enviar_da_compra(uuid,uuid,uuid)', 'execute')
                || '|' || has_function_privilege('${papel}', 'public.fn_crm_lead_vendas_conversao()', 'execute');`),
      ).toBe("false|false");
    const pedir = `select public.fn_solicitar_reenvio_conversao('${GOV_ORG}', '${GOV_LEAD}', 'Venda:${V1}');`;
    const base = [negocio("open", null), vender(V1, 500)];
    const consumida = "update public.event_log set status = 'done' where event_type = 'ad_conversion.retry_requested';";
    expect(caso(...base, envio(`Venda:${V1}`, "error", 500), pedir), "já há pedido na fila").toBe("f");
    expect(caso(...base, envio(`Venda:${V1}`, "error", 500), consumida, pedir)).toBe("t");
    expect(caso(...base, envio(`Venda:${V1}`, "sent", 500), consumida, pedir)).toBe("f");
    expect(caso(...base, envio(`Venda:${V1}`, "error", 500), consumida, excluir(V1), pedir)).toBe("f");
  });
});
