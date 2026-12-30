import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A TELA DE PRODUTOS E O CUSTO (migration 1068).
 *
 * O banco não entrega `custo_cents` ao papel `authenticated` — nem ao gerente. A
 * tela, então, lê o catálogo de quem pode editar pelo client de SERVIÇO, depois
 * da checagem de papel no servidor e sempre com o `organization_id` da sessão; quem
 * está abaixo de gerente segue no client da sessão, sem a coluna, com a RLS no
 * caminho. Os dois lados são medidos: o gerente que recebesse o custo pela sessão
 * levaria 42501 (a tela quebra), e o atendente que lesse pelo client de serviço
 * passaria por cima da RLS.
 */

const ORG = "c0570000-0000-4000-8000-0000000000aa";

const auth = vi.hoisted(() => ({
  user: { id: "u1", idioma: "pt-BR", is_platform_admin: false, support: null as unknown },
  role: "agent" as string,
}));

const exigirProvaDeMfa = vi.fn(async () => undefined);
// O catálogo por feed (migration 1140) pergunta ao client de serviço se o módulo está instalado
// (`modulos_instalados`, não o catálogo). Aqui ele fica fora: este arquivo mede o custo.
vi.mock("@/lib/catalogo/modulo-do-feed", () => ({
  catalogoPorFeedInstalado: vi.fn(async () => false),
  catalogoPorFeedLigado: vi.fn(async () => false),
}));
// O catálogo do WhatsApp (migration 1320) faz a mesma pergunta.
vi.mock("@/lib/catalogo/modulo-do-whatsapp", () => ({
  catalogoDoWhatsAppLigado: vi.fn(async () => false),
}));
vi.mock("@/lib/auth/server", () => ({
  exigirProvaDeMfa: (...a: unknown[]) => exigirProvaDeMfa(...(a as [])),
  requireAuth: vi.fn(async () => auth.user),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, role: auth.role })),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/app/app/products/_client", () => ({ ProdutosClient: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

function clienteGravador() {
  const registro = { colunas: [] as string[], filtros: [] as Array<[string, unknown]> };
  const construtor = {
    eq: (coluna: string, valor: unknown) => {
      registro.filtros.push([coluna, valor]);
      return construtor;
    },
    or: () => construtor,
    order: () => construtor,
    range: async () => ({ data: [{ id: "p1", fotos: [] }], error: null, count: 1 }),
  };
  const cliente = {
    from: () => ({
      select: (colunas: string) => {
        registro.colunas.push(colunas);
        return construtor;
      },
    }),
  };
  return { cliente, registro };
}

async function abrirATela() {
  const { default: ProdutosPage } = await import("@/app/app/products/page");
  await ProdutosPage({ searchParams: Promise.resolve({}) });
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.user.is_platform_admin = false;
  auth.user.support = null;
});

describe("tela de produtos — quem recebe o custo, e por qual client", () => {
  it("gerente: lê pelo client de serviço, com o custo e com o organization_id da sessão", async () => {
    auth.role = "manager";
    const sessao = clienteGravador();
    const servico = clienteGravador();
    vi.mocked(createClient).mockResolvedValue(sessao.cliente as never);
    vi.mocked(createAdminClient).mockReturnValue(servico.cliente as never);

    await abrirATela();

    expect(servico.registro.colunas.join()).toContain("custo_cents");
    expect(servico.registro.filtros).toContainEqual(["organization_id", ORG]);
    expect(sessao.registro.colunas).toEqual([]);
  });

  it("gerente sem a prova de MFA desta sessão é desviado ANTES de o client de serviço ler o catálogo", async () => {
    auth.role = "manager";
    const servico = clienteGravador();
    vi.mocked(createClient).mockResolvedValue(clienteGravador().cliente as never);
    vi.mocked(createAdminClient).mockReturnValue(servico.cliente as never);
    // O `redirect` real lança; o dublê imita isso para provar a ORDEM.
    exigirProvaDeMfa.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

    await expect(abrirATela()).rejects.toThrow("NEXT_REDIRECT");

    expect(servico.registro.colunas).toEqual([]);
  });

  it("abaixo de gerente a página não cobra a prova por conta própria (a RLS da sessão já cobra)", async () => {
    auth.role = "agent";
    vi.mocked(createClient).mockResolvedValue(clienteGravador().cliente as never);
    vi.mocked(createAdminClient).mockReturnValue(clienteGravador().cliente as never);

    await abrirATela();

    expect(exigirProvaDeMfa).not.toHaveBeenCalled();
  });

  it.each(["agent", "viewer"])(
    "%s: lê pela sessão, sem o custo, e o client de serviço não toca o catálogo",
    async (role) => {
      auth.role = role;
      const sessao = clienteGravador();
      const servico = clienteGravador();
      vi.mocked(createClient).mockResolvedValue(sessao.cliente as never);
      vi.mocked(createAdminClient).mockReturnValue(servico.cliente as never);

      await abrirATela();

      expect(sessao.registro.colunas.join()).not.toContain("custo_cents");
      expect(sessao.registro.colunas.join()).toContain("preco_cents");
      expect(sessao.registro.filtros).toContainEqual(["organization_id", ORG]);
      expect(servico.registro.colunas).toEqual([]);
    },
  );
});
