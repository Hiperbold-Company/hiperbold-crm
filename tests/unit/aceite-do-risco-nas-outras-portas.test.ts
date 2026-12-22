/**
 * O "Li e aceito" do QR Code nas duas portas que faltavam: a conexão do primeiro acesso e a instância
 * do cliente ainda não pareada (o cartão dela oferece o QR). Só para conexão NOVA; com a exigência
 * desligada, nada muda.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";

const h = vi.hoisted(() => ({
  banco: null as unknown,
  connect: vi.fn(),
  auditConfirmado: vi.fn(),
  validar: vi.fn(),
  salvar: vi.fn(),
}));
const ORG = "22222222-2222-4222-8222-222222222222";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.exemplo.com" } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), auditConfirmado: h.auditConfirmado }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn(), mfaEmDivida: async () => false }));
vi.mock("@/lib/auth/require-role", () => ({
  orgAtivaDaApi: vi.fn(),
  requireRole: async () => ({ ok: true, org: { orgId: ORG }, user: { id: "u1", full_name: "Ana Souza", idioma: "pt-BR" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.banco }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco }));
vi.mock("@/lib/waha/client", async (original) => ({ ...(await original<object>()), getWahaClient: () => ({}) }));
vi.mock("@/lib/channels/connect-waha", async (original) => ({ ...(await original<object>()), connectWahaChannel: h.connect }));
vi.mock("@/lib/webhooks/secrets", () => ({ encryptWebhookSecret: async () => "cifra", decryptWebhookSecret: async () => "t" }));
vi.mock("@/lib/channels/uazapi/conexao", async (original) => ({
  ...(await original<object>()),
  validarInstanciaUazapi: h.validar,
  salvarConexaoUazapi: h.salvar,
  registrarWebhookUazapi: async () => ({ ok: true, webhookId: null }),
}));

import { POST as POST_INSTANCIA } from "@/app/api/v1/channels/instancia/route";
import { POST as POST_ONBOARDING } from "@/app/api/v1/onboarding/whatsapp/session/route";

const LIGADO: Linha[] = [{ chave: "EXIGIR_ACEITE_DO_RISCO_NO_QR", valor: "ligado" }];
const montar = (config: Linha[], canais: Linha[] = []) => {
  h.banco = criarBancoEmMemoria({ platform_config: config, channel_sessions: canais });
};
const pedido = (corpo?: unknown) =>
  new NextRequest("http://localhost/x", {
    method: "POST",
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.auditConfirmado.mockResolvedValue(true);
  h.connect.mockResolvedValue({ channel: { id: "c1", status: "SCAN_QR_CODE", waha_session_name: "org_x" }, replay: false });
  h.salvar.mockResolvedValue({ id: "c1", error: null });
});

describe("POST /onboarding/whatsapp/session", () => {
  const doOnboarding = (extra: Linha = {}): Linha => ({
    id: "c1", organization_id: ORG, provider: "waha", waha_session_name: "org_x", metadata: { onboarding: true },
    archived_at: null, created_at: "2026-12-01T00:00:00Z", ...extra,
  });

  it("exigido e sem aceite: 422 e nada é criado", async () => {
    montar(LIGADO);
    const r = await POST_ONBOARDING(pedido());
    expect(r.status).toBe(422);
    expect((await r.json()).error.code).toBe("aceite_do_risco_obrigatorio");
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("aceito: registra antes de criar e devolve quem aceitou", async () => {
    montar(LIGADO);
    const r = await POST_ONBOARDING(pedido({ aceite_do_risco: true }));
    expect(r.status).toBe(200);
    expect((await r.json()).data.aceite).toMatchObject({ nome: "Ana Souza" });
    expect(h.auditConfirmado).toHaveBeenCalledWith(expect.objectContaining({ action: "channel.qr_risk_accepted", organizationId: ORG }));
    expect(h.auditConfirmado.mock.invocationCallOrder[0]!).toBeLessThan(h.connect.mock.invocationCallOrder[0]!);
  });

  it("registro que não gravou: 503 e nada é criado", async () => {
    montar(LIGADO);
    h.auditConfirmado.mockResolvedValue(false);
    expect((await POST_ONBOARDING(pedido({ aceite_do_risco: true }))).status).toBe(503);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("a conexão do primeiro acesso já existe (retomar o QR): não cobra", async () => {
    montar(LIGADO, [doOnboarding()]);
    expect((await POST_ONBOARDING(pedido())).status).toBe(200);
    expect(h.auditConfirmado).not.toHaveBeenCalled();
  });

  it("só existe a arquivada, ou a de outra organização: é conexão nova e cobra", async () => {
    montar(LIGADO, [doOnboarding({ archived_at: "2026-12-02T00:00:00Z" }), doOnboarding({ id: "c9", organization_id: "outra" })]);
    expect((await POST_ONBOARDING(pedido())).status).toBe(422);
  });

  it("exigência desligada: segue sem aceite, como sempre", async () => {
    montar([]);
    expect((await POST_ONBOARDING(pedido())).status).toBe(200);
    expect(h.auditConfirmado).not.toHaveBeenCalled();
  });
});

describe("POST /channels/instancia", () => {
  const conectar = (extra: object = {}) =>
    POST_INSTANCIA(pedido({ servidor: "https://qr.exemplo.com", token: "token-da-instancia-1", ...extra }));
  const instancia = (status: string) =>
    h.validar.mockResolvedValue({
      ok: true, baseUrl: "https://qr.exemplo.com", instanceId: "i1", instanceName: "n", phoneNumber: null, profileName: null, status,
    });

  it("instância não pareada: sem aceite é 422 e não grava; com aceite grava depois do registro", async () => {
    montar(LIGADO);
    instancia("SCAN_QR_CODE");
    const r = await conectar();
    expect(r.status).toBe(422);
    expect((await r.json()).error.code).toBe("aceite_do_risco_obrigatorio");
    expect(h.salvar).not.toHaveBeenCalled();

    expect((await conectar({ aceite_do_risco: true })).status).toBe(200);
    expect(h.auditConfirmado.mock.invocationCallOrder[0]!).toBeLessThan(h.salvar.mock.invocationCallOrder[0]!);
  });

  it("instância já pareada fora do CRM: não há QR a mostrar, não cobra", async () => {
    montar(LIGADO);
    instancia("WORKING");
    expect((await conectar()).status).toBe(200);
    expect(h.auditConfirmado).not.toHaveBeenCalled();
  });

  it("conexão que já existe (trocar o token de um número caído): não cobra", async () => {
    montar(LIGADO, [{
      id: "c1", organization_id: ORG, provider: "uazapi", uazapi_base_url: "https://qr.exemplo.com",
      uazapi_instance_id: "i1", webhook_path_token: "p", metadata: {}, archived_at: null,
    }]);
    instancia("SCAN_QR_CODE");
    expect((await conectar()).status).toBe(200);
  });

  it("exigência desligada: grava sem aceite", async () => {
    montar([]);
    instancia("SCAN_QR_CODE");
    expect((await conectar()).status).toBe(200);
    expect(h.auditConfirmado).not.toHaveBeenCalled();
  });
});
