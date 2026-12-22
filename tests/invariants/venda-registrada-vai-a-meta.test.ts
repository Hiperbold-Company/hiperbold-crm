import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GOV_CONTACT_1, GOV_LEAD, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";

/**
 * A venda registrada vai à Meta (1311): a fila, a conta do que falta enviar, a reserva e o reenvio, no
 * Postgres real. Cada caso roda numa transação desfeita, menos o dos dois envios simultâneos. O envio em si é
 * provado em `tests/unit/venda-registrada-vai-a-meta.test.ts`.
 */

const V1 = "13111311-0000-4000-8000-000000000001";
const V2 = "13111311-0000-4000-8000-000000000002";
const FORA = "00000000-0000-4000-8000-000000000000";

const daMeta = `update public.contacts set source_metadata = '{"ad_platform":"meta_ads","ad_source_id":"CLIQUE"}'
  where id = '${GOV_CONTACT_1}';
  update public.crm_leads set contact_id = '${GOV_CONTACT_1}' where id = '${GOV_LEAD}';`;
const negocio = (status: string, valor: number | null, fechadoHa = 0) =>
  `update public.crm_leads set status = '${status}', value_cents = ${valor ?? "null"},
     closed_at = ${status === "won" ? `now() - interval '${fechadoHa} days'` : "null"} where id = '${GOV_LEAD}';`;
const mudar = (status: string) =>
  `update public.crm_leads set status = '${status}', closed_at = ${status === "won" ? "now()" : "null"} where id = '${GOV_LEAD}';`;
/** Cada venda com um `created_at` próprio: na mesma transação o `now()` é um só, e a ordem importa. */
const vender = (id: string, valor: number, ordem = 1, diasAtras = 0) =>
  `insert into public.crm_lead_vendas (id, organization_id, lead_id, valor_cents, data, created_at)
   values ('${id}', '${GOV_ORG}', '${GOV_LEAD}', ${valor}, current_date - ${diasAtras}, now() + interval '${ordem} seconds');`;
const excluir = (id: string) => `delete from public.crm_lead_vendas where id = '${id}';`;

const chamar = (venda: string | null, reservar: boolean, resto = "") =>
  `public.fn_reservar_compra_meta('${GOV_ORG}', '${GOV_LEAD}', ${venda ? `'${venda}'` : "null"}, ${reservar}${resto}) r`;
const lido = "select concat_ws('|', r->>'acao', r->>'evento', r->>'valor_cents') from ";
/** O que sairia agora, sem reservar. */
const conferir = (venda: string | null = null, resto = "") => `${lido}${chamar(venda, false, resto)};`;
/** Reserva e não conclui: o envio está no ar, ou o worker caiu. */
const reservar = (venda: string | null = null, resto = "") => `${lido}${chamar(venda, true, resto)};`;
const concluir = (venda: string | null, status: string, motivo: string | null, soltar: boolean) =>
  `select public.fn_concluir_compra_meta('${GOV_ORG}', '${GOV_LEAD}', r->>'evento', '${status}',
     ${motivo ? `'${motivo}'` : "null"}, null, ${soltar}, (r->>'repetir')::boolean, (r->>'token')::uuid)
     from ${chamar(venda, true)} where r->>'acao' = 'enviar';`;
const enviar = (venda: string | null = null) => concluir(venda, "sent", null, false);
const recusar = (venda: string | null = null) => concluir(venda, "error", "recusado_pela_plataforma", true);
const semResposta = (venda: string | null = null) => concluir(venda, "skipped", "nova_tentativa_agendada", false);

const linhas = `select string_agg(event_name || ' ' || status || ':' || coalesce(reason, '-') || ':' || value_cents, ',' order by event_name)
  from public.ad_conversion_dispatches where lead_id = '${GOV_LEAD}';`;
const envelhecer = (tempo: string) =>
  `update public.ad_conversion_dispatches set envio_iniciado_em = now() - interval '${tempo}' where envio_iniciado_em is not null;`;
