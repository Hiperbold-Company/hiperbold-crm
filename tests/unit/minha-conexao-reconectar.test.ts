/**
 * "Minha conexão" (decisão do dono do produto, 18/12/2026): a DONA de um número
 * (`channel_sessions.owner_user_id`, que só admin grava) reconecta esse número quando ele CAI — e só isso.
 *
 * O que se mede é a GUARDA DO SERVIDOR (`requirePapelOuDonaDaConexao`) e as recusas do caminho da
 * dona, nas cinco rotas de reconexão: por instância (`reconectar`, `reconectar/verificar`) e por
 * sessão (`reconnect`, `qr`, `pairing-code`); mais a rota que escolhe a dona e o GET do polling.
 * O `requireRole` é o REAL (papel efetivo pelo stub de `fn_user_role_in_org`, MFA real sem fator); a
 * conexão vem de um banco em memória que RESPEITA os filtros (`eq`, `in`, `is`), então outra
 * organização não passa por acaso. Por padrão o cliente de serviço lança um erro marcado: chegar a
 * ele prova que a guarda deixou passar, sem nada sair do processo.
 */
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadAuthUser, orgAtivaSemPortao } from "@/lib/auth/server";
import type { AuthUser, Role } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

const h = vi.hoisted(() => ({
  admin: vi.fn(),
  audit: vi.fn(async () => undefined),
  waha: vi.fn((): unknown => null),
  rpc: vi.fn(),
}));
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
// A reconexão por instância em si é dublê (o transporte não é o que se mede); por padrão ela nem é
// alcançada, porque o cliente de serviço, avaliado no argumento, lança antes.
vi.mock("@/lib/channels/reconexao", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    iniciarReconexao: vi.fn(async () => ({ id: "x", estado: "aguardando", qr: "data:image/png;base64,AA==", codigo: null })),
  };
});
// O caminho da sessão até o transporte, para o caso da frase de erro: sem trava, sem proxy.
vi.mock("@/lib/channels/connect-waha", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, assertWahaConnectionIdle: vi.fn(async () => undefined) };
});
vi.mock("@/lib/channels/proxy-de-saida", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, resolverProxyDaConexao: vi.fn(async () => undefined) };
});
// Sem transporte por padrão (como uma instalação sem WAHA); os casos que precisam ligam um dublê.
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
import * as dona from "@/app/api/v1/channel-sessions/[id]/dona/route";
import { conexoesDaDona } from "@/lib/channels/dona-da-conexao";
import { LIMITES_DO_PAREAMENTO_QR } from "@/lib/channels/pareamento-qr-limite";
import { wahaFriendlyError } from "@/lib/waha/client";

const ORG_1 = "11111111-1111-4111-8111-111111111111";
const ORG_2 = "22222222-2222-4222-8222-222222222222";
const CANAL_DA_TATI = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CANAL_DA_RITA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CANAL_ARQUIVADO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CANAL_DA_ORG_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CANAL_DA_LEITORA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const CANAL_FORJADO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const CANAL_DO_LIMITE = "99999999-9999-4999-8999-999999999999";
const CANAL_DA_FALHO = "88888888-8888-4888-8888-888888888888";

const TATI = "00000000-0000-4000-8000-00000000000a";
const RITA = "00000000-0000-4000-8000-00000000000b";
const LEITORA = "00000000-0000-4000-8000-00000000000c";
const ADMIN = "00000000-0000-4000-8000-00000000000d";
const DE_FORA = "00000000-0000-4000-8000-00000000000e";
const GERENTE = "00000000-0000-4000-8000-00000000000f";

