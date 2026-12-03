/**
 * TAGS NA ONDA 7 — igual ao protótipo v49 (Tags.dc.html): "Nova etiqueta" no topo à direita,
 * busca com "N etiquetas", colunas Etiqueta / Contatos / Ações com bolinha de cor + descrição,
 * ações em texto e a nota no rodapé. Desligado, a tela de sempre (tabela com Leads, Conversas e
 * Regras de agente, botão no corpo, sem marcas).
 *
 * Falta dado: "Criada por" e "IA aplica sozinha" (o vocabulário de etiquetas não guarda quem
 * criou nem tem esse interruptor); por isso a nota do rodapé não cita o interruptor e o
 * subtítulo não promete a IA aplicando sozinha. Leads, Conversas e Regras de agente saem das
 * colunas mas seguem na tela (dica do número de contatos e linha de apoio da etiqueta).
 * A página roda de verdade; só auth e leituras de banco são substituídas. NÃO prova a
 * aparência: jsdom não pinta.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: "admin" }),
}));
vi.mock("@/components/ajuda/LinkDeAjudaDaTela", () => ({ LinkDeAjudaDaTela: () => null }));
vi.mock("@/app/app/settings/tags/_tags-internas-form", () => ({ TagsInternasForm: () => null }));
vi.mock("@/components/tags/ChipDeEtiqueta", () => ({
  ChipDeEtiqueta: ({ tag }: { tag: string }) => <span data-chip>{tag}</span>,
}));
vi.mock("@/components/tags/CoresDasEtiquetas", () => ({ invalidarCoresDasEtiquetas: vi.fn() }));

const itens = [
  { tag: "cliente-vip", uso_em_contatos: 87, uso_em_leads: 4, uso_em_conversas: 9, em_regras: 2, cor: "#7b5bad", descricao: "Comprou duas vezes", no_vocabulario: true },
  { tag: "avulsa", uso_em_contatos: 1, uso_em_leads: 0, uso_em_conversas: 0, em_regras: 0, cor: null, descricao: null, no_vocabulario: false },
];
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: { total: 2, items: itens }, error: null }),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings: {} } }) }) }) }),
  }),
}));

import TagsPage from "@/app/app/settings/tags/page";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

async function montar(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await TagsPage({ searchParams: Promise.resolve({}) });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ProvedorDoRedesign ligado={ligado}>
        {ligado ? <div data-redesign="ligado">{ui}</div> : ui}
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("Tags — onda 7", () => {
  it("desligado: a tela de sempre (colunas Leads/Conversas/Regras, botão no corpo, sem marcas)", async () => {
    const { container } = await montar(false);
    const colunas = screen.getAllByRole("columnheader").map((c) => c.textContent);
    expect(colunas).toEqual(["Etiqueta", "Contatos", "Leads", "Conversas", "Regras de agente", "Ações"]);
    expect(screen.getByText(/As etiquetas que os agentes, o Inbox e o funil usam/)).toBeTruthy();
    expect(screen.getByText(/2 etiquetas · Página 1 \/ 1/)).toBeTruthy();
    expect(container.querySelector("[data-rd-faixa],[data-rd-configuracoes='nova-etiqueta'],[data-rd-configuracoes='ponto-de-cor'],[data-rd-configuracoes='nota']")).toBeNull();
    expect(container.querySelector("header [data-chip]")).toBeNull();
  });

  it("ligado: 'Nova etiqueta' no cabeçalho, busca com 'N etiquetas' e subtítulo sem prometer a IA", async () => {
    const { container } = await montar(true);
    const cabecalho = container.querySelector('[data-rd-faixa="cabecalho"]') as HTMLElement;
    expect(within(cabecalho).getByRole("button", { name: "Nova etiqueta" })).toBeTruthy();
    expect(within(cabecalho).getByText("As etiquetas que você põe nos contatos para achar e organizar. Dá para deixar a IA aplicar algumas sozinha.")).toBeTruthy();
    const barra = container.querySelector('[data-rd-configuracoes="barra-de-busca"]') as HTMLElement;
    expect(within(barra).getByRole("textbox", { name: "Buscar etiquetas" })).toBeTruthy();
    expect(within(barra).getByText("2 etiquetas")).toBeTruthy();
    // a linha "N etiquetas · Página 1 / 1" não se repete com uma página só
    expect(screen.queryByText(/Página 1 \/ 1/)).toBeNull();
  });

  it("ligado: colunas Etiqueta / Contatos / IA aplica sozinha / Ações; bolinha de cor e descrição; nada inventado", async () => {
    const { container } = await montar(true);
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Etiqueta", "Contatos", "IA aplica sozinha", "Ações"]);
    expect(screen.queryByText("Criada por")).toBeNull();
    // "IA aplica sozinha" agora existe de verdade (C20, migration 1046): vira coluna com chave por etiqueta.
    const linhas = container.querySelectorAll("tbody tr");
    const vip = linhas[0] as HTMLElement;
    expect(within(vip).getByText("cliente-vip")).toBeTruthy();
    expect(within(vip).getByText("Comprou duas vezes · 2 regra(s) de agente")).toBeTruthy();
    const ponto = vip.querySelector('[data-rd-configuracoes="ponto-de-cor"]') as HTMLElement;
    expect(ponto.style.backgroundColor).not.toBe("");
    expect(within(vip).getByText("87").getAttribute("title")).toBe("Leads: 4 · Conversas: 9");
    // fora do vocabulário e sem cor: o aviso fica, a bolinha segue neutra
    const avulsa = linhas[1] as HTMLElement;
    expect(within(avulsa).getByText("em uso, fora do vocabulário")).toBeTruthy();
    expect((avulsa.querySelector('[data-rd-configuracoes="ponto-de-cor"]') as HTMLElement).style.backgroundColor).toBe("");
  });

  it("ligado: as quatro ações seguem em cada linha e a nota do rodapé aparece", async () => {
    const { container } = await montar(true);
    const vip = container.querySelectorAll("tbody tr")[0] as HTMLElement;
    for (const nome of ["Cor", "Renomear", "Juntar", "Excluir"]) {
      expect(within(vip).getByRole("button", { name: nome })).toBeTruthy();
    }
    const nota = container.querySelector('[data-rd-configuracoes="nota"]') as HTMLElement;
    expect(nota.textContent).toMatch(/A cor aparece nas listas e nos filtros/);
    expect(nota.textContent).not.toMatch(/interruptor/);
  });
});