const pedir = (evento: string) => `select public.fn_solicitar_reenvio_conversao('${GOV_ORG}', '${GOV_LEAD}', '${evento}');`;
const varrer = "select public.fn_varrer_compras_meta_sem_resposta();";
/** A repetição foi recusada: não prova nada sobre a primeira tentativa, e a reserva fica. */
const recusarRepeticao = (venda: string | null = null) => concluir(venda, "error", "recusado_pela_plataforma", false);
const esvaziar = "update public.event_log set status = 'done' where event_type = 'ad_conversion.retry_requested';";
const fila = `select coalesce(string_agg(payload->>'event_name', ',' order by payload->>'event_name'), '-') from public.event_log
  where event_type = 'ad_conversion.retry_requested' and status = 'pending' and payload->>'lead_id' = '${GOV_LEAD}';`;
/** A última linha do que os comandos devolvem. Sem `commit`: a sessão termina e tudo é desfeito. */
const caso = (...comandos: string[]) => lastLine(sql(`begin; ${daMeta} ${comandos.join("\n")}`).trim());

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

  it("o pedido aponta para a venda: o worker da versão anterior procura um negócio e não acha", () => {
    expect(
      caso(
        negocio("won", 1000),
        esvaziar,
        vender(V1, 300),
        `select e.entity_kind || '|' || (e.entity_id = '${V1}') || '|' || (e.payload->>'lead_id') || '|'
                || exists (select 1 from public.crm_leads l where l.id = e.entity_id)
           from public.event_log e where e.event_type = 'ad_conversion.retry_requested' and e.status = 'pending';`,
      ),
    ).toBe(`crm_lead_venda|true|${GOV_LEAD}|false`);
  });

  it("a linha pendente nasce com a venda, só para quem veio de anúncio da Meta, e não para o fechamento", () => {
    expect(caso(negocio("won", 1000), vender(V1, 300), linhas)).toBe(`Venda:${V1} skipped:na_fila:300`);
    const origem = (meta: string) =>
      caso(
        `update public.contacts set source_metadata = '${meta}' where id = '${GOV_CONTACT_1}';`,
        negocio("open", null),
        vender(V1, 300),
        `select count(*) from public.ad_conversion_dispatches where lead_id = '${GOV_LEAD}';`,
      );
    expect(origem("{}")).toBe("0");
    expect(origem('{"ad_platform":"google_ads","ad_source_id":"G1"}')).toBe("0");
    expect(origem('{"ad_platform":"site","utm_source":" Instagram "}')).toBe("1");
    expect(origem('{"ad_platform":"site","utm_source":"google"}')).toBe("0");
    expect(origem('{"ad_click_source":"site","ad_source_id":"F1"}')).toBe("1");
  });

  it("a fila falhar não derruba o registro: a venda fica e a pendência aparece", () => {
    expect(
      caso(
        negocio("open", null),
        `create or replace function public.fn_enfileirar_compra_meta(p_org uuid, p_lead uuid, p_evento text)
           returns void language plpgsql as $$ begin raise exception 'fila fora do ar'; end $$;`,
        vender(V1, 500),
        `select (select count(*) from public.crm_lead_vendas where id = '${V1}') || ' ' || reason
           from public.ad_conversion_dispatches where event_name = 'Venda:${V1}';`,
      ),
    ).toBe("1 fila_indisponivel");
  });

  it("excluir o negócio inteiro com venda e envio funciona", () => {
    expect(
      caso(
        negocio("won", 200),
        vender(V1, 500),
        enviar(V1),
        `delete from public.crm_leads where id = '${GOV_LEAD}';`,
        `select count(*) from public.ad_conversion_dispatches where lead_id = '${GOV_LEAD}';`,
      ),
    ).toBe("0");
  });
});

