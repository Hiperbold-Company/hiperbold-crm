import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { GET } from "./route";

/**
 * GET /api/v1/conversations/[id]/onde-responder — QUEBRA 2 da fase 0 (várias
 * conexões, 03/12/2026).
 *
 * No modo "Só a conexão própria", o corretor com número próprio conectado abre
 * a conversa transferida a ele, que ficou no número da SDR porque o contato já
 * tinha outra conversa no número dele. A caixa trava ANTES do envio, então o
 * 409 que aponta a conversa que continua nunca chegava à tela. Esta rota
 * responde a mesma pergunta do 409, antes do envio:
 *
 *  - `continua`: a conversa do mesmo contato no número de quem pergunta
 *    (`fn_conversa_que_continua`, a peça do 409 e da adoção), com o status
 *    (para reabrir a encerrada) e o número dela;
 *  - `meu_numero`: sem conversa que continua, o número próprio para onde a
 *    conversa seguiria (`fn_numero_da_transferencia` com quem pergunta).
 *
 * Organização e usuário vêm SEMPRE da sessão (`requireRole`), nunca da query.
 * Quem pergunta precisa enxergar a conversa de origem pelo cliente da SESSÃO
 * (RLS) antes de o admin responder.
 */

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const OUTRA_ORG = "bbbbbbbb-0000-4000-8000-000000000001";
const EU = "aaaaaaaa-3333-4000-8000-000000000003";
const COLEGA = "aaaaaaaa-4444-4000-8000-000000000004";
const ORIGEM = "aaaaaaaa-1111-4000-8000-000000000001";
const ALVO = "aaaaaaaa-1111-4000-8000-000000000002";
const MEU_NUMERO = "aaaaaaaa-8888-4000-8000-000000000002";

type Linha = Record<string, unknown>;

const auth = vi.hoisted(() => ({ negar: false }));
const servico = vi.hoisted(() => ({ configurado: true }));
/** O modo da organização e o veredito do número — os mesmos do 409 do envio. */
const regra = vi.hoisted(() => ({
  modo: "own_only" as string,
  quadro: { roteamentoPorVendedor: true, atendenteRespondePelaSessao: false, atendenteTemNumero: true },
  quadroArgs: [] as unknown[],
}));
vi.mock("@/lib/inbox/opcoes-de-abertura", () => ({
  modoDaOrganizacao: vi.fn(async () => regra.modo),
}));
vi.mock("@/lib/channels/numero-do-atendente", async (original) => ({
  ...(await original<object>()),
  quadroDoNumero: vi.fn(async (_db: unknown, p: unknown) => {
    regra.quadroArgs.push(p);
    return { leitura: "ok", quadro: regra.quadro };
  }),
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(() =>
    auth.negar
      ? {
          ok: false,
          response: NextResponse.json({ error: { code: "forbidden_role", message: "x" } }, { status: 403 }),
        }
      : {
          ok: true,
          user: { id: "aaaaaaaa-3333-4000-8000-000000000003", idioma: "pt-BR" },
          org: { orgId: "aaaaaaaa-0000-4000-8000-000000000001", role: "agent" },
        },
  ),
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => {}),
  isServiceRoleConfigured: () => servico.configurado,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

interface Estado {
  /** O que o cliente da SESSÃO enxerga (RLS). */
  visiveis: Linha[];
  /** O que o admin lê. */
  conversas: Linha[];
  sessoes: Linha[];
  /** Resposta de `fn_conversa_que_continua`. */
  continua: string | null;
  /** Resposta de `fn_numero_da_transferencia`. */
  numero: string | null;
  rpcs: Array<{ nome: string; params: Linha }>;
  tabelasAdmin: string[];
}

function cliente(estado: Estado, rotulo: "sessao" | "admin") {
  return {
    rpc: async (nome: string, params: Linha) => {
      estado.rpcs.push({ nome, params });
      if (nome === "fn_conversa_que_continua") return { data: estado.continua, error: null };
      if (nome === "fn_numero_da_transferencia") return { data: estado.numero, error: null };
      return { data: null, error: { message: `rpc inesperada ${nome}` } };
    },
    from: (tabela: string) => {
      if (rotulo === "admin") estado.tabelasAdmin.push(tabela);
      const filtros: Array<[string, unknown]> = [];
      const linhas = () =>
        rotulo === "sessao"
          ? tabela === "conversations"
            ? estado.visiveis
            : []
          : tabela === "conversations"
            ? estado.conversas
            : tabela === "channel_sessions"
              ? estado.sessoes
              : [];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          filtros.push([c, v]);
          return q;
        },
        maybeSingle: async () => ({
          data: linhas().find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null,
          error: null,
        }),
      };
      return q;
    },
  };
}

let estado: Estado;

