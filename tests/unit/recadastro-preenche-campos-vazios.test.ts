/**
 * RECADASTRO PREENCHE CAMPOS VAZIOS (CBEXS, Futuro 2027, 11/12/2026).
 *
 * A etapa 1 do formulário cria o negócio sem currículo; a etapa 2 manda currículo e carta pelo mesmo
 * e-mail e cai no recadastro. Antes, os links ficavam só na linha do tempo. Agora o recadastro
 * preenche os campos do funil que o negócio tem VAZIOS — e nunca sobrescreve.
 *
 * A rota, a decisão do recadastro e o encaixe no funil rodam de verdade sobre o banco em memória; a
 * escrita do campo (`updateLeadHandler`) é dublê que grava no banco, para provar O QUE chegou a ele.
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { camposVaziosParaPreencher } from "@/lib/webhooks/recadastro";
import { criarBancoEmMemoria, type BancoEmMemoria, type Linha } from "../helpers/banco-em-memoria";

const ORG = "22222222-2222-4222-8222-222222222222";
const TOKEN = "token-da-etapa-2";
const FUNIL = "funil-futuro";
const SEGREDO = "segredo-da-fonte-de-teste";

let banco: BancoEmMemoria;
let segredoDaFonte: string | null = SEGREDO;
let falharUpdate = false;
const updates: Array<{ id: string; input: Record<string, unknown> }> = [];

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => segredoDaFonte) }));
vi.mock("@/lib/channels/contato-por-telefone", () => ({ encontrarContatoPorTelefoneComNome: vi.fn(async () => null) }));
vi.mock("@/app/api/v1/leads/_handler", () => ({
  createLeadHandler: vi.fn(async () => {
    throw new Error("o recadastro não cria negócio");
  }),
  moveLeadHandler: vi.fn(async () => undefined),
  updateLeadHandler: vi.fn(async (_a: unknown, _c: unknown, id: string, input: Record<string, unknown>) => {
    if (falharUpdate) throw new Error("régua do campo recusou");
    updates.push({ id, input });
    const lead = banco.tabelas["crm_leads"]!.find((l) => l.id === id)!;
    lead.custom_fields = {
      ...(lead.custom_fields as Record<string, unknown>),
      ...(input.custom_fields as Record<string, unknown>),
    };
    return { id };
  }),
}));
vi.mock("@/lib/leads/aviso-limite-de-leads", () => ({ avisarLimiteDeLeadsAtingido: vi.fn(async () => undefined) }));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({ kickLocalPipeline: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/elegibilidade/autorizacao", () => ({ autorizarContatoParaIA: vi.fn(async () => undefined) }));

import { POST } from "@/app/api/v1/webhooks/in/[token]/route";

function enviar(campos: Record<string, unknown>) {
  const corpo = JSON.stringify(campos);
  const assinatura: Record<string, string> = segredoDaFonte
    ? { "x-hipercrm-signature": createHmac("sha256", segredoDaFonte).update(corpo).digest("hex") }
    : {};
  const req = new NextRequest(`http://localhost/api/v1/webhooks/in/${TOKEN}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...assinatura },
    body: corpo,
  });
  return POST(req, { params: Promise.resolve({ token: TOKEN }) });
}

const CAMPOS_DO_FUNIL = [
  { key: "curriculo", label: "Currículo", type: "text" },
  { key: "carta", label: "Carta", type: "text" },
  { key: "cidade_contato", label: "Cidade", type: "text", escopo: "contato" },
  { key: "utm_source", label: "utm_source", type: "text" },
];

function montar(customFieldsDoNegocio: Record<string, unknown>) {
  const leadAberto: Linha = {
    id: "lead-aberto",
    organization_id: ORG,
    contact_id: "contato-1",
    pipeline_id: FUNIL,
    stage_id: "etapa-meio",
    status: "open",
    source: "webhook",
    tags: [],
    custom_fields: customFieldsDoNegocio,
    external_id: "wp-1-1",
    last_activity_at: null,
    created_at: "2026-12-01T10:00:00.000Z",
  };
  banco = criarBancoEmMemoria(
    {
      webhook_sources: [
        {
          id: "fonte-1",
          name: "n8n · FUTURO 2027",
          organization_id: ORG,
          path_token: TOKEN,
          secret_encrypted: segredoDaFonte ? "cifrado" : null,
          default_pipeline_id: FUNIL,
          default_stage_id: "etapa-entrada",
          field_map: {},
          redirect_to: null,
          is_active: true,
        },
      ],
      crm_pipelines: [{ id: FUNIL, organization_id: ORG, settings: { fields: CAMPOS_DO_FUNIL } }],
      webhook_events_log: [],
      crm_leads: [leadAberto],
      crm_lead_activities: [],
      webhook_lead_captures: [],
      agent_inbox_items: [],
      contacts: [
        {
          id: "contato-1",
          organization_id: ORG,
          name: "Maria",
          email: "maria@exemplo.com",
          email_normalized: "maria@exemplo.com",
          phone_number: null,
          is_merged_into: null,
        },
      ],
    },
    {
      aoEscrever: {
        contacts: (modo, linhas) => {
          if (modo === "insert") for (const l of linhas) l.id ??= "contato-novo";
          return null;
        },
      },
    },
  );
}

const lead = () => banco.tabelas["crm_leads"]!.find((l) => l.id === "lead-aberto")!;
const atividade = () => (banco.tabelas["crm_lead_activities"] ?? []).find((a) => a.type === "lead_reregistered");
const ETAPA_2 = {
  email: "maria@exemplo.com",
  Currículo: "https://cbexs.org.br/cv.pdf",
  Carta: "https://cbexs.org.br/carta.pdf",
  external_id: "wp-99-7",
};

beforeEach(() => {
  segredoDaFonte = SEGREDO;
  falharUpdate = false;
  updates.length = 0;
});

describe("recadastro com origem provada preenche os campos vazios do negócio", () => {
  it("currículo e carta vazios: entram na ficha pela key do funil, e a timeline registra quais", async () => {
    montar({ nome_curso: "Futuro" });
    const r = await enviar(ETAPA_2);
    expect(r.status).toBe(200);
    expect(atividade()).toBeDefined();
    expect(lead().custom_fields).toEqual({
      nome_curso: "Futuro",
      curriculo: "https://cbexs.org.br/cv.pdf",
      carta: "https://cbexs.org.br/carta.pdf",
    });
    expect((atividade()!.payload as Record<string, unknown>).campos_preenchidos).toEqual(["curriculo", "carta"]);
    expect(lead()).toMatchObject({ stage_id: "etapa-meio", status: "open" });
  });

  it("pela rota: campo de escopo contato, utm e chave desconhecida não entram na ficha do negócio", async () => {
    montar({});
    await enviar({ ...ETAPA_2, Cidade: "Varginha", utm_source: "instagram", chave_solta: "x" });
    expect(updates[0]!.input).toEqual({
      custom_fields: { curriculo: "https://cbexs.org.br/cv.pdf", carta: "https://cbexs.org.br/carta.pdf" },
    });
  });

  it("nunca sobrescreve: o campo já preenchido fica, só o vazio entra", async () => {
    montar({ curriculo: "https://cbexs.org.br/cv-antigo.pdf", carta: "" });
    await enviar(ETAPA_2);
    expect(lead().custom_fields).toEqual({
      curriculo: "https://cbexs.org.br/cv-antigo.pdf",
      carta: "https://cbexs.org.br/carta.pdf",
    });
    expect(updates[0]!.input).toEqual({ custom_fields: { carta: "https://cbexs.org.br/carta.pdf" } });
  });

  it("nada vazio a preencher: nenhuma escrita no negócio, a timeline segue", async () => {
    montar({ curriculo: "a", carta: "b" });
    await enviar(ETAPA_2);
    expect(updates).toHaveLength(0);
    expect(atividade()).toBeDefined();
    expect((atividade()!.payload as Record<string, unknown>).campos_preenchidos).toBeUndefined();
  });

  it("falha ao gravar o campo não derruba o recadastro", async () => {
    montar({});
    falharUpdate = true;
    const r = await enviar(ETAPA_2);
    expect(r.status).toBe(200);
    expect(atividade()).toBeDefined();
    expect(lead().custom_fields).toEqual({});
  });
});

describe("sem origem provada, o recadastro não escreve na ficha", () => {
  it("fonte pública: os campos ficam só na timeline", async () => {
    segredoDaFonte = null;
    montar({});
    const r = await enviar(ETAPA_2);
    expect(r.status).toBe(200);
    expect(updates).toHaveLength(0);
    expect(lead().custom_fields).toEqual({});
    expect(atividade()).toBeDefined();
  });
});

describe("camposVaziosParaPreencher: a regra", () => {
  const funil = [
    { key: "curriculo" },
    { key: "cidade", escopo: "contato" as const },
    { key: "utm_source" },
    { key: "origem_manual", grupo: "rastreamento" as const },
  ];

  it("só chave declarada, do negócio, fora do rastreamento, vazia no negócio e com valor no envio", () => {
    expect(
      camposVaziosParaPreencher(
        { curriculo: null },
        { curriculo: "x", cidade: "Varginha", utm_source: "ig", origem_manual: "y", desconhecida: "z" },
        funil,
      ),
    ).toEqual({ curriculo: "x" });
  });

  it("valor vazio no envio não preenche; vazio no negócio inclui texto em branco e lista vazia; preenchido nunca muda", () => {
    expect(camposVaziosParaPreencher({ curriculo: "  " }, { curriculo: "x" }, funil)).toEqual({ curriculo: "x" });
    expect(camposVaziosParaPreencher({ curriculo: [] }, { curriculo: ["x"] }, funil)).toEqual({ curriculo: ["x"] });
    expect(camposVaziosParaPreencher({}, { curriculo: "" }, funil)).toEqual({});
    expect(camposVaziosParaPreencher({ curriculo: "a" }, { curriculo: "b" }, funil)).toEqual({});
  });
});
