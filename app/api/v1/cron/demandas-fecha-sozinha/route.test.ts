/**
 * A rota do fechamento automático das demandas respondidas.
 *
 * A regra mora no SQL (tests/invariants/demanda-fecha-sozinha.test.ts mede o
 * banco). Aqui fica o que é da ROTA:
 *   1. recusa sem o segredo do cron;
 *   2. pede 24 h e lote limitado, e repete enquanto o lote EXAMINADO vier cheio
 *      (não o fechado), parando quando um lote cheio não fecha nada;
 *   3. rodada que fechou audita UMA linha por demanda, na forma do fechamento
 *      manual (`demanda.encerrada`, resourceId = a demanda);
 *   4. rodada que não fechou nada NÃO audita (CLAUDE.md §Audit log);
 *   5. candidata que falhou vai ao Sentry e volta contada;
 *   6. falha no primeiro lote é 500, sem auditoria.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "segredo", INTERNAL_CRON_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));

import * as Sentry from "@sentry/nextjs";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

interface Lote {
  examinadas: number;
  limite: number;
  fechadas: Array<{ organization_id: string; demanda_id: string; contact_id: string }>;
  falhas: Array<{ organization_id: string; demanda_id: string; sqlstate: string }>;
}
type Resposta = { data: Lote | null; error: { message: string } | null };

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

function fechadas(org: string, n: number, prefixo: string) {
  return Array.from({ length: n }, (_, k) => ({
    organization_id: org,
    demanda_id: `${prefixo}-${k}`,
    contact_id: `c-${prefixo}-${k}`,
  }));
}

function lote(parcial: Partial<Lote>): Resposta {
  return { data: { examinadas: 0, limite: 200, fechadas: [], falhas: [], ...parcial }, error: null };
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
    const { client } = adminCom([lote({})]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req("errado"));

    expect(res.status).toBe(403);
    expect(client.rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("fechou: pede 24 h, segue enquanto o EXAMINADO vier cheio e audita uma linha por demanda", async () => {
    const { client, chamadas } = adminCom([
      // Examinou 200 (lote cheio), fechou só 120: tem de pedir o próximo.
      lote({ examinadas: 200, fechadas: [...fechadas(ORG_A, 100, "a"), ...fechadas(ORG_B, 20, "b")] }),
      // Examinou 3 (< lote): acabou.
      lote({ examinadas: 3, fechadas: fechadas(ORG_A, 3, "a2") }),
    ]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());
    const body = (await res.json()) as { data: Record<string, number> };

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ examinadas: 203, fechadas: 123, falhas: 0, lotes: 2 });
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]).toEqual({
      fn: "fn_demanda_fechar_respondidas_sem_retorno",
      args: { p_horas: 24, p_limite: 200 },
    });

    expect(audit).toHaveBeenCalledTimes(123);
    const primeira = vi.mocked(audit).mock.calls.find(([e]) => e.resourceId === "b-0")?.[0];
    expect(primeira).toMatchObject({
      action: "demanda.encerrada",
      organizationId: ORG_B,
      resourceType: "demanda",
      resourceId: "b-0",
      metadata: { desfecho: "resolvida", automatico: true, actor_type: "system" },
    });
    const ids = vi.mocked(audit).mock.calls.map(([e]) => e.resourceId);
    expect(new Set(ids).size).toBe(123);
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });

  it("lote cheio que não fechou nada para a rodada (não repete as mesmas candidatas)", async () => {
    const { client } = adminCom([lote({ examinadas: 200 })]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    await POST(req());

    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(audit).not.toHaveBeenCalled();
  });

  it("rodada que não fechou nada NÃO audita", async () => {
    const { client } = adminCom([lote({ examinadas: 0 })]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());
    const body = (await res.json()) as { data: Record<string, number> };

    expect(res.status).toBe(200);
    expect(body.data.fechadas).toBe(0);
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(audit).not.toHaveBeenCalled();
  });

  it("candidata que falhou vai ao Sentry, só com ids e código, e volta contada", async () => {
    const { client } = adminCom([
      lote({
        examinadas: 2,
        fechadas: fechadas(ORG_A, 1, "a"),
        falhas: [{ organization_id: ORG_A, demanda_id: "f-1", sqlstate: "40P01" }],
      }),
    ]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());
    const body = (await res.json()) as { data: Record<string, number> };

    expect(body.data).toMatchObject({ fechadas: 1, falhas: 1 });
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    const [, opcoes] = vi.mocked(Sentry.captureMessage).mock.calls[0]!;
    expect(opcoes).toMatchObject({
      level: "warning",
      extra: { falhas: 1, sqlstates: ["40P01"], demanda_ids: ["f-1"] },
    });
    expect(audit).toHaveBeenCalledTimes(1);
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
      lote({ examinadas: 200, fechadas: fechadas(ORG_A, 200, "a") }),
      { data: null, error: { message: "boom" } },
    ]);
    vi.mocked(createAdminClient).mockReturnValue(client as never);

    const { POST } = await import("./route");
    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(200);
  });
});
