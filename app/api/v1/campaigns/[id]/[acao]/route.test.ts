/**
 * POST /api/v1/campaigns/:id/testar com `{ para_mim: true }`.
 *
 * O que a ROTA garante (a regra do envio está em `lib/campanhas/teste-para-mim.test.ts`):
 *  - organização e usuário vêm da SESSÃO: a campanha é lida com o
 *    `organization_id` do papel conferido, e o WhatsApp é o do usuário logado;
 *  - o corpo não carrega mais nada (`strict`): `{ para_mim, user_id }` é recusado;
 *  - cinco testes por usuário e campanha a cada dez minutos, e vinte por
 *    usuário na organização a cada hora; estourar é 429 com `Retry-After`, e
 *    nada sai;
 *  - recusa antes de qualquer envio devolve as vagas dos dois baldes;
 *  - o teste que saiu é auditado SEM o número (nem mascarado), e o envio
 *    parcial em balões também, com `baloes_enviados`.
 *
 * Dublês só nas bordas: sessão, banco, contador, transporte.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { checkRateLimit, devolverRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { testarAcao } from "@/lib/campanhas/acoes";
import { testarSchema } from "@/lib/campanhas/schemas";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { criarPortasDoTesteParaMim } from "@/lib/campanhas/teste-para-mim";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn(), devolverRateLimit: vi.fn(async () => undefined) }));
// Só o teste por CONTATO vira dublê (a cadeia do atendimento não cabe aqui);
// o teste para mim continua sendo a ação de verdade.
vi.mock("@/lib/campanhas/acoes", async (original) => ({
  ...(await original<typeof import("@/lib/campanhas/acoes")>()),
  testarAcao: vi.fn(),
}));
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
function banco(extra: Record<string, unknown> = {}) {
  const filtros: Array<[string, unknown]> = [];
  const from = vi.fn(() => {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return b;
    };
    b.maybeSingle = async () => ({ data: { ...CAMPANHA_LIDA, ...extra }, error: null });
    return b;
  });
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
  return { filtros };
}

function portas() {
  const p = {
    whatsappDoUsuario: vi.fn(async () => "+5511987651234"),
    numeroVetado: vi.fn(async () => false),
    carregaCanal: vi.fn(async () => ({ id: "num-1", status: "WORKING", archived_at: null, aceitaMensagemLivre: true })),
    transporte: {
      configurado: vi.fn(async () => true),
      resolveDestino: vi.fn(async () => "5511987651234@c.us"),
      enviaTexto: vi.fn<(...a: unknown[]) => Promise<{ externalId: string }>>(async () => ({ externalId: "ext-1" })),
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
    user: { id: USER, idioma: "pt-BR", full_name: "Filipe Oliveira", email: "filipe@exemplo.com" },
    org: { orgId: ORG, name: "Org", role: "manager" },
  } as never);
  vi.mocked(checkRateLimit).mockImplementation(async (_b: string, limit: number, janela: number) => ({
    allowed: true,
    limit,
    count: 1,
    window_sec: janela,
    window_start: 7,
  }));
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
    // Dois baldes: organização + campanha + usuário (5 em 10 min) e
    // organização + usuário, sem a campanha (20 por hora).
    const chamadas = vi.mocked(checkRateLimit).mock.calls;
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]?.slice(1)).toEqual([5, 600]);
    expect(String(chamadas[0]?.[0])).toContain(`${ORG}:${CAMPANHA}:${USER}`);
    expect(chamadas[1]?.slice(1)).toEqual([20, 3600]);
    expect(String(chamadas[1]?.[0])).toContain(`${ORG}:${USER}`);
    expect(String(chamadas[1]?.[0])).not.toContain(CAMPANHA);
    // Saiu: a vaga fica gasta.
    expect(devolverRateLimit).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "campaign.test_sent",
        organizationId: ORG,
        actorUserId: USER,
        metadata: expect.objectContaining({ para_mim: true }),
      }),
    );
    // O número não entra no audit, nem mascarado: o `actorUserId` já identifica.
    const metadata = (vi.mocked(audit).mock.calls[0]?.[0] as { metadata: Record<string, unknown> }).metadata;
    expect(metadata).not.toHaveProperty("destino_mascarado");
  });

  it("sem nome no perfil: {{primeiro_nome}} sai com a parte do e-mail antes do @", async () => {
    banco();
    const p = portas();
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: USER, idioma: "pt-BR", full_name: null, email: "maria@exemplo.com" },
      org: { orgId: ORG, name: "Org", role: "manager" },
    } as never);
    const res = await post({ para_mim: true });
    expect(res.status).toBe(200);
    expect(p.transporte.enviaTexto.mock.calls[0]?.[3]).toBe("Olá maria");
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

  it("balde da hora estourado: 429, a vaga do balde da campanha volta, e nada sai", async () => {
    banco();
    const p = portas();
    vi.mocked(checkRateLimit).mockImplementation(async (_b: string, limit: number, janela: number) => ({
      allowed: janela !== 3600,
      limit,
      count: janela === 3600 ? 21 : 1,
      window_sec: janela,
      window_start: janela === 3600 ? Math.floor(Date.now() / 3_600_000) : 7,
    }));
    const res = await post({ para_mim: true });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeLessThanOrEqual(3600);
    expect((await res.json()).error.message).toMatch(/20 testes/);
    expect(vi.mocked(devolverRateLimit).mock.calls).toEqual([
      [`campanha-teste-para-mim:${ORG}:${CAMPANHA}:${USER}`, 600, 7],
    ]);
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
  });

  it("perfil sem WhatsApp: 422 perfil_sem_whatsapp, sem auditoria de envio", async () => {
    banco();
    const p = portas();
    p.whatsappDoUsuario.mockResolvedValueOnce(null as never);
    const res = await post({ para_mim: true });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("perfil_sem_whatsapp");
    expect(audit).not.toHaveBeenCalled();
    // Nada saiu: as vagas dos DOIS baldes voltam, cada uma na própria janela.
    const devolvidas = vi.mocked(devolverRateLimit).mock.calls;
    expect(devolvidas).toHaveLength(2);
    expect(devolvidas).toContainEqual([`campanha-teste-para-mim:${ORG}:${CAMPANHA}:${USER}`, 600, 7]);
    expect(devolvidas).toContainEqual([`campanha-teste-para-mim-hora:${ORG}:${USER}`, 3600, 7]);
  });

  it("o canal recusa no transporte: a vaga NÃO volta (o envio foi tentado)", async () => {
    banco();
    const p = portas();
    p.transporte.enviaTexto.mockRejectedValueOnce(new Error("recipient not on whatsapp"));
    const res = await post({ para_mim: true });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("teste_falhou");
    expect(devolverRateLimit).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("envio parcial em balões: 422, e auditado com baloes_enviados", async () => {
    banco({ message_body: "Primeiro parágrafo.\n\nSegundo parágrafo.", split_messages: true });
    const p = portas();
    p.transporte.enviaTexto
      .mockResolvedValueOnce({ externalId: "ext-1" })
      .mockRejectedValueOnce(new Error("recipient not on whatsapp"));
    const res = await post({ para_mim: true });
    expect(res.status).toBe(422);
    expect(p.transporte.enviaTexto).toHaveBeenCalledTimes(2);
    expect(devolverRateLimit).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "campaign.test_sent",
        metadata: { para_mim: true, parcial: true, baloes_enviados: 1 },
      }),
    );
  });

  it("teste por contato: chama testarAcao com o contato e a organização da sessão, devolve 200, sem o limite do teste para mim", async () => {
    banco();
    portas();
    const CONTATO = "44444444-4444-4444-8444-444444444444";
    vi.mocked(testarAcao).mockResolvedValueOnce({ ok: true, status: "sent" });
    const res = await post({ contact_id: CONTATO });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { status: "sent" } });
    expect(vi.mocked(testarAcao)).toHaveBeenCalledTimes(1);
    const [, campanhaLida, contato, , fuso] = vi.mocked(testarAcao).mock.calls[0]!;
    expect((campanhaLida as { organization_id: string }).organization_id).toBe(ORG);
    expect(contato).toBe(CONTATO);
    expect(fuso).toBe("America/Sao_Paulo");
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(devolverRateLimit).not.toHaveBeenCalled();
  });
});

describe("testarSchema", () => {
  it("aceita { contact_id } sozinho", () => {
    const r = testarSchema.safeParse({ contact_id: "44444444-4444-4444-8444-444444444444" });
    expect(r.success).toBe(true);
    expect(r.success && "contact_id" in r.data && r.data.contact_id).toBe("44444444-4444-4444-8444-444444444444");
  });
  it("recusa { contact_id, para_mim } juntos e corpo vazio", () => {
    expect(testarSchema.safeParse({ contact_id: "44444444-4444-4444-8444-444444444444", para_mim: true }).success).toBe(false);
    expect(testarSchema.safeParse({}).success).toBe(false);
  });
});
