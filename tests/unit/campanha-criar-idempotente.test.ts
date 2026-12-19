/**
 * POST /api/v1/campaigns com `Idempotency-Key`: o assistente da tela repete o
 * pedido quando a resposta se perde, e a repetição não pode criar uma segunda
 * campanha.
 *
 * O recibo é o de verdade (`lib/api/idempotency.ts`); dublês só nas bordas:
 * sessão, auditoria e um banco em memória que tem o índice único de
 * `idempotency_keys` (organização + chave + endpoint), como o Postgres.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const { POST } = await import("@/app/api/v1/campaigns/route");

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CANAL = "33333333-3333-4333-8333-333333333333";
const CHAVE = "44444444-4444-4444-8444-444444444444";

type Linha = Record<string, unknown>;

/** Um PostgREST em memória com o que a rota e o recibo usam. */
function banco() {
  const tabelas: { channel_sessions: Linha[]; campaigns: Linha[]; idempotency_keys: Linha[] } = {
    channel_sessions: [{ id: CANAL, organization_id: ORG, provider: "waha" }],
    campaigns: [],
    idempotency_keys: [],
  };
  let seq = 0;
  function builder(tabela: string) {
    const filtros: Array<(l: Linha) => boolean> = [];
    let op: "select" | "insert" | "update" = "select";
    let valores: Linha | null = null;
    const rodar = (): { data: Linha[] | null; error: { code: string; message: string } | null } => {
      const t = tabelas[tabela as keyof typeof tabelas];
      if (op === "insert") {
        if (
          tabela === "idempotency_keys" &&
          t.some(
            (l) =>
              l.organization_id === valores!.organization_id && l.key === valores!.key && l.endpoint === valores!.endpoint,
          )
        ) {
          return { data: null, error: { code: "23505", message: "duplicate key" } };
        }
        seq += 1;
        const nova = { id: `id-${tabela}-${seq}`, created_at: `2026-12-04T15:00:0${seq}Z`, ...valores };
        t.push(nova);
        return { data: [nova], error: null };
      }
      const achadas = t.filter((l) => filtros.every((f) => f(l)));
      if (op === "update") achadas.forEach((l) => Object.assign(l, valores));
      return { data: achadas, error: null };
    };
    const q = {
      select: () => q,
      insert: (v: Linha) => ((op = "insert"), (valores = v), q),
      update: (v: Linha) => ((op = "update"), (valores = v), q),
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      gt: (c: string, v: string) => (filtros.push((l) => String(l[c]) > v), q),
      single: async () => {
        const r = rodar();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      maybeSingle: async () => {
        const r = rodar();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) => Promise.resolve(rodar()).then(ok, erro),
    };
    return q;
  }
  vi.mocked(createAdminClient).mockReturnValue({ from: builder } as never);
  return tabelas;
}

const CORPO = {
  name: "Reativação de dezembro",
  channel_session_id: CANAL,
  message_body: "Olá {{nome}}",
  base_legal: "consent",
  audience_filter: { com_alguma_tag: ["vip"] },
};

function post(corpo: unknown, chave?: string) {
  return POST(
    new NextRequest("http://localhost/api/v1/campaigns", {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json", ...(chave ? { "Idempotency-Key": chave } : {}) },
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR", full_name: "Filipe", email: "filipe@exemplo.com" },
    org: { orgId: ORG, name: "Org", role: "manager" },
  } as never);
});

describe("POST /campaigns com Idempotency-Key", () => {
  it("⭐ mesmo header duas vezes: uma campanha só, e a MESMA resposta", async () => {
    const tabelas = banco();

    const r1 = await post(CORPO, CHAVE);
    const r2 = await post(CORPO, CHAVE);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const [c1, c2] = [await r1.json(), await r2.json()];
    expect(c2.data).toEqual(c1.data);
    expect(tabelas.campaigns).toHaveLength(1);
    expect(tabelas.campaigns[0]).toMatchObject({ organization_id: ORG, name: CORPO.name, created_by: USER });
    // O recibo é da organização da SESSÃO, e a criação foi auditada uma vez só.
    expect(tabelas.idempotency_keys).toHaveLength(1);
    expect(tabelas.idempotency_keys[0]).toMatchObject({ organization_id: ORG, key: CHAVE, status_code: 201 });
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("CONTROLE: sem o header, dois pedidos criam duas campanhas", async () => {
    const tabelas = banco();
    expect((await post(CORPO)).status).toBe(201);
    expect((await post(CORPO)).status).toBe(201);
    expect(tabelas.campaigns).toHaveLength(2);
    expect(tabelas.idempotency_keys).toHaveLength(0);
  });

  it("mesma chave com outro corpo: 409 idempotency_conflict, nada novo é criado", async () => {
    const tabelas = banco();
    expect((await post(CORPO, CHAVE)).status).toBe(201);
    const r = await post({ ...CORPO, name: "Outra" }, CHAVE);
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("idempotency_conflict");
    expect(tabelas.campaigns).toHaveLength(1);
  });

  it("chave que não é UUID: 400, nada é criado", async () => {
    const tabelas = banco();
    const r = await post(CORPO, "nao-e-uuid");
    expect(r.status).toBe(400);
    expect(tabelas.campaigns).toHaveLength(0);
  });
});

describe("POST /campaigns com imagem: o texto vira legenda de até 1024 (D-251)", () => {
  it("⭐ imagem a seguir + texto de 1025: 422 legenda_longa e nada é criado", async () => {
    const tabelas = banco();
    const r = await post({ ...CORPO, message_body: "a".repeat(1025), imagem_a_seguir: true });
    expect(r.status).toBe(422);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("campanha_conteudo_invalido");
    expect(corpo.error.message).toContain("1024");
    expect(corpo.error.details).toMatchObject({ motivo: "legenda_longa" });
    expect(tabelas.campaigns).toHaveLength(0);
  });

  it("CONTROLE: imagem a seguir + exatamente 1024 cria", async () => {
    const tabelas = banco();
    expect((await post({ ...CORPO, message_body: "a".repeat(1024), imagem_a_seguir: true })).status).toBe(201);
    expect(tabelas.campaigns).toHaveLength(1);
  });

  it("CONTROLE: sem imagem o teto segue 4096", async () => {
    const tabelas = banco();
    expect((await post({ ...CORPO, message_body: "a".repeat(4000) })).status).toBe(201);
    expect((await post({ ...CORPO, message_body: "a".repeat(4097) })).status).toBe(422);
    expect(tabelas.campaigns).toHaveLength(1);
  });
});
