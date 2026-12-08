/**
 * A rota do fechamento automático das demandas respondidas.
 *
 * A regra mora no SQL (tests/invariants/demanda-fecha-sozinha.test.ts mede o
 * banco). Aqui fica o que é da ROTA:
 *   1. recusa sem o segredo do cron;
 *   2. pede 24 h e lote limitado, e repete o lote enquanto ele vier cheio;
 *   3. rodada que fechou audita, uma linha por organização;
 *   4. rodada que não fechou nada NÃO audita (CLAUDE.md §Audit log);
 *   5. falha no primeiro lote é 500, sem auditoria.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "segredo", INTERNAL_CRON_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

type Resposta = { data: Array<{ org_fechada: string; demanda_fechada: string }> | null; error: { message: string } | null };

function adminCom(respostas: Resposta[]) {
  const chamadas: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let i = 0;
  const client = {
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      chamadas.push({ fn, args });
      const r = respostas[Math.min(i, respostas.length - 1)];
      i += 1;
      return r;
    }),
  };
  return { client, chamadas };
}

function lote(org: string, n: number, prefixo: string) {
  return Array.from({ length: n }, (_, k) => ({ org_fechada: org, demanda_fechada: `${prefixo}-${k}` }));
}

function req(segredo = "segredo") {
  return new NextRequest("http://localhost/api/v1/cron/demandas-fecha-sozinha", {
    method: "POST",
    headers: { authorization: `Bearer ${segredo}` },
  });
}

beforeEach(() => vi.clearAllMocks());

describe("cron demandas-fecha-sozinha", () => {
  it("recusa sem o segredo do cron e não toca no banco", async () => {
    const { client } = adminCom([{ data: [], error: null }]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req("errado"));

    expect(res.status).toBe(403);
    expect(client.rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("fechou demandas: pede 24 h, repete o lote cheio e audita uma linha por organização", async () => {
    const { client, chamadas } = adminCom([
      { data: [...lote(ORG_A, 150, "a"), ...lote(ORG_B, 50, "b")], error: null },
      { data: lote(ORG_A, 3, "a2"), error: null },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());
    const body = (await res.json()) as { data: { fechadas: number; organizacoes: number; lotes: number } };

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ fechadas: 203, organizacoes: 2, lotes: 2 });
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]).toEqual({
      fn: "fn_demanda_fechar_respondidas_sem_retorno",
      args: { p_horas: 24, p_limite: 200 },
    });

    expect(audit).toHaveBeenCalledTimes(2);
    const porOrg = new Map(
      vi.mocked(audit).mock.calls.map(([e]) => [e.organizationId, e] as const),
    );
    expect(porOrg.get(ORG_A)).toMatchObject({
      action: "demanda.encerrada",
      resourceType: "demanda",
      metadata: { desfecho: "resolvida", automatico: true, fechadas: 153 },
    });
    expect(porOrg.get(ORG_B)?.metadata).toMatchObject({ fechadas: 50 });
    expect((porOrg.get(ORG_B)?.metadata as { demanda_ids: string[] }).demanda_ids).toHaveLength(50);
  });

  it("rodada que não fechou nada NÃO audita", async () => {
    const { client } = adminCom([{ data: [], error: null }]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());
    const body = (await res.json()) as { data: { fechadas: number } };

    expect(res.status).toBe(200);
    expect(body.data.fechadas).toBe(0);
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(audit).not.toHaveBeenCalled();
  });

  it("falha no primeiro lote responde 500 e não audita", async () => {
    const { client } = adminCom([{ data: null, error: { message: "boom" } }]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());

    expect(res.status).toBe(500);
    expect(audit).not.toHaveBeenCalled();
  });

  it("falha depois de um lote que fechou: audita o que fechou e responde 200", async () => {
    const { client } = adminCom([
      { data: lote(ORG_A, 200, "a"), error: null },
      { data: null, error: { message: "boom" } },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0][0].metadata).toMatchObject({ fechadas: 200 });
  });
});
