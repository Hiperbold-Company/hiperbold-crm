/**
 * NA DÚVIDA, FICA O DADO DE QUEM NÃO PEDIU EXCLUSÃO (migration 1294).
 *
 * Anonimizar B tira do negócio de A só o que é inequivocamente de B. Nome de uma palavra
 * é também o da atendente, o da "Dra. Ana Souza" e o de uma cidade; o e-mail e o telefone
 * que A usa também são dela; o cartão de outra pessoa na mesma mensagem não é de B.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG = "12941000-0000-4000-8000-00000000000a";
const ATENDENTE = "12941000-0000-4000-8000-000000000101";
const VIZINHA = "12941000-0000-4000-8000-00000000000b";
const SESSAO = "12941000-0000-4000-8000-0000000000c5";
const FUNIL = "12941000-0000-4000-8000-000000000301";
const ETAPA = "12941000-0000-4000-8000-000000000302";
const MARCA = "[contato anonimizado]";
const contato = (n: number) => `12941000-1111-4000-8000-${String(n).padStart(12, "0")}`;
const conversa = (n: number) => `12941000-2222-4000-8000-${String(n).padStart(12, "0")}`;
const negocio = (n: number) => `12941000-3333-4000-8000-${String(n).padStart(12, "0")}`;

/** Principal do negócio; o segundo telefone dela está em contact_phones. */
const A = contato(1);
const ANA = contato(2);
const VITORIA = contato(3);
/** Mesmo nome completo da atendente. */
const HOMONIMA_DA_EQUIPE = contato(4);
/** Mesmo nome completo de VINCULADO, ligado ao mesmo negócio. */
const HOMONIMO = contato(5);
const VINCULADO = contato(6);
/** Telefone 11 95555-0007. */
const COM_CARTAO = contato(7);
/** Ficha que ficou da fusão em UNIDA. */
const UNIDA = contato(8);
const ABSORVIDA = contato(9);
/** O nome completo é também o de uma conexão da empresa. */
const DA_CONEXAO = contato(10);
/** O nome completo está dentro da razão social da empresa. */
const DA_RAZAO_SOCIAL = contato(11);

const cartao = (nome: string, tel: string) =>
  `BEGIN:VCARD\nVERSION:3.0\nFN:${nome}\nTEL;type=CELL;waid=${tel}:+${tel}\nEND:VCARD`;
const DOIS_CARTOES = `${cartao("Caio Reis", "5511966660003")}\n${cartao("Setinho", "5511955550007")}`;
/** Os mesmos dígitos em outro DDD, e sem DDD. */
const OUTRO_DDD = "ligar no 21 95555-0007 ou 95555-0007";

const um = (consulta: string) => sql(consulta);
const lead = (n: number) => JSON.parse(um(`select to_jsonb(l) from public.crm_leads l where id = '${negocio(n)}';`));
const corpos = (n: number) =>
  JSON.parse(um(`select jsonb_agg(body order by created_at) from public.messages where conversation_id = '${conversa(n)}';`));

