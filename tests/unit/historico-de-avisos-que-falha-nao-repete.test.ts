/**
 * Falha ao ler o histórico NÃO é "ainda não avisou" (C4, oficial #6709).
 *
 * Os dois crons de data consultam o `event_log` para saber quem já foi avisado.
 * Com o erro ignorado, a lista vinha vazia e a automação saía de novo para quem
 * já tinha recebido. As rotas são as de verdade; só o banco é dublê, e a falha é
 * injetada por consulta, na ordem em que ela acontece.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

type Linha = Record<string, unknown>;

const estado = vi.hoisted(() => ({
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
  /** Quais leituras do `event_log` falham, contando de 1. */
  falham: new Set<number>(),
  leituras: 0,
  emitidos: [] as string[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const filtros: Array<(l: Linha) => boolean> = [];
      let teto = Infinity;
      const valor = (l: Linha, caminho: string) =>
        caminho.split("->>").reduce<unknown>((v, k) => (v as Linha | undefined)?.[k], l);
      const q: Record<string, unknown> = {};
      const passa = () => q;
      Object.assign(q, {
        select: passa,
        not: passa,
        or: passa,
        order: passa,
        gte: passa,
        is: passa,
        // Coluna que o dublê não tem não filtra; caminho de jsonb filtra sempre.
        eq: (c: string, v: unknown) => {
          filtros.push((l) => (!c.includes("->>") && !(c in l) ? true : valor(l, c) === v));
          return q;
        },
        in: (c: string, vs: unknown[]) => {
          if (c !== "birthday_md") filtros.push((l) => vs.includes(l[c]));
          return q;
        },
        gt: (c: string, v: string) => {
          filtros.push((l) => String(l[c]) > v);
          return q;
        },
        limit: (n: number) => {
          teto = n;
          return q;
        },
        then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => {
          let resposta: unknown;
          if (tabela === "event_log" && estado.falham.has(++estado.leituras)) {
            resposta = { data: null, error: { message: "statement timeout" } };
          } else {
            const linhas = (estado.tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
            resposta = { data: linhas.slice(0, teto), error: null };
          }
          return Promise.resolve(resposta).then(ok, erro);
        },
      });
      return q;
    },
    rpc: async (_nome: string, args: { p_entity_id: string }) => {
      estado.emitidos.push(args.p_entity_id);
      return { error: null };
    },
  }),
}));

import { GET as aniversarios } from "@/app/api/v1/cron/contact-birthdays/route";
import { GET as datasDoFunil } from "@/app/api/v1/cron/lead-date-field-due/route";

const ORG = "org-1";
const id = (n: number) => `x-${String(n).padStart(3, "0")}`;
const req = () => new NextRequest("http://local/cron");
const pulados = async (res: Response) =>
  ((await res.json()) as { data: { pulados: Record<string, number> } }).data.pulados;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-01T12:00:00Z") }); // 9h em São Paulo
  estado.falham = new Set();
  estado.leituras = 0;
  estado.emitidos = [];
});
afterEach(() => vi.useRealTimers());

describe("aniversário", () => {
  beforeEach(() => {
    estado.tabelas = {
      automation_rules: [
        { id: "r1", organization_id: ORG, trigger_event: "contact.birthday", is_active: true, trigger_config: {} },
      ],
      organizations: [{ id: ORG, timezone: "America/Sao_Paulo" }],
      contacts: Array.from({ length: 101 }, (_, i) => ({ id: id(i) })),
      event_log: [
        {
          entity_id: id(0),
          event_type: "contact.birthday",
          payload: { rule_id: "r1", ano_do_aniversario: "2026" },
        },
      ],
    };
  });

  it("uma falha passageira é relida: ninguém recebe duas vezes e ninguém fica sem", async () => {
    estado.falham = new Set([1]);
    const res = await aniversarios(req());
    expect(estado.emitidos).toHaveLength(100);
    expect(estado.emitidos).not.toContain(id(0));
    expect(await pulados(res)).toEqual({ ja_emitido: 1 });
  });

  it.each([
    ["da trava anual", [1, 2]],
    // Leituras 1 e 2 são os dois lotes da trava anual; 3 e 4, a antiga do primeiro lote.
    ["da trava antiga", [3, 4]],
  ])("falha repetida na leitura %s: só o lote sem histórico fica sem aviso", async (_nome, falham) => {
    estado.falham = new Set(falham);
    const res = await aniversarios(req());
    expect(estado.emitidos).toEqual([id(100)]);
    expect(await pulados(res)).toEqual({ historico_falhou: 100 });
  });
});

describe("data de um campo do negócio", () => {
  const FUNIL = "ffffffff-0000-4000-8000-00000000000f";
  beforeEach(() => {
    estado.tabelas = {
      automation_rules: [
        {
          id: "r1",
          organization_id: ORG,
          trigger_event: "lead.date_field_due",
          is_active: true,
          trigger_config: { pipeline_id: FUNIL, campo: "vencimento", dias: 0 },
        },
      ],
      organizations: [{ id: ORG, timezone: "America/Sao_Paulo" }],
      crm_leads: Array.from({ length: 101 }, (_, i) => ({
        id: id(i),
        custom_fields: { vencimento: "2026-10-01" },
      })),
      event_log: [
        {
          entity_id: id(0),
          event_type: "lead.date_field_due",
          payload: { rule_id: "r1", valor: "2026-10-01" },
        },
      ],
    };
  });

  it("uma falha passageira é relida: ninguém recebe duas vezes e ninguém fica sem", async () => {
    estado.falham = new Set([1]);
    const res = await datasDoFunil(req());
    expect(estado.emitidos).toHaveLength(100);
    expect(estado.emitidos).not.toContain(id(0));
    expect(await pulados(res)).toEqual({ ja_emitido: 1 });
  });

  it("falha repetida: só o lote sem histórico fica sem aviso", async () => {
    estado.falham = new Set([1, 2]);
    const res = await datasDoFunil(req());
    expect(estado.emitidos).toEqual([id(100)]);
    expect(await pulados(res)).toEqual({ historico_falhou: 100 });
  });
});
