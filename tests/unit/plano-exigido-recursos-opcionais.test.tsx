/**
 * C14: "plano exigido" na tela Recursos opcionais. Comportamento: a seção "Depende do plano" diz
 * "Incluído no seu plano" ou "Disponível no X" (X calculado do catálogo billing_plans: o
 * mais barato, ativo e à venda, que inclui a chave) com "Ver planos"; sem catálogo, sem selo.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  limites: {} as Record<string, number | null>,
  leituraFalhou: false,
  catalogo: null as null | { data: unknown; error: unknown },
  filtros: [] as Array<[string, unknown]>,
}));
const warn = vi.hoisted(() => vi.fn());

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => true }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR", is_platform_admin: false, support: null }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: "admin" }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      expect(tabela).toBe("billing_plans");
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          estado.filtros.push([c, v]);
          return q;
        },
        then: (ok: (r: unknown) => unknown) => Promise.resolve(estado.catalogo).then(ok),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn, error: vi.fn() } }));
vi.mock("@/lib/recursos-opcionais/estado", () => ({
  fontesDaEmpresa: async () => ({ modulos: null, settings: {}, servidor: {}, telefonia: false }),
}));
vi.mock("@/lib/billing/planos/plano-da-organizacao", () => ({
  planoDaOrganizacao: async () => ({
    leituraFalhou: estado.leituraFalhou,
    plano: { code: "pro", name: "Pro", version: 1 },
    contrato: null,
    limites: estado.limites,
  }),
}));

import RecursosOpcionaisPage from "@/app/app/settings/recursos/page";
import { planoMaisBaratoQueInclui } from "@/lib/recursos-opcionais/plano-exigido";

const CATALOGO = [
  { name: "Scale", price_monthly_cents: 99900, limits: { acesso_api: 1, mcp_req_min: 60, automacao_comentario_instagram: 1 } },
  { name: "Max", price_monthly_cents: 49900, limits: { acesso_api: 1, mcp_req_min: null, automacao_comentario_instagram: 0 } },
  { name: "Pro", price_monthly_cents: 19900, limits: { acesso_api: 0, mcp_req_min: 0, automacao_comentario_instagram: 0 } },
];

async function montar() {
  const ui = await RecursosOpcionaisPage();
  return render(<div data-redesign="ligado">{ui}</div>);
}
const cartao = (c: HTMLElement, id: string) => c.querySelector(`li[data-recurso="plano-${id}"]`) as HTMLElement;

afterEach(() => {
  cleanup();
  warn.mockClear();
  estado.limites = {};
  estado.leituraFalhou = false;
  estado.catalogo = null;
  estado.filtros = [];
});

describe("plano exigido: cálculo do plano mais barato", () => {
  it("0 exclui; null e positivo incluem; vence o menor preço", () => {
    expect(planoMaisBaratoQueInclui(CATALOGO, "api")).toBe("Max");
    expect(planoMaisBaratoQueInclui(CATALOGO, "mcp")).toBe("Max");
    expect(planoMaisBaratoQueInclui(CATALOGO, "comentario_instagram")).toBe("Scale");
    expect(planoMaisBaratoQueInclui(CATALOGO.slice(2), "api")).toBeNull();
  });
});

describe("plano exigido: a tela", () => {
  it("incluído no plano: diz 'Incluído no seu plano', sem 'Ver planos' e sem ler o catálogo", async () => {
    estado.limites = { acesso_api: 1, mcp_req_min: null, automacao_comentario_instagram: 5 };
    const { container } = await montar();
    for (const id of ["api", "mcp", "comentario_instagram"]) {
      expect(within(cartao(container, id)).getByText("Incluído no seu plano")).toBeTruthy();
    }
    expect(screen.queryByText("Ver planos")).toBeNull();
    expect(estado.filtros).toEqual([]);
  });

  it("não incluído: 'Disponível no X' com o plano certo de cada função e 'Ver planos' para /app/settings/plano", async () => {
    estado.limites = { acesso_api: 0, mcp_req_min: 0, automacao_comentario_instagram: 0 };
    estado.catalogo = { data: CATALOGO, error: null };
    const { container } = await montar();
    expect(within(cartao(container, "api")).getByText("Disponível no Max")).toBeTruthy();
    expect(within(cartao(container, "mcp")).getByText("Disponível no Max")).toBeTruthy();
    expect(within(cartao(container, "comentario_instagram")).getByText("Disponível no Scale")).toBeTruthy();
    const link = within(cartao(container, "api")).getByRole("link");
    expect(link.getAttribute("href")).toBe("/app/settings/plano");
    expect(link.textContent).toBe("Ver planos");
    expect(estado.filtros).toEqual([
      ["active", true],
      ["for_sale", true],
    ]);
  });

  it("catálogo com erro: sem selo, a tela segue e há logger.warn", async () => {
    estado.limites = { acesso_api: 0, mcp_req_min: 5, automacao_comentario_instagram: 5 };
    estado.catalogo = { data: null, error: { message: "boom" } };
    const { container } = await montar();
    const api = cartao(container, "api");
    expect(api.getAttribute("data-plano-exigido")).toBe("sem_selo");
    expect(within(api).queryByText(/Disponível no|Incluído/)).toBeNull();
    expect(within(api).queryByRole("link")).toBeNull();
    expect(warn).toHaveBeenCalled();
    expect(within(cartao(container, "mcp")).getByText("Incluído no seu plano")).toBeTruthy();
  });

  it("leitura do plano da empresa falhou: nenhum selo, mesmo com limites todos null", async () => {
    estado.leituraFalhou = true;
    const { container } = await montar();
    for (const id of ["api", "mcp", "comentario_instagram"]) {
      expect(cartao(container, id).getAttribute("data-plano-exigido")).toBe("sem_selo");
    }
    expect(warn).toHaveBeenCalled();
  });
});
