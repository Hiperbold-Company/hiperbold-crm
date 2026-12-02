/**
 * POST /api/v1/contacts/[id]/documento — o documento abre com o motivo no CORPO.
 *
 * F1: no cabeçalho, o `fetch` do navegador recusava motivo com aspas curvas,
 * travessão ou chinês. B2: a negação da guarda de suporte deixa trilha. V1: toda
 * resposta é `no-store`. A regra de papel, decifragem e auditoria confirmada
 * mora no handler e é medida em `tests/unit/contatos-cpf-so-do-servidor.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { PUBLIC_PATHS } from "@/lib/auth/public-paths";
import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { auditarDocumentoNegadoPeloSuporte, revelarDocumentoDoContato } from "../../_handler";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ orgAtivaDaApi: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("../../_handler", () => ({
  revelarDocumentoDoContato: vi.fn(),
  auditarDocumentoNegadoPeloSuporte: vi.fn(async () => undefined),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const CPF = "52998224725";
const MOTIVO_UNICODE = "Emitir “nota fiscal” — pedido 中文";

function req(corpo: unknown) {
  return new NextRequest(`http://localhost/api/v1/contacts/${CONTATO}/documento`, {
    method: "POST",
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
}

async function chamar(corpo: unknown) {
  const { POST } = await import("./route");
  return POST(req(corpo), { params: Promise.resolve({ id: CONTATO }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
  } as never);
  vi.mocked(orgAtivaDaApi).mockResolvedValue({ ok: true, org: { orgId: ORG, name: "Org", role: "manager" } } as never);
  vi.mocked(revelarDocumentoDoContato).mockResolvedValue({ cpf_decrypted: CPF, document_type: null });
});

describe("POST /api/v1/contacts/[id]/documento", () => {
  it("F1: motivo com “aspas”, travessão e 中文 chega inteiro ao handler, e o número sai com no-store", async () => {
    const res = await chamar({ purpose: `  ${MOTIVO_UNICODE}  ` });

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const corpo = (await res.json()) as { data: { cpf_decrypted: string } };
    expect(corpo.data.cpf_decrypted).toBe(CPF);
    expect(vi.mocked(revelarDocumentoDoContato).mock.calls[0]![1]).toMatchObject({
      organization_id: ORG,
      actor: { type: "user", id: USER },
    });
    expect(vi.mocked(revelarDocumentoDoContato).mock.calls[0]![2]).toEqual({
      contactId: CONTATO,
      purpose: MOTIVO_UNICODE,
    });
  });

  it.each([
    ["curto demais", { purpose: " a " }],
    ["longo demais", { purpose: "x".repeat(201) }],
    ["formatador invisível (B3)", { purpose: "Emitir nota‮fiscal" }],
    ["quebra de linha Unicode (B3)", { purpose: "Emitir nota fiscal" }],
    ["campo a mais", { purpose: "Emitir nota fiscal", organization_id: ORG }],
    ["corpo que não é JSON", "não é json"],
  ])("motivo %s: 422 no-store e o handler nem é chamado", async (_nome, corpo) => {
    const res = await chamar(corpo);
    expect(res.status).toBe(422);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(revelarDocumentoDoContato).not.toHaveBeenCalled();
  });

  it("B2: acompanhamento só-leitura → 403 da guarda, tentativa auditada, nada decifrado", async () => {
    const { requireSupportWrite } = await import("@/lib/impersonate/support");
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: "forbidden", message: "somente leitura" } }), { status: 403 }) as never,
    );

    const res = await chamar({ purpose: "Emitir nota fiscal" });

    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(requireSupportWrite).toHaveBeenCalledWith(ORG);
    expect(auditarDocumentoNegadoPeloSuporte).toHaveBeenCalledWith(
      expect.objectContaining({ organization_id: ORG }),
      CONTATO,
    );
    expect(revelarDocumentoDoContato).not.toHaveBeenCalled();
  });

  it.each([
    [403, "forbidden_role"],
    [503, "audit_unavailable"],
  ])("erro %s do handler (%s) vira a resposta, sem número e com no-store", async (status, code) => {
    vi.mocked(revelarDocumentoDoContato).mockRejectedValueOnce(new ApiError(status, code, undefined, "r", "x"));

    const res = await chamar({ purpose: "Emitir nota fiscal" });

    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const texto = await res.text();
    expect(texto).toContain(code);
    expect(texto).not.toContain(CPF);
  });

  it("sem sessão: 401 e nada decifrado", async () => {
    vi.mocked(createClient).mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    } as never);
    const res = await chamar({ purpose: "Emitir nota fiscal" });
    expect(res.status).toBe(401);
    expect(revelarDocumentoDoContato).not.toHaveBeenCalled();
  });

  it("só sessão: o caminho não está nas portas públicas do proxy (Bearer recebe 401 antes da rota)", () => {
    const caminho = `/api/v1/contacts/${CONTATO}/documento`;
    expect(PUBLIC_PATHS.some((re) => re.test(caminho))).toBe(false);
  });
});