type Linha = Record<string, unknown>;
const canal = (id: string, org: string, dona: string | null, status: string, extra: Linha = {}): Linha => ({
  id, organization_id: org, owner_user_id: dona, status, provider: "waha", display_name: `Canal ${id.slice(0, 4)}`,
  phone_number: null, created_at: "2026-12-01", waha_session_name: `s${id.slice(0, 6)}`, archived_at: null, metadata: {}, ...extra,
});
const TABELAS: Record<string, Linha[]> = {
  channel_sessions: [
    canal(CANAL_DA_TATI, ORG_1, TATI, "STOPPED", { provider: "uazapi", display_name: "Tati" }),
    canal(CANAL_DA_RITA, ORG_1, RITA, "WORKING", { display_name: "Rita" }),
    canal(CANAL_ARQUIVADO, ORG_1, TATI, "STOPPED", { archived_at: "2026-12-03" }),
    canal(CANAL_DA_ORG_2, ORG_2, DE_FORA, "STOPPED"),
    canal(CANAL_DA_LEITORA, ORG_1, LEITORA, "STOPPED"),
    // Dona forjada na org 1 com a pessoa de fora: só o filtro pela organização DA SESSÃO a barra.
    canal(CANAL_FORJADO, ORG_1, DE_FORA, "STOPPED"),
    canal(CANAL_DO_LIMITE, ORG_1, TATI, "STOPPED", { provider: "uazapi", phone_number: "5511933330000" }),
    canal(CANAL_DA_FALHO, ORG_1, TATI, "FAILED", { phone_number: "5511911110000" }),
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
  h.rpc.mockImplementation(async (fn: string) =>
    fn === "fn_user_role_in_org" ? { data: role, error: null } : { data: { anterior: null }, error: null },
  );
  vi.mocked(createClient).mockResolvedValue({
    from: tabela,
    rpc: h.rpc,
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
const H = (f: unknown) => f as Handler;
const ROTAS: Array<[string, Handler, string, unknown]> = [
  ["POST instancia/[id]/reconectar", H(reconectar.POST), "POST", {}],
  ["POST instancia/[id]/reconectar/verificar", H(reconectarVerificar.POST), "POST", {}],
  ["POST channel-sessions/[id]/reconnect", H(reconnect.POST), "POST", {}],
  ["GET channel-sessions/[id]/qr", H(qr.GET), "GET", null],
  ["POST channel-sessions/[id]/pairing-code", H(pairing.POST), "POST", { phone_number: "5511911110000" }],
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
    const json = (await res.clone().json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    return {
      passou: res.status !== 403,
      status: res.status,
      codigo: json?.error?.code ?? null,
      mensagem: json?.error?.message ?? null,
    };
  } catch (err) {
    if (err instanceof Error && err.message === PASSOU_DA_GUARDA) return { passou: true, status: null, codigo: null, mensagem: null };
    throw err;
  }
}
const recusa = { passou: false, status: 403, codigo: "forbidden_role" };

beforeEach(() => {
  vi.clearAllMocks();
  // O QR do admin chegaria ao transporte se a instalação de teste tivesse o WAHA: nada sai do processo.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/png" } })));
  h.admin.mockImplementation(() => {
    throw new Error(PASSOU_DA_GUARDA);
  });
  h.waha.mockReturnValue(null);
});

describe("rotas de reconexão: papel OU dona da conexão", () => {
  it.each(ROTAS)("%s: a dona (atendente) reconecta o número DELA, caído", async (_n, handler, method, corpo) => {
    preparar(TATI, "agent");
    const r = await chamar(handler, method, corpo, CANAL_DA_TATI);
    expect(r.passou).toBe(true);
    expect(r.codigo).not.toBe("forbidden_role");
  });

  it.each(ROTAS)("%s: quem NÃO é dona leva 403 no número de outra", async (_n, handler, method, corpo) => {
    preparar(RITA, "agent");
    expect(await chamar(handler, method, corpo, CANAL_DA_TATI)).toMatchObject(recusa);
    expect(h.admin).not.toHaveBeenCalled();
  });

  it.each(ROTAS)("%s: outra organização leva 403, mesmo com dona forjada na org 1", async (_n, handler, method, corpo) => {
    preparar(DE_FORA, "agent", ORG_2);
    expect(await chamar(handler, method, corpo, CANAL_FORJADO)).toMatchObject(recusa);
    expect(h.admin).not.toHaveBeenCalled();
  });

  it.each(ROTAS)("%s: leitora dona não reconecta (piso agent)", async (_n, handler, method, corpo) => {
    preparar(LEITORA, "viewer");
    expect(await chamar(handler, method, corpo, CANAL_DA_LEITORA)).toMatchObject(recusa);
    expect(h.admin).not.toHaveBeenCalled();
  });

  it.each(ROTAS)("%s: admin continua passando, sem ser dona", async (_n, handler, method, corpo) => {
    preparar(ADMIN, "admin");
    const r = await chamar(handler, method, corpo, CANAL_DA_TATI);
    expect(r.passou).toBe(true);
    expect(r.codigo).not.toBe("forbidden_role");
  });

  it("gerente que não é dona não ganha o poder de admin nas rotas por sessão", async () => {
    preparar(GERENTE, "manager");
    expect(await chamar(H(reconnect.POST), "POST", {}, CANAL_DA_TATI)).toMatchObject(recusa);
    expect(await chamar(H(qr.GET), "GET", null, CANAL_DA_TATI)).toMatchObject(recusa);
  });

  it("id que não é uuid não vira dona", async () => {
    preparar(TATI, "agent");
    expect(await chamar(H(reconectar.POST), "POST", {}, "nao-e-uuid")).toMatchObject(recusa);
  });
});

describe("o que a dona NÃO pode", () => {
  it.each([
    ["reconectar por instância", H(reconectar.POST)],
    ["reconnect por sessão", H(reconnect.POST)],
    ["código por sessão", H(pairing.POST)],
  ])("%s: número CONECTADO é recusado com 409, sem tocar no transporte", async (_n, handler) => {
    preparar(RITA, "agent");
    const r = await chamar(handler, "POST", { phone_number: "5511911110000" }, CANAL_DA_RITA);
    expect(r).toMatchObject({ status: 409, codigo: "connection_working" });
    expect(r.mensagem).toContain("já está conectado");
    expect(h.admin).not.toHaveBeenCalled();
  });

  it("reconnect com `force` em número CONECTADO é recusado com 409, sem tocar no transporte", async () => {
    preparar(RITA, "agent");
    const r = await chamar(H(reconnect.POST), "POST", { force: true }, CANAL_DA_RITA);
    expect(r).toMatchObject({ status: 409, codigo: "connection_working" });
    expect(h.admin).not.toHaveBeenCalled();
  });

  it("reconnect com `force` em número CAÍDO passa (credencial revogada só volta com pareamento novo)", async () => {
    preparar(TATI, "agent");
    const r = await chamar(H(reconnect.POST), "POST", { force: true }, CANAL_DA_FALHO);
    expect(r.passou).toBe(true);
    expect(r.codigo).not.toBe("connection_working");
  });

  it("admin segue podendo `force` e número conectado (o caminho de papel não muda)", async () => {
    preparar(ADMIN, "admin");
    const r = await chamar(H(reconnect.POST), "POST", { force: true }, CANAL_DA_RITA);
    expect(r.codigo).not.toBe("connection_working");
  });

  it("a cota de reconectar da dona é por CONEXÃO: esgotar uma não trava a outra", async () => {
    preparar(TATI, "agent");
    const { max } = LIMITES_DO_PAREAMENTO_QR.reconectar;
    for (let i = 0; i < max; i++) {
      expect((await chamar(H(reconectar.POST), "POST", {}, CANAL_DO_LIMITE)).passou).toBe(true);
    }
    expect(await chamar(H(reconectar.POST), "POST", {}, CANAL_DO_LIMITE)).toMatchObject({ status: 429, codigo: "rate_limited" });
    // A outra conexão da mesma organização segue com a cota dela.
    expect((await chamar(H(reconectar.POST), "POST", {}, CANAL_DA_TATI)).passou).toBe(true);
  });

  it("erro do transporte: a dona recebe frase fixa, sem o endereço interno (o admin vê o detalhe)", async () => {
    const falha = new Error("WAHA 500 em http://waha-interno:3000/api/sessions/x/stop");
    const quebrado = {
      getVerifiedSession: vi.fn(async () => ({ status: "FAILED" })),
      stopSession: vi.fn(async () => {
        throw falha;
      }),
    };
    h.waha.mockReturnValue(quebrado);
    h.admin.mockImplementation(() => ({ from: tabela, rpc: async () => ({ data: null, error: null }) }));

    preparar(TATI, "agent");
    const daDona = await chamar(H(reconnect.POST), "POST", {}, CANAL_DA_TATI);
    expect(daDona.status).toBe(502);
    expect(daDona.mensagem).not.toContain("waha-interno");

    preparar(ADMIN, "admin");
    const doAdmin = await chamar(H(reconnect.POST), "POST", {}, CANAL_DA_TATI);
    expect(doAdmin.status).toBe(502);
    expect(doAdmin.mensagem).toBe(wahaFriendlyError(falha));
    expect(daDona.mensagem).not.toBe(doAdmin.mensagem);
  });

  it("conexão ARQUIVADA da dona não é dela para reconectar (403)", async () => {
    preparar(TATI, "agent");
    expect(await chamar(H(reconnect.POST), "POST", {}, CANAL_ARQUIVADO)).toMatchObject(recusa);
    expect(h.admin).not.toHaveBeenCalled();
  });

  it("banco diz caído, transporte diz CONECTADO: a dona leva 409 antes de qualquer stop/logout", async () => {
    const vivoConectado = {
      getVerifiedSession: vi.fn(async () => ({ status: "WORKING" })),
      stopSession: vi.fn(async () => undefined),
      logoutSession: vi.fn(async () => undefined),
    };
    h.waha.mockReturnValue(vivoConectado);
    // O caminho da dona lê a linha pelo cliente de serviço; nada além disso deve acontecer.
    h.admin.mockImplementation(() => ({ from: tabela, rpc: vi.fn(async () => ({ data: null, error: null })) }));
    preparar(TATI, "agent");
    const r = await chamar(H(reconnect.POST), "POST", { force: true }, CANAL_DA_FALHO);
    expect(r).toMatchObject({ status: 409, codigo: "connection_working" });
    expect(vivoConectado.stopSession).not.toHaveBeenCalled();
    expect(vivoConectado.logoutSession).not.toHaveBeenCalled();
  });

  it("código para OUTRO número: a dona leva 409 (por sessão e por instância); o mesmo número passa", async () => {
    preparar(TATI, "agent");
    expect(
      await chamar(H(pairing.POST), "POST", { phone_number: "5511922220000" }, CANAL_DA_FALHO),
    ).toMatchObject({ status: 409, codigo: "connection_number_mismatch" });
    expect(
      await chamar(H(reconectar.POST), "POST", { telefone: "5511922220000" }, CANAL_DO_LIMITE),
    ).toMatchObject({ status: 409, codigo: "connection_number_mismatch" });
    const mesmo = await chamar(H(pairing.POST), "POST", { phone_number: "+55 (11) 91111-0000" }, CANAL_DA_FALHO);
    expect(mesmo.codigo).not.toBe("connection_number_mismatch");
  });

  it("a reconexão por instância pede para manter o número só no caminho da dona", async () => {
    const { iniciarReconexao } = await import("@/lib/channels/reconexao");
    h.admin.mockImplementation(() => ({}));
    preparar(TATI, "agent");
    await chamar(H(reconectar.POST), "POST", {}, CANAL_DA_TATI);
    expect(vi.mocked(iniciarReconexao)).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ manterNumero: true }));
    preparar(ADMIN, "admin");
    await chamar(H(reconectar.POST), "POST", {}, CANAL_DA_TATI);
    expect(vi.mocked(iniciarReconexao)).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ manterNumero: false }));
  });

  it("a auditoria registra QUEM reconectou e por qual acesso (a dona, não um admin)", async () => {
    preparar(TATI, "agent");
    h.admin.mockImplementation(() => ({}));
    const r = await chamar(H(reconectar.POST), "POST", {}, CANAL_DA_TATI);
    expect(r.status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.reconnect_started",
        actorUserId: TATI,
        organizationId: ORG_1,
        resourceId: CANAL_DA_TATI,
        metadata: expect.objectContaining({ acesso: "dona" }),
      }),
    );
  });
});

