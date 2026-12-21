import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * A DEMANDA RESPONDIDA FECHA SOZINHA (migration 1210, decisão do dono 08/12/2026).
 *
 * `fn_demanda_fechar_respondidas_sem_retorno` fecha como `resolvida` a demanda
 * aberta em que a equipe (pessoa ou IA) respondeu depois da última mensagem do
 * cliente e o cliente ficou p_horas sem escrever. Cada caso abaixo é uma
 * decisão do desenho, e cada um tem o seu contato e a sua conversa — a
 * demanda nasce de verdade, pelo gatilho da mensagem recebida
 * (`fn_demanda_abre_no_inbound` → `fn_service_inbound`), nunca por INSERT
 * direto em `demandas`.
 *
 * A função é chamada SEMPRE com `p_org`, e as duas organizações são DESTE
 * arquivo (não a GOV_ORG compartilhada): os invariantes rodam em paralelo no
 * mesmo banco, e uma chamada global — ou na org de outro arquivo — fecharia
 * demanda alheia e tornaria a contagem exata impossível.
 */

const ORG_A = "dfa50000-0000-4000-8000-0000000000a0";
const SESSION_A = "dfa50000-0000-4000-8000-0000000000a1";
/** Segunda conexão da org A: uma conversa por contato × conexão (uniq_conversations_1to1_per_contact_session). */
const SESSION_A2 = "dfa50000-0000-4000-8000-0000000000a4";
const PIPELINE_A = "dfa50000-0000-4000-8000-0000000000a2";
const STAGE_A = "dfa50000-0000-4000-8000-0000000000a3";
const ORG_B = "dfa50000-0000-4000-8000-0000000000b0";
const SESSION_B = "dfa50000-0000-4000-8000-0000000000b1";

/** Um caso = um contato + uma conversa, ids derivados do número do caso. */
function ids(n: number): { contato: string; conversa: string } {
  const sufixo = String(n).padStart(12, "0");
  return {
    contato: `dfa51111-0000-4000-8000-${sufixo}`,
    conversa: `dfa52222-0000-4000-8000-${sufixo}`,
  };
}

function preparaCaso(n: number, org = ORG_A, sessao = SESSION_A): { contato: string; conversa: string } {
  const { contato, conversa } = ids(n);
  sql(`
    insert into public.contacts (id, organization_id, display_name)
      values ('${contato}', '${org}', 'Demanda fecha sozinha ${n}');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${conversa}', '${org}', '${contato}', '${sessao}', 'open');
  `);
  return { contato, conversa };
}

interface Msg {
  direction: "inbound" | "outbound";
  horasAtras: number;
  sentVia?: string;
  status?: string;
  type?: string;
  metadata?: Record<string, unknown>;
}

