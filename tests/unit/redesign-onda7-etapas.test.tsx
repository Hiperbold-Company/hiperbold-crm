/**
 * ONDA 7 DO REDESIGN — Configurações › Etapas do funil no v49.
 *
 * Retratos da chave DESLIGADA, escritos ANTES da onda 7 contra o código de
 * sempre (BASE `design/onda7-etapas`). Com a chave desligada, o HTML tem de
 * ser o mesmo, byte a byte. Com ela ligada, a tela tem as peças do protótipo
 * (`EtapasDoFunil.dc.html`) e nada do que a tela fazia se perde.
 *
 * Só a fronteira é dublada: a API (`apiClient`), a server action, o toast e o
 * roteador. As seções de etapas e de mapeamento rodam de verdade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/settings/tenant/pipelines",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/app/actions/settings/updatePipelineConfig", () => ({
  updatePipelineConfig: vi.fn(async () => ({ ok: true })),
}));

// Polyfills que o Radix Select exige e o jsdom não tem.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

import { apiClient } from "@/lib/api/client";
import { PipelinesClient, type EtapaDoFunil as EtapaDaPagina, type PipelineRow } from "@/app/app/settings/tenant/pipelines/_client";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const VENDAS = "11111111-1111-4111-8111-111111111111";
const TURMAS = "22222222-2222-4222-8222-222222222222";

const FUNIS: PipelineRow[] = [
  {
    id: VENDAS,
    name: "Vendas",
    slug: "vendas",
    vocabulary: { lead: "Contato", deal: "Negócio", won: "Ganho", lost: "Perdido" },
    settings: {},
    is_default: true,
  },
  {
    id: TURMAS,
    name: "Turmas",
    slug: "turmas",
    vocabulary: { lead: "Aluno", deal: "Matrícula", won: "Matriculado", lost: "Desistiu" },
    settings: {},
    is_default: false,
  },
];

const ETAPAS_API: Record<string, Array<Record<string, unknown>>> = {
  [VENDAS]: [
    { id: "v1", name: "Novo contato", is_won: false, is_lost: false, color: "#0139b0", win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "v2", name: "Em conversa", is_won: false, is_lost: false, color: "#2f7d6d", win_probability: 30, avisar_na_central: true, expected_duration_hours: 48, fluxos: [] },
    { id: "v3", name: "Fechado", is_won: true, is_lost: false, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "v4", name: "Perdido", is_won: false, is_lost: true, color: "#a94a3c", win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
  ],
  [TURMAS]: [
    { id: "t1", name: "Interessado", is_won: false, is_lost: false, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "t2", name: "Matriculado", is_won: true, is_lost: false, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "t3", name: "Desistiu", is_won: false, is_lost: true, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
  ],
};

const MAPA_VAZIO = { new: null, contacted: null, qualifying: null, qualified: null, negotiating: null, won: null, lost: null };

function etapasDaPagina(): Record<string, EtapaDaPagina[]> {
  return Object.fromEntries(
    Object.entries(ETAPAS_API).map(([id, lista]) => [
      id,
      lista.map((e) => ({ id: e.id as string, name: e.name as string, is_archived: false, is_won: e.is_won as boolean, is_lost: e.is_lost as boolean })),
    ]),
  );
}

function montar({ ligado, admin = true }: { ligado: boolean; admin?: boolean }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const arvore = (filhos: ReactNode) =>
    ligado ? <ProvedorDoRedesign ligado>{filhos}</ProvedorDoRedesign> : <>{filhos}</>;
  return render(
    <QueryClientProvider client={qc}>
      {arvore(
        <PipelinesClient
          pipelines={FUNIS}
          etapas={etapasDaPagina()}
          podeEditarConfig={admin}
          podeDuplicar={admin}
          comandaDisponivel={false}
        />,
      )}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.location.hash = "";
  vi.mocked(apiClient.get).mockImplementation(async (rota: string) => {
    const id = Object.keys(ETAPAS_API).find((k) => String(rota).includes(k)) ?? VENDAS;
    return { data: { etapas: ETAPAS_API[id], mapeamento: { ...MAPA_VAZIO, won: id === VENDAS ? "v3" : null } } };
  });
  vi.mocked(apiClient.patch).mockResolvedValue({ data: { etapas: [] } });
});
afterEach(cleanup);

/** Abre os dois funis do acordeão (desligada) e espera as etapas carregarem. */
async function abrirTudoDesligado() {
  fireEvent.click(screen.getByTestId("alternar-todos-os-funis"));
  await waitFor(() => expect(screen.getByTestId(`etapas-${VENDAS}`)).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId(`etapas-${TURMAS}`)).toBeTruthy());
  await waitFor(() => expect(screen.queryAllByTestId("etapas-carregando")).toHaveLength(0));
}

describe("onda 7 — Etapas do funil, retrato da chave DESLIGADA", () => {
  it("admin, dois funis abertos e o editor do primeiro aberto", async () => {
    const { container } = montar({ ligado: false });
    await abrirTudoDesligado();
    fireEvent.click(screen.getByTestId(`abrir-editor-${VENDAS}`));
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("gerente (sem vocabulário), dois funis abertos", async () => {
    const { container } = montar({ ligado: false, admin: false });
    await abrirTudoDesligado();
    expect(container.innerHTML).toMatchSnapshot();
  });
});