describe("a conta do que falta enviar", () => {
  it("sem venda: o Ganho envia o valor do negócio, e sem valor continua sem valor", () => {
    expect(caso(negocio("won", 1000), conferir())).toBe("enviar|Purchase|1000");
    expect(caso(negocio("won", null), conferir())).toBe("sem_valor|Purchase");
  });

  it("vendas antes do Ganho: cada uma vai inteira; o Ganho não envia e a linha dele fica no histórico", () => {
    const antes = [negocio("open", null), vender(V1, 500), vender(V2, 700, 2)];
    expect(caso(...antes, enviar(V1), conferir(V2))).toBe(`enviar|Venda:${V2}|700`);
    expect(caso(...antes, enviar(V1), enviar(V2), mudar("won"), conferir(), linhas)).toBe(
      `Purchase skipped:ja_enviado_nas_vendas:1200,Venda:${V1} sent:-:500,Venda:${V2} sent:-:700`,
    );
  });

  it("Ganho enviado e depois venda: a venda vai inteira; venda ainda na fila: o Ganho leva o total, uma vez", () => {
    expect(caso(negocio("won", 1000), enviar(), vender(V1, 300), conferir(V1))).toBe(`enviar|Venda:${V1}|300`);
    const naFila = [negocio("won", 1000), vender(V1, 300)];
    expect(caso(...naFila, conferir())).toBe("enviar|Purchase|1300");
    expect(caso(...naFila, enviar(), conferir(V1))).toBe(`ja_contada_no_ganho|Venda:${V1}|300`);
  });

  it("Ganho enviado, reaberto e vendido: só vai o que passa do que já foi", () => {
    const base = [negocio("won", 1000), enviar(), mudar("open"), vender(V1, 300), vender(V2, 900, 2)];
    expect(caso(...base, conferir(V1))).toBe(`enviar|Venda:${V1}|200`);
    expect(caso(...base, enviar(V1), conferir(V2))).toBe(`ja_contada_no_ganho|Venda:${V2}|900`);
  });

  it("venda que falhou não some: o Ganho leva o valor dela", () => {
    const base = [negocio("open", null), vender(V1, 500), vender(V2, 700, 2), enviar(V2), recusar(V1), mudar("won")];
    expect(caso(...base, conferir())).toBe("enviar|Purchase|500");
  });

  it("venda excluída depois do envio e registrada de novo não soma duas vezes", () => {
    const base = [negocio("open", null), vender(V1, 3000), enviar(V1), excluir(V1), vender(V2, 3000, 2)];
    expect(caso(...base, conferir(V2))).toBe(`ja_contada_no_ganho|Venda:${V2}|3000`);
    expect(caso(...base, mudar("won"), conferir())).toBe("ja_enviado_nas_vendas|Purchase|3000");
  });

  it("o recebido conta a venda excluída pelo envio, não pelo motivo gravado", () => {
    expect(
      caso(
        negocio("open", 1000),
        vender(V1, 300),
        enviar(V1),
        excluir(V1),
        "update public.ad_conversion_dispatches set reason = null;",
        negocio("won", 1000),
        conferir(),
      ),
    ).toBe("enviar|Purchase|700");
  });

  it("moeda trocada depois de um envio: o total não vai de novo, vira pendência; voltando a moeda, ela se resolve", () => {
    const moeda = (m: string) => `update public.crm_leads set currency = '${m}' where id = '${GOV_LEAD}';`;
    const emDolar = [negocio("won", 1000), enviar(), moeda("USD")];
    expect(caso(...emDolar, conferir())).toBe("moeda_trocada|Purchase:2|1000");
    expect(caso(...emDolar, conferir(), linhas)).toBe("Purchase sent:-:1000,Purchase:2 skipped:moeda_trocada:1000");
    expect(caso(...emDolar, conferir(), pedir("Purchase:2"))).toBe("t");
    expect(caso(...emDolar, conferir(), moeda("BRL"), conferir())).toBe("ja_enviado_nas_vendas|Purchase:2|1000");
    // A venda registrada depois do envio é dinheiro novo; a que já existia pode estar dentro dele.
    expect(caso(...emDolar, vender(V1, 300, 60), conferir(V1))).toBe(`enviar|Venda:${V1}|300`);
    expect(caso(...emDolar, vender(V1, 300, -60), conferir(V1))).toBe(`moeda_trocada|Venda:${V1}|300`);
  });

  const dolar = `update public.crm_leads set currency = 'USD' where id = '${GOV_LEAD}';`;
  const barrada = `moeda_trocada|Venda:${V2}|`;

  it("moeda corrigida: a venda já enviada, excluída e registrada de novo não vai outra vez", () => {
    // A moeda só muda sem venda registrada: exclui, corrige e registra de novo.
    const refeita = [vender(V1, 3000), enviar(V1), excluir(V1), dolar, vender(V2, 3000, 60), conferir(V2)];
    expect(caso(negocio("open", null), ...refeita)).toBe(`${barrada}3000`);
    expect(caso(negocio("won", 1000), ...refeita), "também com o negócio ganho").toBe(`${barrada}3000`);
  });

  it("moeda corrigida: o Ganho já enviado, reaberto e registrado como venda não vai outra vez", () => {
    const reaberto = [negocio("won", 1000), enviar(), mudar("open"), dolar, vender(V2, 1000, 60)];
    expect(caso(...reaberto, conferir(V2))).toBe(`${barrada}1000`);
    const ganhoDepois = `update public.crm_leads set status = 'won', closed_at = now() + interval '90 seconds' where id = '${GOV_LEAD}';`;
    expect(caso(...reaberto, conferir(V2), ganhoDepois, conferir(V2)), "ganho de novo depois da venda").toBe(`${barrada}1000`);
  });

  it("outra empresa não lê nem reserva", () => {
    expect(
      caso(
        negocio("won", 1000),
        `select r->>'acao' from public.fn_reservar_compra_meta('${FORA}', '${GOV_LEAD}', null, true) r;`,
      ),
    ).toBe("lead_inexistente");
  });
});

