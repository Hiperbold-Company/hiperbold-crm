/**
 * FUSÃO E ANONIMIZAÇÃO SÃO DO SERVIDOR (migrations 1309 e 1310).
 *
 * 1309: a sessão não grava `is_merged_into`, `merged_at`, `is_anonymized` nem
 * `anonymized_at` em `contacts`. A cascata da anonimização segue as fichas unidas, então
 * quem escreve a união escolhe quem é apagado junto. Os caminhos legítimos continuam: a
 * fusão (gerente), o botão (admin) e o worker (chave de serviço).
 *
 * 1310: a limpeza do que é de OUTRA pessoa usa a identificação de todas as fichas unidas,
 * em qualquer nível; e o botão numa ficha já anonimizada alcança a absorvida que ficou.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const ORG = "13090000-0000-4000-8000-00000000000a";
const AGENTE = "13090000-b0b0-4000-8000-000000000001";
const GERENTE = "13090000-b0b0-4000-8000-000000000002";
const ADMIN = "13090000-b0b0-4000-8000-000000000003";
const FUNIL = "13090000-0000-4000-8000-000000000301";
const ETAPA = "13090000-0000-4000-8000-000000000302";
const contato = (n: number) => `13090000-1111-4000-8000-${String(n).padStart(12, "0")}`;
const negocio = (n: number) => `13090000-3333-4000-8000-${String(n).padStart(12, "0")}`;
const MARCA = "[contato anonimizado]";
const RECUSA = "contacts_fusao_e_anonimizacao_so_pelo_servidor";

const comoSessao = (usuario: string, comando: string) =>
  sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated","aal":"aal2"}', false);
    ${comando}
  `);
const recusa = (usuario: string, comando: string): string => {
  try {
    comoSessao(usuario, comando);
    return "";
  } catch (err) {
    return motivoDoErro(err);
  }
};
const ficha = (id: string) => JSON.parse(sql(`select to_jsonb(c)::text from public.contacts c where id = '${id}';`));
const descricao = (id: string) => sql(`select description from public.crm_leads where id = '${id}';`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${AGENTE}', 'agente-1309@invariant.test'), ('${GERENTE}', 'gerente-1309@invariant.test'), ('${ADMIN}', 'admin-1309@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'lgpd-1309', 'Org', 'Org');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${AGENTE}', '${ORG}', 'agent', now()), ('${GERENTE}', '${ORG}', 'manager', now()), ('${ADMIN}', '${ORG}', 'admin', now());
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-1309');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Entrada', 'entrada-1309', 1000);
  `);
});

describe("1309: a sessão não grava fusão nem anonimização", () => {
  const VITIMA = contato(1);
  const OUTRA = contato(2);
  const CAMPOS: Array<[string, string]> = [
    ["is_merged_into", `'${OUTRA}'`],
    ["merged_at", "now()"],
    ["is_anonymized", "true"],
    ["anonymized_at", "now()"],
  ];

  beforeAll(() => {
    sql(`insert into public.contacts (id, organization_id, name, display_name) values
      ('${VITIMA}', '${ORG}', 'Vitima', 'Vitima'), ('${OUTRA}', '${ORG}', 'Outra', 'Outra');`);
  });

  it.each(CAMPOS)("atendente é recusado em %s, criando e editando", (campo, valor) => {
    const antes = ficha(VITIMA);
    expect(recusa(AGENTE, `update public.contacts set ${campo} = ${valor} where id = '${VITIMA}';`)).toContain(RECUSA);
    expect(
      recusa(AGENTE, `insert into public.contacts (organization_id, name, ${campo}) values ('${ORG}', 'Forjada 1309', ${valor});`),
    ).toContain(RECUSA);
    expect(ficha(VITIMA)).toEqual(antes);
    expect(sql(`select count(*) from public.contacts where name = 'Forjada 1309';`)).toBe("0");
  });

  it("nem o par que o banco aceitaria: anonimizada com data", () => {
    expect(
      recusa(AGENTE, `update public.contacts set is_anonymized = true, anonymized_at = now() where id = '${VITIMA}';`),
    ).toContain(RECUSA);
    expect(ficha(VITIMA).is_anonymized).toBe(false);
  });

  it("gerente e admin também passam pela função, nunca pela tabela", () => {
    for (const usuario of [GERENTE, ADMIN]) {
      expect(recusa(usuario, `update public.contacts set is_merged_into = '${OUTRA}' where id = '${VITIMA}';`)).toContain(RECUSA);
    }
  });

  it("nem por upsert, na parte que cria ou na que edita", () => {
    const antes = ficha(VITIMA);
    const upsert = (campo: string, valor: string, edicao: string) =>
      recusa(
        AGENTE,
        `insert into public.contacts (id, organization_id, name, ${campo}) values ('${VITIMA}', '${ORG}', 'Vitima', ${valor})
         on conflict (id) do update set ${edicao};`,
      );
    expect(upsert("is_merged_into", `'${OUTRA}'`, "is_merged_into = excluded.is_merged_into")).toContain(RECUSA);
    // A linha criada é limpa, e a marca só entra no conflito.
    expect(upsert("display_name", "'Vitima'", `is_merged_into = '${OUTRA}'`)).toContain(RECUSA);
    expect(ficha(VITIMA)).toEqual(antes);
  });

  it("a sessão não desfaz a união", () => {
    const [principal, absorvida] = [8, 9].map(contato);
    sql(`insert into public.contacts (id, organization_id, name) values ('${principal}', '${ORG}', 'Principal 8');
         insert into public.contacts (id, organization_id, name, is_merged_into, merged_at) values ('${absorvida}', '${ORG}', 'Absorvida 9', '${principal}', now());`);
    expect(recusa(AGENTE, `update public.contacts set is_merged_into = null where id = '${absorvida}';`)).toContain(RECUSA);
    expect(recusa(AGENTE, `update public.contacts set is_merged_into = null, merged_at = null where id = '${absorvida}';`)).toContain(RECUSA);
    expect(ficha(absorvida!).is_merged_into).toBe(principal);
  });

  it("anon não alcança a ficha e, se um dia alcançar, o gatilho recusa", () => {
    const antes = ficha(VITIMA);
    const uniao = `update public.contacts set is_merged_into = '${OUTRA}' where id = '${VITIMA}';`;
    const tentar = (comando: string) => {
      try {
        sql(comando);
        return "";
      } catch (err) {
        return motivoDoErro(err);
      }
    };
    tentar(`set role anon; ${uniao}`);
    expect(ficha(VITIMA)).toEqual(antes);
    // Dá a anon o que falta para chegar à linha; o erro desfaz a transação inteira.
    const comAcesso = tentar(`begin;
      grant select, insert, update on public.contacts to anon;
      grant execute on all functions in schema public to anon;
      create policy anon_1309 on public.contacts for all to anon using (true) with check (true);
      set local role anon; ${uniao} commit;`);
    expect(comAcesso).toContain(RECUSA);
    expect(ficha(VITIMA)).toEqual(antes);
  });

  it("atendente segue criando e editando nome, telefone e e-mail", () => {
    const nova = contato(3);
    comoSessao(
      AGENTE,
      `insert into public.contacts (id, organization_id, name, phone_number, email) values ('${nova}', '${ORG}', 'Nova', '+5511900000003', 'nova@exemplo.test');
       update public.contacts set name = 'Editada', phone_number = '+5511900000033', email = 'editada@exemplo.test' where id = '${nova}';`,
    );
    expect(ficha(nova)).toMatchObject({
      name: "Editada",
      phone_number: "+5511900000033",
      email: "editada@exemplo.test",
      is_anonymized: false,
      is_merged_into: null,
    });
  });

  it("a fusão pelo gerente, o botão do admin e o worker continuam", () => {
    const [principal, absorvida, pelaTela, peloWorker] = [4, 5, 6, 7].map(contato);
    sql(`insert into public.contacts (id, organization_id, name, display_name) values
      ('${principal}', '${ORG}', 'Principal', 'Principal'), ('${absorvida}', '${ORG}', 'Absorvida', 'Absorvida'),
      ('${pelaTela}', '${ORG}', 'Pela Tela', 'Pela Tela'), ('${peloWorker}', '${ORG}', 'Pelo Worker', 'Pelo Worker');`);

    comoSessao(GERENTE, `select public.fn_mesclar_contatos('${ORG}', '${principal}', array['${absorvida}']::uuid[]);`);
    expect(ficha(absorvida!)).toMatchObject({ is_merged_into: principal, merged_at: expect.any(String) });

    comoSessao(ADMIN, `select public.fn_lgpd_anonymize_contact('${ORG}', '${pelaTela}');`);
    expect(ficha(pelaTela!)).toMatchObject({ is_anonymized: true, anonymized_at: expect.any(String) });
    // E a sessão não desfaz.
    expect(recusa(AGENTE, `update public.contacts set is_anonymized = false where id = '${pelaTela}';`)).toContain(RECUSA);

    sql(`set role service_role; select public.fn_lgpd_cascade_redact_contact('${ORG}', '${peloWorker}', null);`);
    expect(ficha(peloWorker!).is_anonymized).toBe(true);
  });
});

describe("1310: a cadeia de fusões inteira conta como a mesma pessoa", () => {
  // `fn_mesclar_contatos` achata a cadeia; a de níveis existe em dado antigo ou importado.
  const cadeia = (base: number, meioAnonimizado: boolean) => {
    const [principal, meio, funda, dona] = [base, base + 1, base + 2, base + 3].map(contato);
    sql(`
      insert into public.contacts (id, organization_id, name, display_name, email, phone_number, is_merged_into, is_anonymized, anonymized_at) values
        ('${principal}', '${ORG}', 'Carla Nunes Prado', 'Carla Nunes Prado', 'carla${base}@exemplo.test', '+55119777${base}1', null, false, null);
      insert into public.contacts (id, organization_id, name, display_name, email, phone_number, is_merged_into, is_anonymized, anonymized_at) values
        ('${meio}', '${ORG}', ${meioAnonimizado ? "'Cliente Anonimizado #x', 'Cliente Anonimizado #x', null, null" : `'Carlinha Meireles', 'Carlinha Meireles', 'meio${base}@exemplo.test', '+55119777${base}2'`}, '${principal}', ${meioAnonimizado}, ${meioAnonimizado ? "now()" : "null"});
      insert into public.contacts (id, organization_id, name, display_name, email, phone_number, is_merged_into, is_anonymized, anonymized_at) values
        ('${funda}', '${ORG}', 'Carlota Ferraz Vidal', 'Carlota Ferraz Vidal', 'funda${base}@exemplo.test', '+55119777${base}3', '${meio}', false, null),
        ('${dona}', '${ORG}', 'Ana Braga', 'Ana Braga', 'ana${base}@exemplo.test', '+55119888${base}4', null, false, null);
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, description) values
        ('${negocio(base)}', '${ORG}', '${FUNIL}', '${ETAPA}', '${dona}', 'Casa da Ana',
         'Ana Braga decide com Carlota Ferraz Vidal, funda${base}@exemplo.test, 55119777${base}3, e Carla Nunes Prado');
      insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind) values
        ('${ORG}', '${negocio(base)}', 'contact', '${principal}', 'related');
    `);
    return { principal: principal!, meio: meio!, funda: funda!, dona: dona! };
  };

  it.each([
    ["as três com os dados", 1001, false],
    ["a do meio já anonimizada", 1101, true],
  ])("três níveis, %s: a ficha mais funda sai do negócio de outra pessoa", (_nome, base, meioAnonimizado) => {
    const c = cadeia(base, meioAnonimizado);
    const donaAntes = ficha(c.dona);
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG}', '${c.principal}', null);`);
    expect(descricao(negocio(base))).toBe(`Ana Braga decide com ${MARCA}, ${MARCA}, ${MARCA}, e ${MARCA}`);
    for (const id of [c.principal, c.meio, c.funda]) expect(ficha(id)).toMatchObject({ is_anonymized: true, email: null, phone_number: null });
    expect(ficha(c.dona)).toEqual(donaAntes);
    expect(sql(`select title from public.crm_leads where id = '${negocio(base)}';`)).toBe("Casa da Ana");
  });
});

describe("1310: o botão numa ficha já anonimizada", () => {
  it("alcança a absorvida que ficou com os dados e mantém a data original", () => {
    const [principal, absorvida] = [1201, 1202].map(contato);
    sql(`
      insert into public.contacts (id, organization_id, name, is_anonymized, anonymized_at)
        values ('${principal}', '${ORG}', 'Cliente Anonimizado #y', true, '2026-10-01T12:00:00Z');
      insert into public.contacts (id, organization_id, name, email, phone_number, is_merged_into, merged_at)
        values ('${absorvida}', '${ORG}', 'Paula Intacta Souza', 'paula@exemplo.test', '+5511955550099', '${principal}', now());
    `);
    const retorno = comoSessao(ADMIN, `select public.fn_lgpd_anonymize_contact('${ORG}', '${principal}')::text;`);
    expect(JSON.parse(retorno.slice(retorno.lastIndexOf('{"')))).toMatchObject({ already_anonymized: true, fichas_unidas: 1 });
    expect(retorno).toContain("2026-10-01T12:00:00");
    expect(ficha(absorvida!)).toMatchObject({ is_anonymized: true, email: null, phone_number: null });
    expect(ficha(absorvida!).name).toMatch(/^Cliente Anonimizado/);
    expect(new Date(ficha(principal!).anonymized_at).toISOString()).toBe("2026-10-01T12:00:00.000Z");
  });

  it("a conta das fichas unidas vem também na primeira vez, e é zero quando não há nenhuma", () => {
    const [principal, absorvida] = [1211, 1212].map(contato);
    sql(`insert into public.contacts (id, organization_id, name) values ('${principal}', '${ORG}', 'Rita Moura');
         insert into public.contacts (id, organization_id, name, is_merged_into, merged_at) values ('${absorvida}', '${ORG}', 'Ritinha', '${principal}', now());`);
    const anonimizar = () => {
      const saida = comoSessao(ADMIN, `select public.fn_lgpd_anonymize_contact('${ORG}', '${principal}')::text;`);
      return JSON.parse(saida.slice(saida.lastIndexOf('{"')));
    };
    expect(anonimizar()).toMatchObject({ already_anonymized: false, fichas_unidas: 1 });
    expect(anonimizar()).toMatchObject({ already_anonymized: true, fichas_unidas: 0 });
  });

  it("limpa a absorvida também do negócio de outra pessoa", () => {
    const [principal, absorvida, dona] = [1221, 1222, 1223].map(contato);
    sql(`
      insert into public.contacts (id, organization_id, name, is_anonymized, anonymized_at)
        values ('${principal}', '${ORG}', 'Cliente Anonimizado #z', true, '2026-10-01T12:00:00Z');
      insert into public.contacts (id, organization_id, name, email, phone_number, is_merged_into, merged_at) values
        ('${absorvida}', '${ORG}', 'Paula Intacta Souza', 'paula1222@exemplo.test', '+5511955551222', '${principal}', now()),
        ('${dona}', '${ORG}', 'Ana Braga', 'ana1223@exemplo.test', '+5511955551223', null, null);
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, description) values
        ('${negocio(1221)}', '${ORG}', '${FUNIL}', '${ETAPA}', '${dona}', 'Casa da Ana',
         'Ana Braga decide com Paula Intacta Souza, paula1222@exemplo.test, 5511955551222');
      insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
        values ('${ORG}', '${negocio(1221)}', 'contact', '${principal}', 'related');
    `);
    const donaAntes = ficha(dona!);
    comoSessao(ADMIN, `select public.fn_lgpd_anonymize_contact('${ORG}', '${principal}');`);
    expect(descricao(negocio(1221))).toBe(`Ana Braga decide com ${MARCA}, ${MARCA}, ${MARCA}`);
    expect(ficha(dona!)).toEqual(donaAntes);
    expect(ficha(absorvida!)).toMatchObject({ is_anonymized: true, email: null });
  });

  it("as duas funções seguem com o prazo de 120 s, e quem pode chamar não mudou", () => {
    expect(
      sql(`select count(*) from pg_proc where pronamespace = 'public'::regnamespace
            and proname in ('fn_lgpd_anonymize_contact', 'fn_lgpd_cascade_redact_contact') and 'statement_timeout=120s' = any(proconfig);`),
    ).toBe("2");
    const pode = (papel: string, funcao: string) => sql(`select has_function_privilege('${papel}', 'public.${funcao}', 'execute');`);
    const botao = "fn_lgpd_anonymize_contact(uuid,uuid)";
    const cascata = "fn_lgpd_cascade_redact_contact(uuid,uuid,uuid)";
    expect([pode("anon", botao), pode("authenticated", botao), pode("service_role", botao)]).toEqual(["f", "t", "f"]);
    expect([pode("anon", cascata), pode("authenticated", cascata), pode("service_role", cascata)]).toEqual(["f", "f", "t"]);
  });
});

describe("1310: a ficha que reúne outras não é excluída pela sessão", () => {
  const par = (base: number) => {
    const [principal, absorvida] = [base, base + 1].map(contato);
    sql(`insert into public.contacts (id, organization_id, name) values ('${principal}', '${ORG}', 'Principal ${base}');
         insert into public.contacts (id, organization_id, name, email, is_merged_into, merged_at) values
           ('${absorvida}', '${ORG}', 'Absorvida ${base}', 'absorvida${base}@exemplo.test', '${principal}', now());`);
    return { principal: principal!, absorvida: absorvida! };
  };
  const existe = (id: string) => sql(`select count(*) from public.contacts where id = '${id}';`) === "1";

  it.each<[string, string, number, (id: string) => string]>([
    ["atendente, pela tabela", AGENTE, 1301, (id) => `delete from public.contacts where id = '${id}';`],
    ["atendente, pela lixeira", AGENTE, 1311, (id) => `select public.fn_apagar_contato_com_historico('${id}', '${ORG}');`],
    ["admin, pela lixeira", ADMIN, 1321, (id) => `select public.fn_apagar_contato_com_historico('${id}', '${ORG}');`],
  ])("%s", (_nome, usuario, base, comando) => {
    const p = par(base);
    expect(recusa(usuario, comando(p.principal))).toContain("contato_com_fichas_unidas");
    expect(existe(p.principal)).toBe(true);
    expect(ficha(p.absorvida).is_merged_into).toBe(p.principal);
  });

  it("no lote ela fica de fora, sem derrubar as outras", () => {
    const p = par(1331);
    const solta = contato(1333);
    sql(`insert into public.contacts (id, organization_id, name) values ('${solta}', '${ORG}', 'Solta');`);
    comoSessao(GERENTE, `select public.fn_excluir_contatos_em_lote('${ORG}', array['${p.principal}', '${solta}']::uuid[]);`);
    expect([existe(p.principal), existe(solta)]).toEqual([true, false]);
    expect(ficha(p.absorvida).is_merged_into).toBe(p.principal);
  });

  it("depois de anonimizar tudo, a ficha que reunia outras sai: não há mais dado a soltar", () => {
    const p = par(1361);
    const lixeira = `select public.fn_apagar_contato_com_historico('${p.principal}', '${ORG}');`;
    expect(recusa(ADMIN, lixeira)).toContain("contato_com_fichas_unidas");
    comoSessao(ADMIN, `select public.fn_lgpd_anonymize_contact('${ORG}', '${p.principal}');`);
    expect(ficha(p.absorvida).is_anonymized).toBe(true);
    comoSessao(ADMIN, lixeira);
    expect(existe(p.principal)).toBe(false);
  });

  it("no lote também: a unida que já foi anonimizada não segura a principal", () => {
    const p = par(1371);
    sql(`update public.contacts set is_anonymized = true, anonymized_at = now(), name = null, email = null where id = '${p.absorvida}';`);
    comoSessao(GERENTE, `select public.fn_excluir_contatos_em_lote('${ORG}', array['${p.principal}']::uuid[]);`);
    expect([existe(p.principal), existe(p.absorvida)]).toEqual([false, true]);
  });

  it("a ficha sem outras unidas sai, e o serviço segue podendo", () => {
    const p = par(1341);
    const solta = contato(1343);
    sql(`insert into public.contacts (id, organization_id, name) values ('${solta}', '${ORG}', 'Solta');`);
    comoSessao(AGENTE, `delete from public.contacts where id = '${solta}';`);
    sql(`set role service_role; delete from public.contacts where id = '${p.principal}';`);
    expect([existe(solta), existe(p.principal), existe(p.absorvida)]).toEqual([false, false, true]);
  });

  it("excluir a empresa inteira leva as unidas junto, mesmo com uma sessão ligada", () => {
    const outraOrg = "13090000-0000-4000-8000-00000000000b";
    const [principal, absorvida] = [1351, 1352].map(contato);
    sql(`insert into public.organizations (id, slug, legal_name, display_name) values ('${outraOrg}', 'lgpd-1309-b', 'B', 'B');
         insert into public.contacts (id, organization_id, name) values ('${principal}', '${outraOrg}', 'Principal B');
         insert into public.contacts (id, organization_id, name, is_merged_into, merged_at) values ('${absorvida}', '${outraOrg}', 'Absorvida B', '${principal}', now());`);
    sql(`select set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated","aal":"aal2"}', false);
         delete from public.organizations where id = '${outraOrg}';`);
    expect([existe(principal!), existe(absorvida!)]).toEqual([false, false]);
  });
});
