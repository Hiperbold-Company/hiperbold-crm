/**
 * Reentrega não duplica pedido de LGPD, o pedido guarda só o id do cliente, e a
 * mesma loja em duas organizações não perde aviso nem apaga quem não devia.
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { abrirCicloLgpd, type LinhaDoPonteiro } from "@/app/api/v1/webhooks/nuvemshop/ponteiro-lgpd";
import { lojaTrocouDeEmpresa } from "@/lib/lgpd/types";
import { liberarLojaDeOutrasEmpresas } from "@/lib/nuvemshop/loja-em-varias-empresas";

vi.mock("@/lib/nuvemshop/config", async (original) => ({
  ...(await original<typeof import("@/lib/nuvemshop/config")>()),
  getConfig: () => ({ clientSecret: "segredo" }),
}));

const mocks = vi.hoisted(() => ({
  criar: vi.fn(),
  achar: vi.fn(),
  rpc: vi.fn(),
  audit: vi.fn(),
  estado: {} as { ponteiro: Record<string, unknown> | null; erroDaLoja: unknown; erroDaTroca: unknown; liberacoes: unknown[]; updates: Array<Record<string, unknown>> },
}));

vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/lgpd/repository", () => ({
  createLgpdRequest: mocks.criar,
  findContactByExternalId: mocks.achar,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: mocks.rpc,
    from: (tabela: string) => {
      let escrita: Record<string, unknown> | null = null;
      const resposta = () => {
        if (escrita) {
          mocks.estado.updates.push({ tabela, ...escrita });
          if (tabela === "webhook_events_log") Object.assign(mocks.estado.ponteiro ?? {}, escrita);
          return { error: null, count: 1 };
        }
        if (tabela === "api_audit_log" && mocks.estado.erroDaTroca) return { data: null, error: mocks.estado.erroDaTroca };
        if (tabela === "api_audit_log") return { data: mocks.estado.liberacoes, error: null };
        return { data: [], error: null, count: 0 };
      };
      const q: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown) => Promise.resolve(resposta()).then(ok),
        insert: () => q,
        update: (v: Record<string, unknown>) => ((escrita = v), q),
        single: async () => {
          if (mocks.estado.ponteiro) return { data: null, error: { code: "23505" } };
          mocks.estado.ponteiro = { id: "p1", status: "received", received_at: new Date().toISOString(), processed_at: null };
          return { data: { id: "p1" }, error: null };
        },
        maybeSingle: async () => {
          if (tabela === "webhook_events_log") return { data: mocks.estado.ponteiro, error: null };
          if (mocks.estado.erroDaLoja) return { data: null, error: mocks.estado.erroDaLoja };
          return { data: { id: "i", organization_id: "org", webhook_secret_encrypted: "x" }, error: null };
        },
      };
      for (const m of ["select", "eq", "not", "gte", "limit", "or"]) q[m] = () => q;
      return q;
    },
  }),
}));

const SEGREDO = "segredo";
function pedido(rota: string, corpo: unknown) {
  const texto = JSON.stringify(corpo);
  return new NextRequest(`http://localhost/api/v1/webhooks/nuvemshop/${rota}`, {
    method: "POST",
    body: texto,
    headers: { "x-linkedstore-hmac-sha256": createHmac("sha256", SEGREDO).update(texto).digest("hex") },
  });
}
const redact = { store_id: 1, customer: { id: 7, email: "x@example.test", phone: "+5511999990000" } };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mocks.estado, { ponteiro: null, erroDaLoja: null, erroDaTroca: null, liberacoes: [], updates: [] });
  mocks.rpc.mockImplementation(async (fn: string) => ({ data: fn === "fn_decrypt_oauth" ? SEGREDO : null, error: null }));
  mocks.achar.mockResolvedValue(null);
  mocks.criar.mockResolvedValue({ id: "r1", due_at: "2027-01-01T00:00:00Z" });
});

describe("customer/redact", () => {
  it("a segunda entrega não cria outro pedido, e o pedido guarda só o id", async () => {
    const { POST } = await import("@/app/api/v1/webhooks/nuvemshop/customer-redact/route");
    expect((await POST(pedido("customer-redact", redact))).status).toBe(200);
    const segunda = await POST(pedido("customer-redact", redact));
    expect(await segunda.json()).toMatchObject({ data: { idempotent: true } });
    expect(mocks.criar).toHaveBeenCalledTimes(1);
    expect(mocks.criar.mock.calls[0]![0].payload.customer).toEqual({ id: 7 });
  });

  it("falha ao criar o pedido deixa a reentrega refazer", async () => {
    const { POST } = await import("@/app/api/v1/webhooks/nuvemshop/customer-redact/route");
    mocks.criar.mockRejectedValueOnce(new Error("banco"));
    expect((await POST(pedido("customer-redact", redact))).status).toBe(500);
    expect((await POST(pedido("customer-redact", redact))).status).toBe(200);
    expect(mocks.criar).toHaveBeenCalledTimes(2);
  });

  it.each(["customer-redact", "customer-data-request"] as const)(
    "%s: falha ao achar o contato fecha o ponteiro com erro, e a reentrega refaz",
    async (rota) => {
      const { POST } =
        rota === "customer-redact"
          ? await import("@/app/api/v1/webhooks/nuvemshop/customer-redact/route")
          : await import("@/app/api/v1/webhooks/nuvemshop/customer-data-request/route");
      mocks.achar.mockRejectedValueOnce(new Error("banco"));
      expect((await POST(pedido(rota, redact))).status).toBe(500);
      expect(mocks.estado.ponteiro).toMatchObject({ status: "error" });
      expect((await POST(pedido(rota, redact))).status).toBe(200);
      expect(mocks.criar).toHaveBeenCalledTimes(1);
    },
  );

  it("loja em duas organizações é recusada com 409, sem escolher uma", async () => {
    const { POST } = await import("@/app/api/v1/webhooks/nuvemshop/customer-redact/route");
    mocks.estado.erroDaLoja = { code: "PGRST116" };
    const res = await POST(pedido("customer-redact", redact));
    expect(res.status).toBe(409);
    expect(mocks.criar).not.toHaveBeenCalled();
  });
});

describe("store/redact depois de a loja mudar de organização", () => {
  const sinais = () => mocks.rpc.mock.calls.filter(([fn]) => fn === "emit_event");

  it("fica em revisão, sem sinal para o apagamento", async () => {
    const { POST } = await import("@/app/api/v1/webhooks/nuvemshop/store-redact/route");
    mocks.estado.liberacoes = [{ id: "a" }];
    expect((await POST(pedido("store-redact", { store_id: 1 }))).status).toBe(200);
    expect(sinais()).toHaveLength(0);
    expect(mocks.estado.updates).toContainEqual(
      expect.objectContaining({ tabela: "lgpd_requests", status: "pending_review" }),
    );
    // Nasce marcado: se a passagem para a revisão falhar, a aprovação continua barrada.
    expect(lojaTrocouDeEmpresa({ request_payload: mocks.criar.mock.calls[0]![0].payload })).toBe(true);
  });

  it("erro passageiro ao conferir a troca: 500, nenhum pedido marcado, e a reentrega refaz", async () => {
    const { POST } = await import("@/app/api/v1/webhooks/nuvemshop/store-redact/route");
    mocks.estado.erroDaTroca = { message: "timeout" };
    expect((await POST(pedido("store-redact", { store_id: 1 }))).status).toBe(500);
    expect(mocks.criar).not.toHaveBeenCalled();
    expect(mocks.estado.ponteiro).toMatchObject({ status: "error" });
    mocks.estado.erroDaTroca = null;
    expect((await POST(pedido("store-redact", { store_id: 1 }))).status).toBe(200);
    expect(sinais()).toHaveLength(1);
    expect(lojaTrocouDeEmpresa({ request_payload: mocks.criar.mock.calls[0]![0].payload })).toBe(false);
  });

  it("sem troca recente, segue como antes", async () => {
    const { POST } = await import("@/app/api/v1/webhooks/nuvemshop/store-redact/route");
    await POST(pedido("store-redact", { store_id: 1 }));
    expect(sinais()).toHaveLength(1);
    expect(lojaTrocouDeEmpresa({ request_payload: mocks.criar.mock.calls[0]![0].payload })).toBe(false);
  });
});

describe("ponteiro da reentrega", () => {
  const linha = { organization_id: "org" } as LinhaDoPonteiro;
  const duplicado = (status: string, idadeMs: number) => ({
    tipo: "duplicado" as const,
    ponteiro: {
      id: "p",
      status,
      processed_at: new Date(Date.now() - idadeMs).toISOString(),
      received_at: new Date(Date.now() - idadeMs).toISOString(),
    },
  });
  const admin = { from: () => { const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => ok({ count: 1, error: null }) }; for (const m of ["update", "eq", "or"]) q[m] = () => q; return q; } } as never;

  it.each([
    ["processed", 60_000, "idempotente"],
    ["processed", 80 * 3600_000, "ciclo"],
    ["received", 1_000, "em_andamento"],
    ["received", 10 * 60_000, "ciclo"],
    ["error", 1_000, "ciclo"],
  ])("%s há %i ms: %s", async (status, idade, tipo) => {
    expect((await abrirCicloLgpd(admin, linha, duplicado(status, idade))).tipo).toBe(tipo);
  });
});

describe("conectar a loja em outra organização", () => {
  it("desconecta a antiga, sem credencial e sem o número", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const banco = {
      from: () => {
        let escrita: Record<string, unknown> | null = null;
        const q: Record<string, unknown> = {
          select: () => q,
          eq: () => q,
          update: (v: Record<string, unknown>) => ((escrita = v), q),
          then: (ok: (v: unknown) => unknown) => {
            if (escrita) updates.push(escrita);
            return ok({
              data: escrita ? null : [
                { id: "nova", organization_id: "org-b", store_metadata: { store_id: "1" } },
                { id: "velha", organization_id: "org-a", store_metadata: { store_id: "1", nome: "Loja" } },
              ],
              error: null,
            });
          },
        };
        return q;
      },
    } as never;

    expect(await liberarLojaDeOutrasEmpresas(banco, "org-b", "1")).toBe(1);
    expect(updates).toEqual([
      expect.objectContaining({ status: "disconnected", store_metadata: { nome: "Loja" }, oauth_access_token_encrypted: "\\x" }),
    ]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "nuvemshop.store_released_to_other_org", organizationId: "org-a" }),
    );
  });
});
