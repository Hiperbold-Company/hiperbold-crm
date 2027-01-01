/**
 * No "Só os seus", o atendente que RETOMA ou IMPORTA negócio vira o dono, como na criação pela tela
 * (`lib/leads/dono-no-modo-own.ts`). As rotas rodam de verdade contra o Postgres, e o client da
 * sessão é uma conexão com `role = authenticated` e o JWT do atendente: quem aceita ou recusa a
 * linha é a RLS de `crm_leads`. O funil do teste tem "Negócio novo entra sem responsável" ligada
 * (1326), então nenhum gatilho dá o dono no lugar da rota.
 */
import { NextRequest } from "next/server";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/api/auth-dual-admin", () => ({ autorizarAdministracao: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { createLeadHandler, retomarLeadHandler } from "@/app/api/v1/leads/_handler";
import { POST as levarParaOutroFunil } from "@/app/api/v1/leads/[id]/clone/route";
import { POST as retomar } from "@/app/api/v1/leads/[id]/retomar/route";
import { POST as criar } from "@/app/api/v1/leads/route";
import { POST as importar } from "@/app/api/v1/leads/import/route";
import { autorizarAdministracao } from "@/lib/api/auth-dual-admin";
import { requireRole } from "@/lib/auth/require-role";
import { MOTIVO_DA_RECUSA } from "@/lib/carteira/negocio-novo";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { erroDoBancoContem } from "@/lib/webhooks/captacao-repetida";
import { routingPgSupabase } from "../support/routing-pg-supabase";
import { GOV_AGENT_A as ANA, GOV_AGENT_B as BRUNO, seedGov } from "./gov-helpers";

const ORG = "a1326001-0000-4000-8000-000000000001";
const FUNIL = "a1326001-0000-4000-8000-000000000002";
const ETAPA = "a1326001-0000-4000-8000-000000000003";
const DA_ANA = "a1326001-0000-4000-8000-0000000000c1";
const DO_BRUNO = "a1326001-0000-4000-8000-0000000000c2";
const TEL_ANA = "+5511913260011";
const TEL_BRUNO = "+5511913260012";

const connectionString = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
const servico = new Pool({ connectionString, max: 3 });
const sessaoDaAna = new Pool({
  connectionString,
  max: 3,
  options: `-c role=authenticated -c request.jwt.claims={"sub":"${ANA}","role":"authenticated"}`,
});
const q = async (texto: string, args: unknown[] = []) => (await servico.query(texto, args)).rows;

beforeAll(async () => {
  seedGov();
  // A ponte de teste lê `select *`; o produto pede só as colunas liberadas de `contacts`. O assunto é `crm_leads`.
  await q(`grant select on contacts to authenticated`);
  await q(`insert into organizations(id,slug,legal_name,display_name) values ('${ORG}','own-1326','Org','Org')`);
  await q(`insert into user_organizations(user_id,organization_id,role,accepted_at)
           values ('${ANA}','${ORG}','agent',now()),('${BRUNO}','${ORG}','agent',now())`);
  await q(`insert into contacts(id,organization_id,name,phone_number,carteira_user_id,carteira_origem,carteira_definida_em) values
           ('${DA_ANA}','${ORG}','Da Ana','${TEL_ANA}','${ANA}','manual',now()),
           ('${DO_BRUNO}','${ORG}','Do Bruno','${TEL_BRUNO}','${BRUNO}','manual',now())`);
  await q(`insert into crm_pipelines(id,organization_id,name,slug,settings)
           values ('${FUNIL}','${ORG}','Plantão','plantao-own-1326','{"nasce_sem_responsavel":true,"lost_reasons":["preço"]}')`);
  await q(`insert into crm_stages(id,organization_id,pipeline_id,name,slug,position)
           values ('${ETAPA}','${ORG}','${FUNIL}','Entrada','entrada',1000)`);
});
afterAll(async () => {
  await Promise.all([servico.end(), sessaoDaAna.end()]);
});
beforeEach(async () => {
  await modo("own");
  await q(`update user_organizations set recebe_atendimento=true where organization_id='${ORG}'`);
  await q(`delete from crm_leads where organization_id='${ORG}'`);
  vi.mocked(createAdminClient).mockImplementation(() => routingPgSupabase(servico).client as never);
  vi.mocked(createClient).mockImplementation(async () => routingPgSupabase(sessaoDaAna).client as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: ANA, idioma: "pt-BR" },
    org: { orgId: ORG, name: "Org", role: "agent" },
  } as never);
  vi.mocked(autorizarAdministracao).mockImplementation(
    async () =>
      ({
        ok: true,
        via: "session",
        organizationId: ORG,
        actor: { type: "user", id: ANA, role: "agent" },
        idioma: "pt-BR",
        supabase: routingPgSupabase(sessaoDaAna).client,
      }) as never,
  );
});

const modo = (valor: string) =>
  q(`update organizations set settings = jsonb_build_object('visibility_mode', $1::text) where id='${ORG}'`, [valor]);

