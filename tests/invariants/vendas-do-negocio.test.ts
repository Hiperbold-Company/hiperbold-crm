import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql } from "./gov-helpers";

/**
 * VENDAS REGISTRADAS NO NEGÓCIO (migrations 1305 a 1308), no Postgres real.
 *
 *  1. Empresa que NÃO usa a função recebe os MESMOS números de antes: as funções dos relatórios são
 *     comparadas, sobre os mesmos dados, com os corpos anteriores (lidos das migrations deles).
 *  2. O valor do negócio é a soma das vendas; sem venda, a dos produtos ou o digitado.
 *  3. A venda conta no mês dela, em qualquer etapa, e o mesmo negócio nunca conta duas vezes.
 *  4. Outra empresa e o atendente sem acesso ao negócio não leem; ninguém escreve pela REST.
 *  5. Anonimizar o contato apaga a observação e preserva valor e data.
 *
 * Datas de 2026 fixas; fuso America/Sao_Paulo. Namespace 1305… exclusivo. Sem PII.
 */

const id = (grupo: string, n: number) => `13051305-${grupo}-4000-8000-${String(n).padStart(12, "0")}`;
const SEM = id("0000", 1); // empresa que não usa a função
const COM = id("0000", 2);
const GERENTE_SEM = id("1111", 1);
const AGENTE_SEM = id("1111", 2);
const GERENTE = id("1111", 3);
const AGENTE = id("1111", 4);
const OUTRO_AGENTE = id("1111", 5);
const FUNIL_SEM = id("2222", 1);
const FUNIL = id("2222", 2);
const ETAPA_SEM = id("3333", 1);
const ETAPA = id("3333", 2);
const CONTATO_SEM = id("4444", 1);
const CONTATO = id("4444", 2);
const lead = (n: number) => id("5555", n);

const noBanco = (q: string) => lastLine(sql(`reset role;\n${q}`));
/** Um SELECT que devolve uma linha, como a sessão da pessoa (RLS vale). */
const como = (usuario: string, q: string) =>
  lastLine(
    sql(`set role authenticated;
         select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
         ${q}`),
  );

