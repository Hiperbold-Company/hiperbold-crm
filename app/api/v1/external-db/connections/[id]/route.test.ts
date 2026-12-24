import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  audit: vi.fn(),
  admin: vi.fn(),
  modulo: vi.fn(),
  rate: vi.fn(),
  host: vi.fn(),
  pool: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: deps.modulo }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: deps.rate }));
vi.mock("@/lib/external-db/guardas", () => ({ validarHostDeBanco: deps.host }));
vi.mock("@/lib/external-db/conexao", () => ({ fecharPool: deps.pool }));
vi.mock("@/lib/external-db/credenciais", () => ({
  cifrarSenha: () => ({ password_encrypted: "\\x01", password_iv: "\\x02", password_tag: "\\x03" }),
}));

import { PATCH } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "c-1";

const selecionadas: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  selecionadas.length = 0;
  deps.modulo.mockResolvedValue(true);
  deps.support.mockResolvedValue(null);
  deps.rate.mockResolvedValue({ allowed: true });
  deps.host.mockResolvedValue({ ok: true, enderecos: ["10.0.0.5"] });
  deps.role.mockResolvedValue({
    ok: true,
    user: { id: "u-1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  });
});

describe("PATCH /api/v1/external-db/connections/:id", () => {
  it("a escrita volta da TABELA BASE: o select do update não pede a coluna calculada sources_count", async () => {
    deps.admin.mockReturnValue({
      from: () => ({
        update: (patch: Record<string, unknown>) => ({
          eq: () => ({
            eq: () => ({
              select: (colunas: string) => {
                selecionadas.push(colunas);
                return { maybeSingle: async () => ({ data: { id: ID, ...patch }, error: null }) };
              },
            }),
          }),
        }),
      }),
    });

    const res = await PATCH(
      new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Nome novo" }),
      }),
      { params: Promise.resolve({ id: ID }) },
    );

    expect(res.status).toBe(200);
    // Sem isto, pedir sources_count na tabela base quebrava com 42703 e a rota devolvia 500.
    expect(selecionadas.join(",")).not.toContain("sources_count");
    expect(selecionadas.join(",")).toContain("id");
    expect(selecionadas.join(",")).toContain("source_mode");
    expect(selecionadas.join(",")).toContain("db_type");
  });

  describe("a senha guardada não vai para outro servidor nem outro usuário", () => {
    const ATUAL = { host: "db.interno", port: 5432, username: "leitor" };
    /** Banco em memória com UMA conexão da organização; guarda filtros e gravações. */
    function banco(atual: Record<string, unknown> | null = ATUAL) {
      const gravacoes: Record<string, unknown>[] = [];
      const filtros: unknown[][] = [];
      deps.admin.mockReturnValue({
        from: () => {
          let patch: Record<string, unknown> | null = null;
          const q = {
            select: () => q,
            update: (p: Record<string, unknown>) => ((patch = p), q),
            eq: (campo: string, valor: unknown) => (filtros.push([campo, valor]), q),
            maybeSingle: async () => {
              if (patch) gravacoes.push(patch);
              return { data: atual && { id: ID, ...atual, ...patch }, error: null };
            },
          };
          return q;
        },
      });
      return { gravacoes, filtros };
    }
    const mudar = (corpo: Record<string, unknown>) =>
      PATCH(
        new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(corpo),
        }),
        { params: Promise.resolve({ id: ID }) },
      );

    it.each([
      ["host", { host: "outro.exemplo" }],
      ["porta", { port: 6543 }],
      ["usuário", { username: "outro" }],
    ])("mudar %s sem a senha é recusado e nada é gravado", async (_campo, corpo) => {
      const { gravacoes, filtros } = banco();
      const res = await mudar(corpo);
      expect(res.status).toBe(422);
      expect((await res.json()).error).toMatchObject({
        code: "external_db_senha_obrigatoria",
        message: "Para mudar o host, a porta ou o usuário, informe de novo a senha do banco.",
      });
      expect(gravacoes).toEqual([]);
      expect(filtros).toContainEqual(["organization_id", ORG]);
    });

    it("com a senha, a mudança é gravada com a senha nova cifrada", async () => {
      const { gravacoes } = banco();
      expect((await mudar({ host: "outro.exemplo", password: "nova" })).status).toBe(200);
      expect(gravacoes).toEqual([expect.objectContaining({ host: "outro.exemplo", password_encrypted: "\\x01" })]);
    });

    it("a tela que reenvia o cadastro inteiro sem mudar o acesso continua salvando sem a senha", async () => {
      const { gravacoes } = banco();
      expect((await mudar({ ...ATUAL, label: "Nome novo" })).status).toBe(200);
      expect(gravacoes).toHaveLength(1);
    });

    it("a mensagem sai no idioma de quem chama", async () => {
      deps.role.mockResolvedValue({ ok: true, user: { id: "u-1", idioma: "en" }, org: { orgId: ORG, role: "admin" } });
      banco();
      expect((await (await mudar({ port: 1 })).json()).error.message).toBe(
        "To change the host, port or username, enter the database password again.",
      );
    });

    it("conexão de outra organização: 404, sem gravar", async () => {
      const { gravacoes } = banco(null);
      expect((await mudar({ host: "outro.exemplo" })).status).toBe(404);
      expect(gravacoes).toEqual([]);
    });
  });
});