beforeAll(() => {
  let minuto = 0;
  const mensagem = (conv: number, dono: string, tipo: string, corpo: string) => `
    insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body, external_id, created_at)
    values ('${ORG}', '${conversa(conv)}', '${SESSAO}', '${dono}', '${tipo}', 'inbound', 'received', 'crm', '${corpo}', gen_random_uuid()::text, now() - interval '1 day' + interval '${++minuto} minutes');`;
  const negocioDe = (n: number, titulo: string, descricao: string, campos: object = {}, origem: object = {}) => `
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, description, custom_fields, source_metadata)
    values ('${negocio(n)}', '${ORG}', '${FUNIL}', '${ETAPA}', '${A}', '${titulo}', '${descricao}', '${JSON.stringify(campos)}', '${JSON.stringify(origem)}');`;
  const vinculo = (n: number, quem: string) => `
    insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
    values ('${ORG}', '${negocio(n)}', 'contact', '${quem}', 'related');`;
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'lgpd-1294-duvida', 'Clínica Helena Castro Ltda', 'Org');
    insert into auth.users (id, email, raw_user_meta_data) values ('${ATENDENTE}', 'atendente-1294@invariant.test', '{"full_name":"Ana Paula Lima"}');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${ATENDENTE}', '${ORG}', 'agent', now());
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, display_name)
      values ('${SESSAO}', '${ORG}', 'lgpd-1294-duvida', '\\x00'::bytea, 'Paulo Nunes');
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-duvida');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Entrada', 'entrada-duvida', 1000);
    insert into public.custom_field_definitions (organization_id, entidade, key, label, type, config) values
      ('${ORG}', 'negocio', 'conjuge', 'Cônjuge', 'text', '{}'),
      ('${ORG}', 'negocio', 'cidade', 'Cidade', 'text', '{}'),
      ('${ORG}', 'negocio', 'unidade', 'Unidade', 'select', '{"options":["Vitória","Ana Paula Lima"]}');
    insert into public.contacts (id, organization_id, name, display_name, email, phone_number) values
      ('${A}', '${ORG}', 'Clara Prado', 'Clara Prado', 'casa@exemplo.test', '+5511988880001'),
      ('${ANA}', '${ORG}', 'Ana', 'Ana', 'ana@exemplo.test', '+5511955550002'),
      ('${VITORIA}', '${ORG}', 'Vitória', 'Vitória', null, '+5511955550003'),
      ('${HOMONIMA_DA_EQUIPE}', '${ORG}', 'Ana Paula Lima', 'Ana Paula Lima', null, '+5511955550004'),
      ('${HOMONIMO}', '${ORG}', 'José Santos', 'José Santos', null, '+5511955550005'),
      ('${VINCULADO}', '${ORG}', 'José Santos', 'José Santos', null, '+5511955550006'),
      ('${COM_CARTAO}', '${ORG}', 'Sete Lagoas', 'Sete Lagoas', null, '+5511955550007'),
      ('${UNIDA}', '${ORG}', 'Rita Moura Dias', 'Rita Moura Dias', null, '+5511955550008'),
      ('${ABSORVIDA}', '${ORG}', 'Ritinha Moura', 'Ritinha Moura', 'ritinha@exemplo.test', '+5511955550009'),
      ('${DA_CONEXAO}', '${ORG}', 'Paulo Nunes', 'Paulo Nunes', null, '+5511955550021'),
      ('${DA_RAZAO_SOCIAL}', '${ORG}', 'Helena Castro', 'Helena Castro', null, '+5511955550022');
    update public.contacts set is_merged_into = '${UNIDA}' where id = '${ABSORVIDA}';
    insert into public.contact_phones (organization_id, contact_id, phone_number, tipo) values ('${ORG}', '${A}', '+5511922220001', 'celular');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status) values
      ('${conversa(1)}', '${ORG}', '${A}', '${SESSAO}', 'open');
    ${negocioDe(1, "Consulta com a Dra. Ana Souza", "Ana (atendente) ligou. Tel da Ana: 11 95555-0002", { conjuge: "Ana", observacao: "Ana" }, { campanha: "Ana" })}
    ${negocioDe(2, "Casa em Vitória", "visita em Vitória", { conjuge: "Vitória", cidade: "Vitória", unidade: "Vitória" }, { cidade: "Vitória" })}
    ${negocioDe(3, "Sala", "Ana Paula Lima atende; 11 95555-0004", { unidade: "Ana Paula Lima" })}
    ${negocioDe(4, "Galpão", "sócio José Santos, 11 95555-0005")}
    ${negocioDe(5, "Terreno", OUTRO_DDD)}
    ${negocioDe(6, "Loja", "indicada por Ritinha Moura, ritinha@exemplo.test, e Rita Moura Dias")}
    ${negocioDe(7, "Vitória", "")}
    ${negocioDe(8, "Contrato", "Paulo Nunes atendeu, 11 95555-0021; Helena Castro assina, 11 95555-0022")}
    ${vinculo(8, DA_CONEXAO)} ${vinculo(8, DA_RAZAO_SOCIAL)}
    ${vinculo(1, ANA)} ${vinculo(2, VITORIA)} ${vinculo(7, VITORIA)} ${vinculo(3, HOMONIMA_DA_EQUIPE)}
    ${vinculo(4, HOMONIMO)} ${vinculo(4, VINCULADO)} ${vinculo(5, COM_CARTAO)} ${vinculo(6, UNIDA)}
    ${mensagem(1, A, "text", "A Dra. Ana Souza confirmou com a Ana")}
    ${mensagem(1, A, "contact", DOIS_CARTOES)}
    ${mensagem(1, A, "text", OUTRO_DDD)}
    select public.fn_lgpd_cascade_redact_contact('${ORG}', id::uuid, null)
      from unnest(array['${ANA}','${VITORIA}','${HOMONIMA_DA_EQUIPE}','${HOMONIMO}','${COM_CARTAO}','${UNIDA}','${DA_CONEXAO}','${DA_RAZAO_SOCIAL}']) id;
  `);
});

describe("1294: nome de uma palavra só", () => {
  it("não toca a Dra. Ana Souza, a atendente Ana nem a origem; o telefone de quem saiu, sim", () => {
    const n = lead(1);
    expect(n.title).toBe("Consulta com a Dra. Ana Souza");
    expect(n.description).toBe(`Ana (atendente) ligou. Tel da Ana: ${MARCA}`);
    expect(n.source_metadata).toEqual({ campanha: "Ana" });
    expect(corpos(1)[0]).toBe("A Dra. Ana Souza confirmou com a Ana");
  });

  it("só sai quando é o valor inteiro de um campo de pessoa", () => {
    expect(lead(2).custom_fields.conjuge).toBe(MARCA);
    // Título é texto livre: "Vitória" sozinha pode ser a cidade.
    expect(lead(7).title).toBe("Vitória");
    // Há uma Ana na equipe: na dúvida, fica até no campo de pessoa.
    expect(lead(1).custom_fields).toEqual({ conjuge: "Ana", observacao: "Ana" });
  });

  it("Vitória, a cidade, fica no texto, no campo de cidade, na opção e na origem", () => {
    expect(lead(2)).toMatchObject({
      title: "Casa em Vitória",
      description: "visita em Vitória",
      custom_fields: { conjuge: MARCA, cidade: "Vitória", unidade: "Vitória" },
      source_metadata: { cidade: "Vitória" },
    });
  });
});

describe("1294: homônimo", () => {
  it("nome completo igual ao de alguém da equipe fica, também em campo de opção", () => {
    expect(lead(3)).toMatchObject({
      description: `Ana Paula Lima atende; ${MARCA}`,
      custom_fields: { unidade: "Ana Paula Lima" },
    });
  });

  it("nome completo igual ao de outra pessoa do mesmo negócio fica", () => {
    expect(lead(4).description).toBe(`sócio José Santos, ${MARCA}`);
  });
});

describe("1294: o nome da própria empresa", () => {
  it("o da razão social e o de uma conexão ficam; os telefones de quem saiu, não", () => {
    expect(lead(8).description).toBe(`Paulo Nunes atendeu, ${MARCA}; Helena Castro assina, ${MARCA}`);
  });
});

describe("1294: e-mail e telefone que também são do contato principal", () => {
  it("ficam, inclusive o segundo telefone dele e o número da própria empresa", () => {
    const out = sql(`begin;
      update public.channel_sessions set phone_number = '+5511900000000' where id = '${SESSAO}';
      update public.crm_leads set description =
        'casa@exemplo.test, 11 98888-0001, (11) 92222-0001, 11 90000-0000, 11 95555-0010, so.dele@exemplo.test' where id = '${negocio(5)}';
      insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
        values ('${ORG}', '${negocio(5)}', 'contact', '${VINCULADO}', 'related');
      select public.fn_lgpd_tirar_titular_do_que_e_de_outro('${ORG}', '${VINCULADO}', array['Zeca Lobo Neto'],
        array['CASA@exemplo.test', 'so.dele@exemplo.test'],
        array['5511988880001', '5511922220001', '5511900000000', '5511955550010']);
      select 'R:' || description from public.crm_leads where id = '${negocio(5)}';
      rollback;`);
    expect(out).toContain(`R:casa@exemplo.test, 11 98888-0001, (11) 92222-0001, 11 90000-0000, ${MARCA}, ${MARCA}`);
  });
});

describe("1294: o que também é de outra pessoa vinculada, e o cartão com número compartilhado", () => {
  const compartilhado = (preparo: string, telefones: string[], emails: string[] = []) =>
    sql(`begin;
      ${preparo}
      insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
        values ('${ORG}', '${negocio(5)}', 'contact', '${ANA}', 'related'), ('${ORG}', '${negocio(5)}', 'contact', '${VINCULADO}', 'related');
      select public.fn_lgpd_tirar_titular_do_que_e_de_outro('${ORG}', '${ANA}', array['Zeca Lobo Neto'],
        array[${emails.map((e) => `'${e}'`).join(",")}]::text[], array[${telefones.map((t) => `'${t}'`).join(",")}]);
      select 'R:' || description from public.crm_leads where id = '${negocio(5)}';
      select 'C:' || replace(body, E'\\n', ' ') from public.messages where external_id = 'compartilhado';
      rollback;`);
  const cartaoDe = (tel: string) => `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body, metadata, external_id)
    values ('${ORG}', '${conversa(1)}', '${SESSAO}', '${A}', 'contact', 'inbound', 'received', 'crm', '${cartao("Portaria", tel)}', '{"shared_contact":{"name":"Portaria","phone_number":"+${tel}"}}', 'compartilhado');`;

  it("e-mail e telefone de outra pessoa vinculada ficam, também os extras; o só dele sai", () => {
    const out = compartilhado(
      `update public.contacts set email = 'jose@exemplo.test' where id = '${VINCULADO}';
       insert into public.contact_phones (organization_id, contact_id, phone_number, tipo) values ('${ORG}', '${VINCULADO}', '+5511922220006', 'celular');
       update public.crm_leads set description = 'jose@exemplo.test, 11 95555-0006, 11 92222-0006, 11 95555-0030' where id = '${negocio(5)}';`,
      ["5511955550006", "5511922220006", "5511955550030"],
      ["jose@exemplo.test"],
    );
    expect(out).toContain(`R:jose@exemplo.test, 11 95555-0006, 11 92222-0006, ${MARCA}`);
  });

  it.each([
    ["da empresa", "5511900000000"],
    ["do contato principal", "5511988880001"],
    ["do segundo telefone do principal", "5511922220001"],
    ["de outra pessoa vinculada", "5511955550006"],
  ])("o cartão com o número %s fica inteiro", (_de, tel) => {
    const out = compartilhado(
      `update public.channel_sessions set phone_number = '+5511900000000' where id = '${SESSAO}'; ${cartaoDe(tel)}`,
      [tel],
    );
    expect(out).toContain("C:BEGIN:VCARD VERSION:3.0 FN:Portaria");
    expect(out).toContain(`waid=${tel}`);
  });

  it("CONTROLE: o cartão com o número só dele sai", () => {
    expect(compartilhado(cartaoDe("5511955550030"), ["5511955550030"])).toContain(`C:${MARCA}`);
  });
});

describe("1294: telefone e cartão", () => {
  it("o mesmo número em outro DDD, ou sem DDD, fica", () => {
    expect(lead(5).description).toBe(OUTRO_DDD);
    expect(corpos(1)[2]).toBe(OUTRO_DDD);
  });

  it("de uma mensagem com dois cartões sai só o dele", () => {
    expect(corpos(1)[1]).toBe(`${cartao("Caio Reis", "5511966660003")}\n${MARCA}`);
  });
});

describe("1294: o prazo de quem a API chama", () => {
  it("as duas funções de entrada têm 120 s, e não o teto curto da API", () => {
    expect(
      um(`select count(*) from pg_proc where proname in ('fn_lgpd_cascade_redact_contact','fn_lgpd_anonymize_contact')
           and 'statement_timeout=120s' = any(proconfig);`),
    ).toBe("2");
  });
});

describe("1294: a ficha absorvida por fusão é a mesma pessoa", () => {
  it("é anonimizada junto, e os dois nomes saem do negócio de A", () => {
    expect(um(`select is_anonymized::text || coalesce(phone_number, '') || coalesce(email, '') from public.contacts where id = '${ABSORVIDA}';`)).toBe("true");
    expect(um(`select name from public.contacts where id = '${ABSORVIDA}';`)).toMatch(/^Cliente Anonimizado/);
    expect(lead(6).description).toBe(`indicada por ${MARCA}, ${MARCA}, e ${MARCA}`);
  });

  // Principal anonimizada antes de a cascata alcançar as absorvidas.
  const fichas = (linhas: Array<[number, number | null, boolean]>, alvo: number) => {
    const out = sql(`begin;
      set local session_replication_role = replica;
      insert into public.organizations (id, slug, legal_name, display_name) values ('${VIZINHA}', 'lgpd-1294-vizinha', 'V', 'V');
      ${linhas
        .map(
          ([n, , anonima]) => `insert into public.contacts (id, organization_id, name, phone_number, is_anonymized, anonymized_at)
            values ('${contato(n)}', '${n === 49 ? VIZINHA : ORG}', 'Pessoa Intacta ${n}', '+55119444400${n}', ${anonima}, ${anonima ? "now()" : "null"});`,
        )
        .join("\n")}
      ${linhas.map(([n, em]) => (em ? `update public.contacts set is_merged_into = '${contato(em)}' where id = '${contato(n)}';` : "")).join("\n")}
      set local session_replication_role = origin;
      select 'J:' || (public.fn_lgpd_cascade_redact_contact('${ORG}', '${contato(alvo)}', null)->>'already_anonymized');
      select 'R:' || string_agg(right(id::text, 2), ',' order by id) from public.contacts
       where id in (${linhas.map(([n]) => `'${contato(n)}'`).join(",")}) and not is_anonymized;
      rollback;`);
    expect(out).toContain("J:true");
    return /^R:(.*)$/m.exec(out)?.[1] ?? "";
  };

  it("principal já anonimizada: as absorvidas intactas são anonimizadas, em qualquer nível", () => {
    expect(fichas([[40, null, true], [41, 40, false], [42, 40, true], [43, 42, false]], 40)).toBe("");
  });

  it("um ciclo de fusões termina, e a ficha de outra empresa não é tocada", () => {
    expect(fichas([[40, 41, true], [41, 42, false], [42, 40, false], [49, 40, false]], 40)).toBe("49");
  });
});
