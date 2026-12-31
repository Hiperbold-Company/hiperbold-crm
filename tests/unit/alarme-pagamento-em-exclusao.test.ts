/**
 * O pagamento recusado porque a exclusão dos dados já começou (`billing_org_em_exclusao`) vira aviso em
 * `billing_trigger_alarmes`, gravado fora da transação desfeita, pelos dois gateways. O banco é o limite do teste.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: null as unknown, evento: "evt_1", fatura: undefined as string | undefined }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/env", async (original) => {
  const real = await original<{ env: object }>();
  return { ...real, env: { ...real.env, STRIPE_PLANOS_WEBHOOK_SECRET: "whsec_teste", STRIPE_PLANOS_SECRET_KEY: "sk_test_teste", SUPABASE_SERVICE_ROLE_KEY: "chave-de-teste" } };
});
vi.mock("@/lib/billing/stripe/config", async (original) => ({
  ...(await original<object>()),
  modoDaStripePlanos: () => "teste",
}));
// Só a leitura na Stripe é trocada: a chamada ao banco e o tratamento do erro são os da rota.
vi.mock("@/lib/billing/stripe/webhook", async (original) => ({
  ...(await original<object>()),
  eventoVerificado: () => ({ id: h.evento, tipo: "invoice.paid", livemode: false, objeto: {} }),
  processarEventoStripe: (deps: { aplicar: (...a: unknown[]) => Promise<unknown> }) =>
    deps.aplicar(h.evento, "invoice.paid", "teste", { customer: "cus_1", ...(h.fatura ? { invoice_id: h.fatura } : {}) }),
}));

import { POST } from "@/app/api/v1/webhooks/stripe-planos/route";
import { criarDbEventosAsaasSobre } from "@/lib/billing/asaas/processar-eventos";

const ORG = "11111111-2222-4333-8444-555555555555";
const AVISO = expect.objectContaining({ organization_id: ORG, gatilho: "pagamento_com_exclusao_em_andamento" });
const AUDITORIA = expect.objectContaining({
  action: "org.payment_refused_during_deletion",
  organization_id: ORG,
  resource_id: ORG,
  metadata: expect.objectContaining({ organization_id: ORG }),
});
/** As duas tabelas de registro, guardadas de verdade: a segunda entrega encontra o que a primeira gravou. */
let linhas: Record<string, Record<string, unknown>[]>;
let filtros: Record<string, unknown>;

const valorDe = (linha: Record<string, unknown>, coluna: string) =>
  coluna.startsWith("metadata->>") ? (linha.metadata as Record<string, unknown>)[coluna.slice(11)] : linha[coluna];

function banco(o: { rpc: unknown; evento?: unknown; insertFalha?: string }) {
  const admin = {
    rpc: async () => o.rpc,
    from: (tabela: string) => {
      const daConsulta: [string, unknown][] = [];
      const consulta = {
        select: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          filtros[`${tabela}.${coluna}`] = valor;
          daConsulta.push([coluna, valor]);
          return consulta;
        },
        limit: async () => ({
          data: (linhas[tabela] ?? []).filter((l) => daConsulta.every(([c, v]) => valorDe(l, c) === v)),
          error: null,
        }),
        maybeSingle: async () =>
          tabela === "asaas_webhook_events" ? { data: o.evento, error: null } : { data: { organization_id: ORG }, error: null },
        insert: async (linha: Record<string, unknown>) => {
          if (o.insertFalha === tabela) throw new Error("banco fora");
          (linhas[tabela] ??= []).push(linha);
          return { error: null };
        },
      };
      return consulta;
    },
  } as unknown as SupabaseClient;
  h.admin = admin; // o que `audit()` abre por conta própria
  return admin;
}

beforeEach(() => {
  linhas = { billing_trigger_alarmes: [], api_audit_log: [] };
  filtros = {};
  h.evento = "evt_1";
  h.fatura = undefined;
});