beforeEach(() => {
  vi.clearAllMocks();
  auth.negar = false;
  servico.configurado = true;
  regra.modo = "own_only";
  regra.quadro = { roteamentoPorVendedor: true, atendenteRespondePelaSessao: false, atendenteTemNumero: true };
  regra.quadroArgs.length = 0;
  const origem = {
    id: ORIGEM,
    organization_id: ORG,
    status: "open",
    assigned_to_user_id: EU,
    channel_session_id: "aaaaaaaa-8888-4000-8000-000000000001",
    channel_sessions: { provider: "canal-teste" },
  };
  estado = {
    visiveis: [origem],
    conversas: [
      origem,
      {
        id: ALVO,
        organization_id: ORG,
        status: "closed",
        assigned_to_user_id: EU,
        assigned_to_user_name: "Corretor A",
        channel_session_id: MEU_NUMERO,
      },
    ],
    sessoes: [{ id: MEU_NUMERO, organization_id: ORG, display_name: "Número A", phone_number: "5511900000001" }],
    continua: ALVO,
    numero: null,
    rpcs: [],
    tabelasAdmin: [],
  };
  vi.mocked(createClient).mockResolvedValue(cliente(estado, "sessao") as unknown as SupabaseClient);
  vi.mocked(createAdminClient).mockReturnValue(cliente(estado, "admin") as unknown as SupabaseClient);
});

const pedir = (query = "") =>
  GET(new NextRequest(`http://localhost/api/v1/conversations/${ORIGEM}/onde-responder${query}`), {
    params: Promise.resolve({ id: ORIGEM }),
  });

describe("GET onde-responder", () => {
  it("⭐ aponta a conversa que continua no meu número (a encerrada também), com o número dela", async () => {
    const res = await pedir();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toEqual({
      continua: {
        id: ALVO,
        nome: "Corretor A",
        propria: true,
        channel_session_id: MEU_NUMERO,
      },
      meu_numero: null,
    });
    // Com conversa que continua, a pergunta do número não é feita.
    expect(estado.rpcs.map((r) => r.nome)).toEqual(["fn_conversa_que_continua"]);
  });

  it("⭐ conversa que continua com outro dono: propria = false", async () => {
    (estado.conversas[1] as Linha).assigned_to_user_id = COLEGA;
    (estado.conversas[1] as Linha).assigned_to_user_name = "Colega";
    const { data } = await (await pedir()).json();
    expect(data.continua).toMatchObject({ id: ALVO, nome: "Colega", propria: false });
  });

  it("⭐ sem conversa que continua: devolve o meu número (fn_numero_da_transferencia comigo)", async () => {
    estado.continua = null;
    estado.numero = MEU_NUMERO;
    const { data } = await (await pedir()).json();
    expect(data).toEqual({
      continua: null,
      meu_numero: { channel_session_id: MEU_NUMERO, display_name: "Número A", phone_number: "5511900000001" },
    });
    expect(estado.rpcs.at(-1)).toEqual({
      nome: "fn_numero_da_transferencia",
      params: { p_organization_id: ORG, p_conversation_id: ORIGEM, p_to_user_id: EU },
    });
  });

  it("nada a apontar: os dois nulos", async () => {
    estado.continua = null;
    estado.numero = null;
    const { data } = await (await pedir()).json();
    expect(data).toEqual({ continua: null, meu_numero: null });
  });

  it("⭐ organização e usuário vêm da sessão, nunca da query", async () => {
    await pedir(`?organization_id=${OUTRA_ORG}&user_id=${COLEGA}`);
    expect(estado.rpcs[0]).toEqual({
      nome: "fn_conversa_que_continua",
      params: { p_organization_id: ORG, p_conversation_id: ORIGEM, p_user_id: EU },
    });
  });

  it("⭐ conversa que a sessão não enxerga: 404, sem tocar no admin", async () => {
    estado.visiveis = [];
    const res = await pedir();
    expect(res.status).toBe(404);
    expect(estado.rpcs).toEqual([]);
    expect(estado.tabelasAdmin).toEqual([]);
  });

  it("sem papel: devolve a recusa do requireRole", async () => {
    auth.negar = true;
    const res = await pedir();
    expect(res.status).toBe(403);
    expect(estado.rpcs).toEqual([]);
  });

  it("sem service role configurado: os dois nulos, sem chamar o admin", async () => {
    servico.configurado = false;
    const { data } = await (await pedir()).json();
    expect(data).toEqual({ continua: null, meu_numero: null });
    expect(estado.rpcs).toEqual([]);
  });

  it("id que não é uuid: 400", async () => {
    const res = await GET(new NextRequest("http://localhost/api/v1/conversations/x/onde-responder"), {
      params: Promise.resolve({ id: "x" }),
    });
    expect(res.status).toBe(400);
  });
  it("⭐ fora do modo 'Só a conexão própria': os dois nulos, sem perguntar ao admin (auditoria B1)", async () => {
    regra.modo = "choose";
    const { data } = await (await pedir()).json();
    expect(data).toEqual({ continua: null, meu_numero: null });
    expect(estado.rpcs).toEqual([]);
  });

  it("⭐ quando o envio passaria (veredito ok): os dois nulos — a rota só responde onde o 409 responderia", async () => {
    regra.quadro = { roteamentoPorVendedor: true, atendenteRespondePelaSessao: true, atendenteTemNumero: true };
    const { data } = await (await pedir()).json();
    expect(data).toEqual({ continua: null, meu_numero: null });
    expect(estado.rpcs).toEqual([]);
  });

  it("o quadro é lido com a sessão e o provider da conversa, e o usuário da sessão", async () => {
    await pedir(`?user_id=${COLEGA}`);
    expect(regra.quadroArgs[0]).toEqual({
      organizationId: ORG,
      channelSessionId: "aaaaaaaa-8888-4000-8000-000000000001",
      provider: "canal-teste",
      userId: EU,
    });
  });
});
