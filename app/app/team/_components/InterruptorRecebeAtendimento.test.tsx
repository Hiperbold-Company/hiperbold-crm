/** O interruptor "Recebe atendimento" e o campo Capacidade da Equipe (migration 1322). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import { apiClient } from "@/lib/api/client";
import { toast } from "sonner";

import { AttendantsClient } from "./AttendantsClient";
import { PessoasDaEquipeClient } from "./PessoasDaEquipeClient";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const ANA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const IMPACTO = {
  conversas_abertas: 2, negocios_abertos: 1, ultima_pessoa: true, canais_sem_ninguem: ["Vendas"],
  canais_de_destino: ["Suporte"], tipos_de_agenda: ["Consulta", "Reunião"],
};

function servidor(recebe: boolean, agencia = false) {
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url.endsWith("/recebe-atendimento")) return { data: IMPACTO };
    if (url === "/api/v1/team") {
      return {
        data: [{
          user_id: ANA, role: "admin", invited_at: null, accepted_at: "2026-01-01T00:00:00Z", revoked_at: null,
          created_at: "2026-01-01T00:00:00Z", membro_da_agencia: agencia, recebe_atendimento: recebe,
          email: "ana@example.com", full_name: "Ana", last_sign_in_at: null,
        }],
      };
    }
    if (url === "/api/v1/attendants/availability") {
      return {
        data: [{
          user_id: ANA, role: "admin", name: "Ana", email: "ana@example.com", is_available: true, capacity: 7,
          schedule: { timezone: "America/Sao_Paulo", windows: [] }, updated_at: null, current_load: 0,
          recebe_atendimento: recebe, last_heartbeat_at: null, present: false, sector_ids: [],
        }],
      };
    }
    if (url === "/api/v1/settings/routing") return { data: { mode: "manual", max_retries: 3, backoff_seconds: 30 } };
    return { data: [] };
  });
  vi.mocked(apiClient.patch).mockResolvedValue({ data: {} } as never);
}

const montar = (tela: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{tela}</QueryClientProvider>,
  );
const TELAS = {
  "tela de atendimento": <AttendantsClient canManage setoresLigado={false} />,
  "tela Pessoas": (
    <PessoasDaEquipeClient currentUserId="outra" canManage podeMarcarAusencia setoresLigado={false} limiteDoPlano={null} />
  ),
};

beforeEach(() => vi.clearAllMocks());

describe.each(Object.entries(TELAS))("%s", (_nome, tela) => {
  it("desligar avisa o que fica aberto, a última pessoa e o número sem ninguém, e só grava ao confirmar", async () => {
    servidor(true);
    montar(tela);
    await userEvent.click(await screen.findByTestId(`recebe-atendimento-${ANA}`));
    const aviso = await screen.findByTestId("impacto-de-desligar");
    await waitFor(() => expect(aviso).toHaveTextContent("2 conversas, 1 negócio"));
    expect(aviso).toHaveTextContent("Eles continuam como estão");
    expect(aviso).toHaveTextContent("última pessoa que recebe atendimento");
    expect(aviso).toHaveTextContent("Vendas");
    expect(aviso).toHaveTextContent("destino padrão das conversas de: Suporte");
    expect(aviso).toHaveTextContent("Atende na agenda: Consulta, Reunião");
    expect(apiClient.patch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("confirmar-desligar-atendimento"));
    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith(`/api/v1/team/${ANA}/recebe-atendimento`, { recebe_atendimento: false }),
    );
  });

  it("ligar grava direto", async () => {
    servidor(false);
    montar(tela);
    await userEvent.click(await screen.findByTestId(`recebe-atendimento-${ANA}`));
    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith(`/api/v1/team/${ANA}/recebe-atendimento`, { recebe_atendimento: true }),
    );
  });

  it.each(["0", "-3", "1001", ""])("Capacidade %j não salva, avisa e volta ao valor guardado", async (valor) => {
    servidor(true);
    montar(tela);
    const campo = await screen.findByLabelText(/Capacidade de/);
    fireEvent.change(campo, { target: { value: valor } });
    fireEvent.blur(campo);
    expect(campo).toHaveValue(7);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Recebe atendimento"));
    expect(apiClient.patch).not.toHaveBeenCalled();
  });

  it("Capacidade válida salva sem aviso", async () => {
    servidor(true);
    montar(tela);
    const campo = await screen.findByLabelText(/Capacidade de/);
    fireEvent.change(campo, { target: { value: "9" } });
    fireEvent.blur(campo);
    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith(`/api/v1/attendants/availability/${ANA}`, { capacity: 9 }),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
});

it("desligada, na tela de atendimento: capacidade, horário e Disponível ficam inativos e a linha explica", async () => {
  servidor(false);
  montar(TELAS["tela de atendimento"]);
  expect(await screen.findByLabelText("Capacidade de Ana")).toBeDisabled();
  expect(screen.getByLabelText("Editar horário de Ana")).toBeDisabled();
  const disponivel = screen.getByLabelText("Disponibilidade de Ana");
  expect(disponivel).toBeDisabled();
  expect(disponivel).not.toBeChecked();
  expect(screen.getByText(/não valem enquanto “Recebe atendimento” estiver desligado/)).toBeInTheDocument();
});

it("na tela Pessoas, a linha do membro da agência só libera o interruptor", async () => {
  servidor(false, true);
  montar(TELAS["tela Pessoas"]);
  expect(await screen.findByTestId(`recebe-atendimento-${ANA}`)).toBeEnabled();
  expect(screen.queryByLabelText(/Papel de/)).toBeNull();
  expect(screen.queryByLabelText(/Capacidade de/)).toBeNull();
});
