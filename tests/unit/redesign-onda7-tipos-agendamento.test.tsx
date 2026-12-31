/**
 * TIPOS DE AGENDAMENTO NA ONDA 7 — igual ao protótipo v49 (TiposAgendamento.dc.html):
 * título e subtítulo, "Novo tipo", busca, pílulas Todos/Ativo/Inativo com
 * contagem, "N de N tipos" e tabela Nome / Duração / Local / Quem atende / Status.
 * Editar, Desativar, Configurar e as regras gerais seguem alcançáveis.
 *
 * Desligado, a lista de cartões de sempre.
 *
 * Fora, por falta de dado: nada — todas as colunas vêm de `agenda_tipos`.
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

import { TiposDeAgendamentoClient, type TipoRow } from "@/app/app/settings/tenant/agenda/_client";

const base: TipoRow = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Avaliação",
  slug: "avaliacao",
  description: "Primeira consulta de quem é novo",
  category: "consulta",
  duration_minutes: 60,
  location_kind: "in_person",
  location_details: null,
  default_owner_user_id: "u1",
  requires_confirmation: false,
  is_active: true,
  reminder_enabled: false,
  reminder_minutes_before: 60,
  reminder_extra_offsets_minutes: [],
  reminder_body: null,
  reminder_bodies: null,
  default_price_cents: null,
};
const TIPOS: TipoRow[] = [
  base,
  { ...base, id: "22222222-2222-4222-8222-222222222222", name: "Retorno", description: null, duration_minutes: 20, default_owner_user_id: null },
  { ...base, id: "33333333-3333-4333-8333-333333333333", name: "Plantão", description: null, is_active: false, default_owner_user_id: "u1" },
];

function montar(ligado: boolean, props: Partial<React.ComponentProps<typeof TiposDeAgendamentoClient>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = (
    <QueryClientProvider client={qc}>
      <TiposDeAgendamentoClient
        tiposIniciais={TIPOS}
        pessoas={[{ id: "u1", papel: "admin", nome: "Dra. Helena Rocha" }]}
        podeEditar
        usuarioAtualId="u1"
        podeConfigurarGoogle={false}
        clientePelaAgendaLigado={false}
        podeLigarClientePelaAgenda={false}
        colegasPodemMexerNaAgendaLigado={false}
        podeMudarAgendaDosColegas={false}
        meetAbertoLigado={false}
        podeMudarMeetAberto={false}
        {...props}
      />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

afterEach(cleanup);

describe("Tipos de agendamento — onda 7", () => {
  it("desligado: a lista de cartões de sempre (sem tabela, contador nem pílulas)", () => {
    montar(false);
    expect(screen.getByTestId("lista-de-tipos")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/de 3 tipos/)).toBeNull();
    expect(screen.getByTestId(`editar-${base.id}`)).toBeTruthy();
    expect(screen.getByText("Regras gerais da agenda")).toBeTruthy();
    expect(document.querySelector("[data-rd-faixa]")).toBeNull();
  });

  it("ligado: título, 'Novo tipo', busca, pílulas com contagem e as colunas do protótipo", () => {
    montar(true);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tipos de agendamento");
    expect(screen.getByRole("button", { name: "Novo tipo" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Buscar por nome ou quem atende")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Todos\s*3/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Ativo\s*2/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Inativo\s*1/ })).toBeTruthy();
    expect(screen.getByText("3 de 3 tipos")).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Nome",
      "Duração",
      "Local",
      "Quem atende",
      "Status",
    ]);
    // 60 min vira "1 h"; quem atende vem do cadastro; sem dono é dito, não inventado.
    expect(screen.getAllByText("1 h").length).toBe(2);
    expect(screen.getByText("20 min")).toBeTruthy();
    expect(screen.getAllByText("Dra. Helena Rocha").length).toBe(2);
    expect(screen.getByText("Sem responsável, escolha um")).toBeTruthy();
    expect(document.querySelector('[data-rd-faixa="lista"]')).toBeTruthy();
  });

  it.each([true, false])("redesign=%s: responsável que não recebe atendimento conta como sem responsável", (ligado) => {
    montar(ligado, { pessoas: [{ id: "u1", papel: "admin", nome: "Dra. Helena Rocha", recebeAtendimento: false }] });
    if (ligado) expect(screen.getAllByText("Sem responsável, escolha um")).toHaveLength(3);
    else {
      expect(screen.getByTestId(`sem-dono-${base.id}`).textContent).toContain("sem responsável, escolha um");
      expect(screen.getAllByTestId(/^sem-dono-/)).toHaveLength(3);
    }
  });

  it("ligado: a pílula Inativo e a busca filtram, e o contador acompanha", () => {
    montar(true);
    fireEvent.click(screen.getByRole("button", { name: /Inativo/ }));
    expect(screen.getByText("1 de 3 tipos")).toBeTruthy();
    expect(screen.getByText("Plantão")).toBeTruthy();
    expect(screen.queryByText("Retorno")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Todos/ }));
    fireEvent.change(screen.getByPlaceholderText("Buscar por nome ou quem atende"), { target: { value: "helena" } });
    expect(screen.getByText("2 de 3 tipos")).toBeTruthy();
  });

  it("ligado: o que a tela fazia continua alcançável (Editar no painel, novo tipo, regras gerais)", () => {
    montar(true);
    fireEvent.click(screen.getByText("Avaliação"));
    fireEvent.click(screen.getByTestId(`editar-${base.id}`));
    expect(screen.getByTestId(`form-editar-${base.id}`)).toBeTruthy();
    expect(screen.getByTestId(`desativar-${base.id}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId("abrir-novo-tipo"));
    expect(screen.getByTestId("form-novo-tipo")).toBeTruthy();
    expect(screen.getByText("Regras gerais da agenda")).toBeTruthy();
  });

  it("ligado: falha de leitura continua sendo dita, nunca lista vazia", () => {
    montar(true, { tiposIniciais: [], erroDeLeitura: "coluna ausente" });
    expect(screen.getByTestId("erro-ao-ler-tipos")).toBeTruthy();
  });
});
