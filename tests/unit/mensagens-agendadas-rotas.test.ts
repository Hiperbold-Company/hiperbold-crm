/**
 * As rotas da mensagem agendada (migration 1017), atravessando o handler DE
 * VERDADE com a biblioteca real no meio. Dublês só nas bordas: a sessão
 * (`requireRole`), o banco (em memória, que aplica os filtros) e o audit.
 *
 *   - tenant: a organização vem da sessão; a linha de outra organização é 404,
 *     e o corpo não escolhe organização;
 *   - papel: viewer não agenda (403); atendente não mexe na agendada do colega;
 *     gerente mexe;
 *   - estado visto: editar com `updated_at` velho, ou depois de o worker
 *     reservar, é 409 e nada muda.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import { requireRole } from "@/lib/auth/require-role";
import { MAX_PENDENTES_POR_CONVERSA, MAX_PENDENTES_POR_USUARIO } from "@/lib/mensagens-agendadas/regras";
import { MENSAGEM_LIMITE_DA_CONVERSA, MENSAGEM_LIMITE_DO_USUARIO } from "@/lib/mensagens-agendadas/servidor";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
let sessao: ReturnType<typeof criarBancoEmMemoria>;
let servico: ReturnType<typeof criarBancoEmMemoria>;
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => sessao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => servico }));

import { POST } from "@/app/api/v1/conversations/[id]/scheduled-messages/route";
import { DELETE, PATCH } from "@/app/api/v1/scheduled-messages/[id]/route";
import { GET as GET_ANEXO } from "@/app/api/v1/scheduled-messages/[id]/media/route";

const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_B = "bbbbbbbb-0000-4000-8000-000000000002";
const ANA = "aaaaaaaa-1111-4000-8000-000000000001";
const BETO = "aaaaaaaa-1111-4000-8000-000000000002";
const CANAL = "aaaaaaaa-2222-4000-8000-000000000001";
const CONV_A = "aaaaaaaa-4444-4000-8000-000000000001";
const CONV_B = "bbbbbbbb-4444-4000-8000-000000000002";
const SM_A = "aaaaaaaa-5555-4000-8000-000000000001";
const SM_B = "bbbbbbbb-5555-4000-8000-000000000002";
const VISTO = "2026-11-17T10:00:00.000Z";

function sessaoComo(userId: string, role: string, org = ORG_A) {
  const user = { id: userId, email: "x@y.z", full_name: null, avatar_url: null, is_platform_admin: false, idioma: "pt-BR", organizations: [] } as unknown as AuthUser;
  const ativa = { orgId: org, name: "Org", role } as ActiveOrg;
  vi.mocked(requireRole).mockImplementation(async (min) => {
    const rank: Record<string, number> = { viewer: 1, agent: 2, manager: 3, admin: 4 };
    if ((rank[role] ?? 0) < (rank[min] ?? 0)) {
      const { fail } = await import("@/lib/api/wrappers");
      return { ok: false, response: fail("forbidden", "Sem permissão.", 403) };
    }
    return { ok: true, user, org: ativa };
  });
}

function linhaAgendada(id: string, org: string, conv: string, extra: Linha = {}): Linha {
  return {
    id, organization_id: org, conversation_id: conv, contact_id: null, channel_session_id: CANAL, created_by: ANA,
    body: "texto", template: null, send_at: "2026-11-17T15:00:00.000Z", status: "agendada", motivo: null,
    message_id: null, adiada_ate: null, reservada_em: null, concluida_em: null, created_at: VISTO, updated_at: VISTO, ...extra,
  };
}

function modeloNoEspelho(name: string, status: string): Linha {
  return {
    id: `tpl-${name}`,
    organization_id: ORG_A,
    name,
    language: "pt_BR",
    status,
    components: [{ type: "BODY", text: "Oi {{1}}, a definição guardada." }],
    channel_session_id: null,
    waba_id: "WABA-A",
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-17T12:00:00Z"));
  // A sessão de A só enxerga a conversa de A (a RLS de `conversations`).
  sessao = criarBancoEmMemoria({
    conversations: [{ id: CONV_A, organization_id: ORG_A, contact_id: null, channel_session_id: CANAL, last_inbound_at: "2026-11-17T11:00:00Z" }],
  });
  servico = criarBancoEmMemoria({
    channel_sessions: [{ id: CANAL, organization_id: ORG_A, provider: "meta_cloud", meta_waba_id: "WABA-A" }],
    meta_templates: [
      modeloNoEspelho("retomada", "APPROVED"),
      modeloNoEspelho("em_revisao", "PENDING"),
      { ...modeloNoEspelho("de_outra_conta", "APPROVED"), waba_id: "WABA-OUTRA" },
    ],
    scheduled_messages: [linhaAgendada(SM_A, ORG_A, CONV_A), linhaAgendada(SM_B, ORG_B, CONV_B)],
    idempotency_keys: [],
  });
});

const req = (metodo: string, corpo?: unknown) =>
  new NextRequest("http://x/api", { method: metodo, body: corpo === undefined ? undefined : JSON.stringify(corpo), headers: { "content-type": "application/json" } });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const sm = (id: string) => servico.tabelas.scheduled_messages!.find((l) => l.id === id)!;

describe("POST /conversations/:id/scheduled-messages", () => {
  it("atendente agenda na própria organização; a organização é a da sessão, não a do corpo", async () => {
    sessaoComo(ANA, "agent");
    const res = await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z", organization_id: ORG_B }), params(CONV_A));
    expect(res.status).toBe(201);
    const nova = servico.tabelas.scheduled_messages!.at(-1)!;
    expect(nova).toMatchObject({ organization_id: ORG_A, conversation_id: CONV_A, created_by: ANA, status: "agendada" });
  });

  it("viewer não agenda (403)", async () => {
    sessaoComo(ANA, "viewer");
    const res = await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z" }), params(CONV_A));
    expect(res.status).toBe(403);
  });

  it("conversa de outra organização é 404", async () => {
    sessaoComo(ANA, "agent");
    const res = await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z" }), params(CONV_B));
    expect(res.status).toBe(404);
  });

  it("janela de 24h fechada no horário sem modelo é 422 modelo_obrigatorio", async () => {
    sessaoComo(ANA, "agent");
    const res = await POST(req("POST", { body: "Oi", send_at: "2026-11-18T14:00:00Z" }), params(CONV_A));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("modelo_obrigatorio");
  });
});

describe("PATCH e DELETE /scheduled-messages/:id", () => {
  it("quem agendou edita com o estado visto", async () => {
    sessaoComo(ANA, "agent");
    const res = await PATCH(req("PATCH", { expected_updated_at: VISTO, body: "novo" }), params(SM_A));
    expect(res.status).toBe(200);
    expect(sm(SM_A).body).toBe("novo");
  });

  it("estado visto velho é 409 e nada muda", async () => {
    sessaoComo(ANA, "agent");
    const res = await PATCH(req("PATCH", { expected_updated_at: "2026-11-17T09:00:00.000Z", body: "novo" }), params(SM_A));
    expect(res.status).toBe(409);
    expect(sm(SM_A).body).toBe("texto");
  });

  it("depois de o worker reservar (enviando), editar e cancelar são 409", async () => {
    sm(SM_A).status = "enviando";
    sessaoComo(ANA, "agent");
    expect((await PATCH(req("PATCH", { expected_updated_at: VISTO, body: "novo" }), params(SM_A))).status).toBe(409);
    expect((await DELETE(req("DELETE"), params(SM_A))).status).toBe(409);
    expect(sm(SM_A)).toMatchObject({ status: "enviando", body: "texto" });
  });

  it("outro atendente não mexe na agendada do colega (403); gerente cancela", async () => {
    sessaoComo(BETO, "agent");
    expect((await DELETE(req("DELETE"), params(SM_A))).status).toBe(403);
    expect(sm(SM_A).status).toBe("agendada");
    sessaoComo(BETO, "manager");
    expect((await DELETE(req("DELETE"), params(SM_A))).status).toBe(200);
    expect(sm(SM_A).status).toBe("cancelada");
  });

  it("agendada de outra organização é 404, e não muda", async () => {
    sessaoComo(ANA, "admin");
    expect((await DELETE(req("DELETE"), params(SM_B))).status).toBe(404);
    expect(sm(SM_B).status).toBe("agendada");
  });
});

describe("o modelo da agendada é o aprovado da conexão da conversa", () => {
  const amanha = "2026-11-18T14:00:00Z"; // janela de 24h fechada: exige modelo
  const escolhido = (name: string) => ({ name, language: "pt_BR", values: { "body:1": "Ana" }, body: "texto do navegador" });

  it("aprovado na WABA da conexão: grava, e o texto sai da definição guardada, não do navegador", async () => {
    sessaoComo(ANA, "agent");
    const res = await POST(req("POST", { body: "Oi", send_at: amanha, template: escolhido("retomada") }), params(CONV_A));
    expect(res.status).toBe(201);
    expect(servico.tabelas.scheduled_messages!.at(-1)!.template).toEqual({
      name: "retomada",
      language: "pt_BR",
      values: { "body:1": "Ana" },
      body: "Oi {{1}}, a definição guardada.",
    });
  });

  it("em revisão, de outra conta ou inexistente: 422 modelo_nao_aprovado e nada é gravado", async () => {
    sessaoComo(ANA, "agent");
    const antes = servico.tabelas.scheduled_messages!.length;
    for (const nome of ["em_revisao", "de_outra_conta", "nao_existe"]) {
      const res = await POST(req("POST", { body: "Oi", send_at: amanha, template: escolhido(nome) }), params(CONV_A));
      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe("modelo_nao_aprovado");
    }
    expect(servico.tabelas.scheduled_messages!).toHaveLength(antes);
  });

  it("editar para um modelo não aprovado é 422; para o aprovado grava o texto da definição", async () => {
    sessaoComo(ANA, "agent");
    const recusa = await PATCH(req("PATCH", { expected_updated_at: VISTO, template: escolhido("em_revisao") }), params(SM_A));
    expect(recusa.status).toBe(422);
    expect(sm(SM_A).template).toBeNull();
    const aceita = await PATCH(req("PATCH", { expected_updated_at: VISTO, template: escolhido("retomada") }), params(SM_A));
    expect(aceita.status).toBe(200);
    expect(sm(SM_A).template).toMatchObject({ name: "retomada", body: "Oi {{1}}, a definição guardada." });
  });
});

describe("tetos de agendadas pendentes", () => {
  const pendentes = (n: number, extra: (i: number) => Linha) =>
    Array.from({ length: n }, (_, i) => linhaAgendada(`aaaaaaaa-6666-4000-8000-${String(i).padStart(12, "0")}`, ORG_A, CONV_A, extra(i)));

  it(`a conversa com ${MAX_PENDENTES_POR_CONVERSA} pendentes recusa a próxima com 422; cancelada e enviada não contam`, async () => {
    sessaoComo(ANA, "agent");
    expect(MENSAGEM_LIMITE_DA_CONVERSA).toContain(String(MAX_PENDENTES_POR_CONVERSA));
    // SM_A já é uma pendente desta conversa; +18 agendadas +1 enviando = 20.
    servico.tabelas.scheduled_messages!.push(
      ...pendentes(19, (i) => ({ created_by: BETO, status: i === 0 ? "enviando" : "agendada" })),
      ...pendentes(5, () => ({ created_by: BETO, status: "cancelada" })).map((l, i) => ({ ...l, id: `c-${i}` })),
    );
    const res = await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z" }), params(CONV_A));
    expect(res.status).toBe(422);
    const corpo = await res.json();
    expect(corpo.error.code).toBe("limite_da_conversa");
    expect(corpo.error.message).toBe(MENSAGEM_LIMITE_DA_CONVERSA);

    // Uma sai da conta (cancelada): cabe de novo.
    sm(SM_A).status = "cancelada";
    expect((await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z" }), params(CONV_A))).status).toBe(201);
  });

  it(`quem já tem ${MAX_PENDENTES_POR_USUARIO} pendentes na organização não agenda mais (422)`, async () => {
    sessaoComo(ANA, "agent");
    expect(MENSAGEM_LIMITE_DO_USUARIO).toContain(String(MAX_PENDENTES_POR_USUARIO));
    // Espalhadas por outras conversas, para o teto da conversa não decidir.
    servico.tabelas.scheduled_messages!.push(
      ...pendentes(MAX_PENDENTES_POR_USUARIO - 1, (i) => ({ conversation_id: `conv-${i}` })),
    );
    const res = await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z" }), params(CONV_A));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("limite_do_usuario");

    // O teto é por pessoa: o colega da mesma organização ainda agenda.
    sessaoComo(BETO, "agent");
    expect((await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z" }), params(CONV_A))).status).toBe(201);
  });
});

describe("a repetição da agendada (migration 1056)", () => {
  beforeEach(() => {
    servico.tabelas.organizations = [{ id: ORG_A, timezone: "America/Manaus" }];
  });

  it("agendar com repetição grava a série ancorada no horário, em hora de parede no fuso da organização", async () => {
    sessaoComo(ANA, "agent");
    const res = await POST(
      req("POST", {
        body: "Lembrete semanal",
        send_at: "2026-11-17T14:00:00Z",
        repeticao: { recorrencia: "semanal", termino: "2026-12-31" },
      }),
      params(CONV_A),
    );
    expect(res.status).toBe(201);
    expect(servico.tabelas.scheduled_messages!.at(-1)).toMatchObject({
      organization_id: ORG_A,
      recorrencia: "semanal",
      intervalo_dias: null,
      inicio_local: "2026-11-17T10:00",
      termino_local: "2026-12-31T23:59",
      tz: "America/Manaus",
      send_at: "2026-11-17T14:00:00.000Z",
    });
  });

  it("sem repetição continua envio único", async () => {
    sessaoComo(ANA, "agent");
    const res = await POST(req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z" }), params(CONV_A));
    expect(res.status).toBe(201);
    expect(servico.tabelas.scheduled_messages!.at(-1)).toMatchObject({ recorrencia: "nenhuma", inicio_local: null });
  });

  it("término antes do início é 422 repeticao_invalida e nada é gravado", async () => {
    sessaoComo(ANA, "agent");
    const antes = servico.tabelas.scheduled_messages!.length;
    const res = await POST(
      req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z", repeticao: { recorrencia: "diaria", termino: "2026-11-10" } }),
      params(CONV_A),
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("repeticao_invalida");
    expect(servico.tabelas.scheduled_messages!).toHaveLength(antes);
  });

  it("a cada N dias sem intervalo é recusado", async () => {
    sessaoComo(ANA, "agent");
    const res = await POST(
      req("POST", { body: "Oi", send_at: "2026-11-17T14:00:00Z", repeticao: { recorrencia: "a_cada_n_dias" } }),
      params(CONV_A),
    );
    expect(res.status).toBe(422);
  });

  it("trocar o horário de uma série em andamento move a âncora da série junto", async () => {
    sessaoComo(ANA, "agent");
    Object.assign(sm(SM_A), {
      recorrencia: "mensal",
      intervalo_dias: null,
      inicio_local: "2026-10-17T11:00",
      termino_local: null,
      tz: "America/Manaus",
    });
    const res = await PATCH(
      req("PATCH", { expected_updated_at: VISTO, send_at: "2026-11-17T16:00:00Z" }),
      params(SM_A),
    );
    expect(res.status).toBe(200);
    expect(sm(SM_A)).toMatchObject({ recorrencia: "mensal", inicio_local: "2026-11-17T12:00", tz: "America/Manaus" });
  });

  it("a quarta série ativa na mesma conversa é 422 limite_de_series; envio único continua cabendo", async () => {
    sessaoComo(ANA, "agent");
    for (const [i, status] of (["agendada", "agendada", "enviando"] as const).entries()) {
      servico.tabelas.scheduled_messages!.push(
        linhaAgendada(`aaaaaaaa-5555-4000-8000-00000000010${i}`, ORG_A, CONV_A, { recorrencia: "semanal", status }),
      );
    }
    // Série encerrada não conta.
    servico.tabelas.scheduled_messages!.push(
      linhaAgendada("aaaaaaaa-5555-4000-8000-000000000109", ORG_A, CONV_A, { recorrencia: "diaria", status: "cancelada" }),
    );
    const antes = servico.tabelas.scheduled_messages!.length;
    const serie = await POST(
      req("POST", { body: "Mais uma", send_at: "2026-11-17T14:00:00Z", repeticao: { recorrencia: "diaria" } }),
      params(CONV_A),
    );
    expect(serie.status).toBe(422);
    expect((await serie.json()).error.code).toBe("limite_de_series");
    expect(servico.tabelas.scheduled_messages!).toHaveLength(antes);

    const unica = await POST(req("POST", { body: "Só uma vez", send_at: "2026-11-17T14:00:00Z" }), params(CONV_A));
    expect(unica.status).toBe(201);
  });

  it("transformar o envio único numa quarta série é 422 limite_de_series e nada muda; a própria série editada não conta", async () => {
    sessaoComo(ANA, "agent");
    for (const i of [0, 1, 2]) {
      servico.tabelas.scheduled_messages!.push(
        linhaAgendada(`aaaaaaaa-5555-4000-8000-00000000011${i}`, ORG_A, CONV_A, { recorrencia: "semanal" }),
      );
    }
    const recusa = await PATCH(
      req("PATCH", { expected_updated_at: VISTO, repeticao: { recorrencia: "diaria" } }),
      params(SM_A),
    );
    expect(recusa.status).toBe(422);
    expect((await recusa.json()).error.code).toBe("limite_de_series");
    expect(sm(SM_A).recorrencia ?? "nenhuma").toBe("nenhuma");

    // Com uma vaga (só duas séries), a mesma edição passa.
    servico.tabelas.scheduled_messages!.pop();
    const aceita = await PATCH(
      req("PATCH", { expected_updated_at: VISTO, repeticao: { recorrencia: "diaria" } }),
      params(SM_A),
    );
    expect(aceita.status).toBe(200);
    expect(sm(SM_A).recorrencia).toBe("diaria");

    // Já é série: editar de novo não é série nova, mesmo com o teto cheio.
    servico.tabelas.scheduled_messages!.push(
      linhaAgendada("aaaaaaaa-5555-4000-8000-000000000119", ORG_A, CONV_A, { recorrencia: "semanal" }),
    );
    const outra = await PATCH(
      req("PATCH", { expected_updated_at: sm(SM_A).updated_at, repeticao: { recorrencia: "semanal" } }),
      params(SM_A),
    );
    expect(outra.status).toBe(200);
  });

  it("editar só o texto de uma série cujo próximo envio já saiu da janela de 24h não exige modelo", async () => {
    sessaoComo(ANA, "agent");
    // Canal oficial, última mensagem do cliente em 17/11 11:00Z; a série já
    // avançou para 24/11, fora da janela, sem modelo.
    Object.assign(sm(SM_A), {
      send_at: "2026-11-24T14:00:00.000Z",
      template: null,
      recorrencia: "semanal",
      intervalo_dias: null,
      inicio_local: "2026-11-17T10:00",
      termino_local: null,
      tz: "America/Manaus",
    });
    const res = await PATCH(req("PATCH", { expected_updated_at: VISTO, body: "Texto novo" }), params(SM_A));
    expect(res.status).toBe(200);
    expect(sm(SM_A)).toMatchObject({ body: "Texto novo", send_at: "2026-11-24T14:00:00.000Z", recorrencia: "semanal" });
  });

  it("a mesma edição numa agendada de envio único fora da janela continua exigindo modelo", async () => {
    sessaoComo(ANA, "agent");
    Object.assign(sm(SM_A), { send_at: "2026-11-24T14:00:00.000Z", template: null, recorrencia: "nenhuma" });
    const res = await PATCH(req("PATCH", { expected_updated_at: VISTO, body: "Texto novo" }), params(SM_A));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("modelo_obrigatorio");
  });

  it("repetição `nenhuma` na edição transforma a série em envio único", async () => {
    sessaoComo(ANA, "agent");
    Object.assign(sm(SM_A), { recorrencia: "diaria", inicio_local: "2026-11-17T11:00", tz: "America/Manaus" });
    const res = await PATCH(req("PATCH", { expected_updated_at: VISTO, repeticao: { recorrencia: "nenhuma" } }), params(SM_A));
    expect(res.status).toBe(200);
    expect(sm(SM_A)).toMatchObject({ recorrencia: "nenhuma", inicio_local: null, tz: null });
  });
});

describe("o anexo da agendada (migration 1302)", () => {
  const CAMINHO = `${ORG_A}/${CONV_A}/out-1.pdf`;
  /** O Storage de verdade é a borda: aqui, os objetos que existem e os links pedidos. */
  let objetos: Record<string, { contentType: string; size: number }>;
  let erroDoStorage: Record<string, unknown> | null;
  let assinados: Array<{ caminho: string; opcoes: unknown }>;

  beforeEach(() => {
    objetos = { [CAMINHO]: { contentType: "application/pdf", size: 1234 } };
    erroDoStorage = null;
    assinados = [];
    (servico as unknown as { storage: unknown }).storage = {
      from: () => ({
        info: async (caminho: string) =>
          erroDoStorage
            ? { data: null, error: erroDoStorage }
            : objetos[caminho]
              ? { data: objetos[caminho], error: null }
              : { data: null, error: { message: "Object not found", status: 400, statusCode: "404" } },
        createSignedUrl: async (caminho: string, _s: number, opcoes: unknown) => {
          if (erroDoStorage) return { data: null, error: erroDoStorage };
          if (!objetos[caminho]) return { data: null, error: { message: "Object not found", status: 400, statusCode: "404" } };
          assinados.push({ caminho, opcoes });
          return { data: { signedUrl: `https://storage.test/${caminho}?token=t` }, error: null };
        },
      }),
    };
  });

  const agendar = (extra: Record<string, unknown>) =>
    POST(req("POST", { body: "", send_at: "2026-11-17T14:00:00Z", ...extra }), params(CONV_A));
  const gravadas = () => servico.tabelas.scheduled_messages!.length;

  it("sem texto e com arquivo: agenda, com tipo e tamanho lidos do Storage e não do pedido", async () => {
    sessaoComo(ANA, "agent");
    const res = await agendar({
      anexo: { storage_path: CAMINHO, media_filename: "Orçamento.pdf", media_mime: "image/png", media_size_bytes: 1 },
    });
    expect(res.status).toBe(201);
    expect(servico.tabelas.scheduled_messages!.at(-1)).toMatchObject({
      body: "",
      media_storage_path: CAMINHO,
      media_filename: "Orçamento.pdf",
      media_mime: "application/pdf",
      media_size_bytes: 1234,
    });
  });

  it("sem texto e sem arquivo é 422", async () => {
    sessaoComo(ANA, "agent");
    expect((await agendar({})).status).toBe(422);
  });

  it("arquivo de outra empresa, de outra conversa ou com caminho que escapa é 422, mesmo existindo", async () => {
    sessaoComo(ANA, "agent");
    const antes = gravadas();
    for (const caminho of [`${ORG_B}/${CONV_B}/x.pdf`, `${ORG_A}/${CONV_B}/x.pdf`, `${ORG_A}/${CONV_A}/../../${ORG_B}/x.pdf`]) {
      objetos[caminho] = { contentType: "application/pdf", size: 10 };
      const res = await agendar({ anexo: { storage_path: caminho } });
      expect(res.status, caminho).toBe(422);
      expect((await res.json()).error.code).toBe("anexo_nao_encontrado");
    }
    expect(gravadas()).toBe(antes);
  });

  it("arquivo que não existe e tipo que não se agenda (vídeo) são 422; Storage fora do ar é 500", async () => {
    sessaoComo(ANA, "agent");
    const antes = gravadas();
    const sumiu = await agendar({ anexo: { storage_path: `${ORG_A}/${CONV_A}/sumiu.pdf` } });
    expect((await sumiu.json()).error.code).toBe("anexo_nao_encontrado");
    objetos[CAMINHO] = { contentType: "video/mp4", size: 10 };
    const video = await agendar({ anexo: { storage_path: CAMINHO } });
    expect(video.status).toBe(422);
    expect((await video.json()).error.code).toBe("anexo_tipo");
    erroDoStorage = { message: "timeout", status: 503 };
    expect((await agendar({ anexo: { storage_path: CAMINHO } })).status).toBe(500);
    expect(gravadas()).toBe(antes);
  });

  it("editar: a legenda pode ficar vazia com anexo, e não sem ele; o arquivo não se troca", async () => {
    sessaoComo(ANA, "agent");
    expect((await PATCH(req("PATCH", { expected_updated_at: VISTO, body: "" }), params(SM_A))).status).toBe(422);
    expect(sm(SM_A).body).toBe("texto");
    Object.assign(sm(SM_A), { media_storage_path: CAMINHO, media_mime: "application/pdf", media_size_bytes: 1234 });
    const res = await PATCH(
      req("PATCH", { expected_updated_at: VISTO, body: "", anexo: { storage_path: `${ORG_A}/${CONV_A}/outro.pdf` } }),
      params(SM_A),
    );
    expect(res.status).toBe(200);
    expect(sm(SM_A)).toMatchObject({ body: "", media_storage_path: CAMINHO });
  });

  it("abrir o anexo: 302 com o nome original no download; imagem abre na tela", async () => {
    sessaoComo(ANA, "viewer");
    Object.assign(sm(SM_A), { media_storage_path: CAMINHO, media_mime: "application/pdf", media_filename: "Orçamento.pdf" });
    const res = await GET_ANEXO(req("GET"), params(SM_A));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).searchParams.get("download")).toBe("Orçamento.pdf");
    sm(SM_A).media_mime = "image/png";
    await GET_ANEXO(req("GET"), params(SM_A));
    expect(assinados.at(-1)!.opcoes).toBeUndefined();
  });

  it("arquivo já apagado do Storage é 404; Storage fora do ar segue 500", async () => {
    sessaoComo(ANA, "viewer");
    Object.assign(sm(SM_A), { media_storage_path: `${ORG_A}/${CONV_A}/apagado.pdf`, media_mime: "application/pdf" });
    const apagado = await GET_ANEXO(req("GET"), params(SM_A));
    expect(apagado.status).toBe(404);
    expect((await apagado.json()).error.code).toBe("not_found");
    erroDoStorage = { message: "timeout", status: 503 };
    expect((await GET_ANEXO(req("GET"), params(SM_A))).status).toBe(500);
  });

  it("anexo de outra empresa, de conversa que a pessoa não vê, ou com caminho alheio é 404 e nada se assina", async () => {
    sessaoComo(ANA, "admin");
    Object.assign(sm(SM_B), { media_storage_path: `${ORG_B}/${CONV_B}/x.pdf`, media_mime: "application/pdf" });
    expect((await GET_ANEXO(req("GET"), params(SM_B))).status).toBe(404);
    Object.assign(sm(SM_A), { media_storage_path: `${ORG_B}/${CONV_B}/x.pdf`, media_mime: "application/pdf" });
    expect((await GET_ANEXO(req("GET"), params(SM_A))).status).toBe(404);
    sm(SM_A).media_storage_path = CAMINHO;
    sessao.tabelas.conversations = [];
    expect((await GET_ANEXO(req("GET"), params(SM_A))).status).toBe(404);
    expect(assinados).toEqual([]);
  });
});
