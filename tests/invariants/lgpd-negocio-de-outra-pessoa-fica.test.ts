/**
 * APAGAR B NÃO APAGA O NEGÓCIO DE A (migration 1294).
 *
 * A cascata tratava como "do titular" todo negócio ligado a ele pelo
 * `crm_lead_links`: anonimizar o cônjuge vinculado limpava título, campos e
 * atividades do negócio de outra pessoa. E, no sentido oposto, o nome e o telefone
 * de B continuavam nas notas, nos resumos e na conversa de A.
 *
 * Prova pela função REAL da cascata, no Postgres instalado.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { ondeAparece } from "./onde-aparece";
import { sql } from "./psql-transporte";

const ORG = "12940000-0000-4000-8000-00000000000a";
const SESSAO = "12940000-0000-4000-8000-0000000000c5";
const FUNIL = "12940000-0000-4000-8000-000000000301";
const ETAPA = "12940000-0000-4000-8000-000000000302";
const A = "12940000-1111-4000-8000-000000000001";
const B = "12940000-1111-4000-8000-000000000002";
/** Terceiro: recebeu o cartão de B, sem negócio nenhum com ele. */
const C = "12940000-1111-4000-8000-000000000003";
/** Homônima parcial: o nome dela contém o de D, que tem uma palavra só. */
const D = "12940000-1111-4000-8000-000000000004";
const E = "12940000-1111-4000-8000-000000000005";
const CONV_A = "12940000-2222-4000-8000-000000000001";
const CONV_B = "12940000-2222-4000-8000-000000000002";
const CONV_C = "12940000-2222-4000-8000-000000000003";
const NEG_A = "12940000-3333-4000-8000-000000000001";
const NEG_B = "12940000-3333-4000-8000-000000000002";
/** Sem contato principal, só B vinculado: é dele. */
const NEG_SO_B = "12940000-3333-4000-8000-000000000003";
/** Sem contato principal, com B e C: não é só dele. */
const NEG_DOIS = "12940000-3333-4000-8000-000000000004";
const NEG_E = "12940000-3333-4000-8000-000000000005";
/** Nome com caractere especial de expressão regular. */
const F = "12940000-1111-4000-8000-000000000006";
const NEG_F = "12940000-3333-4000-8000-000000000006";

const NOME_B = "Bruno Almeida Feliz";
const MARCA = "[contato anonimizado]";
const tudo = (tabela: string, onde: string) =>
  sql(`select coalesce(jsonb_agg(to_jsonb(t))::text, '') from public.${tabela} t where ${onde};`);
const um = (consulta: string) => sql(consulta);

