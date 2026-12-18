/**
 * "Minha conexão" (decisão do dono do produto, 18/12/2026): a pessoa RESPONSÁVEL por uma conexão
 * (Configurações › Atendimento, `channel_routing_responsibles`) reconecta essa conexão — e só essa.
 *
 * O que se mede é a GUARDA DO SERVIDOR (`requirePapelOuResponsavelDaConexao`), nas cinco rotas de
 * reconexão: por instância (`reconectar`, `reconectar/verificar`) e por sessão (`reconnect`, `qr`,
 * `pairing-code`). O `requireRole` é o REAL (papel efetivo pelo stub de `fn_user_role_in_org`, MFA
 * real sem fator); o vínculo vem de um banco em memória que RESPEITA os filtros (`eq`, `in`, `is`),
 * então outra organização não passa por acaso. Para nada sair do processo, o cliente de serviço
 * lança um erro marcado: chegar a ele prova que a guarda deixou passar.
 */
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadAuthUser, orgAtivaSemPortao } from "@/lib/auth/server";
import type { AuthUser, Role } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

const h = vi.hoisted(() => ({ admin: vi.fn(), audit: vi.fn(async () => undefined), waha: vi.fn((): unknown => null) }));
const PASSOU_DA_GUARDA = "passou-da-guarda";

vi.mock("@/lib/auth/server", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, loadAuthUser: vi.fn(), resolveActiveOrg: vi.fn(), orgAtivaSemPortao: vi.fn() };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/audit", () => ({ audit: h.audit, isServiceRoleConfigured: () => false, hashEmail: (e: string) => e }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, requireSupportWrite: vi.fn(async () => null) };
});
// A reconexão em si é dublê (o transporte não é o que se mede); por padrão ela nem é alcançada,
// porque o cliente de serviço, avaliado no argumento, lança antes.
vi.mock("@/lib/channels/reconexao", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    iniciarReconexao: vi.fn(async () => ({ id: "x", estado: "aguardando", qr: "data:image/png;base64,AA==", codigo: null })),
  };
});
// Sem transporte por padrão (como uma instalação sem WAHA); o caso do status ao vivo liga um dublê.
vi.mock("@/lib/waha/client", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, getWahaClient: h.waha };
});
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import * as reconectar from "@/app/api/v1/channels/instancia/[id]/reconectar/route";
import * as reconectarVerificar from "@/app/api/v1/channels/instancia/[id]/reconectar/verificar/route";
import * as reconnect from "@/app/api/v1/channel-sessions/[id]/reconnect/route";
import * as qr from "@/app/api/v1/channel-sessions/[id]/qr/route";
import * as pairing from "@/app/api/v1/channel-sessions/[id]/pairing-code/route";
import * as sessao from "@/app/api/v1/channel-sessions/[id]/route";
import { conexoesDoResponsavel } from "@/lib/channels/responsavel-da-conexao";

const ORG_1 = "11111111-1111-4111-8111-111111111111";
const ORG_2 = "22222222-2222-4222-8222-222222222222";
const CANAL_DA_TATI = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CANAL_DA_RITA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CANAL_ARQUIVADO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CANAL_DA_ORG_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const TATI = "00000000-0000-4000-8000-00000000000a";
const RITA = "00000000-0000-4000-8000-00000000000b";
const LEITORA = "00000000-0000-4000-8000-00000000000c";
const ADMIN = "00000000-0000-4000-8000-00000000000d";
const DE_FORA = "00000000-0000-4000-8000-00000000000e";

type Linha = Record<string, unknown>;
const TABELAS: Record<string, Linha[]> = {
  channel_sessions: [
    { id: CANAL_DA_TATI, organization_id: ORG_1, provider: "uazapi", display_name: "Tati", phone_number: "5511911110000", status: "STOPPED", created_at: "2026-12-01", waha_session_name: null, archived_at: null },
    { id: CANAL_DA_RITA, organization_id: ORG_1, provider: "waha", display_name: "Rita", phone_number: "5511922220000", status: "WORKING", created_at: "2026-12-02", waha_session_name: "rita", archived_at: null },
    { id: CANAL_ARQUIVADO, organization_id: ORG_1, provider: "waha", display_name: "Antigo", phone_number: null, status: "STOPPED", created_at: "2026-11-01", waha_session_name: "antigo", archived_at: "2026-12-03" },
    { id: CANAL_DA_ORG_2, organization_id: ORG_2, provider: "uazapi", display_name: "Outra", phone_number: null, status: "STOPPED", created_at: "2026-12-01", waha_session_name: null, archived_at: null },
  ],
  channel_routing_policies: [
    { id: "p-tati", organization_id: ORG_1, channel_session_id: CANAL_DA_TATI },
    { id: "p-rita", organization_id: ORG_1, channel_session_id: CANAL_DA_RITA },
    { id: "p-arq", organization_id: ORG_1, channel_session_id: CANAL_ARQUIVADO },
    { id: "p-org2", organization_id: ORG_2, channel_session_id: CANAL_DA_ORG_2 },
  ],
  channel_routing_responsibles: [
    { organization_id: ORG_1, policy_id: "p-tati", user_id: TATI },
    { organization_id: ORG_1, policy_id: "p-arq", user_id: TATI },
    { organization_id: ORG_1, policy_id: "p-rita", user_id: RITA },
    { organization_id: ORG_1, policy_id: "p-tati", user_id: LEITORA },
    // A pessoa de outra organização é responsável na DELA; o canal da Tati não é dela.
    { organization_id: ORG_2, policy_id: "p-org2", user_id: DE_FORA },
    // Vínculo forjado na org 1 com a pessoa de fora: só o filtro pela organização DA SESSÃO o barra.
    { organization_id: ORG_1, policy_id: "p-tati", user_id: DE_FORA },
  ],
};

