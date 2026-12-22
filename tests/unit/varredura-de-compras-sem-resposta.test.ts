/**
 * A varredura das compras da Meta sem resposta (1311) vai de carona no cron que drena a fila: de 15 em 15
 * minutos, antes do drain, com auditoria só quando encerrou alguma. O que ela encerra é provado no banco, em
 * `tests/invariants/venda-registrada-vai-a-meta.test.ts`.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/cron/event-log-drain/route";
import { audit } from "@/lib/audit";

const ordem: string[] = [];
let resposta: { data: number | null; error: { message: string } | null };

vi.mock("@/lib/env", async (original) => {
  const real = await original<{ env: Record<string, unknown> }>();
  return { ...real, env: { ...real.env, INTERNAL_CRON_SECRET: "segredo-do-cron-de-teste" } };
});
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (nome: string) => {
      ordem.push(nome);
      return resposta;
    },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/system/batimento-app", () => ({ registrarBatimentoDoScheduler: () => undefined }));
vi.mock("@/lib/event-log/register-handlers", () => ({ ensureHandlersRegistered: () => undefined }));
vi.mock("@/lib/event-log/drain", () => ({
  drainEventLog: async () => {
    ordem.push("drain");
    return { scanned: 0 };
  },
}));

const VARREDURA = "fn_varrer_compras_meta_sem_resposta";
const rodarNoMinuto = async (minuto: number) => {
  vi.setSystemTime(new Date(2026, 11, 22, 10, minuto, 5));
  const r = await GET(
    new NextRequest("http://localhost/api/v1/cron/event-log-drain", {
      headers: { authorization: "Bearer segredo-do-cron-de-teste" },
    }),
  );
  return r.status;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  ordem.length = 0;
  vi.mocked(audit).mockClear();
  resposta = { data: 0, error: null };
});
afterEach(() => vi.useRealTimers());

describe("a varredura no cron da fila", () => {
  it("roda de 15 em 15 minutos, antes do drain", async () => {
    await rodarNoMinuto(14);
    expect(ordem).toEqual(["drain"]);
    ordem.length = 0;
    await rodarNoMinuto(15);
    expect(ordem).toEqual([VARREDURA, "drain"]);
  });

  it("sem efeito não audita; com efeito, uma linha com a contagem", async () => {
    await rodarNoMinuto(0);
    expect(audit).not.toHaveBeenCalled();
    resposta = { data: 3, error: null };
    await rodarNoMinuto(30);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "ad_conversion.unconfirmed_closed_run", metadata: { negocios: 3 } }),
    );
  });

  it("a varredura falhar não para a fila", async () => {
    resposta = { data: null, error: { message: "banco ocupado" } };
    expect(await rodarNoMinuto(45)).toBe(200);
    expect(ordem).toEqual([VARREDURA, "drain"]);
    expect(audit).not.toHaveBeenCalled();
  });
});