describe("a segunda parte do Ganho", () => {
  it("o valor cresceu depois do envio: só a diferença, com id de evento próprio e estável", () => {
    const base = [negocio("won", 1000), enviar(), negocio("won", 1500)];
    const id = `select concat_ws('|', r->>'evento_id', r->>'valor_cents', r->>'repetir') from ${chamar(null, true)};`;
    expect(caso(...base, id)).toBe(`${GOV_LEAD}:Purchase:2|500|false`);
    expect(caso(...base, recusar(), id)).toBe(`${GOV_LEAD}:Purchase:2|500|false`);
    expect(caso(...base, enviar(), conferir())).toBe("ja_enviada");
  });

  it("negócio ganho e venda excluída: o Ganho volta à fila, e a diferença sai", () => {
    // O negócio tinha 1000 digitados; a venda de 300 mandou no valor até ser excluída.
    const base = [negocio("open", 1000), vender(V1, 300), mudar("won"), enviar(), esvaziar, excluir(V1)];
    expect(caso(...base, fila)).toBe("Purchase");
    expect(caso(...base, conferir())).toBe("enviar|Purchase:2|700");
    expect(caso(negocio("open", 1000), vender(V1, 300), esvaziar, excluir(V1), fila), "aberto não é Ganho").toBe("-");
  });

  it("negócio ganho e venda que ficou antiga: não sai sozinha, e o Ganho volta à fila com o valor dela", () => {
    const base = [negocio("won", 1000), enviar(), vender(V1, 300, 1, 10), esvaziar];
    expect(caso(...base, conferir(V1))).toBe(`venda_antiga|Venda:${V1}|300`);
    expect(caso(...base, conferir(V1), fila)).toBe("Purchase");
    expect(caso(...base, conferir(V1), conferir())).toBe("enviar|Purchase:2|300");
  });
});