/** Um `from()` que aplica os filtros de verdade — sem isto, outra organização passaria por acidente. */
function tabela(nome: string) {
  let linhas = [...(TABELAS[nome] ?? [])];
  const q: Record<string, unknown> = {};
  const fim = () => Promise.resolve({ data: linhas, error: null });
  q.select = () => q;
  q.order = () => q;
  q.eq = (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q);
  q.in = (c: string, vs: unknown[]) => ((linhas = linhas.filter((l) => vs.includes(l[c]))), q);
  q.is = (c: string, v: unknown) => ((linhas = linhas.filter((l) => (l[c] ?? null) === v)), q);
  q.limit = (n: number) => ((linhas = linhas.slice(0, n)), q);
  q.maybeSingle = async () => ({ data: linhas[0] ?? null, error: null });
  q.update = () => q;
  q.then = (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) => fim().then(ok, err);
  return q;
}

function preparar(userId: string, role: Role, orgId = ORG_1): void {
  const user = {
    id: userId,
    email: "pessoa@teste.local",
    is_platform_admin: false,
    organizations: [],
    idioma: "pt-BR",
  } as unknown as AuthUser;
  vi.mocked(loadAuthUser).mockResolvedValue(user);
  vi.mocked(orgAtivaSemPortao).mockResolvedValue({ orgId, name: "Org", role, org_status: "active" });
  vi.mocked(createClient).mockResolvedValue({
    from: tabela,
    rpc: vi.fn(async () => ({ data: role, error: null })),
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: userId, factors: [] } }, error: null })),
      mfa: {
        listFactors: vi.fn(async () => ({ data: { totp: [] }, error: null })),
        getAuthenticatorAssuranceLevel: vi.fn(async () => ({
          data: { currentLevel: "aal1", nextLevel: "aal1" },
          error: null,
        })),
      },
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
}

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const ROTAS: Array<[string, Handler, string, unknown]> = [
  ["POST instancia/[id]/reconectar", reconectar.POST as unknown as Handler, "POST", {}],
  ["POST instancia/[id]/reconectar/verificar", reconectarVerificar.POST as unknown as Handler, "POST", {}],
  ["POST channel-sessions/[id]/reconnect", reconnect.POST as unknown as Handler, "POST", {}],
  ["GET channel-sessions/[id]/qr", qr.GET as unknown as Handler, "GET", null],
  ["POST channel-sessions/[id]/pairing-code", pairing.POST as unknown as Handler, "POST", { phone_number: "5511911110000" }],
];

async function chamar(handler: Handler, method: string, corpo: unknown, id: string) {
  const req = new Request(`http://localhost/api/v1/x/${id}`, {
    method,
    headers: { "content-type": "application/json", "user-agent": "vitest" },
    ...(method === "GET" ? {} : { body: JSON.stringify(corpo) }),
  });
  Object.assign(req, { nextUrl: new URL(req.url) });
  try {
    const res = await handler(req as unknown as NextRequest, { params: Promise.resolve({ id }) });
    const json = (await res.clone().json().catch(() => null)) as { error?: { code?: string } } | null;
    return { passou: res.status !== 403, status: res.status, codigo: json?.error?.code ?? null };
  } catch (err) {
    if (err instanceof Error && err.message === PASSOU_DA_GUARDA) return { passou: true, status: null, codigo: null };
    throw err;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  // O QR do admin chegaria ao transporte se a instalação de teste tivesse o WAHA: nada sai do processo.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/png" } })));
  h.admin.mockImplementation(() => {
    throw new Error(PASSOU_DA_GUARDA);
  });
  h.waha.mockReturnValue(null);
});

