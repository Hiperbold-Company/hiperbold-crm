/**
 * Captação (`POST /api/v1/webhooks/in/[token]`): campo declarado como do CONTATO vai para a PESSOA.
 *
 * Caso real (CBEXS, 18/12/2026): o "Cargo" do formulário caía em `crm_leads.custom_fields`, e a
 * exportação de contatos saía com o cargo vazio. Decisão do dono do produto: cargo é dado da pessoa.
 * Com `escopo: "contato"` no campo do funil, o valor vai para `contacts.custom_fields` e não fica no
 * negócio; sem o escopo, nada muda. A rota, o mapeador, o encaixe e a separação rodam de verdade sobre
 * o banco em memória; a função de merge atômico do banco (`fn_contato_anotar_campos`) é reproduzida
 * aqui com a mesma conta (`custom_fields || novos`), e só as bordas (criação do lead, segredo, limite,
 * audit, logger) são simuladas.
 *
 * Sabotagem conferida (18/12/2026): o lead receber o encaixe inteiro deixa vermelho o "escopo
 * contato"; tirar o `vazio(valor)` deixa vermelha a régua pura; `permitido: true` fixo deixa vermelho
 * o "fonte SEM assinatura"; tirar do lead o que não chegou ao contato deixa vermelhos o sem
 * assinatura, o anonimizado, o pessoal e o erro na RPC; tirá-lo do reenvio deixa vermelho o reenvio.
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria, type Linha } from "../helpers/banco-em-memoria";
import {
  camposDoContatoParaGravar,
  camposQueFicamNoNegocio,
  separarCamposPorEscopo,
} from "@/lib/webhooks/campos-do-contato-na-captacao";

const ORG = "22222222-2222-4222-8222-222222222222";
const TOKEN = "token-publico-da-landing";
const FUNIL = "funil-da-fonte";

const SEGREDO = "segredo-da-fonte-de-teste";
let segredoDaFonte: string | null = null;
let rpcFalha = false;
let banco: BancoEmMemoria;
let seq = 0;
const leadsCriados: Array<Record<string, unknown>> = [];
const leadsAtualizados: Array<{ id: string; patch: Record<string, unknown> }> = [];

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => {
  const nada = () => undefined;
  return { logger: { info: nada, warn: nada, error: nada, debug: nada } };
});
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => segredoDaFonte) }));
vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefoneComNome: vi.fn(async () => null),
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({
  createLeadHandler: vi.fn(async (_admin: unknown, _ctx: unknown, input: Record<string, unknown>) => {
    leadsCriados.push(input);
    seq += 1;
    const lead = {
      id: `lead-novo-${seq}`,
      organization_id: ORG,
      contact_id: input.contact_id ?? null,
      pipeline_id: input.pipeline_id,
      stage_id: input.stage_id,
      status: "open",
      source: "webhook",
      tags: input.tags ?? [],
      custom_fields: input.custom_fields ?? {},
      external_id: input.external_id ?? null,
      last_activity_at: null,
      created_at: new Date().toISOString(),
    };
    banco.tabelas["crm_leads"]!.push(lead);
    return { id: lead.id };
  }),
  updateLeadHandler: vi.fn(async (_admin: unknown, _ctx: unknown, id: string, patch: Record<string, unknown>) => {
    leadsAtualizados.push({ id, patch });
    return { id };
  }),
  moveLeadHandler: vi.fn(async () => ({})),
}));
vi.mock("@/lib/leads/aviso-limite-de-leads", () => ({ avisarLimiteDeLeadsAtingido: vi.fn(async () => undefined) }));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({ kickLocalPipeline: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/elegibilidade/autorizacao", () => ({ autorizarContatoParaIA: vi.fn(async () => undefined) }));

import { POST } from "@/app/api/v1/webhooks/in/[token]/route";

const CARGO_DO_CONTATO = { key: "cargo", label: "Cargo / Posição", type: "text", escopo: "contato" };
const CARGO_DO_NEGOCIO = { key: "cargo", label: "Cargo / Posição", type: "text" };
const EMPRESA = { key: "empresa", label: "Empresa", type: "text" };

function montar(opcoes: { cargo?: Linha; contatos?: Linha[]; leads?: Linha[]; fonte?: Linha } = {}) {
  banco = criarBancoEmMemoria(
    {
      webhook_sources: [
        {
          id: "fonte-1",
          name: "n8n da CBEXS",
          organization_id: ORG,
          path_token: TOKEN,
          secret_encrypted: segredoDaFonte ? "cifrado" : null,
          default_pipeline_id: FUNIL,
          default_stage_id: "etapa-entrada",
          field_map: {},
          redirect_to: null,
          is_active: true,
          ...(opcoes.fonte ?? {}),
        },
      ],
      crm_pipelines: [
        { id: FUNIL, organization_id: ORG, settings: { fields: [EMPRESA, opcoes.cargo ?? CARGO_DO_CONTATO] } },
      ],
      webhook_events_log: [],
      crm_leads: opcoes.leads ?? [],
      crm_lead_activities: [],
      webhook_lead_captures: [],
      agent_inbox_items: [],
      contacts: opcoes.contatos ?? [],
    },
    {
      aoEscrever: {
        contacts: (modo, linhas) => {
          if (modo === "insert") {
            for (const l of linhas) {
              l.id ??= `contato-novo-${++seq}`;
              l.custom_fields ??= {};
              l.is_personal ??= false;
              l.is_anonymized ??= false;
              l.is_merged_into ??= null;
              if (typeof l.email === "string") l.email_normalized = l.email.trim().toLowerCase();
            }
          }
          return null;
        },
      },
      rpc: {
        // A conta da `fn_contato_anotar_campos` (migration 1024): merge raso, filtrado pela organização.
        fn_contato_anotar_campos: (args) => {
          if (rpcFalha) return { error: { message: "falha simulada" } };
          const alvo = banco.tabelas["contacts"]!.find(
            (c) => c.id === args.p_contato && c.organization_id === args.p_org,
          );
          if (!alvo) return { data: null };
          alvo.custom_fields = { ...((alvo.custom_fields as Record<string, unknown>) ?? {}), ...(args.p_campos as Linha) };
          return { data: alvo.custom_fields };
        },
      },
    },
  );
}

function enviar(corpo: Record<string, unknown>) {
  const texto = JSON.stringify(corpo);
  const assinatura: Record<string, string> = segredoDaFonte
    ? { "x-hipercrm-signature": createHmac("sha256", segredoDaFonte).update(texto).digest("hex") }
    : {};
  const req = new NextRequest(`http://localhost/api/v1/webhooks/in/${TOKEN}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...assinatura },
    body: texto,
  });
  return POST(req, { params: Promise.resolve({ token: TOKEN }) });
}

const contatos = () => banco.tabelas["contacts"] ?? [];

function contatoExistente(custom_fields: Record<string, unknown>): Linha {
  return {
    id: "contato-antigo",
    organization_id: ORG,
    name: "Maria",
    email: "maria@teste.com",
    email_normalized: "maria@teste.com",
    is_merged_into: null,
    is_personal: false,
    is_anonymized: false,
    custom_fields,
  };
}

beforeEach(() => {
  segredoDaFonte = null;
  rpcFalha = false;
  seq = 0;
  leadsCriados.length = 0;
  leadsAtualizados.length = 0;
  montar();
});

describe("captação: campo de escopo contato vai para o contato", () => {
  it("⭐ escopo contato: o cargo vai para a ficha da pessoa e NÃO fica no negócio", async () => {
    const r = await enviar({ nome: "Maria", email: "maria@teste.com", Empresa: "Hiperbold", Cargo: "Diretora" });
    expect(r.status).toBe(200);
    expect(leadsCriados).toHaveLength(1);
    expect(leadsCriados[0]!.custom_fields).toEqual({ empresa: "Hiperbold" });
    expect(contatos()).toHaveLength(1);
    expect(contatos()[0]!.custom_fields).toEqual({ cargo: "Diretora" });
    // A escrita é o merge atômico do banco, com a organização da FONTE.
    const chamada = banco.chamadasRpc.find((c) => c.nome === "fn_contato_anotar_campos");
    expect(chamada?.args).toMatchObject({ p_org: ORG, p_campos: { cargo: "Diretora" } });
  });

  it("escopo negócio (o padrão, sem `escopo`): o cargo continua no negócio e o contato não é tocado", async () => {
    montar({ cargo: CARGO_DO_NEGOCIO });
    await enviar({ nome: "Maria", email: "maria@teste.com", Empresa: "Hiperbold", Cargo: "Diretora" });
    expect(leadsCriados[0]!.custom_fields).toEqual({ empresa: "Hiperbold", cargo: "Diretora" });
    expect(contatos()[0]!.custom_fields).toEqual({});
    expect(banco.chamadasRpc.some((c) => c.nome === "fn_contato_anotar_campos")).toBe(false);
  });

  it("vazio não apaga: contato com cargo, envio com cargo vazio — a ficha fica como estava", async () => {
    montar({ contatos: [contatoExistente({ cargo: "Gerente", outro: "x" })] });
    await enviar({ nome: "Maria", email: "maria@teste.com", Cargo: "" });
    expect(contatos()).toHaveLength(1);
    expect(contatos()[0]!.custom_fields).toEqual({ cargo: "Gerente", outro: "x" });
    expect(leadsCriados[0]!.custom_fields).not.toHaveProperty("cargo");
  });

  it("⭐ contato que já existia + fonte SEM assinatura: a ficha não é tocada, nem o vazio; o cargo fica no negócio", async () => {
    montar({ contatos: [contatoExistente({ outro: "x" })] });
    await enviar({ nome: "Maria", email: "maria@teste.com", Cargo: "Diretora" });
    expect(contatos()[0]!.custom_fields).toEqual({ outro: "x" });
    expect(banco.chamadasRpc.some((c) => c.nome === "fn_contato_anotar_campos")).toBe(false);
    expect(leadsCriados[0]!.custom_fields).toMatchObject({ cargo: "Diretora" });
  });

  it("contato que já existia + fonte ASSINADA: preenche o vazio da ficha e o negócio não guarda", async () => {
    segredoDaFonte = SEGREDO;
    montar({ contatos: [contatoExistente({ outro: "x" })] });
    const r = await enviar({ nome: "Maria", email: "maria@teste.com", Cargo: "Diretora" });
    expect(r.status).toBe(200);
    expect(contatos()[0]!.custom_fields).toEqual({ outro: "x", cargo: "Diretora" });
    expect(leadsCriados[0]!.custom_fields).not.toHaveProperty("cargo");
  });

  it("contato anonimizado não recebe o campo, e o valor fica no negócio (não se perde)", async () => {
    segredoDaFonte = SEGREDO;
    montar({ contatos: [{ ...contatoExistente({}), is_anonymized: true }] });
    await enviar({ nome: "Maria", email: "maria@teste.com", Cargo: "Diretora" });
    expect(contatos()[0]!.custom_fields).toEqual({});
    expect(leadsCriados[0]!.custom_fields).toMatchObject({ cargo: "Diretora" });
  });

  it("contato pessoal, fonte assinada: a ficha não recebe e o valor fica no negócio", async () => {
    segredoDaFonte = SEGREDO;
    montar({ contatos: [{ ...contatoExistente({}), is_personal: true }] });
    await enviar({ nome: "Maria", email: "maria@teste.com", Cargo: "Diretora" });
    expect(contatos()[0]!.custom_fields).toEqual({});
    for (const l of leadsCriados) expect(l.custom_fields).toMatchObject({ cargo: "Diretora" });
  });

  it("erro na gravação do contato que acabou de nascer: o valor fica no negócio", async () => {
    rpcFalha = true;
    await enviar({ nome: "Maria", email: "maria@teste.com", Cargo: "Diretora" });
    expect(contatos()[0]!.custom_fields).toEqual({});
    expect(leadsCriados[0]!.custom_fields).toMatchObject({ cargo: "Diretora" });
  });

  it("contato de OUTRA organização com o mesmo e-mail não é alcançado", async () => {
    montar({ contatos: [{ ...contatoExistente({}), organization_id: "outra-org" }] });
    await enviar({ nome: "Maria", email: "maria@teste.com", Cargo: "Diretora" });
    const daOutra = contatos().find((c) => c.organization_id === "outra-org");
    expect(daOutra!.custom_fields).toEqual({});
    const daFonte = contatos().find((c) => c.organization_id === ORG);
    expect(daFonte!.custom_fields).toEqual({ cargo: "Diretora" });
  });

  it("envio sem telefone nem e-mail (sem contato): o valor fica no negócio, não se perde", async () => {
    await enviar({ nome: "Maria", Cargo: "Diretora" });
    expect(leadsCriados[0]!.custom_fields).toEqual({ cargo: "Diretora" });
  });

  it("reenvio que atualiza o card (#2316), fonte sem assinatura: o contato não é tocado e o cargo vai ao card", async () => {
    montar({
      fonte: { update_existing_lead_on_capture: true },
      contatos: [contatoExistente({})],
      leads: [
        {
          id: "lead-antigo",
          organization_id: ORG,
          contact_id: "contato-antigo",
          webhook_source_id: "fonte-1",
          source: "webhook",
          external_id: "ext-1",
          title: "Maria",
          custom_fields: { empresa: "Hiperbold" },
          pipeline_id: FUNIL,
          stage_id: "etapa-entrada",
          status: "open",
        },
      ],
    });
    const r = await enviar({ external_id: "ext-1", nome: "Maria", Empresa: "Hiperbold", Cargo: "Diretora" });
    expect(r.status).toBe(200);
    expect(contatos()[0]!.custom_fields).toEqual({});
    expect(leadsAtualizados.map((u) => u.patch.custom_fields)).toContainEqual({ cargo: "Diretora" });
    expect(leadsCriados).toHaveLength(0);
  });
});

describe("régua pura", () => {
  it("separarCamposPorEscopo: só chave declarada como do contato sai do negócio", () => {
    const funil = [{ key: "cargo", escopo: "contato" as const }, { key: "empresa" }];
    expect(separarCamposPorEscopo({ cargo: "D", empresa: "H", Hobby: "x" }, funil)).toEqual({
      doNegocio: { empresa: "H", Hobby: "x" },
      doContato: { cargo: "D" },
    });
  });

  it("camposQueFicamNoNegocio: o que não foi gravado nem é igual na ficha fica no negócio; vazio não", () => {
    const atuais = { cargo: "Gerente", setor: "TI" };
    expect(
      camposQueFicamNoNegocio(atuais, { cargo: "Diretora", setor: "TI", area: "", nivel: "Sênior" }, { nivel: "Sênior" }),
    ).toEqual({ cargo: "Diretora" });
  });

  it("camposDoContatoParaGravar: vazio nunca entra; igual não regrava; diferente só com permissão", () => {
    const atuais = { cargo: "Gerente", setor: "" };
    expect(camposDoContatoParaGravar(atuais, { cargo: "", setor: " " }, { podeSobrescrever: true })).toEqual({});
    expect(camposDoContatoParaGravar(atuais, { cargo: "Gerente" }, { podeSobrescrever: true })).toEqual({});
    expect(camposDoContatoParaGravar(atuais, { cargo: "Diretora" }, { podeSobrescrever: false })).toEqual({});
    expect(camposDoContatoParaGravar(atuais, { cargo: "Diretora" }, { podeSobrescrever: true })).toEqual({
      cargo: "Diretora",
    });
    expect(camposDoContatoParaGravar(atuais, { setor: "TI" }, { podeSobrescrever: false })).toEqual({ setor: "TI" });
  });
});