function mensagem(
  caso: { contato: string; conversa: string },
  m: Msg,
  org = ORG_A,
  sessao = SESSION_A,
): void {
  const status = m.status ?? (m.direction === "inbound" ? "received" : "sent");
  const sentVia = m.sentVia ?? (m.direction === "inbound" ? "crm" : "user");
  const meta = JSON.stringify(m.metadata ?? {}).replace(/'/g, "''");
  sql(`insert into public.messages
        (organization_id, conversation_id, channel_session_id, contact_id,
         type, direction, status, sent_via, body, sent_at, metadata)
       values ('${org}', '${caso.conversa}', '${sessao}', '${caso.contato}',
               '${m.type ?? "text"}', '${m.direction}', '${status}', '${sentVia}', 'x',
               now() - interval '${m.horasAtras} hours', '${meta}'::jsonb);`);
}

function fechar(org = ORG_A): string[] {
  const out = sql(
    `select f->>'demanda_id'
       from jsonb_array_elements(
         public.fn_demanda_fechar_respondidas_sem_retorno(24, 200, '${org}')->'fechadas') f;`,
  );
  return out === "" ? [] : out.split("\n");
}

function demandas(contato: string): Array<{ id: string; desfecho: string; estado: string; encerradaPor: string }> {
  const out = sql(`select id || '|' || coalesce(desfecho,'') || '|' || estado || '|' || coalesce(encerrada_por::text,'')
                     from public.demandas where contact_id = '${contato}' order by aberta_em, created_at;`);
  if (out === "") return [];
  return out.split("\n").map((l) => {
    const [id, desfecho, estado, encerradaPor] = l.split("|");
    return { id: id!, desfecho: desfecho!, estado: estado!, encerradaPor: encerradaPor! };
  });
}

const casos = {
  respondida25h: ids(1),
  clienteVoltou: ids(2),
  resposta23h: ids(3),
  soAutomacao: ids(4),
  soNossa: ids(5),
  respostaFalhou: ids(6),
  segundaConversa: ids(7),
  campanhaDepois: ids(8),
  motorDeAutomacao: ids(9),
  respostaDaIA: ids(10),
  reacaoDoCliente: ids(11),
  outraOrg: ids(12),
  compromissoDatado: ids(13),
  viaApi: ids(14),
  passagemAberta: ids(15),
  duasNaConversa: ids(16),
  prazoFuturo: ids(17),
  soSaudacao: ids(18),
};

beforeAll(() => {
  // Banco efêmero do `pnpm test:db`: os ids deste arquivo (prefixo dfa5) não existem antes.
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_A}', 'demanda-fecha-sozinha-a', 'Org A fecha sozinha', 'Org A')
      on conflict do nothing;
    do $a$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSION_A}', '${ORG_A}', 'demanda-fecha-sozinha-a', '\\x00'::bytea);
    exception when unique_violation then null; end $a$;
    do $a2$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSION_A2}', '${ORG_A}', 'demanda-fecha-sozinha-a2', '\\x00'::bytea);
    exception when unique_violation then null; end $a2$;
    insert into public.crm_pipelines (id, organization_id, name, slug)
      values ('${PIPELINE_A}', '${ORG_A}', 'Fecha sozinha', 'fecha-sozinha')
      on conflict do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${STAGE_A}', '${ORG_A}', '${PIPELINE_A}', 'Novo', 'novo', 1000)
      on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_B}', 'demanda-fecha-sozinha-b', 'Org B fecha sozinha', 'Org B')
      on conflict do nothing;
    do $b$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSION_B}', '${ORG_B}', 'demanda-fecha-sozinha-b', '\\x00'::bytea);
    exception when unique_violation then null; end $b$;
  `);

  // 1. Cliente escreveu há 26 h, a equipe respondeu há 25 h → fecha.
  preparaCaso(1);
  mensagem(casos.respondida25h, { direction: "inbound", horasAtras: 26 });
  mensagem(casos.respondida25h, { direction: "outbound", horasAtras: 25, sentVia: "user" });
  // Um negócio do contato, para provar a linha da timeline.
  sql(`insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, contact_id)
         values ('${ORG_A}', '${PIPELINE_A}', '${STAGE_A}', 'Lead fecha sozinha', '${casos.respondida25h.contato}');`);

  // 2. Equipe respondeu há 25 h, mas o cliente escreveu de novo há 2 h → fica.
  preparaCaso(2);
  mensagem(casos.clienteVoltou, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.clienteVoltou, { direction: "outbound", horasAtras: 25, sentVia: "user" });
  mensagem(casos.clienteVoltou, { direction: "inbound", horasAtras: 2 });

  // 3. Resposta há 23 h → ainda dentro do prazo, fica.
  preparaCaso(3);
  mensagem(casos.resposta23h, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.resposta23h, { direction: "outbound", horasAtras: 23, sentVia: "user" });

  // 4. Só automação/campanha depois do cliente → ninguém da equipe respondeu, fica.
  preparaCaso(4);
  mensagem(casos.soAutomacao, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.soAutomacao, { direction: "outbound", horasAtras: 28, sentVia: "automation" });
  mensagem(casos.soAutomacao, { direction: "outbound", horasAtras: 27, sentVia: "system" });

  // 5. Demanda sem mensagem do cliente (só nossa) → não houve o que responder, fica.
  //    Demanda aberta à mão (origem manual), ligada à conversa, com saída antiga.
  preparaCaso(5);
  sql(`
    with d as (
      insert into public.demandas (organization_id, contact_id, aberta_em, origem, estado, dono_kind)
        values ('${ORG_A}', '${casos.soNossa.contato}', now() - interval '40 hours', 'manual', 'aberta', 'ia')
        returning id
    )
    insert into public.demanda_conversas (organization_id, demanda_id, conversation_id, service_revision)
      select '${ORG_A}', d.id, '${casos.soNossa.conversa}', 1 from d;
  `);
  mensagem(casos.soNossa, { direction: "outbound", horasAtras: 30, sentVia: "user" });

  // 6. Resposta que FALHOU não é resposta → fica.
  preparaCaso(6);
  mensagem(casos.respostaFalhou, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.respostaFalhou, { direction: "outbound", horasAtras: 28, sentVia: "user", status: "failed" });

  // 7. A demanda atravessa duas conversas: a resposta foi na primeira, e o
  //    cliente voltou há 3 h na segunda → a demanda ORIGINAL fica aberta (ela só
  //    acaba quando o cliente para de escrever em todas as conversas dela). A
  //    recebida da segunda conversa também abre uma demanda própria pelo
  //    gatilho; por isso a asserção olha a original, a mais antiga.
  preparaCaso(7);
  mensagem(casos.segundaConversa, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.segundaConversa, { direction: "outbound", horasAtras: 28, sentVia: "user" });
  const outra = "dfa52222-0000-4000-8000-100000000007";
  sql(`
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${outra}', '${ORG_A}', '${casos.segundaConversa.contato}', '${SESSION_A2}', 'open');
    insert into public.demanda_conversas (organization_id, demanda_id, conversation_id, service_revision)
      select '${ORG_A}', d.id, '${outra}', 1 from public.demandas d
       where d.contact_id = '${casos.segundaConversa.contato}' and d.fechada_em is null;
  `);
  mensagem({ contato: casos.segundaConversa.contato, conversa: outra }, { direction: "inbound", horasAtras: 3 }, ORG_A, SESSION_A2);

  // 8. Equipe respondeu há 30 h; campanha há 2 h NÃO zera o relógio → fecha.
  preparaCaso(8);
  mensagem(casos.campanhaDepois, { direction: "inbound", horasAtras: 31 });
  mensagem(casos.campanhaDepois, { direction: "outbound", horasAtras: 30, sentVia: "user" });
  mensagem(casos.campanhaDepois, { direction: "outbound", horasAtras: 2, sentVia: "automation" });

  // 9. Envio do motor de automação com sent_via 'ai' (marca origem_automacao) → não é resposta, fica.
  preparaCaso(9);
  mensagem(casos.motorDeAutomacao, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.motorDeAutomacao, {
    direction: "outbound",
    horasAtras: 28,
    sentVia: "ai",
    metadata: { origem_automacao: { enrollment_id: "e1", pointer_id: null } },
  });

  // 10. Resposta do agente de IA conta como resposta da equipe → fecha.
  preparaCaso(10);
  mensagem(casos.respostaDaIA, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.respostaDaIA, { direction: "outbound", horasAtras: 29, sentVia: "ai" });

  // 11. Reação do cliente depois da resposta não é "escrever" → fecha.
  preparaCaso(11);
  mensagem(casos.reacaoDoCliente, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.reacaoDoCliente, { direction: "outbound", horasAtras: 29, sentVia: "user" });
  mensagem(casos.reacaoDoCliente, { direction: "inbound", horasAtras: 3, type: "reaction" });

  // 13. A equipe marcou próximo passo com data futura → espera, fica.
  preparaCaso(13);
  mensagem(casos.compromissoDatado, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.compromissoDatado, { direction: "outbound", horasAtras: 28, sentVia: "user" });
  sql(`update public.demandas set proximo_passo = 'Ligar de volta', proximo_passo_em = now() + interval '2 days'
        where contact_id = '${casos.compromissoDatado.contato}';`);

  // 14. Mensagem que outro sistema mandou pela API da UAZAPI (via_api) não é
  //     resposta da equipe → fica.
  preparaCaso(14);
  mensagem(casos.viaApi, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.viaApi, {
    direction: "outbound",
    horasAtras: 28,
    sentVia: "external_device",
    metadata: { via_api: true },
  });

  // 15. A última resposta foi da IA e há passagem para pessoa aberta na
  //     conversa (agent_cases awaiting_human) → a pessoa ainda não atendeu, fica.
  preparaCaso(15);
  mensagem(casos.passagemAberta, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.passagemAberta, { direction: "outbound", horasAtras: 29, sentVia: "ai" });
  sql(`insert into public.agent_cases (organization_id, conversation_id, status, title, summary, blocker)
         values ('${ORG_A}', '${casos.passagemAberta.conversa}', 'awaiting_human', 'Pediu atendente', 'resumo', 'bloqueio');`);

  // 16. Duas demandas abertas na MESMA conversa: uma aberta à mão antes (sem
  //     recebida dela) e a de entrada. A resposta fecha a de entrada; a aberta à
  //     mão não fecha junto, porque a recebida é carimbada com a outra demanda.
  preparaCaso(16);
  sql(`
    with d as (
      insert into public.demandas (organization_id, contact_id, aberta_em, origem, estado, dono_kind)
        values ('${ORG_A}', '${casos.duasNaConversa.contato}', now() - interval '40 hours', 'manual', 'aberta', 'ia')
        returning id
    )
    insert into public.demanda_conversas (organization_id, demanda_id, conversation_id, service_revision)
      select '${ORG_A}', d.id, '${casos.duasNaConversa.conversa}', 1 from d;
  `);
  mensagem(casos.duasNaConversa, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.duasNaConversa, { direction: "outbound", horasAtras: 28, sentVia: "user" });

  // 17. prazo_em no futuro → espera, fica.
  preparaCaso(17);
  mensagem(casos.prazoFuturo, { direction: "inbound", horasAtras: 30 });
  mensagem(casos.prazoFuturo, { direction: "outbound", horasAtras: 28, sentVia: "user" });
  sql(`update public.demandas set prazo_em = now() + interval '1 day'
        where contact_id = '${casos.prazoFuturo.contato}';`);

  // 18. Só a saudação automática do app respondeu (D-262): ela não é a equipe.
  //     Mesmo quadro do caso 1, que fecha — é o controle.
  preparaCaso(18);
  mensagem(casos.soSaudacao, { direction: "inbound", horasAtras: 26 });
  mensagem(casos.soSaudacao, {
    direction: "outbound",
    horasAtras: 25,
    sentVia: "external_device",
    metadata: { resposta_automatica_do_app: true },
  });

  // 12. Outra organização, mesmo quadro do caso 1.
  preparaCaso(12, ORG_B, SESSION_B);
  mensagem(casos.outraOrg, { direction: "inbound", horasAtras: 26 }, ORG_B, SESSION_B);
  mensagem(casos.outraOrg, { direction: "outbound", horasAtras: 25, sentVia: "user" }, ORG_B, SESSION_B);
});

describe("a demanda respondida fecha sozinha depois de 24 h sem o cliente escrever", () => {
  it("o quadro nasceu como esperado: uma demanda aberta por caso com mensagem do cliente", () => {
    for (const caso of [casos.respondida25h, casos.clienteVoltou, casos.resposta23h, casos.outraOrg]) {
      const ds = demandas(caso.contato);
      expect(ds).toHaveLength(1);
      expect(ds[0]!.desfecho).toBe("");
    }
  });

  it("fecha só o que a regra manda, só na organização pedida", () => {
    const fechadas = fechar(ORG_A);
    const esperadas = [casos.respondida25h, casos.campanhaDepois, casos.respostaDaIA, casos.reacaoDoCliente]
      .map((c) => demandas(c.contato)[0]!.id)
      // No caso 16 a que fecha é a de ENTRADA, a segunda por aberta_em.
      .concat([demandas(casos.duasNaConversa.contato)[1]!.id])
      .sort();
    expect([...fechadas].sort()).toEqual(esperadas);
  });

  it("caso 1 — fechou como resolvida, sem ator, com a linha automática na timeline", () => {
    const [d] = demandas(casos.respondida25h.contato);
    expect(d).toMatchObject({ desfecho: "resolvida", estado: "resolvida", encerradaPor: "" });
    const atividade = lastLine(
      sql(`select actor_kind || '|' || (payload->>'automatico') || '|' || (payload->>'desfecho') || '|' || reason
             from public.crm_lead_activities
            where contact_id = '${casos.respondida25h.contato}' and type = 'demand_closed';`),
    );
    expect(atividade).toBe(
      "system|true|resolvida|Encerrada automaticamente: a equipe respondeu e o cliente não voltou a escrever",
    );
  });

  it.each([
    ["2 — o cliente escreveu depois da resposta", () => casos.clienteVoltou],
    ["3 — resposta há 23 h", () => casos.resposta23h],
    ["4 — só automação e aviso de sistema", () => casos.soAutomacao],
    ["5 — demanda sem mensagem do cliente", () => casos.soNossa],
    ["6 — resposta que falhou", () => casos.respostaFalhou],
    ["7 — cliente voltou em outra conversa da demanda", () => casos.segundaConversa],
    ["9 — envio do motor de automação", () => casos.motorDeAutomacao],
    ["13 — próximo passo com data futura", () => casos.compromissoDatado],
    ["14 — envio de outro sistema pela API (via_api)", () => casos.viaApi],
    ["15 — resposta da IA com passagem para pessoa aberta", () => casos.passagemAberta],
    ["16 — a aberta à mão ao lado da de entrada", () => casos.duasNaConversa],
    ["17 — prazo no futuro", () => casos.prazoFuturo],
    ["18 — só a saudação automática do app (D-262)", () => casos.soSaudacao],
  ])("caso %s: continua aberta", (_nome, caso) => {
    // A primeira por aberta_em é a demanda do caso (no 7, a original).
    const [original] = demandas(caso().contato);
    expect(original).toBeDefined();
    expect(original!.desfecho).toBe("");
  });

  it("caso 12 — a outra organização não foi tocada pela chamada da primeira", () => {
    const [d] = demandas(casos.outraOrg.contato);
    expect(d!.desfecho).toBe("");
    // E na chamada dela, fecha.
    expect(fechar(ORG_B)).toEqual([d!.id]);
    expect(demandas(casos.outraOrg.contato)[0]!.desfecho).toBe("resolvida");
  });

  it("rodar de novo não fecha nada (idempotente)", () => {
    expect(fechar(ORG_A)).toEqual([]);
  });

  it("o cliente que escreve depois do fechamento automático abre uma demanda NOVA", () => {
    const antes = demandas(casos.respondida25h.contato);
    expect(antes).toHaveLength(1);
    mensagem(casos.respondida25h, { direction: "inbound", horasAtras: 0 });
    const depois = demandas(casos.respondida25h.contato);
    expect(depois).toHaveLength(2);
    expect(depois[0]!.desfecho).toBe("resolvida");
    expect(depois[1]!.desfecho).toBe("");
    expect(
      lastLine(sql(`select current_demanda_id from public.conversations where id = '${casos.respondida25h.conversa}';`)),
    ).toBe(depois[1]!.id);
  });

  it("anon e authenticated não executam as funções novas", () => {
    const out = sql(`
      select has_function_privilege('anon', 'public.fn_demanda_fechar_respondidas_sem_retorno(integer,integer,uuid)', 'execute')
          || '|' || has_function_privilege('authenticated', 'public.fn_demanda_fechar_respondidas_sem_retorno(integer,integer,uuid)', 'execute')
          || '|' || has_function_privilege('anon', 'public.fn_demanda_respondida_sem_retorno(uuid,timestamptz)', 'execute')
          || '|' || has_function_privilege('service_role', 'public.fn_demanda_fechar_respondidas_sem_retorno(integer,integer,uuid)', 'execute');`);
    expect(lastLine(out)).toBe("false|false|false|true");
  });
});