describe("rotas de reconexão: papel OU responsável pela conexão", () => {
  it.each(ROTAS)("%s: a responsável (atendente) reconecta a conexão DELA", async (_n, handler, method, corpo) => {
    preparar(TATI, "agent");
    const r = await chamar(handler, method, corpo, CANAL_DA_TATI);
    expect(r.passou).toBe(true);
    expect(r.codigo).not.toBe("forbidden_role");
  });

  it.each(ROTAS)("%s: atendente que NÃO é responsável leva 403 na conexão de outra", async (_n, handler, method, corpo) => {
    preparar(RITA, "agent");
    const r = await chamar(handler, method, corpo, CANAL_DA_TATI);
    expect(r).toEqual({ passou: false, status: 403, codigo: "forbidden_role" });
    expect(h.admin).not.toHaveBeenCalled();
  });

  it.each(ROTAS)("%s: outra organização leva 403, mesmo sendo responsável na dela", async (_n, handler, method, corpo) => {
    preparar(DE_FORA, "agent", ORG_2);
    const r = await chamar(handler, method, corpo, CANAL_DA_TATI);
    expect(r).toEqual({ passou: false, status: 403, codigo: "forbidden_role" });
    expect(h.admin).not.toHaveBeenCalled();
  });

  it.each(ROTAS)("%s: leitor responsável não reconecta (piso `agent`)", async (_n, handler, method, corpo) => {
    preparar(LEITORA, "viewer");
    const r = await chamar(handler, method, corpo, CANAL_DA_TATI);
    expect(r).toEqual({ passou: false, status: 403, codigo: "forbidden_role" });
    expect(h.admin).not.toHaveBeenCalled();
  });

  it.each(ROTAS)("%s: admin continua passando, sem ser responsável", async (_n, handler, method, corpo) => {
    preparar(ADMIN, "admin");
    const r = await chamar(handler, method, corpo, CANAL_DA_TATI);
    expect(r.passou).toBe(true);
    expect(r.codigo).not.toBe("forbidden_role");
  });

  it("a auditoria registra QUEM reconectou e por qual acesso (a responsável, não um admin)", async () => {
    preparar(TATI, "agent");
    h.admin.mockImplementation(() => ({}));
    const r = await chamar(reconectar.POST as unknown as Handler, "POST", {}, CANAL_DA_TATI);
    expect(r.status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.reconnect_started",
        actorUserId: TATI,
        organizationId: ORG_1,
        resourceId: CANAL_DA_TATI,
        metadata: expect.objectContaining({ acesso: "responsavel" }),
      }),
    );
  });

  it("id que não é uuid não vira responsável (nem consulta o vínculo com lixo)", async () => {
    preparar(TATI, "agent");
    const r = await chamar(reconectar.POST as unknown as Handler, "POST", {}, "nao-e-uuid");
    expect(r).toEqual({ passou: false, status: 403, codigo: "forbidden_role" });
  });

  it("reconnect por sessão: na responsável, o estado é gravado pelo cliente de serviço (a RLS de escrita é de admin)", async () => {
    preparar(RITA, "agent");
    const r = await chamar(reconnect.POST as unknown as Handler, "POST", {}, CANAL_DA_RITA);
    // Chegou ao cliente de serviço logo depois da guarda: sem ele, o UPDATE viraria no-op calado.
    expect(r).toEqual({ passou: true, status: null, codigo: null });
    expect(h.admin).toHaveBeenCalledTimes(1);
  });
});

describe("polling do pareamento por sessão (GET channel-sessions/[id])", () => {
  const vivo = { getVerifiedSession: vi.fn(async () => ({ status: "WORKING", me: { id: "5511922220000@c.us" } })) };

  it("na responsável, o WORKING ao vivo é gravado pelo cliente de serviço (a RLS de escrita é de admin)", async () => {
    preparar(RITA, "agent");
    h.waha.mockReturnValue(vivo);
    const r = await chamar(sessao.GET as unknown as Handler, "GET", null, CANAL_DA_RITA);
    expect(r).toEqual({ passou: true, status: null, codigo: null });
    expect(h.admin).toHaveBeenCalledTimes(1);
  });

  it("quem não é responsável segue gravando pelo cliente da sessão (nada muda para os outros)", async () => {
    preparar(TATI, "agent");
    h.waha.mockReturnValue(vivo);
    const r = await chamar(sessao.GET as unknown as Handler, "GET", null, CANAL_DA_RITA);
    expect(r.status).toBe(200);
    expect(h.admin).not.toHaveBeenCalled();
  });
});

describe("a lista de \"Minha conexão\"", () => {
  it("traz só as conexões vivas da pessoa, na organização pedida, sem credencial", async () => {
    preparar(TATI, "agent");
    const db = (await createClient()) as never;
    const r = await conexoesDoResponsavel(db, { organizationId: ORG_1, userId: TATI });
    expect(r.error).toBe(false);
    expect(r.data.map((c) => c.id)).toEqual([CANAL_DA_TATI]);
    expect(r.data[0]).toMatchObject({ nome: "Tati", pareamento: "instancia", status: "desconectado" });
  });

  it("a mesma pessoa em outra organização não vê nada", async () => {
    preparar(TATI, "agent", ORG_2);
    const db = (await createClient()) as never;
    const r = await conexoesDoResponsavel(db, { organizationId: ORG_2, userId: TATI });
    expect(r.data).toEqual([]);
  });
});