describe("a reserva", () => {
  it("envio no ar conta como recebido; a recusa certa devolve o valor e chama de volta quem ficou de fora", () => {
    const base = [negocio("won", 1000), vender(V1, 300), reservar(), conferir(V1)];
    expect(caso(...base)).toBe(`ja_contada_no_ganho|Venda:${V1}|300`);
    expect(caso(...base, esvaziar, enviar(), fila), "repetição aceita: só o Ganho confere").toBe("Purchase");
    const soltou = [...base, esvaziar, recusarReservado(), fila];
    expect(caso(...soltou)).toBe(`Venda:${V1}`);
  });

  it("resposta incerta: repete o mesmo valor e o mesmo id, mesmo com o negócio valendo outro", () => {
    const base = [negocio("won", 1000), semResposta(), negocio("won", 1500)];
    expect(
      caso(...base, `select concat_ws('|', r->>'evento_id', r->>'valor_cents', r->>'repetir') from ${chamar(null, true)};`),
    ).toBe(`${GOV_LEAD}:Purchase|1000|true`);
    expect(caso(...base, esvaziar, enviar(), fila), "aceita a repetição, falta a diferença").toBe("Purchase");
    expect(caso(...base, enviar(), conferir())).toBe("enviar|Purchase:2|500");
  });

  it("o Ganho sem resposta se resolve mesmo com o negócio reaberto, e também pelo botão", () => {
    const base = [negocio("won", 1000), semResposta(), mudar("open")];
    expect(caso(...base, conferir())).toBe("enviar|Purchase|1000");
    expect(caso(...base, `select public.fn_solicitar_reenvio_conversao('${GOV_ORG}', '${GOV_LEAD}', 'Purchase');`)).toBe("t");
    expect(caso(...base, enviar(), conferir()), "resolvido, volta a não ser Ganho").toBe("nao_e_ganho");
  });

  it("passado o prazo de repetir, a parte encerra contada, sem botão, e a seguinte leva só o que falta", () => {
    const base = [negocio("won", 1000), semResposta(), negocio("won", 1500)];
    expect(caso(...base, envelhecer("46 hours"), conferir())).toBe("enviar|Purchase|1000");
    expect(caso(...base, envelhecer("48 hours"), conferir())).toBe("enviar|Purchase:2|500");
    expect(caso(...base, envelhecer("48 hours"), conferir(), linhas)).toBe("Purchase skipped:envio_sem_confirmacao:1000");
    expect(caso(negocio("won", 1000), semResposta(), envelhecer("48 hours"), conferir()), "nada falta").toBe("ja_enviada");
    expect(caso(negocio("open", null), vender(V1, 500), semResposta(V1), envelhecer("48 hours"), conferir(V1))).toBe(
      "envio_sem_confirmacao",
    );
  });

  describe("a repetição foi recusada e o prazo passou: ninguém voltaria a pedir", () => {
    // Ganho de 1000 sem resposta, reaberto e ganho por 5000; a repetição dos 1000 foi recusada.
    const base = [negocio("won", 1000), semResposta(), negocio("won", 5000), recusarRepeticao(), esvaziar];

    it("o botão encerra a parte e chama o Ganho, que leva a diferença", () => {
      expect(caso(...base, envelhecer("46 hours"), conferir()), "no prazo, ainda repete").toBe("enviar|Purchase|1000");
      expect(caso(...base, envelhecer("48 hours"), pedir("Purchase"))).toBe("t");
      const depois = [...base, envelhecer("48 hours"), pedir("Purchase")];
      expect(caso(...depois, linhas)).toBe("Purchase skipped:envio_sem_confirmacao:1000");
      expect(caso(...depois, fila)).toBe("Purchase");
      expect(caso(...depois, conferir())).toBe("enviar|Purchase:2|4000");
      expect(caso(...depois, esvaziar, pedir("Purchase")), "encerrada não volta").toBe("f");
    });

    it("a varredura faz o mesmo sem botão, uma vez só, também na parada sem conexão", () => {
      expect(caso(...base, envelhecer("46 hours"), varrer)).toBe("0");
      expect(caso(...base, envelhecer("48 hours"), varrer)).toBe("1");
      expect(caso(...base, envelhecer("48 hours"), varrer, varrer), "a rodada seguinte não acha nada").toBe("0");
      expect(caso(...base, envelhecer("48 hours"), varrer, fila)).toBe("Purchase");
      const semConexao = "update public.ad_conversion_dispatches set reason = 'sem_conexao';";
      expect(caso(...base, semConexao, envelhecer("48 hours"), varrer, fila)).toBe("Purchase");
      expect(caso(...base, envelhecer("48 hours"), varrer, conferir())).toBe("enviar|Purchase:2|4000");
    });

    it("negócio aberto: encerra sem chamar o Ganho, e a venda registrada já leva o que passa do contado", () => {
      const aberto = [negocio("won", 1000), semResposta(), mudar("open"), recusarRepeticao(), vender(V1, 5000)];
      expect(caso(...aberto, esvaziar, envelhecer("48 hours"), varrer, fila)).toBe("-");
      expect(caso(...aberto, envelhecer("48 hours"), varrer, conferir(V1))).toBe(`enviar|Venda:${V1}|4000`);
    });

    it("venda sem resposta em negócio ganho: o envio de outra venda, ao encerrá-la, chama o Ganho", () => {
      const comVendas = [negocio("won", 1000), enviar(), vender(V1, 300), semResposta(V1), vender(V2, 200, 2), esvaziar];
      expect(caso(...comVendas, envelhecer("48 hours"), conferir(V2), fila)).toBe("Purchase");
    });

    it("linha que passou a ser de outra plataforma não ocupa a varredura nem prende o botão", () => {
      const google = "update public.ad_conversion_dispatches set platform = 'google_ads';";
      const semEfeito = "create or replace function public.fn_encerrar_compra_meta(p_org uuid, p_lead uuid, p_destino text default null, p_atual text default null) returns boolean language sql as 'select true';";
      expect(caso(...base, envelhecer("48 hours"), google, semEfeito, varrer), "nem é escolhida").toBe("0");
      expect(caso(...base, envelhecer("48 hours"), google, pedir("Purchase"))).toBe("t");
      expect(caso(...base, envelhecer("48 hours"), google, pedir("Purchase"), linhas)).toBe("Purchase error:reprocessamento_solicitado:1000");
    });

    it("empresa parada fica para quando voltar", () => {
      const parar = `update public.organizations set status = 'suspended' where id = '${GOV_ORG}';`;
      expect(caso(...base, envelhecer("48 hours"), parar, varrer)).toBe("0");
    });
  });

  it("o destino mudou: não repete no outro conjunto; encerra e leva só o que falta", () => {
    const para = (destino: string) => `, null, null, '${destino}'`;
    const base = [negocio("won", 1000), reservar(null, para("CONJUNTO-A")), negocio("won", 1500)];
    expect(caso(...base, reservar(null, para("CONJUNTO-A"))), "mesmo destino, repete").toBe("enviar|Purchase|1000");
    expect(caso(...base, reservar(null, para("CONJUNTO-B")))).toBe("enviar|Purchase:2|500");
    expect(caso(...base, reservar(null, para("CONJUNTO-B")), linhas)).toBe(
      "Purchase skipped:envio_sem_confirmacao:1000,Purchase:2 skipped:nova_tentativa_agendada:500",
    );
    expect(caso(negocio("won", 1000), reservar(null, para("CONJUNTO-A")), reservar(null, para("CONJUNTO-B")))).toBe("ja_enviada");
    const venda = [negocio("open", null), vender(V1, 500), reservar(V1, para("CONJUNTO-A")), reservar(V1, para("CONJUNTO-B"))];
    expect(caso(...venda)).toBe("envio_sem_confirmacao");
    expect(caso(...venda, conferir(V1)), "nem voltando a conferir sem destino").toBe("envio_sem_confirmacao");
    expect(caso(...venda, pedir(`Venda:${V1}`))).toBe("f");
  });

  it("sem reserva, a data gravada é a do Ganho de agora; com reserva, a primeira", () => {
    const dia = `select (event_occurred_at::date - current_date)::text from public.ad_conversion_dispatches where event_name = 'Purchase';`;
    expect(caso(negocio("won", 1000, 5), recusar(), negocio("open", 1000), negocio("won", 1000), reservar(), dia)).toBe("0");
    expect(caso(negocio("won", 1000, 5), semResposta(), negocio("open", 1000), negocio("won", 1000), reservar(), dia)).toBe("-5");
  });

  it("venda recusada em negócio ganho chama o Ganho; a recusa do Ganho não chama a si mesma", () => {
    const base = [negocio("won", 1000), enviar(), vender(V1, 300), esvaziar, recusar(V1)];
    expect(caso(...base, fila)).toBe("Purchase");
    expect(caso(...base, esvaziar, recusar(), fila)).toBe("-");
  });

  it("excluída com o envio sem resposta: não repete, e o valor segue contado", () => {
    const base = [negocio("open", null), vender(V1, 500), semResposta(V1), excluir(V1), vender(V2, 500, 2)];
    expect(caso(...base, conferir(V1))).toBe("venda_excluida");
    expect(caso(...base, conferir(V2), linhas)).toBe(
      `Venda:${V1} skipped:venda_excluida_envio_incerto:500,Venda:${V2} skipped:ja_contada_no_ganho:500`,
    );
  });

  it("ao encontrar a venda apagada, a linha pendente diz isso; excluída com o envio no ar, a enviada também", () => {
    const semGatilho = [
      negocio("open", null),
      vender(V1, 500),
      "alter table public.crm_lead_vendas disable trigger trg_crm_lead_vendas_conversao_excluida;",
    ];
    expect(caso(...semGatilho, excluir(V1), conferir(V1), linhas)).toBe(`Venda:${V1} skipped:venda_excluida:500`);
    expect(
      caso(
        ...semGatilho,
        reservar(V1),
        excluir(V1),
        `select public.fn_concluir_compra_meta('${GOV_ORG}', '${GOV_LEAD}', 'Venda:${V1}', 'sent', null, null, false, false, null);`,
        linhas,
      ),
    ).toBe(`Venda:${V1} sent:venda_excluida_apos_envio:500`);
  });

  it("nunca rebaixa o que já foi enviado", () => {
    expect(
      caso(
        negocio("won", 1000),
        enviar(),
        `select public.fn_concluir_compra_meta('${GOV_ORG}', '${GOV_LEAD}', 'Purchase', 'error', 'x', null, true, false, null);`,
        linhas,
      ),
    ).toBe("Purchase sent:-:1000");
  });

  describe("dois envios ao mesmo tempo", () => {
    const limpar = () =>
      sql(`delete from public.crm_lead_vendas where lead_id = '${GOV_LEAD}';
           delete from public.ad_conversion_dispatches where lead_id = '${GOV_LEAD}';
           delete from public.event_log where event_type = 'ad_conversion.retry_requested' and organization_id = '${GOV_ORG}';
           update public.contacts set source_metadata = '{}' where id = '${GOV_CONTACT_1}';
           update public.crm_leads set contact_id = null, status = 'open', closed_at = null, value_cents = null where id = '${GOV_LEAD}';`);
    afterAll(limpar);

    it("a recusa atrasada de um worker não solta a reserva da tentativa que o outro tem no ar", async () => {
      limpar();
      sql(`${daMeta} ${negocio("won", 1000)}`);
      const carimbo = `select envio_iniciado_em is not null from public.ad_conversion_dispatches where event_name = 'Purchase' and lead_id = '${GOV_LEAD}';`;
      const primeiro = sessao(
        `select r->>'token' as token from ${chamar(null, true)} \\gset
         select pg_sleep(2);
         select public.fn_concluir_compra_meta('${GOV_ORG}', '${GOV_LEAD}', 'Purchase', 'error', 'recusado_pela_plataforma', null, true, false, :'token');`,
      );
      await new Promise((r) => setTimeout(r, 1000));
      expect(await sessao(reservar())).toContain("enviar|Purchase|1000");
      await primeiro;
      expect(lastLine(sql(carimbo))).toBe("t");
      // Controle: a recusa da última tentativa, com o token dela, solta.
      sql(recusarReservado());
      expect(lastLine(sql(carimbo))).toBe("f");
    }, 30_000);

    it("Ganho sem valor, com o valor dito na conversa, e venda nova: a soma nunca passa do maior dos dois", async () => {
      limpar();
      sql(`${daMeta} ${negocio("won", null)}`);
      // O Ganho reserva 1000 e segura a trava; a venda é registrada e reservada na outra sessão no meio disso.
      const ganho = sessao(`begin; ${reservar(null, ", 1000, 'BRL'")} select pg_sleep(2); commit;`);
      await new Promise((r) => setTimeout(r, 700));
      const venda = await sessao(`${vender(V1, 300)} ${reservar(V1)}`);
      expect(await ganho).toContain("enviar|Purchase|1000");
      expect(venda).toContain(`ja_contada_no_ganho|Venda:${V1}|300`);
      const soma = `select coalesce(sum(value_cents), 0) from public.ad_conversion_dispatches
        where lead_id = '${GOV_LEAD}' and envio_iniciado_em is not null;`;
      expect(lastLine(sql(soma))).toBe("1000");

      // A ordem inversa: a venda chega antes, e o valor da conversa deixa de valer sob a trava.
      limpar();
      sql(`${daMeta} ${negocio("won", null)}`);
      const primeiro = sessao(`begin; ${vender(V1, 300)} ${reservar(V1)} select pg_sleep(2); commit;`);
      await new Promise((r) => setTimeout(r, 700));
      const depois = await sessao(reservar(null, ", 1000, 'BRL'"));
      await primeiro;
      expect(depois).toContain("ja_enviado_nas_vendas|Purchase|300");
      expect(lastLine(sql(soma))).toBe("300");
    }, 30_000);
  });
});