describe("escolher a dona (só admin)", () => {
  it("admin escolhe: a RPC recebe a organização da SESSÃO e a troca é auditada", async () => {
    preparar(ADMIN, "admin");
    const r = await chamar(H(dona.PATCH), "PATCH", { owner_user_id: TATI }, CANAL_DA_RITA);
    expect(r.status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("fn_definir_dono_da_conexao", { p_org: ORG_1, p_channel: CANAL_DA_RITA, p_user: TATI });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.owner_changed", actorUserId: ADMIN, resourceId: CANAL_DA_RITA }),
    );
  });

  it.each([["gerente", GERENTE, "manager"], ["atendente", TATI, "agent"]] as const)(
    "%s não escolhe dona (nem a si mesmo)",
    async (_n, user, role) => {
      preparar(user, role);
      const r = await chamar(H(dona.PATCH), "PATCH", { owner_user_id: user }, CANAL_DA_RITA);
      expect(r).toMatchObject(recusa);
      expect(h.rpc).not.toHaveBeenCalledWith("fn_definir_dono_da_conexao", expect.anything());
    },
  );

  it("organização no corpo é recusada (a org vem da sessão)", async () => {
    preparar(ADMIN, "admin");
    const r = await chamar(H(dona.PATCH), "PATCH", { owner_user_id: TATI, organization_id: ORG_2 }, CANAL_DA_RITA);
    expect(r.status).toBe(422);
    expect(h.rpc).not.toHaveBeenCalledWith("fn_definir_dono_da_conexao", expect.anything());
  });
});

