/**
 * Fase 6 do porte: texto montado na hora, texto escrito direto, rótulo fixo em
 * inglês no /admin e número no formato brasileiro fixo.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { AuditDetailClient } from "@/app/admin/(protected)/audit/[entryId]/_client";
import { TestarClient } from "@/app/onboarding/testar/_client";
import { EvolutionGaps } from "@/components/ai/EvolutionGaps";
import { KnowledgeSourceCard } from "@/components/ai/KnowledgeSourceCard";
import { UltimasCompras } from "@/components/contacts/UltimasCompras";
import { RepeatForm } from "@/components/fluxos/editor/forms/RepeatForm";
import { configPadraoDaAcao, NODE_VISUALS } from "@/components/fluxos/editor/nodes/nodeVisuals";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { TokenCounter } from "@/lib/ui/TokenCounter";

vi.mock("@/app/actions/onboarding/marcarTeste", () => ({
  marcarTesteFeito: vi.fn(),
  pularTeste: vi.fn(),
}));

// A leitura da entrada é rede: só ela é dublada.
vi.mock("@/hooks/useAdminAuditEntry", () => ({
  useAdminAuditEntry: () => ({
    isLoading: false,
    isError: false,
    data: {
      data: {
        entry: {
          id: "e1",
          action: "lead.update",
          created_at: "2026-03-25T15:00:00Z",
          metadata: {},
          request_id: "req-1",
          bypassed_rls: false,
        },
        actor: null,
        tenant: null,
      },
    },
  }),
}));

function em(idioma: string, no: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <IdiomaProvider locale={idioma}>{no}</IdiomaProvider>
    </QueryClientProvider>,
  );
}

const en = (texto: string) => traduzir(texto, "en");

describe("texto montado na hora (item 5)", () => {
  it("o tempo relativo do material sai em inglês", () => {
    const source = {
      id: "s1",
      name: "FAQ",
      source_type: "faq",
      status: "indexed",
      chunks_count: 0,
      last_indexed_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      last_index_error: null,
    } as never;
    const { container } = em(
      "en",
      <KnowledgeSourceCard source={source} usadoPor={[]} onReindex={() => {}} onArquivar={() => {}} onMudou={() => {}} />,
    );
    expect(container.textContent).toContain("5 min ago");
    expect(container.textContent).not.toContain("há 5 min");
  });
});

describe("texto escrito direto (item 48)", () => {
  it("o bloco de lacunas da Evolução sai em inglês", () => {
    const gaps = {
      unmapped_agent_steps: [{ pipeline_name: "Sales", steps: ["won"] }],
      knowledge_empty: 2,
      knowledge_near_misses: 1,
      router_no_match: 1,
      router_failed: 3,
      pipelines_evaluated: 1,
    } as never;
    const { container } = em("en", <EvolutionGaps gaps={gaps} buscas={1} decisoes={1} />);
    expect(container.textContent).toContain("Sales");
    expect(container.textContent).not.toMatch(/No funil|\bperguntas?\b|\bconversas?\b|Abrir|Escolher|exceção|\bGanho\b/);
  });

  it("a mensagem de exemplo do ensaio nasce no idioma da pessoa", () => {
    em("en", <TestarClient nome="Ana" agenteId="ag-1" versaoId="v-1" />);
    const campo = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(campo.value).toMatch(/^Hi/);
  });

  it("o texto inicial dos blocos nasce no idioma de quem cria", () => {
    expect(configPadraoDaAcao("inbound_after_silence", en)).toEqual({
      mode: "text",
      body: "Set up this message.",
    });
    expect(NODE_VISUALS.internal_task.defaultConfig(en)).toMatchObject({
      titulo: "Call {{contact.name}}",
    });
    // Sem idioma, o português de sempre.
    expect(configPadraoDaAcao("inbound_after_silence")).toEqual({
      mode: "text",
      body: "Configure esta mensagem.",
    });
  });

  it("o erro do bloco Repetir sai em inglês", () => {
    em("en", <RepeatForm config={{ max_count: 3 }} onChange={() => {}} />);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "99" } });
    expect(screen.queryByText("Informe um número de 1 a 20.")).toBeNull();
    expect(screen.getByText("Enter a number from 1 to 20.")).toBeInTheDocument();
  });
});

describe("rótulos do /admin (itens 458, 459 e 462)", () => {
  it("quem usa em português não lê rótulo fixo em inglês na auditoria", () => {
    const { container } = em("pt-BR", <AuditDetailClient entryId="e1" />);
    expect(container.textContent).toContain("ID da requisição");
    expect(container.textContent).not.toMatch(/Request ID|Bypassed RLS|Resource Type|Actor IP|User Agent/);
  });

  it("a data segue o idioma da pessoa", () => {
    const { container } = em("en", <AuditDetailClient entryId="e1" />);
    expect(container.textContent).toContain("03/25/2026");
  });
});

describe("número no formato do idioma da pessoa (F)", () => {
  it("o contador de tokens usa vírgula de milhar em inglês", async () => {
    const { container } = em("en", <TokenCounter text={"a b ".repeat(900)} contextWindow={200000} />);
    await vi.waitFor(() => expect(container.textContent).toContain("200,000"));
    expect(container.textContent).not.toContain("200.000");
  });

  it.each(["pt-BR", "en", "es"])("o formato do dinheiro segue a moeda, não o idioma (%s)", (idioma) => {
    const base = {
      venda_id: null,
      pipeline_id: "p1",
      title: "Pacote",
      value_cents: 172900,
      recurring_value_cents: null,
      recurring_period: null,
      recurring_months: null,
      closed_at: "2026-05-10T12:00:00Z",
      campos: [],
    };
    const { getAllByTestId } = em(
      idioma,
      <UltimasCompras
        compras={[
          { ...base, id: "l1", lead_id: "l1", currency: "BRL" },
          { ...base, id: "l2", lead_id: "l2", currency: "USD" },
        ]}
      />,
    );
    const valores = getAllByTestId("compra-valor").map((el) => el.textContent?.replace(/\s/g, " "));
    expect(valores).toEqual(["R$ 1.729,00", "$1,729.00"]);
  });
});
