/**
 * RECADASTRO: ÚLTIMO TOQUE DE ORIGEM E E-MAIL DO CONTATO (decisão do dono do produto, 18/12/2026).
 *
 *  - O último toque (UTM, fbclid, gclid, página) vai para `source_metadata.ultimo_toque` do negócio
 *    e do contato, com ou sem HMAC; o primeiro toque (chaves planas e `custom_fields`) não muda.
 *  - O e-mail diferente vira o principal SÓ com origem provada (HMAC); o anterior vai para o
 *    payload da atividade. E-mail que já é de outro contato não troca. O nome nunca muda.
 *
 * A rota roda de verdade sobre o banco em memória (`tests/helpers/banco-em-memoria`), com os mesmos
 * dublês de borda de `recadastro-preenche-campos-vazios.test.ts`. A pessoa é achada pelo TELEFONE,
 * que é o único caminho em que o e-mail do envio pode diferir do cadastro.
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria, type Linha } from "../helpers/banco-em-memoria";

const ORG = "33333333-3333-4333-8333-333333333333";
const OUTRA_ORG = "44444444-4444-4444-8444-444444444444";
const TOKEN = "token-do-recadastro";
const FUNIL = "funil-vendas";
const SEGREDO = "segredo-da-fonte";

let banco: BancoEmMemoria;
let segredoDaFonte: string | null = SEGREDO;
const eventos: Array<Record<string, unknown>> = [];

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => segredoDaFonte) }));
// A busca por telefone tem suíte própria; aqui ela acha a Maria da organização da fonte.
vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefoneComNome: vi.fn(async (_admin: unknown, org: string) => {
    const c = banco.tabelas["contacts"]!.find((l) => l.id === "contato-1" && l.organization_id === org);
    return c ? { id: c.id, name: c.name, phone_number: c.phone_number } : null;
  }),
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({
  createLeadHandler: vi.fn(async () => {
    throw new Error("o recadastro não cria negócio");
  }),
  moveLeadHandler: vi.fn(async () => undefined),
  updateLeadHandler: vi.fn(async () => ({ id: "lead-aberto" })),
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
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...assinatura },
    body: corpo,
  });
  return POST(req, { params: Promise.resolve({ token: TOKEN }) });
}

const PROVA_META = { message_id: "m-1", ctwa_clid: "CLIQUE" };

let restritas: Linha[] = [];
let confirmaIdentidade = true;
let mariaExtra: Linha = {};

function montar() {
  const leadAberto: Linha = {
    id: "lead-aberto",
    organization_id: ORG,
    contact_id: "contato-1",
    pipeline_id: FUNIL,
    stage_id: "etapa-meio",
    status: "open",
    source: "webhook",
    tags: [],
    custom_fields: { utm_source: "google" },
    source_metadata: {
      webhook_source_id: "fonte-1",
      utm_source: "google",
      utm_campaign: "black",
      meta_capi_lead_birth_v1: PROVA_META,
    },
    external_id: "primeiro-envio",
    last_activity_at: null,
    created_at: "2026-12-01T10:00:00.000Z",
  };
  const contato = (id: string, org: string, nome: string, email: string, extra: Linha = {}): Linha => ({
    id,
    organization_id: org,
    name: nome,
    email,
    email_normalized: email.toLowerCase(),
    phone_number: id === "contato-1" ? "+5535999990000" : null,
    is_personal: false,
    is_anonymized: false,
    is_merged_into: null,
    source_metadata: { utm_source: "google" },
    ...extra,
  });
  banco = criarBancoEmMemoria(
    {
      webhook_sources: [
        {
          id: "fonte-1",
          name: "Landing de vendas",
          organization_id: ORG,
          path_token: TOKEN,
          secret_encrypted: segredoDaFonte ? "cifrado" : null,
          default_pipeline_id: FUNIL,
          default_stage_id: "etapa-entrada",
          field_map: {},
          redirect_to: null,
          is_active: true,
          confirms_contact_identity: confirmaIdentidade,
        },
      ],
      crm_pipelines: [{ id: FUNIL, organization_id: ORG, settings: { fields: [] } }],
      custom_field_definitions: restritas,
      webhook_events_log: [],
      crm_leads: [leadAberto],
      crm_lead_activities: [],
      webhook_lead_captures: [],
      agent_inbox_items: [],
      contacts: [
        contato("contato-1", ORG, "Maria Silva", "maria@exemplo.com", mariaExtra),
        contato("contato-2", ORG, "João", "joao@exemplo.com"),
        // O mesmo e-mail em OUTRA organização não é conflito: o índice único é por organização.
        contato("contato-x", OUTRA_ORG, "Maria de outra empresa", "novo@exemplo.com"),
      ],
    },
    {
      rpc: {
        emit_event: (args) => {
          eventos.push(args);
          return { data: null, error: null };
        },
      },
    },
  );
}

const lead = () => banco.tabelas["crm_leads"]!.find((l) => l.id === "lead-aberto")!;
const maria = () => banco.tabelas["contacts"]!.find((l) => l.id === "contato-1")!;
const payload = () =>
  (banco.tabelas["crm_lead_activities"] ?? []).find((a) => a.type === "lead_reregistered")!.payload as Record<
    string,
    unknown
  >;
const meta = (l: Linha) => l.source_metadata as Record<string, unknown>;

const ENVIO = {
  name: "Outro Nome Qualquer",
  phone: "+55 35 99999-0000",
  email: "novo@exemplo.com",
  utm_source: "instagram",
  utm_campaign: "natal",
  gclid: "G-2",
  external_id: "segundo-envio",
};

beforeEach(() => {
  segredoDaFonte = SEGREDO;
  restritas = [];
  mariaExtra = {};
  confirmaIdentidade = true;
  eventos.length = 0;
});

describe("último toque de origem", () => {
  it("UTMs diferentes: o último toque muda no negócio e no contato; o primeiro não", async () => {
    montar();
    const r = await enviar(ENVIO);
    expect(r.status).toBe(200);
    expect(meta(lead()).ultimo_toque).toMatchObject({
      utm_source: "instagram",
      utm_campaign: "natal",
      gclid: "G-2",
      webhook_source_id: "fonte-1",
    });
    // Primeiro toque intacto: chaves planas, campo do funil e a prova da Meta.
    expect(meta(lead())).toMatchObject({ utm_source: "google", utm_campaign: "black", meta_capi_lead_birth_v1: PROVA_META });
    expect(lead().custom_fields).toEqual({ utm_source: "google" });
    expect(meta(maria())).toMatchObject({ utm_source: "google", ultimo_toque: { utm_source: "instagram" } });
  });

  it("sem HMAC o último toque também é gravado (é só atribuição)", async () => {
    segredoDaFonte = null;
    montar();
    await enviar(ENVIO);
    expect(meta(lead()).ultimo_toque).toMatchObject({ utm_source: "instagram" });
  });

  it("o carimbo diz se a origem foi provada (HMAC)", async () => {
    montar();
    await enviar(ENVIO);
    expect(meta(lead()).ultimo_toque).toMatchObject({ origem_provada: true });
    segredoDaFonte = null;
    montar();
    await enviar(ENVIO);
    expect(meta(lead()).ultimo_toque).toMatchObject({ origem_provada: false });
  });

  it("só as chaves fixas entram: `utm_*` inventada fica de fora", async () => {
    montar();
    await enviar({ ...ENVIO, utm_qualquer: "x", utm_id: "y" });
    const ut = meta(lead()).ultimo_toque as Record<string, unknown>;
    expect(ut).not.toHaveProperty("utm_qualquer");
    expect(ut).not.toHaveProperty("utm_id");
    expect(ut.utm_source).toBe("instagram");
  });

  it("chave restrita da organização não é copiada para o último toque", async () => {
    restritas = [{ id: "def-1", organization_id: ORG, key: "utm_campaign", publico: false }];
    montar();
    await enviar(ENVIO);
    const ut = meta(lead()).ultimo_toque as Record<string, unknown>;
    expect(ut).not.toHaveProperty("utm_campaign");
    expect(ut.utm_source).toBe("instagram");
    expect(meta(maria()).ultimo_toque).not.toHaveProperty("utm_campaign");
  });

  it("contato pessoal: nem ele nem o negócio recebem último toque", async () => {
    mariaExtra = { is_personal: true };
    montar();
    await enviar(ENVIO);
    expect(meta(lead())).not.toHaveProperty("ultimo_toque");
    expect(meta(maria())).not.toHaveProperty("ultimo_toque");
  });

  it("envio sem dado de origem não grava último toque", async () => {
    montar();
    const { utm_source: _s, utm_campaign: _c, gclid: _g, ...semOrigem } = ENVIO;
    await enviar(semOrigem);
    expect(meta(lead())).not.toHaveProperty("ultimo_toque");
  });
});

describe("e-mail do contato no recadastro", () => {
  it("com HMAC: o e-mail novo vira o principal e o antigo vai para o payload", async () => {
    montar();
    await enviar(ENVIO);
    expect(maria().email).toBe("novo@exemplo.com");
    expect(payload().email_anterior).toBe("maria@exemplo.com");
    expect(eventos).toContainEqual(
      expect.objectContaining({ p_event_type: "contact.updated", p_entity_id: "contato-1", p_payload: { fields: ["email"] } }),
    );
    // O e-mail igual em OUTRA organização ficou como estava.
    expect(banco.tabelas["contacts"]!.find((c) => c.id === "contato-x")!.email).toBe("novo@exemplo.com");
  });

  it("fonte SEM a opção 'confirma a identidade', mesmo com HMAC: não troca; o e-mail vai para `email_recebido`", async () => {
    confirmaIdentidade = false;
    montar();
    await enviar(ENVIO);
    expect(maria().email).toBe("maria@exemplo.com");
    expect(payload()).not.toHaveProperty("email_anterior");
    expect(payload().email_recebido).toBe("novo@exemplo.com");
    expect(eventos.filter((e) => e.p_event_type === "contact.updated")).toHaveLength(0);
  });

  it("sem HMAC, com a opção ligada: o e-mail não troca, e o recebido fica só no histórico", async () => {
    segredoDaFonte = null;
    montar();
    await enviar(ENVIO);
    expect(maria().email).toBe("maria@exemplo.com");
    expect(payload()).not.toHaveProperty("email_anterior");
    expect((payload().recebido as Record<string, unknown>).email).toBe("novo@exemplo.com");
  });

  it("o e-mail já é de outro contato da organização: não troca e o payload diz por quê", async () => {
    montar();
    await enviar({ ...ENVIO, email: "JOAO@exemplo.com" });
    expect(maria().email).toBe("maria@exemplo.com");
    expect(banco.tabelas["contacts"]!.find((c) => c.id === "contato-2")!.email).toBe("joao@exemplo.com");
    expect(payload().email_mantido).toBe("em_uso_por_outro_contato");
    expect(payload()).not.toHaveProperty("email_anterior");
  });

  it("com HMAC, mas o e-mail novo não é e-mail: não troca e o payload diz por quê", async () => {
    montar();
    await enviar({ ...ENVIO, email: "novo-sem-arroba.exemplo.com" });
    expect(maria().email).toBe("maria@exemplo.com");
    expect(payload().email_mantido).toBe("email_invalido");
    expect(payload()).not.toHaveProperty("email_anterior");
  });

  it("o nome nunca muda, com ou sem HMAC", async () => {
    montar();
    await enviar(ENVIO);
    expect(maria().name).toBe("Maria Silva");
    segredoDaFonte = null;
    montar();
    await enviar(ENVIO);
    expect(maria().name).toBe("Maria Silva");
  });
});