describe("portas", () => {
  it("só o servidor calcula, conclui e enfileira", () => {
    for (const papel of ["anon", "authenticated"])
      for (const f of [
        "fn_reservar_compra_meta(uuid,uuid,uuid,boolean,bigint,text,text)",
        "fn_concluir_compra_meta(uuid,uuid,text,text,text,text,boolean,boolean,uuid)",
        "fn_enfileirar_compra_meta(uuid,uuid,text)",
        "fn_encerrar_compra_meta(uuid,uuid,text,text)",
        "fn_varrer_compras_meta_sem_resposta(integer)",
        "fn_crm_lead_vendas_conversao()",
      ])
        expect(caso(`select has_function_privilege('${papel}', 'public.${f}', 'execute');`), `${papel} ${f}`).toBe("f");
  });

  it("o reenvio vale para a venda que existe e não foi enviada, e para as outras partes e o Ganho coberto", () => {
    const venda = pedir(`Venda:${V1}`);
    const base = [negocio("open", null), vender(V1, 500)];
    expect(caso(...base, venda), "já há pedido na fila").toBe("f");
    // Empresa parada: o pedido foi pulado, e a linha pendente continua à mão.
    expect(caso(...base, esvaziar, venda)).toBe("t");
    expect(caso(...base, esvaziar, venda, fila)).toBe(`Venda:${V1}`);
    expect(caso(...base, enviar(V1), esvaziar, venda)).toBe("f");
    expect(caso(...base, esvaziar, excluir(V1), venda)).toBe("f");
    expect(caso(...base, enviar(V1), mudar("won"), conferir(), pedir("Purchase"))).toBe("t");
    expect(caso(negocio("won", 1000), enviar(), negocio("won", 1500), recusar(), pedir("Purchase:2"))).toBe("t");
    expect(caso(pedir("Purchase:2; drop"))).toBe("f");
  });
});

/** Conclui como recusa certa a reserva que já está no ar, como faz o worker que a criou. */
function recusarReservado() {
  return `select public.fn_concluir_compra_meta('${GOV_ORG}', '${GOV_LEAD}', 'Purchase', 'error', 'recusado_pela_plataforma', null, true, false,
    (select envio_token from public.ad_conversion_dispatches where lead_id = '${GOV_LEAD}' and event_name = 'Purchase'));`;
}

/** Uma sessão psql em paralelo: o `sql()` do gov-helpers é síncrono. */
function sessao(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("docker", ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"]);
    let saida = "";
    let erro = "";
    p.stdout.on("data", (d: Buffer) => (saida += d));
    p.stderr.on("data", (d: Buffer) => (erro += d));
    p.on("close", (codigo) => (codigo === 0 ? resolve(saida) : reject(new Error(erro))));
    p.stdin.end(script);
  });
}
