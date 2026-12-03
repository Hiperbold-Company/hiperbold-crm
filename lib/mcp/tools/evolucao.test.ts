/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { McpContext } from "../types";
import { agenteDaEscrita, crmGetOrgMemory, crmSaveOrgMemory } from "./evolucao";

/**
 * #2369 — a memória da org com prazo, vista pela ferramenta da IA.
 *
 * A leitura é o que mais importa: se `crm_get_org_memory` continuar devolvendo a
 * anotação vencida, o agente repete a programação da semana passada mesmo com a
 * coluna existindo. E "vencida" é decidida no fuso da organização, como no
 * turno — às 23h de domingo em São Paulo ainda é domingo.
 */

const ORG_ID = "22222222-2222-4222-8222-222222222222";

interface Chamadas {
  select: string[];
  or: string[];
  insert: Record<string, unknown> | null;
}

function mundoDaMemoria(opts: { timezone?: string | null; linhas?: unknown[] } = {}) {
  const chamadas: Chamadas = { select: [], or: [], insert: null };

  const supabase: any = {
    from(table: string) {
      if (table === "organizations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { timezone: opts.timezone ?? null }, error: null }),
            }),
          }),
        };
      }
      if (table !== "org_memory_entries") throw new Error(`tabela inesperada: ${table}`);
      const b: any = {
        select(cols: string) {
          chamadas.select.push(cols);
          return b;
        },
        insert(payload: Record<string, unknown>) {
          chamadas.insert = payload;
          return b;
        },
        eq() {
          return b;
        },
        or(expr: string) {
          chamadas.or.push(expr);
          return b;
        },
        order() {
          return b;
        },
        limit() {
          return Promise.resolve({ data: opts.linhas ?? [], error: null });
        },
        single() {
          return Promise.resolve({
            data: { id: "e1", title: "Programação", status: "active", created_at: "2026-10-26T10:00:00Z", valid_until: "2026-11-01" },
            error: null,
          });
        },
      };
      return b;
    },
  };

  const ctx = { organizationId: ORG_ID, supabase } as unknown as McpContext;
  return { ctx, chamadas };
}

beforeEach(() => {
  vi.useFakeTimers();
  // 02:00 UTC de 27/10 = 23:00 de 26/10 em São Paulo. Ler UTC aqui devolveria
  // 27/10 e derrubaria a programação de domingo três horas antes da hora.
  vi.setSystemTime(new Date("2026-10-27T02:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("crm_get_org_memory e o prazo do aprendizado", () => {
  it("filtra pela data de HOJE no fuso da organização, não em UTC", async () => {
    const { ctx, chamadas } = mundoDaMemoria({ timezone: "America/Sao_Paulo" });

    await crmGetOrgMemory.handler({ limite: 20 }, ctx);

    expect(chamadas.or).toEqual(["valid_until.is.null,valid_until.gte.2026-10-26"]);
  });

  it("organização sem fuso configurado cai no padrão do produto", async () => {
    const { ctx, chamadas } = mundoDaMemoria({ timezone: null });

    await crmGetOrgMemory.handler({ limite: 20 }, ctx);

    expect(chamadas.or).toEqual(["valid_until.is.null,valid_until.gte.2026-10-26"]);
  });

  it("traz a data para o agente saber até quando a anotação vale", async () => {
    const { ctx, chamadas } = mundoDaMemoria({ linhas: [] });

    await crmGetOrgMemory.handler({ limite: 20 }, ctx);

    expect(chamadas.select[0]).toContain("valid_until");
  });
});

describe("crm_save_org_memory e o prazo do aprendizado", () => {
  it("grava o prazo quando a IA informa o último dia", async () => {
    const { ctx, chamadas } = mundoDaMemoria();

    await crmSaveOrgMemory.handler(
      { titulo: "Programação da semana", corpo: "Sexta: Fulano. Sábado: Beltrano.", valido_ate: "2026-11-01" },
      ctx,
    );

    // D-145 (Hiperbold): a anotação da IA entra `proposed`, nunca `active` — uma pessoa aprova.
    expect(chamadas.insert).toMatchObject({ valid_until: "2026-11-01", source: "agent", status: "proposed" });
  });

  it("sem prazo, grava null — o comportamento de antes continua igual", async () => {
    const { ctx, chamadas } = mundoDaMemoria();

    await crmSaveOrgMemory.handler({ titulo: "Regra da casa", corpo: "Nunca prometa desconto sem confirmar." }, ctx);

    expect(chamadas.insert).toHaveProperty("valid_until", null);
  });
});

describe("agenteDaEscrita (coluna Agente da Memória, 1035)", () => {
  const ORG = "org-1";
  const AGENTE = "11111111-1111-4111-8111-111111111111";
  const RUN = "22222222-2222-4222-8222-222222222222";

  function banco(tabelas: Record<string, Record<string, unknown>[]>) {
    const filtros: Array<[string, string, unknown]> = [];
    const supabase = {
      from: (tabela: string) => {
        const f: Array<[string, unknown]> = [];
        const chain = {
          select: () => chain,
          eq: (c: string, v: unknown) => (f.push([c, v]), filtros.push([tabela, c, v]), chain),
          maybeSingle: async () => ({
            data: (tabelas[tabela] ?? []).find((l) => f.every(([c, v]) => l[c] === v)) ?? null,
            error: null,
          }),
        };
        return chain;
      },
    };
    return { supabase: supabase as never, filtros };
  }

  it("id do agente: usa o próprio id", async () => {
    const { supabase } = banco({ ai_agents: [{ id: AGENTE, organization_id: ORG }] });
    const id = await agenteDaEscrita(supabase, ORG, { type: "ai_agent", id: AGENTE } as never);
    expect(id).toBe(AGENTE);
  });

  it("id do run (MCP externo): resolve o agente do run, da mesma organização", async () => {
    const { supabase, filtros } = banco({
      ai_agent_runs: [{ id: RUN, organization_id: ORG, agent_id: AGENTE }],
    });
    expect(await agenteDaEscrita(supabase, ORG, { type: "ai_agent", id: RUN } as never)).toBe(AGENTE);
    expect(filtros.filter(([, c]) => c === "organization_id").every(([, , v]) => v === ORG)).toBe(true);
  });

  it("run de outra organização não resolve", async () => {
    const { supabase } = banco({
      ai_agent_runs: [{ id: RUN, organization_id: "outra", agent_id: AGENTE }],
    });
    expect(await agenteDaEscrita(supabase, ORG, { type: "ai_agent", id: RUN } as never)).toBeNull();
  });

  it("token ou pessoa: null, sem consultar nada", async () => {
    const { supabase, filtros } = banco({});
    expect(await agenteDaEscrita(supabase, ORG, { type: "api_token", id: "t" } as never)).toBeNull();
    expect(filtros).toEqual([]);
  });
});
