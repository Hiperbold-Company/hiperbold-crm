/**
 * LGPD NA ONDA 7 — igual ao protótipo v49 (LGPD.dc.html), SÓ na apresentação: título "LGPD", cartão
 * "Quem responde pelos dados" (leitura), "Pedidos de titulares" com abas Abertos/Encerrados/Todos e
 * colunas Quem pediu/Pedido/Quando/Prazo/Status. Nenhuma regra nem ação mudou: o link "Ver" de cada
 * pedido e os filtros de status/tipo/SLA continuam (em "Mais filtros"). Desligado, a tela de sempre.
 *
 * Falta dado/rota: nome do DPO (só existe o e-mail), nome e contato de quem pediu (o pedido só tem
 * o identificador), link público de pedido (não há página pública de pedido), "Por quanto tempo
 * guardar" e "Consentimento" (não há ajuste por empresa). Nada disso é inventado.
 * Os pedidos vêm do hook de leitura, trocado aqui por dados fixos. NÃO prova a aparência.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false }));
const agora = Date.now();
const iso = (diasAtras: number) => new Date(agora - diasAtras * 86_400_000).toISOString();

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR", is_platform_admin: false, support: null }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: "admin" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { legal_name: "Clínica Bem Estar Ltda", dpo_email: "dpo@clinica.com.br", dpo_name: "Maria Souza" } }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/components/ajuda/LinkDeAjudaDaTela", () => ({ LinkDeAjudaDaTela: () => null }));
vi.mock("@/hooks/useLgpdRequests", () => ({
  useLgpdRequests: () => ({
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
    data: {
      meta: { total: 3, page: 1, has_more: false },
      data: [
        { id: "aaaaaaaa-1", request_type: "data_request", contact_id: "c1c1c1c1-x", external_customer_id: null, status: "received", received_at: iso(2), due_at: iso(-5), sla_bucket: "ok" },
        { id: "bbbbbbbb-2", request_type: "redact", contact_id: null, external_customer_id: "cliente-externo-9", status: "processing", received_at: iso(9), due_at: iso(2), sla_bucket: "overdue" },
        { id: "cccccccc-3", request_type: "data_request", contact_id: "d2d2d2d2-x", external_customer_id: null, status: "completed", received_at: iso(30), due_at: iso(23), sla_bucket: "ok" },
      ],
    },
  }),
}));

import LgpdRequestsPage from "@/app/app/lgpd/requests/page";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

async function montar(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await LgpdRequestsPage();
  return render(
    <IdiomaProvider locale="pt-BR">
      <ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>
    </IdiomaProvider>,
  );
}

afterEach(cleanup);

describe("LGPD — onda 7", () => {
  it("desligado: a tela de sempre (tabela de 8 colunas, sem cartão nem marca do redesign)", async () => {
    const { container } = await montar(false);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Solicitações LGPD");
    expect(container.querySelector("[data-rd-ajustes]")).toBeNull();
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
    expect(container.querySelector("details")).toBeNull();
    expect(container.querySelectorAll("thead th")).toHaveLength(8);
    expect(screen.getAllByRole("link", { name: "Ver" })).toHaveLength(3);
  });

  it("ligado: título 'LGPD', faixa e cartão 'Quem responde pelos dados' só de leitura", async () => {
    const { container } = await montar(true);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("LGPD");
    expect(container.querySelector('[data-rd-faixa="tela"] > [data-rd-faixa="cabecalho"]')).toBeTruthy();
    const quem = screen.getByRole("region", { name: "Quem responde pelos dados" });
    const campos = within(quem).getAllByRole("textbox") as HTMLInputElement[];
    expect(campos.map((c) => c.value)).toEqual(["Clínica Bem Estar Ltda", "Maria Souza", "dpo@clinica.com.br"]);
    expect(campos.every((c) => c.readOnly)).toBe(true);
    expect(within(quem).getByRole("link", { name: "Editar em Organização" }).getAttribute("href")).toBe("/app/settings/tenant");
    // sem dado para eles: nada de link público, retenção nem consentimento inventados
    expect(screen.queryByText("Link público para pedir os dados")).toBeNull();
    expect(screen.queryByText("Por quanto tempo guardar")).toBeNull();
    expect(screen.queryByText("Consentimento")).toBeNull();
  });

  it("ligado: 'Pedidos de titulares' com colunas do protótipo e abas Abertos (2), Encerrados, Todos", async () => {
    const { container } = await montar(true);
    const pedidos = screen.getByRole("region", { name: "Pedidos de titulares" });
    expect([...container.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
      "Quem pediu", "Pedido", "Quando", "Prazo", "Status", "",
    ]);
    const abas = within(pedidos).getByRole("group", { name: "Filtrar pedidos" });
    expect(within(abas).getAllByRole("button").map((b) => b.textContent)).toEqual(["Abertos (2)", "Encerrados", "Todos"]);
    // padrão: só abertos
    expect(within(pedidos).getAllByRole("link", { name: /^Ver:/ })).toHaveLength(2);
    fireEvent.click(within(abas).getByRole("button", { name: "Encerrados" }));
    expect(within(pedidos).getAllByRole("link", { name: /^Ver:/ })).toHaveLength(1);
    fireEvent.click(within(abas).getByRole("button", { name: "Todos" }));
    expect(within(pedidos).getAllByRole("link", { name: /^Ver:/ })).toHaveLength(3);
  });

  it("ligado: cada pedido segue levando ao mesmo detalhe e os filtros de sempre ficam em 'Mais filtros'", async () => {
    const { container } = await montar(true);
    const hrefs = screen.getAllByRole("link", { name: /^Ver:/ }).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/app/lgpd/requests/aaaaaaaa-1", "/app/lgpd/requests/bbbbbbbb-2"]);
    const filtros = container.querySelector("details") as HTMLElement;
    expect(within(filtros).getByText("Mais filtros")).toBeTruthy();
    expect(within(filtros).getAllByRole("combobox")).toHaveLength(3);
    // o SLA vencido aparece no prazo e o alerta de sempre continua no topo
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
