/**
 * Propostas vencidas e resumo da agenda alcançam TODOS, não só a primeira página.
 *
 * O dublê imita o PostgREST: corta toda resposta em 1.000 linhas sem erro e, sem
 * `order`, devolve as linhas na ordem física.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ admin: vi.fn(), resumo: vi.fn(), atividade: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/organizacao/operante", () => ({ idsDeOrgsParadas: async () => [] }));
vi.mock("@/lib/agenda/aviso-de-agendamento", () => ({ aplicaResumoDoDia: h.resumo }));
vi.mock("@/lib/agenda/aviso-de-agendamento.handler", () => ({ criarDepsDoAvisoDeAgendamento: async () => ({}) }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: h.atividade }));

import { GET as resumoDaAgenda } from "@/app/api/v1/cron/agenda-resumo-do-dia/route";
import { GET as propostasVencidas } from "@/app/api/v1/cron/proposal-expiry/route";

type Linha = Record<string, unknown>;
const MAX_ROWS = 1000;

function banco(tabelas: Record<string, Linha[]>, aoLer?: (tabela: string) => void) {
  const vencidas: string[] = [];
  const from = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let ordem: string | null = null;
    let limite = MAX_ROWS;
    let escrita: Linha | null = null;
    let id: unknown;
    const api: Record<string, unknown> = {
      select: () => api,
      not: () => api,
      in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), api),
      eq: (c: string, v: unknown) => {
        if (c === "id") id = v;
        filtros.push((l) => l[c] === v);
        return api;
      },
      gt: (c: string, v: unknown) => (filtros.push((l) => String(l[c]) > String(v)), api),
      order: (c: string) => ((ordem = c), api),
      limit: (n: number) => ((limite = Math.min(n, MAX_ROWS)), api),
      update: (d: Linha) => ((escrita = d), api),
      insert: async () => ({ error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
      then: (ok: (v: unknown) => unknown, nok?: (e: unknown) => unknown) => {
        if (escrita) {
          vencidas.push(String(id));
          return Promise.resolve({ data: null, error: null }).then(ok, nok);
        }
        const linhas = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        const chave = ordem;
        if (chave) linhas.sort((a, b) => (String(a[chave]) < String(b[chave]) ? -1 : 1));
        const data = linhas.slice(0, limite);
        aoLer?.(tabela);
        return Promise.resolve({ data, error: null }).then(ok, nok);
      },
    };
    return api;
  };
  return { admin: { from }, vencidas };
}

const numero = (i: number) => String(i).padStart(5, "0");
const proposta = (id: string, valid_until = "2020-01-01") => ({
  id,
  organization_id: "org-a",
  lead_id: "l",
  contact_id: "c",
  status: "enviada",
  valid_until,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.resumo.mockResolvedValue({ status: "ok" });
  h.atividade.mockResolvedValue({ ok: true });
});

describe("crons leem além do teto de uma consulta", () => {
  it("a proposta vencida depois da milésima também vence", async () => {
    const futuras = Array.from({ length: 1000 }, (_, i) => proposta(`a-${numero(i)}`, "2099-01-01"));
    const alem = Array.from({ length: 60 }, (_, i) => proposta(`b-${numero(i)}`));
    const cena = banco({ crm_proposals: [...futuras, ...alem], organizations: [] });
    h.admin.mockReturnValue(cena.admin);

    const res = await propostasVencidas({} as never);

    expect(await res.json()).toMatchObject({ data: { vencidas: 60 } });
    expect(cena.vencidas).toEqual(alem.map((p) => p.id));
  });

  it("proposta que entra no meio da leitura não faz outra vencer duas vezes", async () => {
    const propostas = Array.from({ length: 1001 }, (_, i) => proposta(`p-${numero(i + 1)}`));
    let lidas = 0;
    const cena = banco({ crm_proposals: propostas, organizations: [] }, (tabela) => {
      if (tabela === "crm_proposals" && ++lidas === 1) propostas.push(proposta("p-00000"));
    });
    h.admin.mockReturnValue(cena.admin);

    await propostasVencidas({} as never);

    expect(lidas).toBeGreaterThan(1);
    expect(cena.vencidas).toHaveLength(1001);
    expect(new Set(cena.vencidas).size).toBe(1001);
  });

  it("o resumo da agenda chega à empresa além da 200ª e da milésima", async () => {
    const ligadas = Array.from({ length: 1100 }, (_, i) => ({ organization_id: `o-${numero(i)}`, ligado: true }));
    const cena = banco({ config_aviso_de_agendamento: ligadas.toReversed() });
    h.admin.mockReturnValue(cena.admin);

    const res = await resumoDaAgenda({} as never);

    expect(await res.json()).toMatchObject({ data: { organizacoes: 1100, enviados: 1100 } });
    expect(new Set(h.resumo.mock.calls.map((c) => c[1])).size).toBe(1100);
  });
});