describe("Asaas", () => {
  const fechadoComErro = { data: { resultado: "erro", organization_id: null, alarme: null }, error: null };

  it("recusado por exclusão: avisa a organização do cliente confirmado, e o desfecho do evento não muda", async () => {
    const db = criarDbEventosAsaasSobre(banco({ rpc: fechadoComErro, evento: { erro_codigo: "billing_org_em_exclusao", ambiente: "producao" } }));
    const r = await db.aplicarEvento("ev-1", "lease", { customer: "cus_9" });
    expect(r).toEqual({ data: { resultado: "erro", organizationId: null, alarme: null }, error: null });
    expect(linhas).toEqual({ billing_trigger_alarmes: [AVISO], api_audit_log: [AUDITORIA] });
    expect(filtros).toMatchObject({ "billing_customers.asaas_customer_id": "cus_9", "billing_customers.ambiente": "producao" });
  });

  it("dois eventos do mesmo pagamento viram um aviso só; outro pagamento, outro aviso", async () => {
    const db = criarDbEventosAsaasSobre(banco({ rpc: fechadoComErro, evento: { erro_codigo: "billing_org_em_exclusao", ambiente: "producao" } }));
    await db.aplicarEvento("ev-1", "lease", { id: "pay_1", customer: "cus_9" });
    await db.aplicarEvento("ev-2", "lease", { id: "pay_1", customer: "cus_9" });
    expect(linhas).toEqual({ billing_trigger_alarmes: [AVISO], api_audit_log: [AUDITORIA] });
    await db.aplicarEvento("ev-3", "lease", { id: "pay_2", customer: "cus_9" });
    expect(Object.values(linhas).map((l) => l.length)).toEqual([2, 2]);
  });

  it("outro erro não avisa, e falha do aviso não muda o desfecho", async () => {
    const outro = criarDbEventosAsaasSobre(banco({ rpc: fechadoComErro, evento: { erro_codigo: "billing_outro", ambiente: "producao" } }));
    await outro.aplicarEvento("ev-2", "lease", { customer: "cus_9" });
    expect(linhas).toEqual({ billing_trigger_alarmes: [], api_audit_log: [] });
    for (const tabela of ["billing_trigger_alarmes", "api_audit_log"]) {
      linhas = { billing_trigger_alarmes: [], api_audit_log: [] };
      const quebrado = criarDbEventosAsaasSobre(
        banco({ rpc: fechadoComErro, evento: { erro_codigo: "billing_org_em_exclusao", ambiente: "producao" }, insertFalha: tabela }),
      );
      expect((await quebrado.aplicarEvento("ev-3", "lease", { customer: "cus_9" })).data?.resultado).toBe("erro");
      // um não depende do outro
      expect(linhas[tabela]).toEqual([]);
      expect(Object.values(linhas).flat()).toHaveLength(1);
    }
  });
});

describe("Stripe", () => {
  const chamar = () => POST(new NextRequest("http://localhost/api/v1/webhooks/stripe-planos", { method: "POST", body: "{}" }));

  it("recusado por exclusão: avisa e segue respondendo 500, para a Stripe reentregar", async () => {
    h.admin = banco({ rpc: { data: null, error: { code: "55000", message: "billing_org_em_exclusao" } } });
    expect((await chamar()).status).toBe(500);
    expect(linhas).toEqual({ billing_trigger_alarmes: [AVISO], api_audit_log: [AUDITORIA] });
    expect(filtros).toMatchObject({ "billing_stripe_clientes.stripe_customer_id": "cus_1", "billing_stripe_clientes.modo": "teste" });
  });

  it("a Stripe reentrega o mesmo evento: um aviso e uma linha de auditoria só, e a resposta continua 500", async () => {
    h.admin = banco({ rpc: { data: null, error: { code: "55000", message: "billing_org_em_exclusao" } } });
    expect((await chamar()).status).toBe(500);
    expect((await chamar()).status).toBe(500);
    expect(linhas).toEqual({ billing_trigger_alarmes: [AVISO], api_audit_log: [AUDITORIA] });
  });

  it("dois eventos da mesma fatura: um aviso só; sem fatura, conta por evento", async () => {
    h.admin = banco({ rpc: { data: null, error: { code: "55000", message: "billing_org_em_exclusao" } } });
    h.fatura = "in_1";
    await chamar();
    h.evento = "evt_2";
    await chamar();
    expect(linhas).toEqual({ billing_trigger_alarmes: [AVISO], api_audit_log: [AUDITORIA] });
    h.fatura = undefined;
    await chamar();
    expect(Object.values(linhas).map((l) => l.length)).toEqual([2, 2]);
  });

  it("falha ao gravar: a resposta à Stripe não muda", async () => {
    for (const insertFalha of ["billing_trigger_alarmes", "api_audit_log"]) {
      h.admin = banco({ rpc: { data: null, error: { code: "55000", message: "billing_org_em_exclusao" } }, insertFalha });
      expect((await chamar()).status).toBe(500);
    }
  });

  it("outro erro: 500 sem aviso", async () => {
    h.admin = banco({ rpc: { data: null, error: { code: "XX000", message: "outro" } } });
    expect((await chamar()).status).toBe(500);
    expect(linhas).toEqual({ billing_trigger_alarmes: [], api_audit_log: [] });
  });
});
