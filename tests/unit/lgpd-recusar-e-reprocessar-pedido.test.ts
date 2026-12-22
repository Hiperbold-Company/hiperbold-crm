/**
 * Recusar um pedido LGPD com motivo e reprocessar a exclusão que ficou em revisão.
 * O banco é em memória com a semântica real de filtro; o papel, a trava e a fila
 * contra um Postgres estão nos invariantes `lgpd-recusar-pedido` e
 * `lgpd-reprocessar-pedido-em-revisao`.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { criarBancoEmMemoria, type BancoEmMemoria } from "../helpers/banco-em-memoria";

const ORG = "22222222-2222-4222-8222-222222222222";
const VIZINHA = "33333333-3333-4333-8333-333333333333";
const PEDIDO = "99999999-9999-4999-8999-999999999999";

let banco: BancoEmMemoria;
let emitFalha: boolean;

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

import { POST as aprovar } from "@/app/api/v1/lgpd/requests/[id]/approve/route";
import { POST as recusar } from "@/app/api/v1/lgpd/requests/[id]/refuse/route";

function montar(campos: Record<string, unknown> = {}) {
  emitFalha = false;
  banco = criarBancoEmMemoria(
    {
      lgpd_requests: [
        {
          id: PEDIDO,
          organization_id: ORG,
          request_type: "redact",
          status: "received",
          attempts: 0,
          error_message: null,
          contact_id: "c1",
          external_customer_id: null,
          due_at: "2026-12-30",
          request_payload: { origem: "painel" },
          ...campos,
        },
      ],
      idempotency_keys: [],
    },
    { rpc: { emit_event: () => (emitFalha ? { error: { message: "emit caiu" } } : {}) } },
  );
}

const linha = () => banco.tabelas["lgpd_requests"]![0]!;

function pedir(acao: "approve" | "refuse", corpo: unknown) {
  const req = new NextRequest(`http://localhost/api/v1/lgpd/requests/${PEDIDO}/${acao}`, {
    method: "POST",
    headers: { "Idempotency-Key": "chave-1", "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
  return (acao === "approve" ? aprovar : recusar)(req, { params: Promise.resolve({ id: PEDIDO }) });
}
const chamarRecusar = (motivo = "Não é cliente desta empresa.") => pedir("refuse", { refused_reason: motivo });
const chamarAprovar = () => pedir("approve", { approved_reason: "Conferido, pode seguir." });

beforeEach(() => {
  vi.mocked(audit).mockClear();
  vi.mocked(requireRole).mockReset();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG },
  } as never);
  montar();
});

describe("recusar", () => {
  it("encerra o pedido, guarda o motivo na auditoria e não emite evento nenhum", async () => {
    expect((await chamarRecusar()).status).toBe(200);
    expect(linha()).toMatchObject({ status: "refused", completed_at: expect.any(String) });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "lgpd.request_refused",
        organizationId: ORG,
        metadata: expect.objectContaining({ refused_reason: "Não é cliente desta empresa." }),
      }),
    );
    expect(banco.chamadasRpc).toEqual([]);
  });

  it.each([
    ["em processamento", { status: "processing" }],
    ["já concluído", { status: "completed" }],
    ["em revisão depois de executar em parte", { status: "pending_review", attempts: 1 }],
    ["com uma tentativa feita", { attempts: 1 }],
    ["já aprovado por alguém", { request_payload: { aprovacao_manual: true } }],
  ])("pedido %s: 409 e nada muda", async (_nome, campos) => {
    montar(campos);
    const antes = { ...linha() };
    expect((await chamarRecusar()).status).toBe(409);
    expect(linha()).toEqual(antes);
    expect(audit).not.toHaveBeenCalled();
  });

  it("pedido de outra empresa: 404 e fica como estava", async () => {
    montar({ organization_id: VIZINHA });
    expect((await chamarRecusar()).status).toBe(404);
    expect(linha()["status"]).toBe("received");
  });

  it("exige administrador e motivo de verdade", async () => {
    expect((await chamarRecusar("   curto   ")).status).toBe(422);
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Requer admin.", 403, {}),
    } as never);
    expect((await chamarRecusar()).status).toBe(403);
    expect(vi.mocked(requireRole).mock.calls.at(-1)?.[0]).toBe("admin");
    expect(linha()["status"]).toBe("received");
  });
});

describe("a loja trocou de empresa: o pedido é da empresa anterior", () => {
  const MOTIVO = "store_redact_reinstalacao_recente";
  it.each([
    ["em revisão, marcado só no motivo", { status: "pending_review", error_message: MOTIVO }],
    ["marcado no pedido, com o motivo sobrescrito", { status: "pending_review", error_message: "outro", request_payload: { motivo_da_revisao: MOTIVO } }],
    ["que nem chegou à revisão", { status: "received", request_payload: { motivo_da_revisao: MOTIVO } }],
  ])("pedido %s: aprovar é barrado no servidor, com a explicação, e recusar funciona", async (_nome, campos) => {
    montar({ request_type: "store_redact", ...campos });
    const antes = { ...linha() };
    const res = await chamarAprovar();
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/mudou de empresa.*empresa errada.*Recuse/);
    expect(linha()).toEqual(antes);
    expect(banco.chamadasRpc).toEqual([]);

    expect((await chamarRecusar()).status).toBe(200);
    expect(linha()["status"]).toBe("refused");
  });
});

describe("reprocessar a exclusão em revisão", () => {
  const EM_REVISAO = { status: "pending_review", attempts: 3, error_message: "partial_failure" };

  it("volta a processar do zero de tentativas e emite um evento", async () => {
    montar(EM_REVISAO);
    expect((await chamarAprovar()).status).toBe(200);
    expect(linha()).toMatchObject({
      status: "processing",
      attempts: 0,
      error_message: null,
      request_payload: { origem: "painel", aprovacao_manual: true },
    });
    expect(banco.chamadasRpc.filter((c) => c.nome === "emit_event")).toHaveLength(1);
  });

  it("evento não saiu: o pedido volta à revisão como estava", async () => {
    montar(EM_REVISAO);
    emitFalha = true;
    expect((await chamarAprovar()).status).toBeGreaterThanOrEqual(500);
    expect(linha()).toMatchObject({ ...EM_REVISAO, request_payload: { origem: "painel" } });
  });

  it("exportação em revisão não é reprocessada por aqui", async () => {
    montar({ ...EM_REVISAO, request_type: "data_request" });
    expect((await chamarAprovar()).status).toBe(409);
    expect(linha()["status"]).toBe("pending_review");
  });
});
