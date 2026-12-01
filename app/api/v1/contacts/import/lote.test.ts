// @vitest-environment node
/**
 * A importação de contatos deixa UM lote em `import_batches` (kind='contacts')
 * com os contadores certos — e falhar ao gravá-lo não derruba a importação.
 * Só o banco e a sessão são dublados; CSV, schemas e a rota são reais.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { POST } from "./route";

process.env.CPF_ENCRYPTION_KEY = "chave-de-teste-do-cpf";
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/contacts/cpf-do-contato", () => ({
  cifrarCpfDoContato: vi.fn(async () => "\\x01"),
  gravarCpfDoContatoPorUsuario: vi.fn(async () => null),
  idsPorHashDeCpf: vi.fn(async () => ({ ids: [], error: null })),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";

/** Banco do usuário: um contato "já existe" por telefone; o resto grava. */
function bancoDoUsuario(existente: string) {
  const from = vi.fn((tabela: string) => {
    if (tabela === "organizations") {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn(async () => ({ data: { country: null }, error: null })),
      };
    }
    if (tabela === "contact_phones") {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn(async () => ({ data: [], error: null })),
      };
    }
    let n = 0;
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      not: vi.fn().mockReturnThis(),
      in: vi.fn(async (coluna: string) => ({
        data: coluna === "phone_number" ? [{ phone_number: existente }] : [],
        error: null,
      })),
      insert: vi.fn(() => {
        n += 1;
        return consulta;
      }),
      single: vi.fn(async () => ({ data: { id: `contato-${n}` }, error: null })),
    };
    return consulta;
  });
  vi.mocked(createClient).mockResolvedValue({ from, rpc: vi.fn(async () => ({ error: null })) } as never);
}

/** Banco de serviço que registra o que `import_batches` recebeu. */
function bancoDeServico(opts: { falhaAoAbrir?: boolean; lanca?: boolean } = {}) {
  const inseridos: Record<string, unknown>[] = [];
  const atualizacoes: Array<{ valores: Record<string, unknown>; filtros: Array<[string, unknown]> }> = [];
  const from = vi.fn((tabela: string) => {
    expect(tabela).toBe("import_batches");
    return {
      insert: vi.fn((linha: Record<string, unknown>) => {
        if (opts.lanca) throw new Error("banco fora do ar");
        inseridos.push(linha);
        return {
          select: () => ({
            single: async () =>
              opts.falhaAoAbrir
                ? { data: null, error: { code: "42501", message: "negado" } }
                : { data: { id: "lote-1" }, error: null },
          }),
        };
      }),
      update: vi.fn((valores: Record<string, unknown>) => {
        const filtros: Array<[string, unknown]> = [];
        atualizacoes.push({ valores, filtros });
        const cadeia = {
          eq: (c: string, v: unknown) => {
            filtros.push([c, v]);
            return filtros.length >= 3 ? Promise.resolve({ error: null }) : cadeia;
          },
        };
        return cadeia;
      }),
    };
  });
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
  return { inseridos, atualizacoes };
}

async function importar(linhas: string[], nome = "clientes.csv"): Promise<Response> {
  const form = new FormData();
  form.set("file", new File([["nome,telefone,email", ...linhas].join("\n")], nome, { type: "text/csv" }));
  return POST(new NextRequest("http://localhost/api/v1/contacts/import", { method: "POST", body: form }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: {
      id: USER,
      email: "operador@example.com",
      full_name: "Operador",
      avatar_url: null,
      is_platform_admin: false,
      idioma: "pt-BR",
      organizations: [{ organization_id: ORG, organization_name: "Org", role: "agent" }],
    },
    org: { orgId: ORG, name: "Org", role: "agent" },
  });
});

describe("POST /api/v1/contacts/import — histórico (import_batches)", () => {
  it("grava um lote kind=contacts e o fecha com criadas, falhas e conflitos", async () => {
    bancoDoUsuario("+5511999990001");
    const servico = bancoDeServico();
    // 1 criada, 1 já existente (conflito), 1 com e-mail inválido (falha)
    const r = await importar([
      "Ana,+5511999990002,",
      "Bia,+5511999990001,",
      "Caio,,nao-e-email",
    ]);
    expect(r.status).toBe(200);

    expect(servico.inseridos).toEqual([
      expect.objectContaining({
        organization_id: ORG,
        kind: "contacts",
        filename: "clientes.csv",
        status: "processing",
        total_rows: 3,
        created_by: USER,
      }),
    ]);
    expect(servico.atualizacoes).toHaveLength(1);
    expect(servico.atualizacoes[0]!.valores).toMatchObject({
      status: "completed",
      total_rows: 3,
      successful_rows: 1,
      conflict_rows: 1,
      failed_rows: 1,
    });
    // O fechamento é do lote da organização da sessão, e só de kind=contacts.
    expect(servico.atualizacoes[0]!.filtros).toEqual(
      expect.arrayContaining([["id", "lote-1"], ["organization_id", ORG], ["kind", "contacts"]]),
    );
  });

  it("falha ao gravar o lote não derruba a importação", async () => {
    bancoDoUsuario("+5511999990001");
    const servico = bancoDeServico({ falhaAoAbrir: true });
    const r = await importar(["Ana,+5511999990002,"]);
    expect(r.status).toBe(200);
    const { data } = (await r.json()) as { data: { imported: number } };
    expect(data.imported).toBe(1);
    // Sem lote aberto não há o que fechar.
    expect(servico.atualizacoes).toHaveLength(0);
  });

  it("banco de serviço que lança também não derruba a importação", async () => {
    bancoDoUsuario("+5511999990001");
    bancoDeServico({ lanca: true });
    const r = await importar(["Ana,+5511999990002,"]);
    expect(r.status).toBe(200);
    const { data } = (await r.json()) as { data: { imported: number } };
    expect(data.imported).toBe(1);
  });
});
