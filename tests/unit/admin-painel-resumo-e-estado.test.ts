/**
 * Fase 2a/2c da Plataforma: as duas rotas novas de /admin
 * (`dashboard/resumo` e `sistema/estado`).
 *
 * O que se prova:
 *  - usuário comum (sem linha em `platform_admins`) recebe 403, e o cliente de
 *    serviço NÃO é criado (a checagem vem antes de qualquer dado);
 *  - super-admin recebe só agregados e estado, sem endereço, motivo nem texto de erro;
 *  - as contagens e as janelas (hoje, 12 semanas) saem certas.
 * `requirePlatformAdmin` é o REAL: só o cliente de sessão do Supabase é dublê.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDividaEstrita: vi.fn(async () => false) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${destino}` });
  },
}));
// O health real faria ida à rede; aqui entra o corpo PÚBLICO dele, com o que um
// monitor veria — inclusive os campos que a rota nova tem de descartar.
vi.mock("@/app/api/v1/health/route", () => ({
  GET: vi.fn(async () =>
    Response.json({
      data: {
        status: "degraded",
        checks: {
          supabase: { status: "ok", latency_ms: 12, target: "https://banco.interno:5432" },
          redis: { status: "down", latency_ms: 3004, error: "erro_ao_consultar", reason: "tempo_esgotado" },
          waha: { status: "degraded", latency_ms: 0, error: "not_configured", reason: "nao_configurado" },
          worker: { status: "degraded", latency_ms: 4, error: "sem_batimento", reason: "sem_batimento" },
          scheduler: { status: "ok", latency_ms: 2 },
        },
      },
    }),
  ),
}));

import { GET as resumoGET } from "@/app/api/v1/admin/dashboard/resumo/route";
import { GET as estadoGET } from "@/app/api/v1/admin/sistema/estado/route";
import { inicioDoDia, segundasDasUltimasSemanas } from "@/lib/admin/resumo-do-painel";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function sessao(admin: boolean) {
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: { id: USER_ID, factors: [] } }, error: null }) },
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.is = () => q;
      q.maybeSingle = async () => ({
        data: admin ? { user_id: USER_ID, scope: "full", mfa_required: false, revoked_at: null } : null,
        error: null,
      });
      return q;
    },
    // o AAL só é lido com `mfa_required` ou fator: aqui não há
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

/** Cliente de serviço que anota cada consulta e responde `count` por tabela. */
function servico(contagens: Record<string, number>) {
  const consultas: Array<{ tabela: string; filtros: Array<[string, ...unknown[]]> }> = [];
  const client = {
    from: (tabela: string) => {
      const registro = { tabela, filtros: [] as Array<[string, ...unknown[]]> };
      consultas.push(registro);
      const q: Record<string, unknown> = {};
      for (const f of ["eq", "gte", "lt"]) {
        q[f] = (...args: unknown[]) => {
          registro.filtros.push([f, ...args]);
          return q;
        };
      }
      q.select = () => q;
      q.then = (ok: (v: unknown) => unknown) => ok({ count: contagens[tabela] ?? 0, error: null });
      return q;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(createAdminClient).mockReturnValue(client as any);
  return consultas;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/admin/dashboard/resumo", () => {
  it("usuário comum recebe 403 e o cliente de serviço nem é criado", async () => {
    sessao(false);
    servico({});
    const res = await resumoGET(new NextRequest("http://x/api/v1/admin/dashboard/resumo"));
    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("super-admin recebe só números agregados", async () => {
    sessao(true);
    const consultas = servico({ incidents: 4, conversations: 17, organizations: 2 });
    const res = await resumoGET(new NextRequest("http://x/api/v1/admin/dashboard/resumo"));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.incidentes_abertos).toBe(4);
    expect(data.conversas_hoje).toBe(17);
    expect(data.empresas_por_semana).toHaveLength(12);
    expect(data.empresas_por_semana.every((s: { total: number }) => s.total === 2)).toBe(true);
    expect(Object.keys(data).sort()).toEqual(["conversas_hoje", "empresas_por_semana", "incidentes_abertos"]);
    // incidentes abertos = status 'open'
    const incidentes = consultas.find((c) => c.tabela === "incidents");
    expect(incidentes?.filtros).toContainEqual(["eq", "status", "open"]);
    // 12 contagens de empresas, uma por semana, cada uma com janela [início, início+7d)
    expect(consultas.filter((c) => c.tabela === "organizations")).toHaveLength(12);
  });
});

describe("janelas do resumo", () => {
  it("inicioDoDia é a meia-noite de São Paulo (03:00Z), mesmo perto da virada em UTC", () => {
    // 01:30Z do dia 28 ainda é 22:30 do dia 27 em São Paulo
    expect(inicioDoDia(new Date("2026-11-28T01:30:00Z"))).toBe("2026-11-27T03:00:00.000Z");
    expect(inicioDoDia(new Date("2026-11-28T15:00:00Z"))).toBe("2026-11-28T03:00:00.000Z");
  });

  it("12 segundas-feiras consecutivas, a última é a da semana corrente", () => {
    // 28/11/2026 é sábado; a segunda dessa semana é 23/11
    const segundas = segundasDasUltimasSemanas(new Date("2026-11-28T15:00:00Z"));
    expect(segundas).toHaveLength(12);
    expect(segundas.at(-1)).toBe("2026-11-23");
    expect(segundas[0]).toBe("2026-09-07");
    for (const s of segundas) expect(new Date(`${s}T12:00:00Z`).getUTCDay()).toBe(1);
  });

  it("domingo ainda pertence à semana que começou na segunda anterior", () => {
    expect(segundasDasUltimasSemanas(new Date("2026-11-29T15:00:00Z")).at(-1)).toBe("2026-11-23");
  });
});

describe("GET /api/v1/admin/sistema/estado", () => {
  it("usuário comum recebe 403", async () => {
    sessao(false);
    const res = await estadoGET(new NextRequest("http://x/api/v1/admin/sistema/estado"));
    expect(res.status).toBe(403);
  });

  it("super-admin vê estado e latência de cada componente, e mais nada", async () => {
    sessao(true);
    const res = await estadoGET(new NextRequest("http://x/api/v1/admin/sistema/estado"));
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data.componentes).toEqual([
      { id: "app", estado: "ok", latencia_ms: null },
      { id: "banco", estado: "ok", latencia_ms: 12 },
      { id: "redis", estado: "fora", latencia_ms: 3004 },
      { id: "canal_qr", estado: "degradado", latencia_ms: 0 },
      { id: "worker", estado: "degradado", latencia_ms: 4 },
    ]);
    const texto = JSON.stringify(corpo);
    for (const proibido of ["banco.interno", "5432", "erro_ao_consultar", "tempo_esgotado", "sem_batimento", "not_configured"]) {
      expect(texto).not.toContain(proibido);
    }
  });

  it("estado desconhecido nunca aparece como saudável", async () => {
    const { estadoDoComponente } = await import("@/lib/admin/estado-do-sistema");
    const r = estadoDoComponente({ supabase: { status: "qualquer-coisa", latency_ms: "x" } });
    expect(r.componentes.find((c) => c.id === "banco")).toEqual({ id: "banco", estado: "fora", latencia_ms: null });
    expect(r.componentes.find((c) => c.id === "redis")?.estado).toBe("fora");
  });
});
