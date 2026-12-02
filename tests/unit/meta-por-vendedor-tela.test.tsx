/**
 * META POR VENDEDOR NA TELA (migration 1052, porte do repositório oficial).
 *
 * Desempenho (MetaDoMesPanel), nos DOIS visuais (o de antes e o redesign):
 *   · a meta do vendedor aparece com o NOME dele, não como "Empresa";
 *   · a projeção aparece quando há o que projetar, e some quando não há;
 *   · a meta de receita do vendedor tem barra própria, nos dois visuais.
 *
 * Configurações › Meta de vendas (FormularioDaMeta), adaptado do
 * `metas-seletor-sem-revogado.test.tsx` do oficial:
 *   · "De quem é a meta" oferece a empresa e quem a lista de equipe ativa traz;
 *   · trocar o dono repõe os campos com o que está gravado para ELE;
 *   · salvar manda o `vendedor_id` escolhido;
 *   · a recusa `vendedor_fora_da_equipe` diz o motivo (pt e es), tira a pessoa
 *     do seletor e trava o salvar até escolher de novo.
 */
import { createElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MetaDoMesPanel, type MetaDaEmpresa } from "@/app/app/metrics/_components/MetaDoMesPanel";
import type { AssignableMember } from "@/hooks/inbox/useAssignableMembers";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { ProgressoDaReceitaDoVendedor } from "@/lib/metas/receita";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const ATIVA = "11111111-1111-4111-8111-111111111111";
const OUTRO = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  // O resultado do hook é o MESMO objeto entre renders, como no react-query.
  equipe: { data: [] as AssignableMember[] },
  resposta: { ok: true } as { ok: boolean; error?: string },
  erro: vi.fn(),
  refetch: vi.fn(async () => undefined),
  definir: vi.fn(),
}));

vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: h.equipe.data, isLoading: false, refetch: h.refetch }),
}));
vi.mock("@/app/actions/settings/definirMetaMensal", () => ({
  definirMetaMensal: vi.fn(async (entrada: unknown) => {
    h.definir(entrada);
    return h.resposta;
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: h.erro, success: vi.fn() } }));

const { FormularioDaMeta } = await import("@/app/app/settings/metas/_form");

afterEach(cleanup);

function comTudo(no: ReactNode, opcoes: { redesign?: boolean; locale?: "pt-BR" | "es" } = {}) {
  return render(
    createElement(IdiomaProvider, {
      locale: opcoes.locale ?? "pt-BR",
      children: createElement(ProvedorDoRedesign, { ligado: opcoes.redesign ?? false, children: no }),
    }),
  );
}

// ─── Desempenho ──────────────────────────────────────────────────────────────

const EMPRESA: MetaDaEmpresa = {
  id: "m-emp",
  escopo: "empresa",
  pipeline_id: null,
  pipeline_nome: null,
  vendedor_id: null,
  vendedor_nome: null,
  projecao: null,
  alvo: 10,
  realizado: 5,
  percentual: 50,
  falta: 5,
  atingida: false,
};

const DA_ANA: MetaDaEmpresa = {
  id: "m-ana",
  escopo: "vendedor",
  pipeline_id: null,
  pipeline_nome: null,
  vendedor_id: ATIVA,
  vendedor_nome: "Ana Souza",
  projecao: 6,
  alvo: 4,
  realizado: 3,
  percentual: 75,
  falta: 1,
  atingida: false,
};

const RECEITA_DA_ANA: ProgressoDaReceitaDoVendedor = {
  id: "r-ana",
  vendedor_id: ATIVA,
  vendedor_nome: "Ana Souza",
  alvo_cents: 200_000,
  realizado_cents: 80_000,
  percentual: 40,
  falta_cents: 120_000,
  atingida: false,
  moeda: "BRL",
  parcial: false,
  projecao_cents: 160_000,
};

function painel(redesign: boolean, extra: Partial<Parameters<typeof MetaDoMesPanel>[0]> = {}) {
  return comTudo(
    createElement(MetaDoMesPanel, {
      estado: "ok",
      periodo: "2026-12-01",
      metas: [EMPRESA, DA_ANA],
      podeConfigurar: true,
      metasReceitaVendedores: [RECEITA_DA_ANA],
      ...extra,
    }),
    { redesign },
  );
}

describe.each([
  ["visual de antes", false],
  ["redesign", true],
])("MetaDoMesPanel — meta por vendedor (%s)", (_nome, redesign) => {
  it("a meta do vendedor aparece com o nome dele, ao lado da empresa", () => {
    const { container } = painel(redesign);
    expect(container.textContent).toContain("Ana Souza");
    expect(container.textContent).toContain("75%");
    // Duas barras de vendas: a da empresa e a da Ana.
    expect(container.querySelectorAll('[data-meta="barra"]')).toHaveLength(2);
  });

  it("mostra a projeção quando há, e nada quando não há", () => {
    const { container } = painel(redesign);
    const projecoes = Array.from(container.querySelectorAll('[data-meta="projecao"]')).map((n) => n.textContent);
    expect(projecoes).toEqual(["6"]);
    expect(container.textContent).toContain("Projeção para o fim do mês");
  });

  it("a meta de receita do vendedor tem barra própria", () => {
    const { container } = painel(redesign);
    const bloco = container.querySelector(`[data-meta-receita-vendedor="${ATIVA}"]`);
    expect(bloco).not.toBeNull();
    expect(bloco!.textContent).toContain("Ana Souza");
    expect(bloco!.querySelector('[data-meta-receita="percentual"]')?.textContent).toBe("40%");
    expect(bloco!.querySelector('[data-meta-receita="realizado"]')?.textContent).toMatch(/800,00/);
    expect(bloco!.querySelector('[data-meta-receita="falta"]')?.textContent).toMatch(/1\.200,00/);
    expect(bloco!.querySelector('[data-meta-receita="projecao"]')?.textContent).toMatch(/1\.600,00/);
  });

  it("vendedor sem nome resolvido não vira 'Empresa'", () => {
    const { container } = painel(redesign, {
      metas: [{ ...DA_ANA, vendedor_nome: null }],
      metasReceitaVendedores: [],
    });
    expect(container.textContent).toContain("Vendedor sem nome");
    expect(container.querySelector('[data-meta="dono"]')?.textContent ?? "Vendedor sem nome").not.toBe("Empresa");
  });
});

// ─── Configurações › Meta de vendas ─────────────────────────────────────────

function membro(user_id: string, full_name: string | null): AssignableMember {
  return { user_id, full_name, role: "agent" };
}

function formulario(locale: "pt-BR" | "es" = "pt-BR") {
  return comTudo(
    createElement(FormularioDaMeta, {
      mes: "2026-12",
      moeda: "BRL",
      metas: [
        { vendedor_id: null, indicador: "vendas_ganhas", alvo: 40, alvo_cents: null },
        { vendedor_id: ATIVA, indicador: "vendas_ganhas", alvo: 7, alvo_cents: null },
        { vendedor_id: ATIVA, indicador: "receita_ganha", alvo: null, alvo_cents: 150_050 },
      ],
    }),
    { locale },
  );
}

const seletor = () => document.getElementById("dono-da-meta") as HTMLSelectElement;
const campoAlvo = () => document.getElementById("alvo") as HTMLInputElement;
const campoReceita = () => document.getElementById("alvo-receita") as HTMLInputElement;

beforeEach(() => {
  h.equipe = { data: [membro(ATIVA, "Ana Souza"), membro(OUTRO, null)] };
  h.resposta = { ok: true };
  h.erro.mockReset();
  h.refetch.mockClear();
  h.definir.mockReset();
});

describe("FormularioDaMeta — de quem é a meta", () => {
  it("oferece a empresa e quem a lista de equipe ativa traz (sem funil)", () => {
    formulario();
    const opcoes = Array.from(seletor().options).map((o) => o.textContent);
    expect(opcoes[0]).toBe("Empresa (todos)");
    expect(opcoes).toContain("Ana Souza");
    // Sem nome: a régua única de rótulo de membro (Atendente + sufixo estável), nunca o uuid.
    expect(opcoes.some((o) => /^Atendente [0-9A-Z]{4}$/.test(o ?? ""))).toBe(true);
    expect(opcoes.some((o) => o?.includes("22222222"))).toBe(false);
    expect(opcoes.some((o) => /funil/i.test(o ?? ""))).toBe(false);
  });

  it("trocar o dono repõe os campos com o que está gravado para ele", () => {
    formulario();
    expect(campoAlvo().value).toBe("40");
    expect(campoReceita().value).toBe("");
    fireEvent.change(seletor(), { target: { value: ATIVA } });
    expect(campoAlvo().value).toBe("7");
    expect(campoReceita().value).toBe("1500,50");
    // Quem não tem meta começa vazio — nunca herda o número de outro dono.
    fireEvent.change(seletor(), { target: { value: OUTRO } });
    expect(campoAlvo().value).toBe("");
    expect(campoReceita().value).toBe("");
  });

  it("salvar manda o vendedor escolhido", async () => {
    formulario();
    fireEvent.change(seletor(), { target: { value: ATIVA } });
    fireEvent.change(campoAlvo(), { target: { value: "9" } });
    fireEvent.change(campoReceita(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar meta" }));
    await waitFor(() => expect(h.definir).toHaveBeenCalledTimes(1));
    expect(h.definir).toHaveBeenCalledWith({ periodo: "2026-12", alvo: 9, vendedor_id: ATIVA });
  });

  it.each([
    ["pt-BR", "Essa pessoa não faz mais parte da equipe. Escolha outra pessoa ou a empresa."],
    ["es", "Esa persona ya no forma parte del equipo. Elige otra persona o la empresa."],
  ] as const)(
    "recusa de quem saiu da equipe diz o motivo (%s) e trava o salvar",
    async (locale, frase) => {
      h.resposta = { ok: false, error: "vendedor_fora_da_equipe" };
      formulario(locale);
      fireEvent.change(seletor(), { target: { value: ATIVA } });
      const botao = document.querySelector('button[type="submit"]') as HTMLButtonElement;
      fireEvent.click(botao);
      await waitFor(() => expect(h.erro).toHaveBeenCalledWith(frase));
      expect(h.refetch).toHaveBeenCalled();
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(frase));
      expect(botao.disabled).toBe(true);
      // A pessoa recusada não é mais oferecida como escolha válida.
      const ana = Array.from(seletor().options).find((o) => o.textContent === "Ana Souza");
      expect(ana).toBeUndefined();
      // Escolher a empresa destrava.
      fireEvent.change(seletor(), { target: { value: "empresa" } });
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});
