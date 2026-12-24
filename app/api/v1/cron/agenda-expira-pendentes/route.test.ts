/**
 * O pedido que ninguém decidiu solta o horário — e só ele.
 *
 * O que este arquivo protege, em ordem de gravidade:
 *
 * 1. Cancelar um compromisso CONFIRMADO seria o pior desfecho possível desta
 *    rota: cliente com horário marcado perde o horário sozinho, sem ninguém
 *    saber. Por isso a guarda aparece duas vezes (na leitura e no UPDATE) e
 *    tem teste nas duas.
 * 2. O prazo é POR ORGANIZAÇÃO. Um corte único no SQL seria mais simples e
 *    aplicaria o prazo errado a metade dos tenants.
 * 3. Rodada sem efeito não audita (lei do CLAUDE.md).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "segredo", INTERNAL_CRON_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG_RAPIDA = "11111111-1111-4111-8111-111111111111";
const ORG_LENTA = "22222222-2222-4222-8222-222222222222";

const hAtras = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/** Captura o que o UPDATE recebeu, incluindo os filtros encadeados. */
function admin(pendentes: Array<Record<string, unknown>>, capturado: Record<string, unknown>) {
  return {
    from(tabela: string) {
      if (tabela === "organizations") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                { id: ORG_RAPIDA, settings: { agenda: { confirmation_delay_minutes: 10, unknown_protection_minutes: 1440, pending_expires_after_minutes: 60 } } },
                // Sem o campo: cai no default de 1440 (24h).
                { id: ORG_LENTA, settings: { agenda: { confirmation_delay_minutes: 10, unknown_protection_minutes: 1440 } } },
              ],
            }),
          }),
        };
      }
      // calendar_appointments
      return {
        select: () => {
          let corte = "9999";
          let depois: { quando: string; id: string } | null = null;
          const leitura = {
            eq: (col: string, val: string) => {
              capturado.selectEq = { col, val };
              return leitura;
            },
            lte: (_col: string, valor: string) => {
              corte = valor;
              return leitura;
            },
            or: (filtro: string) => {
              const m = /^created_at\.gt\.([^,]+),and\(created_at\.eq\.\1,id\.gt\.([^,)]+)\)$/.exec(filtro);
              if (!m) throw new Error(`cursor inesperado: ${filtro}`);
              depois = { quando: m[1]!, id: m[2]! };
              return leitura;
            },
            order: () => leitura,
            limit: async (n: number) => ({
              data: pendentes
                .map((p) => p as { id: string; created_at: string })
                .filter((p) => p.created_at <= corte)
                .sort((a, b) => (a.created_at + a.id < b.created_at + b.id ? -1 : 1))
                .filter(
                  (p) =>
                    !depois ||
                    p.created_at > depois.quando ||
                    (p.created_at === depois.quando && p.id > depois.id),
                )
                .slice(0, n),
              error: null,
            }),
          };
          return leitura;
        },
        update: (patch: Record<string, unknown>) => {
          capturado.patch = patch;
          return {
            in: (_c: string, ids: string[]) => {
              const lotes = (capturado.lotes ??= []) as string[][];
              lotes.push(ids);
              capturado.ids = lotes.flat();
              // A constraint `calendar_appointments_cancelamento_coerente` do banco.
              const recusa = patch.cancelled_at ? null : { message: "cancelamento_coerente" };
              // Como no banco: a linha recusada derruba o UPDATE inteiro em que está.
              const falhou =
                recusa ??
                (ids.includes(capturado.linhaRecusada as string) ? { message: "gatilho recusou" } : null);
              return {
                eq: (col: string, val: string) => {
                  capturado.updateEq = { col, val };
                  ((capturado.guardas ??= []) as unknown[]).push({ col, val });
                  return {
                    select: async () =>
                      falhou ? { data: null, error: falhou } : { data: ids.map((id) => ({ id })), error: null },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function req() {
  return new NextRequest("http://localhost/x", {
    headers: { authorization: "Bearer segredo" },
  });
}

beforeEach(() => vi.clearAllMocks());

describe("agenda-expira-pendentes", () => {
  it("expira o que passou do prazo DAQUELA organização, e mantém o resto", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [
          // 2h de vida numa org com prazo de 1h → expira.
          { id: "a", organization_id: ORG_RAPIDA, created_at: hAtras(2), starts_at: hAtras(-48) },
          // 2h de vida numa org com prazo de 24h (default) → fica.
          { id: "b", organization_id: ORG_LENTA, created_at: hAtras(2.5), starts_at: hAtras(-48) },
          // 30h de vida na org lenta → expira.
          { id: "c", organization_id: ORG_LENTA, created_at: hAtras(30), starts_at: hAtras(-48) },
        ],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data).toMatchObject({ examinados: 3, expirados: 2, mantidos: 1 });
    expect((capturado.ids as string[]).sort()).toEqual(["a", "c"]);
  });

  it("vencido atrás de uma página cheia de pedidos ainda no prazo também é liberado", async () => {
    const capturado: Record<string, unknown> = {};
    const mesmoInstante = hAtras(3);
    const pendentes = Array.from({ length: 500 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`,
      organization_id: ORG_LENTA,
      created_at: mesmoInstante,
    }));
    // Mesmo `created_at`: só o `id` do cursor o separa da página anterior.
    pendentes.push({ id: "z-vencido", organization_id: ORG_RAPIDA, created_at: mesmoInstante });
    vi.mocked(createAdminClient).mockReturnValue(admin(pendentes, capturado) as never);

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data).toEqual({ examinados: 501, expirados: 1, mantidos: 500 });
    expect(capturado.ids).toEqual(["z-vencido"]);
  });

  const seiscentosVencidos = () =>
    Array.from({ length: 600 }, (_, i) => ({
      id: `v-${String(i).padStart(3, "0")}`,
      organization_id: ORG_RAPIDA,
      created_at: hAtras(3),
    }));

  it("para em 500 por rodada e grava em lotes", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(admin(seiscentosVencidos(), capturado) as never);

    const { POST } = await import("./route");
    const res = await POST(req());

    expect(res.status).toBe(200);
    expect((capturado.lotes as string[][]).map((l) => l.length)).toEqual([100, 100, 100, 100, 100]);
  });

  it("uma linha recusada não segura as outras 99 do lote nem os lotes seguintes", async () => {
    const capturado: Record<string, unknown> = { linhaRecusada: "v-150" };
    vi.mocked(createAdminClient).mockReturnValue(admin(seiscentosVencidos(), capturado) as never);

    const { POST } = await import("./route");
    const res = await POST(req());

    expect(res.status).toBe(500);
    // 5 lotes mais uma única tentativa por linha do lote recusado.
    expect(capturado.lotes as string[][]).toHaveLength(105);
    // A repetição linha a linha leva a mesma guarda: confirmado no meio não é cancelado.
    expect(capturado.guardas).toEqual(Array(105).fill({ col: "status", val: "pending" }));
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { expirados: 499, examinados: 500 } }),
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ recusados: [{ id: "v-150", error: "gatilho recusou" }] }),
    );
  });

  it("a leitura pede só pendentes, e o UPDATE repete a guarda", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [{ id: "a", organization_id: ORG_RAPIDA, created_at: hAtras(5), starts_at: hAtras(-48) }],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    await POST(req());

    // Se alguém confirmar entre a leitura e a escrita, o UPDATE não alcança a
    // linha. Sem este `.eq` o compromisso recém-confirmado seria cancelado.
    expect(capturado.selectEq).toEqual({ col: "status", val: "pending" });
    expect(capturado.updateEq).toEqual({ col: "status", val: "pending" });
    expect((capturado.patch as Record<string, string>).status).toBe("cancelled");
    // O banco recusa `cancelled` sem `cancelled_at`: sem ele nada era liberado.
    expect((capturado.patch as Record<string, string>).cancelled_at).toBeTruthy();
  });

  it("rodada que não expirou nada NÃO audita", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [{ id: "b", organization_id: ORG_LENTA, created_at: hAtras(1), starts_at: hAtras(-48) }],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data.expirados).toBe(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("rodada que expirou audita", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [{ id: "a", organization_id: ORG_RAPIDA, created_at: hAtras(9), starts_at: hAtras(-48) }],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    await POST(req());

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "agenda.pendente_expirado" }),
    );
  });

  it("sem o segredo, 403 — e não lê nada", async () => {
    vi.mocked(createAdminClient).mockReturnValue(admin([], {}) as never);
    const { POST } = await import("./route");
    const res = await POST(new NextRequest("http://localhost/x"));
    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