beforeAll(() => {
  const mensagem = (conv: string, contato: string, tipo: string, corpo: string, metadata = "{}") => `
    insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body, metadata, external_id)
    values ('${ORG}', '${conv}', '${SESSAO}', '${contato}', '${tipo}', 'inbound', 'received', 'crm', '${corpo}', '${metadata}'::jsonb, gen_random_uuid()::text);`;
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'lgpd-1294', 'Org', 'Org');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'lgpd-1294', '\\x00'::bytea);
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-1294');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Entrada', 'entrada-1294', 1000);
    insert into public.contacts (id, organization_id, name, display_name, email, phone_number) values
      ('${A}', '${ORG}', 'Ana Prado', 'Ana Prado', 'ana@exemplo.test', '+5511988880001'),
      ('${B}', '${ORG}', '${NOME_B}', '${NOME_B}', 'bruno@exemplo.test', '+5511977770002'),
      ('${C}', '${ORG}', 'Caio Reis', 'Caio Reis', null, '+5511966660003'),
      ('${F}', '${ORG}', 'D''Ávila (obra) Jr.', 'D''Ávila (obra) Jr.', null, '+5511933330006'),
      ('${D}', '${ORG}', 'Maria', 'Maria', null, '+5511955550004'),
      ('${E}', '${ORG}', 'Maria Souza', 'Maria Souza', null, '+5511944440005');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status) values
      ('${CONV_A}', '${ORG}', '${A}', '${SESSAO}', 'open'),
      ('${CONV_B}', '${ORG}', '${B}', '${SESSAO}', 'open'),
      ('${CONV_C}', '${ORG}', '${C}', '${SESSAO}', 'open');
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, description, custom_fields, tags) values
      ('${NEG_A}', '${ORG}', '${FUNIL}', '${ETAPA}', '${A}', 'Apartamento da Ana', 'sócio: ${NOME_B}',
        '{"orcamento": 500000, "bairro": "Moema", "conjuge": "BRUNO ALMEIDA FELIZ", "tel_conjuge": 5511977770002}', '{vip}'),
      ('${NEG_B}', '${ORG}', '${FUNIL}', '${ETAPA}', '${B}', 'Casa do Bruno', 'dele', '{"bairro": "Centro"}', '{x}'),
      ('${NEG_SO_B}', '${ORG}', '${FUNIL}', '${ETAPA}', null, 'Sem principal', 'dele', '{"bairro": "Lapa"}', '{}'),
      ('${NEG_DOIS}', '${ORG}', '${FUNIL}', '${ETAPA}', null, 'Dois vinculados', 'de dois', '{"bairro": "Pinheiros"}', '{}'),
      ('${NEG_F}', '${ORG}', '${FUNIL}', '${ETAPA}', '${A}', 'Galpão, sócio d''Ávila (Obra) Jr., 50 mil', null, '{}', '{}'),
      ('${NEG_E}', '${ORG}', '${FUNIL}', '${ETAPA}', '${E}', 'Terreno da Maria Souza', 'indicada por Maria, tel 11 95555-0004', '{}', '{}');
    insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind, metadata) values
      ('${ORG}', '${NEG_A}', 'contact', '${B}', 'related', '{"papel":"cônjuge"}'),
      ('${ORG}', '${NEG_SO_B}', 'contact', '${B}', 'related', '{}'),
      ('${ORG}', '${NEG_DOIS}', 'contact', '${B}', 'related', '{}'),
      ('${ORG}', '${NEG_DOIS}', 'contact', '${C}', 'related', '{}'),
      ('${ORG}', '${NEG_F}', 'contact', '${F}', 'related', '{}'),
      ('${ORG}', '${NEG_E}', 'contact', '${D}', 'related', '{}');
    insert into public.crm_lead_activities (organization_id, lead_id, contact_id, source_module, type, payload, reason) values
      ('${ORG}', '${NEG_A}', '${A}', 'crm', 'note', '{"texto":"Ana visitou com ${NOME_B}"}', 'visita marcada'),
      ('${ORG}', '${NEG_A}', '${B}', 'crm', 'note', '{"texto":"renda dele: 20 mil"}', 'dado dele');
    insert into public.lead_field_proposals (organization_id, lead_id, campo, valor_proposto, trecho, status, expires_at)
      values ('${ORG}', '${NEG_A}', 'bairro', '"Moema"', 'Comprador: ${NOME_B}, bairro Moema', 'pending', now() + interval '7 days');
    insert into public.crm_tasks (organization_id, title, lead_id) values ('${ORG}', 'Ligar para ${NOME_B} no (11) 97777-0002', '${NEG_A}');
    ${mensagem(CONV_A, A, "text", `Fala com o ${NOME_B}, 11 97777-0002, bruno@exemplo.test`)}
    ${mensagem(CONV_A, A, "text", "Prefiro o andar alto, meu número é 11 98888-0001")}
    ${mensagem(CONV_B, B, "text", "sou o Bruno")}
    ${mensagem(CONV_C, C, "contact", "Bruninho", `{"shared_contact":{"contact_id":"${B}","name":"Bruninho","phone_number":"+5511977770002"},"outra":"fica"}`)}
    update public.conversations set last_message_preview = 'Contato: Bruninho' where id = '${CONV_C}';
    update public.conversations set last_message_preview = 'Fala com o ${NOME_B}', last_handoff_reason = 'quer falar com ${NOME_B}' where id = '${CONV_A}';
    insert into public.conversation_notes (organization_id, conversation_id, body) values ('${ORG}', '${CONV_A}', 'Ana decide junto com ${NOME_B}');
    insert into public.lead_notes (organization_id, contact_id, headline, body) values
      ('${ORG}', '${A}', 'Casada com ${NOME_B}', 'Ana quer 3 quartos'), ('${ORG}', '${A}', 'Orçamento', 'até 500 mil');
    insert into public.lead_checkpoints (organization_id, contact_id, conversation_id, rolling_summary, commitments, objections)
      values ('${ORG}', '${A}', '${CONV_A}', 'Ana e ${NOME_B} querem Moema', '["ligar para ${NOME_B}"]', '[]');
    select public.fn_lgpd_cascade_redact_contact('${ORG}', '${B}', null);
    select public.fn_lgpd_cascade_redact_contact('${ORG}', '${D}', null);
    select public.fn_lgpd_cascade_redact_contact('${ORG}', '${F}', null);
  `);
});

describe("1294: o negócio de outra pessoa fica", () => {
  it("título, campos, etiquetas e atividades do negócio de A continuam", () => {
    const n = JSON.parse(tudo("crm_leads", `id = '${NEG_A}'`))[0];
    expect(n).toMatchObject({ title: "Apartamento da Ana", tags: ["vip"] });
    expect(n.custom_fields).toMatchObject({ orcamento: 500000, bairro: "Moema" });
    const atividades = JSON.parse(tudo("crm_lead_activities", `lead_id = '${NEG_A}' and contact_id = '${A}' and type = 'note'`));
    expect(atividades[0]).toMatchObject({ payload: { texto: `Ana visitou com ${MARCA}` }, reason: "visita marcada" });
    expect(um(`select valor_proposto || trecho from public.lead_field_proposals where lead_id = '${NEG_A}';`)).toBe(
      `"Moema"Comprador: ${MARCA}, bairro Moema`,
    );
  });

  it("de B saem o vínculo, a atividade dele e a identificação no negócio de A", () => {
    expect(um(`select count(*) from public.crm_lead_links where target_id = '${B}';`)).toBe("0");
    expect(tudo("crm_lead_activities", `lead_id = '${NEG_A}'`)).not.toContain("renda dele");
    const n = JSON.parse(tudo("crm_leads", `id = '${NEG_A}'`))[0];
    expect(n.description).toBe(`sócio: ${MARCA}`);
    expect(n.custom_fields).toMatchObject({ conjuge: MARCA, tel_conjuge: MARCA });
    expect(um(`select title from public.crm_tasks where lead_id = '${NEG_A}';`)).toBe(`Ligar para ${MARCA} no (${MARCA}`);
  });

  it("o negócio dele, e o sem principal em que só ele está, são apagados como antes", () => {
    for (const id of [NEG_B, NEG_SO_B]) {
      const n = JSON.parse(tudo("crm_leads", `id = '${id}'`))[0];
      expect(n.title).toMatch(/^Cliente Anonimizado/);
      expect(n.custom_fields).toEqual({});
      expect(n.description).toBeNull();
    }
  });

  it("negócio sem principal com mais alguém vinculado fica, e o vínculo da outra pessoa também", () => {
    expect(JSON.parse(tudo("crm_leads", `id = '${NEG_DOIS}'`))[0]).toMatchObject({
      title: "Dois vinculados",
      description: "de dois",
      custom_fields: { bairro: "Pinheiros" },
    });
    expect(um(`select count(*) from public.crm_lead_links where lead_id = '${NEG_DOIS}' and target_id = '${C}';`)).toBe("1");
  });
});

describe("1294: o nome de B sai da conversa de A, e a conversa fica", () => {
  it("nenhum lugar de A cita B por nome, telefone ou e-mail", () => {
    const deA = [
      tudo("messages", `conversation_id = '${CONV_A}'`),
      tudo("conversations", `id = '${CONV_A}'`),
      tudo("conversation_notes", `conversation_id = '${CONV_A}'`),
      tudo("lead_notes", `contact_id = '${A}'`),
      tudo("lead_checkpoints", `contact_id = '${A}'`),
      tudo("crm_leads", `id = '${NEG_A}'`),
      tudo("crm_tasks", `lead_id = '${NEG_A}'`),
      um(`select coalesce(string_agg(e.payload::text, ' '), '') from public.event_log e join public.messages m on m.id = e.entity_id where m.conversation_id = '${CONV_A}';`),
    ].join("\n");
    expect(deA).toContain("Prefiro o andar alto, meu número é 11 98888-0001");
    expect(deA).toContain("Ana quer 3 quartos");
    expect(deA).toContain(`Ana e ${MARCA} querem Moema`);
    expect(deA).toContain(`Ana decide junto com ${MARCA}`);
    expect(deA).not.toMatch(/Almeida|7777-?0002|bruno@/i);
  });

  it("nem outra tabela da organização: nada regrava o que saiu", () => {
    expect(ondeAparece(ORG, "Almeida|7777-?0002|bruno@|Bruninho")).toEqual([]);
  });

  it("nome com apóstrofo, parênteses e ponto não derruba a anonimização", () => {
    expect(JSON.parse(tudo("crm_leads", `id = '${NEG_F}'`))[0]).toMatchObject({ title: `Galpão, sócio ${MARCA}, 50 mil` });
  });

  it("o cartão de contato de B some da conversa de quem o recebeu; a mensagem fica", () => {
    const [m] = JSON.parse(tudo("messages", `conversation_id = '${CONV_C}'`));
    expect(m).toMatchObject({ type: "contact", body: MARCA, metadata: { shared_contact: { name: MARCA }, outra: "fica" } });
    expect(tudo("conversations", `id = '${CONV_C}'`)).not.toContain("Bruninho");
  });

  it("o nome que também é da outra pessoa fica; o telefone dele sai", () => {
    expect(JSON.parse(tudo("crm_leads", `id = '${NEG_E}'`))[0]).toMatchObject({
      title: "Terreno da Maria Souza",
      description: `indicada por Maria, tel ${MARCA}`,
    });
  });

  it("os contatos A e C não mudam, e a ferramenta não é chamável por sessão", () => {
    expect(um(`select name || phone_number from public.contacts where id = '${A}';`)).toBe("Ana Prado+5511988880001");
    expect(
      um(`select bool_or(has_function_privilege(r, p.oid, 'execute')) from pg_proc p, unnest(array['anon','authenticated']) r
           where p.proname in ('fn_lgpd_tirar_titular_do_que_e_de_outro','fn_lgpd_negocios_do_titular','fn_limpar_rastro_nos_canais','fn_entrega_sem_titular');`),
    ).toBe("f");
  });
});
