/**
 * DISTRIBUIÇÃO DE ATENDIMENTO NA ONDA 7 — igual ao protótipo v49 (Main.dc.html): "Nesta página"
 * com as âncoras, "Como distribuir" num seletor compacto e campos em linha (rótulo à esquerda,
 * campo à direita). Desligado, o formulário de sempre (três opções de rádio, sem âncoras nem ids).
 *
 * Falta dado/peça: o link "Como funciona" do topo (a tela de hoje não tem). O que o formulário
 * grava não muda: o seletor usa o mesmo estado dos rádios e o mesmo PATCH. A página e o
 * formulário rodam de verdade; só auth e leituras de banco são substituídas. NÃO prova a
 * aparência: jsdom não pinta.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false }));
const api = vi.hoisted(() => ({ patch: vi.fn(async () => ({})) }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR", is_platform_admin: false }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: "admin" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings: {} } }) }) }) }),
  }),
}));
vi.mock("@/lib/routing/channel-policies", () => ({ loadChannelRoutingSettings: async () => [] }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch: api.patch } }));
vi.mock("@/app/app/settings/atendimento/_channels-form", () => ({ ChannelRoutingForm: () => null }));
vi.mock("@/app/app/settings/atendimento/_assinatura-form", () => ({ AssinaturaForm: () => null }));
vi.mock("@/app/app/settings/atendimento/_transcreverAudios", () => ({ TranscreverAudios: () => null }));
vi.mock("@/app/app/settings/atendimento/_nomeInformado", () => ({ NomeInformado: () => null }));
vi.mock("@/app/app/settings/atendimento/_telefoneDeFichaVazia", () => ({ TelefoneDeFichaVazia: () => null }));
vi.mock("@/app/app/settings/atendimento/_clientePelaVenda", () => ({ ClientePelaVenda: () => null }));

import AtendimentoSettingsPage from "@/app/app/settings/atendimento/page";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

async function montar(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await AtendimentoSettingsPage();
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={ligado}>
        {ligado ? <div data-redesign="ligado">{ui}</div> : ui}
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.patch.mockClear();
});
afterEach(cleanup);

describe("Distribuição de atendimento — onda 7", () => {
  it("desligado: o formulário de sempre (rádios, sem âncoras, sem ids nem marcas)", async () => {
    const { container } = await montar(false);
    expect(screen.getAllByRole("radio").length).toBeGreaterThanOrEqual(6);
    expect(screen.queryByRole("navigation", { name: "Nesta página" })).toBeNull();
    expect(container.querySelector("[id^='sec-']")).toBeNull();
    expect(container.querySelector("[data-rd-ajustes='linha'],[data-rd-ajustes='ancoras'],[data-rd-faixa]")).toBeNull();
    expect(screen.queryByLabelText("Como distribuir")).toBeNull();
    expect(screen.getByText(/Quem recebe cada cliente novo, e o que cada atendente enxerga/)).toBeTruthy();
  });

  it("ligado: 'Nesta página' com as 4 âncoras, cada uma apontando para uma seção que existe", async () => {
    const { container } = await montar(true);
    const nav = screen.getByRole("navigation", { name: "Nesta página" });
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((a) => a.textContent)).toEqual([
      "Quem recebe",
      "O que cada um vê",
      "Volta da IA",
      "Dono da conversa",
    ]);
    for (const a of links) {
      const alvo = a.getAttribute("href")!.slice(1);
      expect(container.querySelector(`section#${alvo}, [id="${alvo}"]`)).toBeTruthy();
    }
    expect(screen.getByText("Como as conversas chegam à equipe e quando a IA volta a atender.")).toBeTruthy();
  });

  it("ligado: 'Como distribuir' é um seletor com os 3 modos e grava pelo mesmo PATCH", async () => {
    await montar(true);
    const seletor = screen.getByLabelText("Como distribuir") as HTMLSelectElement;
    expect(Array.from(seletor.options).map((o) => o.value)).toEqual(["manual", "round_robin", "load"]);
    expect(screen.queryByTestId("opcao-modo-manual")).toBeNull();
    fireEvent.change(seletor, { target: { value: "round_robin" } });
    // rodízio mostra as tentativas e a espera, agora em linha
    expect(screen.getByLabelText("Tentativas antes de desistir").closest("[data-rd-ajustes='linha']")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const [url, corpo] = api.patch.mock.calls[0] as unknown as [string, { mode: string }];
    expect(url).toBe("/api/v1/settings/routing");
    expect(corpo.mode).toBe("round_robin");
  });

  it("ligado: as opções de visibilidade seguem como rádios (nada se perde)", async () => {
    await montar(true);
    expect(screen.getByTestId("opcao-visibilidade-all")).toBeTruthy();
    expect(screen.getByTestId("opcao-visibilidade-own")).toBeTruthy();
    expect(screen.getByTestId("devolver-sozinho")).toBeTruthy();
  });

  it("ligado: 'conexão ao abrir' também é seletor compacto; a seção 'Dono da conversa' começa em 'A conversa fica com quem atendeu'; sem faixa branca", async () => {
    const { container } = await montar(true);
    const seletor = screen.getByLabelText("Conexão ao abrir a conversa") as HTMLSelectElement;
    expect(seletor.options.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId(/^opcao-conexao-ao-abrir-/)).toBeNull();
    expect(container.querySelector("#sec-conversa")?.getAttribute("data-testid")).toBe("conversa-fica-com-quem-atendeu");
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
  });
});
