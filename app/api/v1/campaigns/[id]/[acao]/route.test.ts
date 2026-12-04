/**
 * POST /api/v1/campaigns/:id/testar com `{ para_mim: true }`.
 *
 * O que a ROTA garante (a regra do envio está em `lib/campanhas/teste-para-mim.test.ts`):
 *  - organização e usuário vêm da SESSÃO: a campanha é lida com o
 *    `organization_id` do papel conferido, e o WhatsApp é o do usuário logado;
 *  - o corpo não carrega mais nada (`strict`): `{ para_mim, user_id }` é recusado;
 *  - cinco testes por usuário e campanha a cada dez minutos; o sexto é 429 com
 *    `Retry-After`, e nada sai;
 *  - o teste que saiu é auditado com o número mascarado.
 *
 * Dublês só nas bordas: sessão, banco, contador, transporte.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { criarPortasDoTesteParaMim } from "@/lib/campanhas/teste-para-mim";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/automation/janela-do-canal", () => ({
  knobsDoCanal: vi.fn(async () => ({ timezone: "America/Sao_Paulo" })),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: vi.fn() }));
vi.mock("@/lib/atendimento/origem", () => ({ beginServiceAtOrigin: vi.fn() }));
vi.mock("@/lib/campanhas/teste-para-mim", async (original) => ({
  ...(await original<typeof import("@/lib/campanhas/teste-para-mim")>()),
  criarPortasDoTesteParaMim: vi.fn(),
}));

const { POST } = await import("./route");

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";

const CAMPANHA_LIDA = {
  id: CAMPANHA,
  organization_id: ORG,
  name: "Convite",
  status: "ready",
  channel_session_id: "num-1",
  message_body: "Olá {{primeiro_nome}}",
  message_mode: "text",
  base_legal: "consent",
  lia_ref: null,
  split_messages: false,
};

/** O banco: só a leitura da campanha, guardando os filtros que a rota aplicou. */
function banco() {
  const filtros: Array<[string, unknown]> = [];
  const from = vi.fn(() => {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return b;
    };
    b.maybeSingle = async () => ({ data: CAMPANHA_LIDA, error: null });
    return b;
  });
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
  return { filtros };
}

function portas() {
  const p = {
    whatsappDoUsuario: vi.fn(async () => "+5511987651234"),
    carregaCanal: vi.fn(async () => ({ id: "num-1", status: "WORKING", archived_at: null, aceitaMensagemLivre: true })),
    transporte: {
      configurado: vi.fn(async () => true),
      resolveDestino: vi.fn(async () => "5511987651234@c.us"),
      enviaTexto: vi.fn(async () => ({ externalId: "ext-1" })),
      enviaModelo: vi.fn(async () => ({ externalId: "ext-2" })),
    },
    pacing: { decide: vi.fn(async () => ({ liberado: true })), registraEnvio: vi.fn(async () => undefined) },
    pausaEntreBaloes: () => 0,
  };
  vi.mocked(criarPortasDoTesteParaMim).mockResolvedValue(p as never);
  return p;
}

function post(corpo: unknown) {
  return POST(
    new NextRequest(`http://localhost/api/v1/campaigns/${CAMPANHA}/testar`, {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json" },
    }),
    { params: Promise.resolve({ id: CAMPANHA, acao: "testar" }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR", full_name: "Filipe Oliveira" },
    org: { orgId: ORG, name: "Org", role: "manager" },
  } as never);
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, limit: 5, count: 1, window_sec: 600 } as never);
});

describe("POST /campaigns/:id/testar { para_mim: true }", () => {
  it("usa a organização e o usuário da sessão, e devolve o número mascarado", async () => {
    const { filtros } = banco();
    const p = portas();
    const res = await post({ para_mim: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { status: "sent", destino_mascarado: "(11) 9••••-1234" } });
    expect(filtros).toContainEqual(["organization_id", ORG]);
    expect(p.whatsappDoUsuario).toHaveBeenCalledWith(ORG, USER);
    expect((p.transporte.enviaTexto.mock.calls[0] as unknown[] | undefined)?.[3]).toBe("Olá Filipe");
    // O contador é por organização, campanha e usuário.
    expect(vi.mocked(checkRateLimit).mock.calls[0]?.slice(1)).toEqual([5, 600]);
    expect(String(vi.mocked(checkRateLimit).mock.calls[0]?.[0])).toContain(`${CAMPANHA}:${USER}`);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "campaign.test_sent",
        organizationId: ORG,
        actorUserId: USER,
        metadata: expect.objectContaining({ para_mim: true, destino_mascarado: "(11) 9••••-1234" }),
      }),
    );
  });

  it("corpo com outro campo junto (usuário, número, contato) é recusado e nada sai", async () => {
    banco();
    const p = portas();
    for (const corpo of [
      { para_mim: true, user_id: "99999999-9999-4999-8999-999999999999" },
      { para_mim: true, telefone: "+5511900000000" },
      { para_mim: true, contact_id: "99999999-9999-4999-8999-999999999999" },
    ]) {
      const res = await post(corpo);
      expect(res.status).toBe(422);
    }
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
  });

  it("limite estourado: 429 com Retry-After, e nada sai", async () => {
    banco();
    const p = portas();
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: false,
      limit: 5,
      count: 6,
      window_sec: 600,
      window_start: Math.floor(Date.now() / 600_000),
    } as never);
    const res = await post({ para_mim: true });
    expect(res.status).toBe(429);
    const espera = Number(res.headers.get("Retry-After"));
    expect(espera).toBeGreaterThanOrEqual(1);
    expect(espera).toBeLessThanOrEqual(600);
    expect((await res.json()).error.code).toBe("rate_limited");
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("perfil sem WhatsApp: 422 perfil_sem_whatsapp, sem auditoria de envio", async () => {
    banco();
    const p = portas();
    p.whatsappDoUsuario.mockResolvedValueOnce(null as never);
    const res = await post({ para_mim: true });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("perfil_sem_whatsapp");
    expect(audit).not.toHaveBeenCalled();
  });

  it("o teste por contato não passa pelo limite do teste para mim", async () => {
    banco();
    portas();
    // O desfecho do teste por contato não importa aqui (o banco dublê não o sustenta).
    await post({ contact_id: "44444444-4444-4444-8444-444444444444" }).catch(() => null);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});
