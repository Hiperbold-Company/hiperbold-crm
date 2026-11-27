/**
 * CHAVE DE IA PRÓPRIA NA ONDA 7 — igual ao protótipo v49 (ChaveIAPropria.dc.html): um cartão por
 * provedor (Anthropic, OpenAI, Google) com selo "Chave salva"/"Sem chave". Desligado, a lista de
 * sempre. O cabeçalho (selo "Avançado", faixa de aviso) é da página de servidor e não entra aqui.
 *
 * Falta rota: "Onde cada chave é usada" (escolha de provedor por finalidade) — a escolha existe
 * por agente e no Jev, não por organização. Nada é inventado.
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/app/ai/credentials/_actions", () => ({ refreshCredentialsView: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { CredentialsList } from "@/app/app/ai/credentials/_components/CredentialsList";
import type { CredentialRow } from "@/hooks/ai/useCredentials";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const ANTHROPIC: CredentialRow = {
  id: "c1",
  organization_id: "o1",
  provider: "anthropic",
  label: "Minha chave Anthropic",
  api_key_last4: "9f2a",
  validated_at: "2026-11-20T12:00:00.000Z",
  validation_error: null,
  models_available: ["claude-sonnet-4-6"],
  is_active: true,
  created_by: null,
  created_at: "2026-11-20T12:00:00.000Z",
  updated_at: "2026-11-20T12:00:00.000Z",
};

function montar(ligado: boolean, linhas: CredentialRow[]) {
  api.get.mockResolvedValue({ data: linhas });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = (
    <QueryClientProvider client={qc}>
      <CredentialsList initialData={linhas} canWrite usageMap={{}} />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

afterEach(cleanup);

describe("Chave de IA própria — onda 7", () => {
  it("desligado: sem chave nenhuma, o estado vazio de sempre e nenhuma marca do redesign", () => {
    const { container } = montar(false, []);
    expect(screen.getByText("Nenhuma chave própria cadastrada")).toBeTruthy();
    expect(container.querySelector("[data-rd-ia]")).toBeNull();
  });

  it("ligado, sem chave: três cartões de provedor, cada um 'Sem chave' com 'Adicionar chave'", () => {
    const { container } = montar(true, []);
    expect(screen.queryByText("Nenhuma chave própria cadastrada")).toBeNull();
    for (const id of ["anthropic", "openai", "google"]) {
      const cartao = within(screen.getByTestId(`provedor-${id}`));
      expect(cartao.getByText("Sem chave")).toBeTruthy();
      expect(cartao.getByText("Adicionar chave")).toBeTruthy();
    }
    expect(container.querySelectorAll("[data-rd-ia='provedor-cartao']").length).toBe(3);
    // O cadastro de qualquer outro provedor segue pelo botão de sempre.
    expect(screen.getByText("Adicionar credencial")).toBeTruthy();
  });

  it("ligado, com chave: o cartão do provedor mostra 'Chave salva' e a credencial dentro", () => {
    montar(true, [ANTHROPIC]);
    const cartao = within(screen.getByTestId("provedor-anthropic"));
    expect(cartao.getByText("Chave salva")).toBeTruthy();
    expect(cartao.getByText("Minha chave Anthropic")).toBeTruthy();
    expect(cartao.queryByText("Adicionar chave")).toBeNull();
    expect(within(screen.getByTestId("provedor-openai")).getByText("Sem chave")).toBeTruthy();
  });
});