/** Negócio perdido da Ana, com o contato dado: ela o enxerga e pode retomar. */
async function perdido(contato: string): Promise<string> {
  const [linha] = await q(
    `insert into crm_leads(organization_id,pipeline_id,stage_id,contact_id,title,status,lost_reason,closed_at,owner_user_id,owner_kind,position_in_stage)
     values ('${ORG}','${FUNIL}','${ETAPA}',$1,'Perdido','lost','preço',now(),'${ANA}','user',1000) returning id`,
    [contato],
  );
  return linha.id;
}
const chamaRetomar = (id: string) =>
  retomar(new NextRequest(`http://x/api/v1/leads/${id}/retomar`, { method: "POST", body: "{}" }), {
    params: Promise.resolve({ id }),
  });
const donosDosNovos = async () =>
  (await q(`select owner_user_id, contact_id from crm_leads where organization_id='${ORG}' and status='open' order by title`)).map(
    (l) => [l.owner_user_id, l.contact_id],
  );

function chamaImportar(csv: string) {
  const B = "----limite1326";
  const corpo =
    `--${B}\r\nContent-Disposition: form-data; name="file"; filename="leads.csv"\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n` +
    `--${B}\r\nContent-Disposition: form-data; name="pipeline_id"\r\n\r\n${FUNIL}\r\n--${B}--\r\n`;
  return importar(
    new NextRequest("http://x/api/v1/leads/import", {
      method: "POST",
      headers: { "content-type": `multipart/form-data; boundary=${B}` },
      body: corpo,
    }),
  );
}

