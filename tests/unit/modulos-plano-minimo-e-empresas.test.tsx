/**
 * Plataforma › Módulos: colunas "Empresas" e "Plano mínimo" (redesign, só leitura).
 * Comportamento: módulo sem plano exigido diz "Todos os planos"; módulo com plano mostra o mais barato à
 * venda que o inclui; "Empresas" é a contagem de organizações ativas só quando o módulo está instalado e
 * ativo (0 nos outros casos, "—" se a contagem não veio); a leitura nunca lança.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/extensions/api-client", () => ({ requestExtensionApi: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => <a href={href}>{children as never}</a> }));

import { ModulosManager } from "@/components/modulos/ModulosManager";
import { colunasDosModulos } from "@/lib/modulos/plano-e-empresas";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

afterEach(cleanup);

const agora = new Date().toISOString();
const inicial = {
  disponiveis: [
    { slug: "honorarios", nome: "Honorários (advocacia)", descricao: "Contrato." },
    { slug: "financeiro", nome: "Comandas", descricao: "Comanda." },
    { slug: "parado", nome: "Parado", descricao: "Desligado." },
  ],
  instalados: [
    { modulo: "financeiro", estado: "ativo" as const, instalado_em: agora, reaplicado_em: null, motivo_suspensao: null },
    { modulo: "parado", estado: "desligado" as const, instalado_em: agora, reaplicado_em: null, motivo_suspensao: null },
  ],
};
const desenhar = (colunas?: { organizacoesAtivas: number | null; planoMinimo: Record<string, string> }) =>
  render(
    <ProvedorDoRedesign ligado>
      <ModulosManager inicial={inicial} colunas={colunas} cabecalho={{ titulo: "Módulos", descricao: "D" }} />
    </ProvedorDoRedesign>,
  );

describe("colunas na tela", () => {
  it("mostra plano mínimo, 'Todos os planos' e a contagem só do módulo ativo", () => {
    desenhar({ organizacoesAtivas: 14, planoMinimo: { honorarios: "Pro" } });
    expect(screen.getByRole("columnheader", { name: "Empresas" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Plano mínimo" })).toBeTruthy();
    expect(screen.getByTestId("plano-minimo-honorarios").textContent).toBe("Pro");
    expect(screen.getByTestId("plano-minimo-financeiro").textContent).toBe("Todos os planos");
    expect(screen.getByTestId("empresas-financeiro").textContent).toBe("14");
    expect(screen.getByTestId("empresas-honorarios").textContent).toBe("0"); // não instalado
    expect(screen.getByTestId("empresas-parado").textContent).toBe("0"); // desligado
  });

  it("contagem que não veio vira traço, sem inventar número", () => {
    desenhar({ organizacoesAtivas: null, planoMinimo: {} });
    expect(screen.getByTestId("empresas-financeiro").textContent).toBe("—");
  });
});

function adminFalso(opcoes: { contagem?: number | null; planos?: unknown[]; erroPlanos?: boolean }) {
  const consultas: string[] = [];
  return {
    consultas,
    from: (tabela: string) => {
      consultas.push(tabela);
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.then = (ok: (r: unknown) => unknown) =>
        Promise.resolve(
          tabela === "organizations"
            ? opcoes.contagem === null
              ? { count: null, error: { message: "falhou" } }
              : { count: opcoes.contagem ?? 0, error: null }
            : opcoes.erroPlanos
              ? { data: null, error: { message: "falhou" } }
              : { data: opcoes.planos ?? [], error: null },
        ).then(ok);
      return q;
    },
  };
}
const planos = [
  { name: "Max", price_monthly_cents: 90000, limits: { acesso_api: 1 } },
  { name: "Pro", price_monthly_cents: 30000, limits: { acesso_api: 1 } },
  { name: "Start", price_monthly_cents: 10000, limits: { acesso_api: 0 } },
];

describe("colunasDosModulos", () => {
  it("sem módulo travado por plano: uma consulta só (empresas), sem ler o catálogo de planos", async () => {
    const admin = adminFalso({ contagem: 7 });
    const r = await colunasDosModulos(admin as never, ["honorarios", "financeiro"]);
    expect(r).toEqual({ organizacoesAtivas: 7, planoMinimo: {} });
    expect(admin.consultas).toEqual(["organizations"]);
  });

  it("módulo ligado a um recurso do plano: o plano mais barato que o inclui", async () => {
    const admin = adminFalso({ contagem: 3, planos });
    const r = await colunasDosModulos(admin as never, ["honorarios", "financeiro"], { honorarios: "api" });
    expect(r.planoMinimo).toEqual({ honorarios: "Pro" });
    expect(admin.consultas).toEqual(["organizations", "billing_plans"]);
  });

  it("leitura que falha não lança: contagem null e sem plano", async () => {
    const a = await colunasDosModulos(adminFalso({ contagem: null }) as never, ["honorarios"]);
    expect(a.organizacoesAtivas).toBeNull();
    const b = await colunasDosModulos(adminFalso({ erroPlanos: true }) as never, ["honorarios"], { honorarios: "api" });
    expect(b.planoMinimo).toEqual({});
  });
});