/** O corpo de uma função como estava na migration dada, instalado com outro nome. */
function instalaAntiga(arquivo: string, funcao: string, assinatura: string): void {
  const texto = readFileSync(resolve(process.cwd(), "supabase/migrations", arquivo), "utf8");
  const inicio = texto.indexOf(`create or replace function public.${funcao}(`);
  expect(inicio, `${funcao} em ${arquivo}`).toBeGreaterThan(-1);
  const marca = /as (\$\w*\$)/.exec(texto.slice(inicio))![1]!;
  const corpo = texto.indexOf(marca, inicio) + marca.length;
  const fim = texto.indexOf(marca, corpo) + marca.length;
  sql(`${texto.slice(inicio, fim).replace(`public.${funcao}(`, `public.${funcao}_antes(`)};
       grant execute on function public.${funcao}_antes(${assinatura}) to authenticated;`);
}

const ASSINATURAS = {
  fn_desempenho_negocios: "uuid, timestamptz, timestamptz, uuid, uuid, text",
  fn_desempenho_origens: "uuid, timestamptz, timestamptz, uuid, uuid",
  fn_receita_ganha_mensal: "uuid, date, int, text, uuid, uuid",
} as const;

const registrar = (negocio: number, valor: number, data: string, observacao: string | null = null, empresa = COM) =>
  sql(`insert into public.crm_lead_vendas (organization_id, lead_id, valor_cents, data, observacao, created_by)
       values ('${empresa}', '${lead(negocio)}', ${valor}, '${data}', ${observacao ? `'${observacao}'` : "null"}, '${AGENTE}');`);
const apagarVendas = (negocio: number) => sql(`delete from public.crm_lead_vendas where lead_id = '${lead(negocio)}';`);
const valorDe = (negocio: number) =>
  noBanco(`select coalesce(value_cents::text, 'nulo') from public.crm_leads where id = '${lead(negocio)}';`);
const novoNegocio = (n: number, campos: Partial<Record<string, string>> = {}) => {
  const linha: Record<string, string> = {
    id: `'${lead(n)}'`,
    organization_id: `'${COM}'`,
    pipeline_id: `'${FUNIL}'`,
    stage_id: `'${ETAPA}'`,
    title: `'Negócio ${n}'`,
    owner_user_id: `'${AGENTE}'`,
    currency: "'BRL'",
    ...(campos as Record<string, string>),
  };
  sql(`set session_replication_role = replica;
       insert into public.crm_leads (${Object.keys(linha).join(", ")}) values (${Object.values(linha).join(", ")});`);
};
/** Quantidade e valor dos "ganhos" da janela, como o cartão de Desempenho os recebe. */
const ganhos = (de: string, ate: string, pessoa = GERENTE) =>
  JSON.parse(
    como(pessoa, `select (public.fn_desempenho_negocios('${COM}', '${de}', '${ate}')->'cartoes'->'ganhos')::text;`),
  ) as { quantidade: number; valor_cents: number };
const receitaDe = (mes: string) =>
  Number(
    como(GERENTE, `select receita_cents from public.fn_receita_ganha_mensal('${COM}', '${mes}', 1);`),
  );

beforeAll(() => {
  sql(`
    set session_replication_role = replica;
    insert into auth.users (id, email) values
      ('${GERENTE_SEM}', 'v-gs@invariant.test'), ('${AGENTE_SEM}', 'v-as@invariant.test'),
      ('${GERENTE}', 'v-g@invariant.test'), ('${AGENTE}', 'v-a@invariant.test'), ('${OUTRO_AGENTE}', 'v-o@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name, timezone) values
      ('${SEM}', 'v-sem', 'V Sem', 'V Sem', 'America/Sao_Paulo'), ('${COM}', 'v-com', 'V Com', 'V Com', 'America/Sao_Paulo');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GERENTE_SEM}', '${SEM}', 'manager', now()), ('${AGENTE_SEM}', '${SEM}', 'agent', now()),
      ('${GERENTE}', '${COM}', 'manager', now()), ('${AGENTE}', '${COM}', 'agent', now()),
      ('${OUTRO_AGENTE}', '${COM}', 'agent', now());
    insert into public.crm_pipelines (id, organization_id, name, slug) values
      ('${FUNIL_SEM}', '${SEM}', 'V', 'vendas'), ('${FUNIL}', '${COM}', 'V', 'vendas');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('${ETAPA_SEM}', '${SEM}', '${FUNIL_SEM}', 'Novo', 'novo', 1000), ('${ETAPA}', '${COM}', '${FUNIL}', 'Novo', 'novo', 1000);
    insert into public.contacts (id, organization_id, display_name, tags) values
      ('${CONTATO_SEM}', '${SEM}', 'V Contato', '{vip}'), ('${CONTATO}', '${COM}', 'V Contato', '{}');

    -- A empresa que não usa a função: ganhos, perdidos, abertos, outra moeda, mensalidade, sem valor.
    insert into public.crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, status, owner_user_id, value_cents, currency, created_at, closed_at, lost_reason, custom_fields, tags, recurring_value_cents, recurring_period) values
      ('${SEM}', '${FUNIL_SEM}', '${ETAPA_SEM}', '${CONTATO_SEM}', 'a', 'won',  '${AGENTE_SEM}', 20000, 'BRL', '2026-07-01T15:00Z', '2026-07-02T15:00Z', null, '{"utm_source":"Google","utm_campaign":"x"}', '{Quente}', 5000, 'monthly'),
      ('${SEM}', '${FUNIL_SEM}', '${ETAPA_SEM}', null, 'b', 'won',  null, null, 'BRL', '2026-07-01T15:00Z', '2026-07-03T02:00Z', null, '{}', '{}', null, null),
      ('${SEM}', '${FUNIL_SEM}', '${ETAPA_SEM}', null, 'c', 'won',  '${GERENTE_SEM}', 7000, 'USD', '2026-05-02T15:00Z', '2026-07-10T16:00Z', null, '{"utm_source":"meta"}', '{}', null, null),
      ('${SEM}', '${FUNIL_SEM}', '${ETAPA_SEM}', null, 'd', 'won',  '${AGENTE_SEM}', 1, 'BRL', '2026-05-02T15:00Z', '2026-08-01T02:59Z', null, '{}', '{}', null, null),
      ('${SEM}', '${FUNIL_SEM}', '${ETAPA_SEM}', null, 'e', 'lost', '${AGENTE_SEM}', 900, 'BRL', '2026-07-05T15:00Z', '2026-07-08T15:00Z', 'price', '{"utm_medium":"cpc"}', '{}', null, null),
      ('${SEM}', '${FUNIL_SEM}', '${ETAPA_SEM}', '${CONTATO_SEM}', 'f', 'open', '${AGENTE_SEM}', 3300, 'BRL', '2026-07-06T15:00Z', null, null, '{"utm_source":"google"}', '{}', null, null),
      ('${SEM}', '${FUNIL_SEM}', '${ETAPA_SEM}', null, 'g', 'open', null, 800, 'BRL', '2026-01-06T15:00Z', null, null, '{}', '{}', null, null);
  `);
  instalaAntiga(
    "20261207153117_1180_etiquetas_efetivas_do_negocio.sql",
    "fn_desempenho_negocios",
    ASSINATURAS.fn_desempenho_negocios,
  );
  instalaAntiga(
    "20261222122700_1300_vendas_por_anuncio_e_foto_do_perfil.sql",
    "fn_desempenho_origens",
    ASSINATURAS.fn_desempenho_origens,
  );
  instalaAntiga(
    "20261201133100_1052_meta_por_vendedor.sql",
    "fn_receita_ganha_mensal",
    ASSINATURAS.fn_receita_ganha_mensal,
  );
});

afterAll(() => {
  for (const [funcao, assinatura] of Object.entries(ASSINATURAS)) {
    sql(`drop function if exists public.${funcao}_antes(${assinatura});`);
  }
});

describe("empresa que não registra venda: os relatórios dão o MESMO número de antes", () => {
  const JANELAS = [
    ["2026-07-01T03:00Z", "2026-08-01T03:00Z"],
    ["2026-07-02T03:00Z", "2026-07-03T03:00Z"],
    ["2026-01-01T03:00Z", "2027-01-01T03:00Z"],
  ] as const;

  for (const pessoa of [GERENTE_SEM, AGENTE_SEM]) {
    for (const [de, ate] of JANELAS) {
      for (const funil of ["null", `'${FUNIL_SEM}'`]) {
        for (const dono of ["null", `'${AGENTE_SEM}'`]) {
          it(`Desempenho e Origens (${pessoa === GERENTE_SEM ? "gerente" : "atendente"}, ${de.slice(0, 10)}, funil ${funil !== "null"}, dono ${dono !== "null"})`, () => {
            for (const tag of ["null", "'vip'", "'quente'"]) {
              const args = `'${SEM}', '${de}', '${ate}', ${funil}, ${dono}, ${tag}`;
              expect(como(pessoa, `select public.fn_desempenho_negocios(${args})::text;`)).toBe(
                como(pessoa, `select public.fn_desempenho_negocios_antes(${args})::text;`),
              );
            }
            const args = `'${SEM}', '${de}', '${ate}', ${funil}, ${dono}`;
            expect(como(pessoa, `select public.fn_desempenho_origens(${args})::text;`)).toBe(
              como(pessoa, `select public.fn_desempenho_origens_antes(${args})::text;`),
            );
          });
        }
      }
    }
    it(`receita por mês da meta (${pessoa === GERENTE_SEM ? "gerente" : "atendente"})`, () => {
      for (const dono of ["null", `'${AGENTE_SEM}'`]) {
        const de = (f: string) =>
          como(
            pessoa,
            `select json_agg(x)::text from public.${f}('${SEM}', '2026-09-01', 12, 'America/Sao_Paulo', null, ${dono}) x;`,
          );
        expect(de("fn_receita_ganha_mensal")).toBe(de("fn_receita_ganha_mensal_antes"));
      }
    });
  }

  it("a comparação mede: há ganho, perda e valor na janela", () => {
    const cartoes = JSON.parse(
      como(
        GERENTE_SEM,
        `select (public.fn_desempenho_negocios('${SEM}', '2026-07-01T03:00Z', '2026-08-01T03:00Z')->'cartoes')::text;`,
      ),
    );
    expect(cartoes.ganhos).toEqual({ quantidade: 4, valor_cents: 20001 });
    expect(cartoes.perdidos.quantidade).toBe(1);
  });

  it("crm_ganhos devolve exatamente os negócios Ganhos, com as mesmas colunas", () => {
    const colunas =
      "id, title, status, pipeline_id, owner_user_id, value_cents, currency, recurring_value_cents, recurring_period, closed_at";
    const antes = `select ${colunas} from public.crm_leads where organization_id = '${SEM}' and status = 'won'`;
    const depois = `select ${colunas} from public.crm_ganhos where organization_id = '${SEM}' and conta_venda`;
    expect(como(GERENTE_SEM, `select count(*) from (${depois}) x;`)).toBe("4");
    expect(
      como(GERENTE_SEM, `select count(*) from ((${antes} except all ${depois}) union all (${depois} except all ${antes})) x;`),
    ).toBe("0");
    expect(como(GERENTE_SEM, `select count(*) from public.crm_ganhos where organization_id = '${SEM}' and not conta_venda;`)).toBe("0");
  });
});

describe("o valor do negócio", () => {
  it("é a soma das vendas (recompra), ignora o digitado por fora e volta ao de antes na última exclusão", () => {
    novoNegocio(1, { value_cents: "7700" });
    registrar(1, 10000, "2026-03-05");
    expect(valorDe(1)).toBe("10000");
    registrar(1, 2500, "2026-04-05");
    expect(valorDe(1)).toBe("12500");
    sql(`update public.crm_leads set value_cents = 1, valor_pelas_vendas = false, valor_digitado_cents = 5 where id = '${lead(1)}';`);
    expect(valorDe(1)).toBe("12500");
    expect(noBanco(`select valor_pelas_vendas from public.crm_leads where id = '${lead(1)}';`)).toBe("t");

    sql(`delete from public.crm_lead_vendas where lead_id = '${lead(1)}' and valor_cents = 10000;`);
    expect(valorDe(1)).toBe("2500");
    apagarVendas(1);
    expect(valorDe(1)).toBe("7700");
    expect(
      noBanco(`select valor_pelas_vendas::text || coalesce(valor_digitado_cents::text, '-') from public.crm_leads where id = '${lead(1)}';`),
    ).toBe("false-");
  });

  it("com produtos E vendas, valem as vendas; sem as vendas, volta a soma dos produtos", () => {
    novoNegocio(2);
    const item = (valor: number) =>
      sql(`insert into public.crm_lead_itens (organization_id, lead_id, nome_snapshot, quantidade, valor_unitario_cents)
           values ('${COM}', '${lead(2)}', 'Item', 1, ${valor});`);
    item(4000);
    expect(valorDe(2)).toBe("4000");
    registrar(2, 9000, "2026-03-05");
    expect(valorDe(2)).toBe("9000");
    item(100);
    expect(valorDe(2)).toBe("9000");
    apagarVendas(2);
    expect(valorDe(2)).toBe("4100");
  });

  it("sem venda, o valor digitado segue livre", () => {
    novoNegocio(3, { value_cents: "100" });
    sql(`update public.crm_leads set value_cents = 555 where id = '${lead(3)}';`);
    expect(valorDe(3)).toBe("555");
  });

  it("negócio novo não nasce declarando valor de vendas", () => {
    sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, value_cents, valor_pelas_vendas, valor_digitado_cents)
         values ('${lead(4)}', '${COM}', '${FUNIL}', '${ETAPA}', 'forjado', 100, true, 9);`);
    expect(
      noBanco(`select valor_pelas_vendas::text || coalesce(valor_digitado_cents::text, '-') from public.crm_leads where id = '${lead(4)}';`),
    ).toBe("false-");
  });

  it("recusa valor zero, negócio de outra empresa e a venda de número 201", () => {
    novoNegocio(5);
    expect(() => registrar(5, 0, "2026-03-05")).toThrow(/crm_lead_vendas_valor_valido/);
    expect(() => registrar(5, 100, "2026-03-05", null, SEM)).toThrow(/Registro vinculado/);
    sql(`insert into public.crm_lead_vendas (organization_id, lead_id, valor_cents, data)
         select '${COM}', '${lead(5)}', 1, '2025-01-01' from generate_series(1, 200);`);
    expect(() => registrar(5, 1, "2025-01-01")).toThrow(/máximo de vendas/);
    expect(valorDe(5)).toBe("200");
    apagarVendas(5);
  });

  it("apagar o negócio leva as vendas dele, sem erro", () => {
    novoNegocio(6);
    registrar(6, 100, "2025-01-01");
    sql(`delete from public.crm_leads where id = '${lead(6)}';`);
    expect(noBanco(`select count(*) from public.crm_lead_vendas where lead_id = '${lead(6)}';`)).toBe("0");
  });
});

describe("a venda na meta e nos relatórios", () => {
  it("conta no mês dela, com o negócio aberto, e as recompras contam uma a uma", () => {
    novoNegocio(10, { created_at: "'2026-02-01T12:00Z'" });
    // Último dia do mês: meio-dia no fuso da empresa, nunca o mês vizinho.
    registrar(10, 1000, "2026-05-31");
    registrar(10, 3000, "2026-06-01");
    expect(receitaDe("2026-05-01")).toBe(1000);
    expect(receitaDe("2026-06-01")).toBe(3000);
    expect(ganhos("2026-05-01T03:00Z", "2026-07-01T03:00Z")).toEqual({ quantidade: 2, valor_cents: 4000 });
  });

  it("o mesmo negócio, depois de Ganho, não conta de novo no mês do fechamento", () => {
    sql(`set session_replication_role = replica;
         update public.crm_leads set status = 'won', closed_at = '2026-09-10T12:00Z' where id = '${lead(10)}';`);
    expect(receitaDe("2026-09-01")).toBe(0);
    expect(ganhos("2026-09-01T03:00Z", "2026-10-01T03:00Z")).toEqual({ quantidade: 0, valor_cents: 0 });
    expect(ganhos("2026-05-01T03:00Z", "2026-10-01T03:00Z")).toEqual({ quantidade: 2, valor_cents: 4000 });
    expect(como(GERENTE, `select count(*) from public.crm_ganhos where lead_id = '${lead(10)}';`)).toBe("2");
    apagarVendas(10);
  });

  it("Ganho com venda e mensalidade: a mensalidade entra uma vez, sem contar outra venda", () => {
    novoNegocio(11, {
      status: "'won'",
      closed_at: "'2026-10-10T12:00Z'",
      recurring_value_cents: "500",
      recurring_period: "'monthly'",
    });
    registrar(11, 1000, "2026-10-02");
    expect(
      como(
        GERENTE,
        `select json_agg(json_build_array(conta_venda, value_cents, recurring_value_cents) order by conta_venda)::text
           from public.crm_ganhos where lead_id = '${lead(11)}';`,
      ).replace(/\s/g, ""),
    ).toBe("[[false,null,500],[true,1000,null]]");
    apagarVendas(11);
  });

  it("Origens: três vendas do mesmo negócio somam o valor e não passam a taxa de 100%", () => {
    novoNegocio(12, { created_at: "'2026-11-02T12:00Z'", custom_fields: `'{"utm_source":"radio"}'` });
    for (const dia of ["03", "04", "05"]) registrar(12, 100, `2026-11-${dia}`);
    const origem = JSON.parse(
      como(
        GERENTE,
        `select (public.fn_desempenho_origens('${COM}', '2026-11-01T03:00Z', '2026-12-01T03:00Z')->'por_source'->0)::text;`,
      ),
    );
    expect(origem).toMatchObject({ chave: "radio", total: 1, ganhos: 3, valor_ganho_cents: 300, taxa_de_ganho: 1 });
    apagarVendas(12);
  });
});

describe("primeira venda num negócio já Ganho e com valor", () => {
  const estado = (n: number) =>
    noBanco(`select l.value_cents || '|' || l.valor_pelas_vendas || '|' || coalesce(l.valor_digitado_cents::text, '-') || '|' ||
                    (select count(*) from public.crm_lead_vendas v where v.lead_id = l.id)
               from public.crm_leads l where l.id = '${lead(n)}';`);
  const ganhoEmSetembro = (n: number, campos: Partial<Record<string, string>> = {}) =>
    // 23h30 do dia 30 em São Paulo já é outubro em UTC: a data é a do fuso da empresa.
    novoNegocio(n, { status: "'won'", closed_at: "'2027-10-01T02:30Z'", value_cents: "1000000", ...campos });

  it("setembro continua com o valor original, e a nova soma no dia dela", () => {
    ganhoEmSetembro(40);
    expect(receitaDe("2027-09-01")).toBe(1000000);
    const antes = ganhos("2027-09-01T03:00Z", "2027-10-01T03:00Z");
    registrar(40, 50000, "2027-12-22");
    expect(receitaDe("2027-09-01")).toBe(1000000);
    expect(receitaDe("2027-10-01")).toBe(0);
    expect(receitaDe("2027-12-01")).toBe(50000);
    expect(ganhos("2027-09-01T03:00Z", "2027-10-01T03:00Z")).toEqual(antes);
    expect(estado(40)).toBe("1050000|true|1000000|2");
    expect(
      noBanco(`select data || ' ' || valor_cents from public.crm_lead_vendas where lead_id = '${lead(40)}' and do_fechamento;`),
    ).toBe("2027-09-30 1000000");
    // As duas nascem na mesma transação: é por aqui que a rota sabe que a do fechamento é desta venda.
    expect(
      noBanco(`select count(distinct created_at) from public.crm_lead_vendas where lead_id = '${lead(40)}';`),
    ).toBe("1");
  });

  it("a segunda venda não grava outro fechamento; excluir a nova volta tudo ao que era, sem sobra", () => {
    registrar(40, 700, "2027-12-23");
    expect(estado(40)).toBe("1050700|true|1000000|3");
    sql(`delete from public.crm_lead_vendas where lead_id = '${lead(40)}' and valor_cents = 700;`);
    expect(estado(40)).toBe("1050000|true|1000000|2");
    sql(`delete from public.crm_lead_vendas where lead_id = '${lead(40)}' and valor_cents = 50000;`);
    expect(estado(40)).toBe("1000000|false|-|0");
    expect(receitaDe("2027-09-01")).toBe(1000000);
    expect(receitaDe("2027-12-01")).toBe(0);
  });

  it("vale para o valor que veio dos produtos, e a volta é a soma deles", () => {
    novoNegocio(41);
    sql(`insert into public.crm_lead_itens (organization_id, lead_id, nome_snapshot, quantidade, valor_unitario_cents)
         values ('${COM}', '${lead(41)}', 'Item', 2, 4000);
         set session_replication_role = replica;
         update public.crm_leads set status = 'won', closed_at = '2028-02-10T15:00Z' where id = '${lead(41)}';`);
    registrar(41, 100, "2028-03-01");
    expect(receitaDe("2028-02-01")).toBe(8000);
    expect(receitaDe("2028-03-01")).toBe(100);
    expect(valorDe(41)).toBe("8100");
    apagarVendas(41);
    expect(estado(41)).toBe("8000|false|-|0");
  });

  it("Ganho sem valor, ou aberto, não ganha venda de fechamento; de fora ninguém a declara", () => {
    ganhoEmSetembro(42, { value_cents: "null" });
    registrar(42, 100, "2028-04-01");
    novoNegocio(43, { value_cents: "900" });
    sql(`insert into public.crm_lead_vendas (organization_id, lead_id, valor_cents, data, do_fechamento)
         values ('${COM}', '${lead(43)}', 100, '2028-04-01', true);`);
    expect(
      noBanco(`select count(*) || '|' || count(*) filter (where do_fechamento)
                 from public.crm_lead_vendas where lead_id in ('${lead(42)}', '${lead(43)}');`),
    ).toBe("2|0");
    apagarVendas(42);
    apagarVendas(43);
  });

  it("com mensalidade: o valor e a mensalidade do fechamento ficam no mês dele", () => {
    ganhoEmSetembro(44, { recurring_value_cents: "500", recurring_period: "'monthly'", closed_at: "'2028-05-10T15:00Z'" });
    registrar(44, 100, "2028-06-01");
    expect(
      como(
        GERENTE,
        `select string_agg(concat_ws(' ', to_char(closed_at, 'MM'), conta_venda, coalesce(value_cents::text, '-'), coalesce(recurring_value_cents::text, '-')), ' | '
                order by closed_at, conta_venda) from public.crm_ganhos where lead_id = '${lead(44)}';`,
      ),
    ).toBe("05 f - 500 | 05 t 1000000 - | 06 t 100 -");
    apagarVendas(44);
  });
});

describe("de quem é a venda", () => {
  const passarPara = (n: number, dono: string | null) =>
    sql(`set session_replication_role = replica;
         update public.crm_leads set owner_user_id = ${dono ? `'${dono}'` : "null"} where id = '${lead(n)}';`);
  const receitaDo = (dono: string, mes: string) =>
    Number(
      como(
        GERENTE,
        `select receita_cents from public.fn_receita_ganha_mensal('${COM}', '${mes}', 1, 'America/Sao_Paulo', null, '${dono}');`,
      ),
    );
  const desempenho = (de: string, ate: string, dono: string | null) =>
    JSON.parse(
      como(
        GERENTE,
        `select public.fn_desempenho_negocios('${COM}', '${de}', '${ate}', null, ${dono ? `'${dono}'` : "null"})::text;`,
      ),
    );
  const origem = (de: string, ate: string, dono: string | null) =>
    JSON.parse(
      como(
        GERENTE,
        `select (public.fn_desempenho_origens('${COM}', '${de}', '${ate}', null, ${dono ? `'${dono}'` : "null"})->'por_source')::text;`,
      ),
    ) as Array<Record<string, unknown>>;
  const NOVEMBRO = ["2029-11-01T03:00Z", "2029-12-01T03:00Z"] as const;
  const DEZEMBRO = ["2029-12-01T03:00Z", "2030-01-01T03:00Z"] as const;
  const DOIS_MESES = ["2029-11-01T03:00Z", "2030-01-01T03:00Z"] as const;
  const donosDe = (n: number) =>
    noBanco(`select string_agg(coalesce(owner_user_id::text, 'ninguém'), '|' order by data) from public.crm_lead_vendas where lead_id = '${lead(n)}';`);

  it("Ana vende em novembro, o negócio passa a Bruno em dezembro: novembro continua da Ana, sem contar duas vezes", () => {
    novoNegocio(60, { created_at: "'2029-11-02T12:00Z'", custom_fields: `'{"utm_source":"dono"}'` });
    registrar(60, 1000, "2029-11-05");
    passarPara(60, OUTRO_AGENTE);
    registrar(60, 300, "2029-12-05");
    expect(donosDe(60)).toBe(`${AGENTE}|${OUTRO_AGENTE}`);

    expect([receitaDo(AGENTE, "2029-11-01"), receitaDo(OUTRO_AGENTE, "2029-11-01")]).toEqual([1000, 0]);
    expect([receitaDo(AGENTE, "2029-12-01"), receitaDo(OUTRO_AGENTE, "2029-12-01")]).toEqual([0, 300]);
    expect(receitaDe("2029-11-01") + receitaDe("2029-12-01")).toBe(1300);

    // O ganho segue o dono da venda; o "criado" e o "aberto" seguem o dono do negócio.
    const cartao = (janela: readonly [string, string], dono: string | null) => {
      const { cartoes } = desempenho(...janela, dono);
      return [cartoes.criados.quantidade, cartoes.ganhos.quantidade, cartoes.ganhos.valor_cents, cartoes.carteira.quantidade > 0];
    };
    expect(cartao(NOVEMBRO, AGENTE).slice(0, 3)).toEqual([0, 1, 1000]);
    expect(cartao(DEZEMBRO, AGENTE).slice(0, 3)).toEqual([0, 0, 0]);
    expect(cartao(NOVEMBRO, OUTRO_AGENTE)).toEqual([1, 0, 0, true]);
    expect(cartao(DEZEMBRO, OUTRO_AGENTE)).toEqual([0, 1, 300, true]);
    expect(cartao(DOIS_MESES, null).slice(0, 3)).toEqual([1, 2, 1300]);
    const ranking = desempenho(...DOIS_MESES, null).atendentes as Array<Record<string, unknown>>;
    expect(ranking.map((a) => [a.user_id, a.criados, a.ganhos, a.valor_ganho_cents])).toEqual([
      [AGENTE, 0, 1, 1000],
      [OUTRO_AGENTE, 1, 1, 300],
    ]);

    const linha = (dono: string | null) =>
      origem(...DOIS_MESES, dono).filter((o) => o.chave === "dono").map((o) => [o.total, o.ganhos, o.valor_ganho_cents, o.abertos]);
    expect(linha(AGENTE)).toEqual([[0, 1, 1000, 0]]);
    expect(linha(OUTRO_AGENTE)).toEqual([[1, 1, 300, 1]]);
    expect(linha(null)).toEqual([[1, 2, 1300, 1]]);
  });

  it("negócio perdido depois da venda: a perda é do dono atual, a venda continua de quem vendeu", () => {
    sql(`set session_replication_role = replica;
         update public.crm_leads set status = 'lost', lost_reason = 'price', closed_at = '2029-12-20T12:00Z' where id = '${lead(60)}';`);
    const cartoes = (dono: string) => desempenho(...DOIS_MESES, dono).cartoes;
    expect(cartoes(AGENTE).perdidos.quantidade).toBe(0);
    expect(cartoes(AGENTE).ganhos).toEqual({ quantidade: 1, valor_cents: 1000 });
    expect(cartoes(OUTRO_AGENTE).perdidos.quantidade).toBe(1);
  });

  it("a visibilidade não mudou: o atendente que perdeu o acesso ao negócio não lê a venda antiga", () => {
    const conta = `select count(*) from public.crm_ganhos where lead_id = '${lead(60)}';`;
    expect(countAs(AGENTE, conta)).toBe(0);
    expect(countAs(OUTRO_AGENTE, conta)).toBe(2);
    apagarVendas(60);
  });

  it("sem dono fica sem dono: nem de fora, nem o dono que o negócio ganhar depois", () => {
    novoNegocio(61, { owner_user_id: "null" });
    sql(`insert into public.crm_lead_vendas (organization_id, lead_id, valor_cents, data, owner_user_id)
         values ('${COM}', '${lead(61)}', 100, '2030-02-01', '${AGENTE}');`);
    passarPara(61, OUTRO_AGENTE);
    sql(`update public.crm_lead_vendas set owner_user_id = '${GERENTE}' where lead_id = '${lead(61)}';`);
    expect(donosDe(61)).toBe("ninguém");
    expect(receitaDo(OUTRO_AGENTE, "2030-02-01")).toBe(0);
    expect(receitaDe("2030-02-01")).toBe(100);
    apagarVendas(61);
  });

  it("o valor do fechamento leva o dono do negócio, e excluir o usuário deixa a venda sem dono", () => {
    const EX = id("1111", 9);
    sql(`set session_replication_role = replica;
         insert into auth.users (id, email) values ('${EX}', 'v-ex@invariant.test');`);
    novoNegocio(62, { status: "'won'", closed_at: "'2030-03-10T15:00Z'", value_cents: "5000", owner_user_id: `'${EX}'` });
    registrar(62, 200, "2030-04-01");
    expect(donosDe(62)).toBe(`${EX}|${EX}`);
    sql(`delete from auth.users where id = '${EX}';`);
    expect(donosDe(62)).toBe("ninguém|ninguém");
    expect(receitaDe("2030-03-01")).toBe(5000);
    apagarVendas(62);
  });
});

describe("a chave da tentativa, gravada na venda", () => {
  const CHAVE = id("7777", 1);
  const comChave = (n: number, empresa = COM) =>
    sql(`insert into public.crm_lead_vendas (organization_id, lead_id, valor_cents, data, chave_idempotencia)
         values ('${empresa}', '${lead(n)}', 100, '2030-05-01', '${CHAVE}');`);

  it("é única por empresa, em qualquer negócio; sem chave, a recompra igual entra", () => {
    novoNegocio(70);
    novoNegocio(71);
    comChave(70);
    expect(() => comChave(70)).toThrow(/crm_lead_vendas_chave_uidx/);
    expect(() => comChave(71)).toThrow(/crm_lead_vendas_chave_uidx/);
    expect(valorDe(70)).toBe("100");
    registrar(70, 100, "2030-05-01");
    registrar(70, 100, "2030-05-01");
    expect(valorDe(70)).toBe("300");
    novoNegocio(72, { organization_id: `'${SEM}'`, pipeline_id: `'${FUNIL_SEM}'`, stage_id: `'${ETAPA_SEM}'`, owner_user_id: "null" });
    comChave(72, SEM);
    expect(valorDe(72)).toBe("100");
    apagarVendas(70);
    apagarVendas(72);
  });
});

describe("a moeda do negócio com venda", () => {
  it("a sessão não a troca pela REST; sem venda, troca; declarar a que faltava passa", () => {
    const trocar = (n: number, moeda: string) =>
      como(GERENTE, `update public.crm_leads set currency = '${moeda}' where id = '${lead(n)}';`);
    const moedaDe = (n: number) => noBanco(`select currency from public.crm_leads where id = '${lead(n)}';`);
    novoNegocio(80);
    registrar(80, 100, "2030-06-01");
    expect(() => trocar(80, "USD")).toThrow(/moeda não muda/);
    trocar(80, "BRL");
    expect(moedaDe(80)).toBe("BRL");
    apagarVendas(80);
    trocar(80, "USD");
    expect(moedaDe(80)).toBe("USD");
    novoNegocio(81, { currency: "null" });
    registrar(81, 100, "2030-06-01");
    trocar(81, "BRL");
    expect(moedaDe(81)).toBe("BRL");
    apagarVendas(81);
  });
});

describe("excluir negócio com venda registrada", () => {
  const auditoria = (n: number) =>
    noBanco(`select coalesce(json_agg(json_build_array(actor_user_id, action, metadata->'quantidade', metadata->'valor_cents', metadata->'currency',
                    jsonb_array_length(metadata->'vendas'))), '[]')::text
               from public.api_audit_log where organization_id = '${COM}' and resource_id = '${lead(n)}';`).replace(/\s/g, "");

  const excluir = (pessoa: string, n: number) =>
    como(pessoa, `delete from public.crm_leads where id = '${lead(n)}';`);
  const existe = (n: number) => noBanco(`select count(*) from public.crm_leads where id = '${lead(n)}';`);

  it("o atendente dono exclui o negócio sem venda, e é barrado no que tem", () => {
    novoNegocio(50);
    excluir(AGENTE, 50);
    expect(existe(50)).toBe("0");
    novoNegocio(51);
    registrar(51, 100, "2028-07-01");
    expect(() => excluir(AGENTE, 51)).toThrow(/só pode ser excluído por um gerente/);
    expect(existe(51)).toBe("1");
    expect([auditoria(50), auditoria(51)]).toEqual(["[]", "[]"]);
  });

  it("o gerente exclui pela REST, as vendas vão junto e a auditoria guarda o que foi, uma vez", () => {
    sql(`update public.crm_lead_vendas set observacao = 'texto livre' where lead_id = '${lead(51)}';`);
    excluir(GERENTE, 51);
    expect(auditoria(51)).toBe(`[["${GERENTE}","lead.deleted_with_sales",1,100,"BRL",1]]`);
    expect(noBanco(`select count(*) from public.api_audit_log where resource_id = '${lead(51)}' and metadata::text like '%texto livre%';`)).toBe("0");
    expect(existe(51)).toBe("0");
    expect(noBanco(`select count(*) from public.crm_lead_vendas where lead_id = '${lead(51)}';`)).toBe("0");
  });
});

describe("quem lê e quem escreve", () => {
  beforeAll(() => {
    novoNegocio(20);
    registrar(20, 4200, "2026-12-01", "anotação");
  });

  const conta = (tabela: string) => `select count(*) from public.${tabela} where lead_id = '${lead(20)}';`;

  it("o dono e o gerente leem; o atendente sem acesso ao negócio e a outra empresa, não", () => {
    for (const tabela of ["crm_lead_vendas", "crm_ganhos"]) {
      expect(countAs(AGENTE, conta(tabela))).toBe(1);
      expect(countAs(GERENTE, conta(tabela))).toBe(1);
      expect(countAs(OUTRO_AGENTE, conta(tabela))).toBe(0);
      expect(countAs(GERENTE_SEM, conta(tabela))).toBe(0);
    }
  });

  it("a sessão não insere, não altera e não apaga: só o servidor", () => {
    for (const comando of [
      `insert into public.crm_lead_vendas (organization_id, lead_id, valor_cents, data) values ('${COM}', '${lead(20)}', 1, '2026-12-01');`,
      `update public.crm_lead_vendas set valor_cents = 1 where lead_id = '${lead(20)}';`,
      `delete from public.crm_lead_vendas where lead_id = '${lead(20)}';`,
    ]) {
      expect(() => como(GERENTE, comando)).toThrow(/permission denied/);
    }
  });

  it("anon não lê a tabela nem a view", () => {
    for (const tabela of ["crm_lead_vendas", "crm_ganhos"]) {
      expect(noBanco(`select has_table_privilege('anon', 'public.${tabela}', 'select');`)).toBe("f");
    }
  });
});

describe("LGPD", () => {
  it("anonimizar o contato apaga a observação, preserva valor e data, e texto novo não entra", () => {
    novoNegocio(30, { contact_id: `'${CONTATO}'` });
    registrar(30, 6600, "2026-12-02", "texto livre sobre a pessoa");
    sql(`update public.contacts set is_anonymized = true, anonymized_at = now() where id = '${CONTATO}';`);
    registrar(30, 100, "2026-12-03", "texto novo");
    expect(
      noBanco(
        `select string_agg(valor_cents || ' ' || data || ' ' || coalesce(observacao, '-'), ' | ' order by data)
           from public.crm_lead_vendas where lead_id = '${lead(30)}';`,
      ),
    ).toBe("6600 2026-12-02 - | 100 2026-12-03 -");
  });

  it("observação nova também não entra quando o anonimizado é um contato VINCULADO ao negócio", () => {
    novoNegocio(31);
    registrar(31, 100, "2026-12-03", "antes do vínculo");
    sql(`insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
         values ('${COM}', '${lead(31)}', 'contact', '${CONTATO}', 'related');`);
    registrar(31, 200, "2026-12-04", "texto novo");
    expect(
      noBanco(`select string_agg(coalesce(observacao, '-'), '|' order by data) from public.crm_lead_vendas where lead_id = '${lead(31)}';`),
    ).toBe("antes do vínculo|-");
  });
});