describe("polling do pareamento por sessão (GET channel-sessions/[id])", () => {
  const vivo = { getVerifiedSession: vi.fn(async () => ({ status: "WORKING", me: { id: "5511911110000@c.us" } })) };

  it("na dona, o WORKING ao vivo é gravado pelo cliente de serviço (a RLS de escrita é de admin)", async () => {
    preparar(TATI, "agent");
    h.waha.mockReturnValue(vivo);
    // O cliente de serviço registra a gravação: é ELE quem recebe o WORKING, não o da sessão.
    const gravado: unknown[] = [];
    h.admin.mockImplementation(() => ({
      from: (nome: string) => {
        const q = tabela(nome) as Record<string, unknown>;
        q.update = (patch: unknown) => (gravado.push(patch), q);
        return q;
      },
    }));
    const r = await chamar(H(sessao.GET), "GET", null, CANAL_DA_FALHO);
    expect(r.status).toBe(200);
    expect(h.admin).toHaveBeenCalledTimes(1);
    expect(gravado).toEqual([expect.objectContaining({ status: "WORKING" })]);
  });

  it("na dona, OUTRO número no aparelho: nada do número novo é gravado, desloga, FAILED e audita", async () => {
    const outro = {
      getVerifiedSession: vi.fn(async () => ({ status: "WORKING", me: { id: "5511922220000@c.us" } })),
      logoutSession: vi.fn(async () => undefined),
    };
    h.waha.mockReturnValue(outro);
    const gravado: unknown[] = [];
    h.admin.mockImplementation(() => ({
      from: (nome: string) => {
        const q = tabela(nome) as Record<string, unknown>;
        q.update = (patch: unknown) => (gravado.push(patch), q);
        return q;
      },
    }));
    preparar(TATI, "agent");
    const req = new Request(`http://localhost/api/v1/x/${CANAL_DA_FALHO}`, { method: "GET" });
    Object.assign(req, { nextUrl: new URL(req.url) });
    const res = await sessao.GET(req as unknown as NextRequest, { params: Promise.resolve({ id: CANAL_DA_FALHO }) });
    const corpo = (await res.json()) as { data: { status: string; phone_number: string; phone_number_mismatch?: boolean } };
    expect(corpo.data).toMatchObject({ status: "FAILED", phone_number: "5511911110000", phone_number_mismatch: true });
    expect(outro.logoutSession).toHaveBeenCalledTimes(1);
    expect(gravado).toEqual([expect.objectContaining({ status: "FAILED" })]);
    expect(gravado.some((p) => "phone_number" in (p as object))).toBe(false);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "channel.owner_number_mismatch", actorUserId: TATI }));
  });

  it("admin que pareia outro número continua trocando o número (sem logout)", async () => {
    const outro = {
      getVerifiedSession: vi.fn(async () => ({ status: "WORKING", me: { id: "5511922220000@c.us" } })),
      logoutSession: vi.fn(async () => undefined),
    };
    h.waha.mockReturnValue(outro);
    // Outro número: o aquecimento recomeça e a Central avisa, pelo cliente de serviço.
    const avisos: Linha[] = [];
    h.admin.mockReturnValue({
      from: (nome: string) => ({
        ...tabela(nome),
        insert: async (l: Linha) => (avisos.push({ nome, ...l }), { error: null }),
      }),
    });
    preparar(ADMIN, "admin");
    const r = await chamar(H(sessao.GET), "GET", null, CANAL_DA_FALHO);
    expect(r.status).toBe(200);
    expect(avisos).toEqual([expect.objectContaining({ nome: "agent_inbox_items", organization_id: ORG_1, ref_id: CANAL_DA_FALHO })]);
    expect(outro.logoutSession).not.toHaveBeenCalled();
  });

  it("quem não é dona segue gravando pelo cliente da sessão (nada muda para os outros)", async () => {
    preparar(RITA, "agent");
    h.waha.mockReturnValue(vivo);
    const r = await chamar(H(sessao.GET), "GET", null, CANAL_DA_FALHO);
    // Chega a consultar o transporte (canal por sessão) e grava com o cliente da sessão.
    expect(r.status).toBe(200);
    expect(vivo.getVerifiedSession).toHaveBeenCalled();
    expect(h.admin).not.toHaveBeenCalled();
  });
});

describe("a lista de \"Minha conexão\"", () => {
  it("traz só os números vivos da dona, na organização pedida, sem credencial", async () => {
    preparar(TATI, "agent");
    const db = (await createClient()) as never;
    const r = await conexoesDaDona(db, { organizationId: ORG_1, userId: TATI });
    expect(r.error).toBe(false);
    expect(r.data.map((c) => c.id)).toEqual([CANAL_DA_TATI, CANAL_DO_LIMITE, CANAL_DA_FALHO]);
    expect(r.data[0]).toMatchObject({ nome: "Tati", pareamento: "instancia", status: "desconectado" });
    expect(Object.keys(r.data[0]!)).not.toContain("waha_session_name");
  });

  it("a pessoa de fora, na organização dela, não vê o número forjado na org 1", async () => {
    preparar(DE_FORA, "agent", ORG_2);
    const db = (await createClient()) as never;
    const r = await conexoesDaDona(db, { organizationId: ORG_2, userId: DE_FORA });
    expect(r.data.map((c) => c.id)).toEqual([CANAL_DA_ORG_2]);
  });
});