describe("atendente em 'Só os seus', com a RLS de verdade", () => {
  it("a conexão da sessão é mesmo `authenticated`, com o JWT da Ana", async () => {
    const { rows } = await sessaoDaAna.query("select current_user::text u, auth.uid()::text id");
    expect(rows).toEqual([{ u: "authenticated", id: ANA }]);
  });

  it("retoma negócio de cliente da própria carteira e fica com ele", async () => {
    const res = await chamaRetomar(await perdido(DA_ANA));
    expect([res.status, await donosDosNovos()]).toEqual([201, [[ANA, DA_ANA]]]);
  });

  it("controle: a mesma retomada sem a regra (a chamada do MCP) segue sem dono, e a RLS recusa", async () => {
    const id = await perdido(DA_ANA);
    const cliente = routingPgSupabase(sessaoDaAna).client;
    await expect(
      retomarLeadHandler(cliente, { organization_id: ORG, actor: { type: "user", id: ANA }, requestId: "r" }, id),
    ).rejects.toMatchObject({ status: 403 });
    expect(await donosDosNovos()).toEqual([]);
  });

  it("retomar negócio de cliente da carteira de um colega continua recusado, com o motivo", async () => {
    const res = await chamaRetomar(await perdido(DO_BRUNO));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatchObject({ code: "carteira_de_outro_vendedor", message: MOTIVO_DA_RECUSA });
    expect(await donosDosNovos()).toEqual([]);
  });

  it("retomada já aberta com um colega: 409 sem dados dela, e nenhuma segunda é criada", async () => {
    const id = await perdido(DA_ANA);
    const [deBruno] = await q(
      `insert into crm_leads(organization_id,pipeline_id,stage_id,contact_id,title,status,owner_user_id,owner_kind,position_in_stage,retomado_de_lead_id)
       values ('${ORG}','${FUNIL}','${ETAPA}','${DA_ANA}','Segredo do Bruno','open','${BRUNO}','user',1000,$1) returning id`,
      [id],
    );
    const res = await chamaRetomar(id);
    const corpo = await res.text();
    expect(res.status).toBe(409);
    expect(JSON.parse(corpo).error.code).toBe("state_conflict");
    for (const dado of ["Segredo do Bruno", BRUNO, deBruno.id]) expect(corpo).not.toContain(dado);
    expect(await donosDosNovos()).toEqual([[BRUNO, DA_ANA]]);
  });

  it("retomada já aberta com ela mesma continua sendo a resposta", async () => {
    const id = await perdido(DA_ANA);
    const [primeira, segunda] = [await (await chamaRetomar(id)).json(), await (await chamaRetomar(id)).json()];
    expect(segunda.data.lead.id).toBe(primeira.data.lead.id);
    expect(await donosDosNovos()).toHaveLength(1);
  });

  it("funil que copia o responsável: a carteira de um colega recusa também quando o dono copiado é ela", async () => {
    await q(`update crm_pipelines set settings = settings || '{"reabertura_campos":["owner_user_id"]}' where id='${FUNIL}'`);
    try {
      const res = await chamaRetomar(await perdido(DO_BRUNO));
      expect([res.status, (await res.json()).error.code]).toEqual([403, "carteira_de_outro_vendedor"]);
      expect(await donosDosNovos()).toEqual([]);
      expect((await chamaRetomar(await perdido(DA_ANA))).status).toBe(201);
      expect(await donosDosNovos()).toEqual([[ANA, DA_ANA]]);
    } finally {
      await q(`update crm_pipelines set settings = settings - 'reabertura_campos' where id='${FUNIL}'`);
    }
  });

  it("levar negócio encerrado para outro funil abre nova tentativa: o cliente de um colega é recusado, o dela entra", async () => {
    const outro = "a1326001-0000-4000-8000-000000000004";
    await q(`insert into crm_pipelines(id,organization_id,name,slug,settings)
             values ('${outro}','${ORG}','Outro','outro-own-1326','{"reabertura":"novo_negocio"}')`);
    await q(`insert into crm_stages(organization_id,pipeline_id,name,slug,position)
             values ('${ORG}','${outro}','Entrada','entrada',1000)`);
    await q(`update crm_pipelines set settings = settings || '{"reabertura":"novo_negocio"}' where id='${FUNIL}'`);
    const levar = (id: string) =>
      levarParaOutroFunil(
        new NextRequest(`http://x/api/v1/leads/${id}/clone`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pipeline_id: outro }),
        }),
        { params: Promise.resolve({ id }) },
      );
    try {
      const res = await levar(await perdido(DO_BRUNO));
      expect([res.status, (await res.json()).error.code]).toEqual([403, "carteira_de_outro_vendedor"]);
      expect(await donosDosNovos()).toEqual([]);
      expect((await levar(await perdido(DA_ANA))).status).toBe(201);
      expect(await donosDosNovos()).toEqual([[ANA, DA_ANA]]);
    } finally {
      await q(`update crm_pipelines set settings = settings - 'reabertura' where id='${FUNIL}'`);
      await q(`delete from crm_leads where pipeline_id='${outro}'`);
      await q(`delete from crm_pipelines where id='${outro}'`);
    }
  });

  it("criar pedindo a si mesma de responsável: cliente de colega é recusado, o dela entra", async () => {
    const pedir = (contact_id: string) =>
      criar(
        new NextRequest("http://x/api/v1/leads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pipeline_id: FUNIL, stage_id: ETAPA, title: "Pela tela", contact_id, owner_user_id: ANA }),
        }),
      );
    const recusado = await pedir(DO_BRUNO);
    expect([recusado.status, (await recusado.json()).error.code]).toEqual([403, "carteira_de_outro_vendedor"]);
    expect((await pedir(DA_ANA)).status).toBe(201);
    expect(await donosDosNovos()).toEqual([[ANA, DA_ANA]]);
  });

  it("erro do banco na criação: a resposta não leva o texto dele, e a captação ainda reconhece o repetido", async () => {
    const cria = () =>
      createLeadHandler(
        routingPgSupabase(servico).client,
        { organization_id: ORG, actor: { type: "user", id: ANA }, requestId: "r" },
        { pipeline_id: FUNIL, stage_id: ETAPA, title: "Repetido", source: "webhook", external_id: "ext-1326" } as never,
      );
    await cria();
    const erro = await cria().catch((e: unknown) => e);
    expect(erro).toMatchObject({ status: 500, code: "internal_error", message: "Falha ao criar lead." });
    expect(erroDoBancoContem(erro, "uniq_crm_leads_org_source_external")).toBe(true);
  });

  it("importa cliente da própria carteira e cliente novo; o do colega é recusado só na linha dele", async () => {
    const res = await chamaImportar(
      `nome,telefone\nA da Ana,${TEL_ANA}\nB do Bruno,${TEL_BRUNO}\nC novo,+5511913260013`,
    );
    const { data } = await res.json();
    expect(data.erros).toEqual([{ linha: 3, motivo: MOTIVO_DA_RECUSA }]);
    expect([res.status, data.criados]).toEqual([200, 2]);
    expect((await donosDosNovos()).map(([dono]) => dono)).toEqual([ANA, ANA]);
  });

  it("quem não recebe atendimento recebe a recusa que diz o que fazer, e nada é criado", async () => {
    const id = await perdido(DA_ANA);
    await q(`update user_organizations set recebe_atendimento=false where organization_id='${ORG}' and user_id='${ANA}'`);
    for (const res of [await chamaRetomar(id), await chamaImportar(`nome,telefone\nA da Ana,${TEL_ANA}`)]) {
      expect(res.status).toBe(422);
      expect((await res.json()).error.message).toMatch(/não recebe atendimento/);
    }
    expect(await donosDosNovos()).toEqual([]);
  });

  it("na visibilidade padrão nada muda: o negócio entra sem responsável", async () => {
    await modo("own_and_unassigned");
    expect((await chamaRetomar(await perdido(DA_ANA))).status).toBe(201);
    const importada = await (await chamaImportar(`nome,telefone\nZoraide,${TEL_ANA}`)).json();
    expect(importada.data).toMatchObject({ criados: 1, erros: [] });
    expect((await donosDosNovos()).map(([dono]) => dono)).toEqual([null, null]);
  });
});
