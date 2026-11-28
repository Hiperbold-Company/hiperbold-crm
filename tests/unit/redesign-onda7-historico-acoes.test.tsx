/**
 * HISTÓRICO DE AÇÕES NA ONDA 7 — igual ao protótipo v49 (HistoricoAcoes.dc.html):
 * números no cabeçalho, só busca + pílulas na faixa de filtros, avatar e nome
 * em "Quem". Datas e tipo de recurso seguem alcançáveis em "Mais filtros".
 *
 * Fora, por falta de dado: frases em português para a ação (o registro guarda
 * só o código, ex. `lead.created`, e não há tabela de frases), pílula "IA" e
 * "Ações nos últimos 7 dias" (só se conhece o que foi carregado).
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: apiGet } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { AuditClient } from "@/app/app/audit/_client";

const linha = (id: string, extra: Record<string, unknown>) => ({
  id,
  created_at: "2026-11-24T19:07:00Z",
  actor_user_id: null,
  actor_api_token_id: null,
  acting_as_platform_admin: false,
  action: "lead.created",
  resource_type: "lead",
  resource_id: "abcdef1234",
  request_id: null,
  metadata: null,
  actor_ip: null,
  actor_user_agent: null,
  ...extra,
});

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/team/assignable"))
      return { data: [{ user_id: "u-rosana", role: "admin", full_name: "Rosana Silva" }] };
    return {
      data: [
        linha("1", { actor_user_id: "u-rosana", action: "lead.moved" }),
        linha("2", { actor_user_id: "u-rosana" }),
        linha("3", {}),
      ],
      meta: { has_more: false },
    };
  });
});
afterEach(cleanup);

function montar(ligado: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = (
    <QueryClientProvider client={qc}>
      <AuditClient />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

describe("Histórico de ações — onda 7", () => {
  it("desligado: a tela de sempre (cartão de filtros e tabela, sem avatar nem pílulas)", async () => {
    montar(false);
    await screen.findByText("lead.moved");
    expect(screen.getByText("Ação contém")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Pessoas/ })).toBeNull();
    expect(document.querySelector("[data-rd-avatar]")).toBeNull();
    expect(apiGet.mock.calls.some(([u]) => String(u).startsWith("/api/v1/team/assignable"))).toBe(false);
  });

  it("ligado: números no cabeçalho, busca e pílulas, avatar e nome em 'Quem'", async () => {
    montar(true);
    await screen.findByText("lead.moved");
    expect(document.querySelector('[data-rd-lista="resumo-compacto"]')).toBeTruthy();
    expect(screen.getByText("Ações carregadas")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Todos\s*3/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Pessoas\s*2/ })).toBeTruthy();
    expect(screen.getByText("3 de 3 ações")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("Rosana Silva").length).toBe(2));
    expect(document.querySelectorAll('[data-rd-avatar="iniciais"]').length).toBe(3);
    expect(screen.getAllByText("RS").length).toBe(2);
    expect(screen.getByText("Sistema", { selector: "span.font-semibold" })).toBeTruthy();
    expect(document.querySelector('[data-rd-faixa="lista"]')).toBeTruthy();
  });

  it("ligado: datas e tipo de recurso ficam recolhidos em 'Mais filtros', e a busca acha pelo nome", async () => {
    montar(true);
    await screen.findByText("lead.moved");
    const mais = document.querySelector('details[data-rd-audit="mais-filtros"]') as HTMLDetailsElement;
    expect(mais.open).toBe(false);
    expect(mais.querySelector("#audit-de")).toBeTruthy();
    expect(mais.querySelector("#audit-recurso")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("Rosana Silva").length).toBe(2));
    fireEvent.change(screen.getByPlaceholderText("Buscar por ação, recurso ou quem fez"), {
      target: { value: "rosana" },
    });
    expect(screen.getByText("2 de 3 ações")).toBeTruthy();
  });
});
