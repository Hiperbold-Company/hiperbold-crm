/**
 * A assinatura do ChatGPT (#1639) só aparece no seletor de provedor do editor
 * do agente com o módulo `login_codex` ligado; no passo "O cérebro dele" do
 * onboarding, que pede chave colada, ela não aparece nunca.
 *
 * Quem decide é o SERVIDOR (`idsDosProvedoresOferecidos`), e a tela só desenha
 * a lista que recebe. Sem a lista, a tela fica sem a assinatura (falha fechada).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/ai/agents/new",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/app/actions/onboarding/chaveDaIa", () => ({ salvarChaveDaIa: vi.fn() }));

import { AgentForm, provedorInicial } from "@/app/app/ai/agents/[id]/_components/AgentForm";
import { InteligenciaDele } from "@/app/onboarding/setup-ai/_inteligencia";
import { IDS_DE_PROVEDOR, PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";

const ROTULO = "OpenAI pela assinatura (ChatGPT)";
const COM_ELA: readonly string[] = IDS_DE_PROVEDOR;
const SEM_ELA: readonly string[] = IDS_DE_PROVEDOR.filter((id) => id !== PROVEDOR_POR_ASSINATURA);

// Regra Hiperbold: o campo só oferece a chave do plano (OpenRouter) e os provedores que a empresa
// CONECTOU (credencial ativa e validada). Para medir o portão do módulo, a empresa tem as duas.
const CONECTADAS = [
  { id: "cred-anthropic", provider: "anthropic", label: "a", is_active: true, validated_at: "2026-09-02T00:00:00Z", created_at: "2026-09-02T00:00:00Z" },
  { id: "cred-assinatura", provider: PROVEDOR_POR_ASSINATURA, label: "b", is_active: true, validated_at: "2026-09-02T00:00:00Z", created_at: "2026-09-02T00:00:00Z" },
];

/**
 * O seletor de empresa de IA mora no modo AVANÇADO (agente novo abre no simples,
 * oficial 1.132): abre-o como a pessoa faria, pelo botão do cabeçalho — não pelo
 * do aviso de erro, que tem o mesmo nome e não é preferência.
 */
function abrirOAvancado(raiz: HTMLElement = document.body) {
  const botao = within(raiz)
    .getAllByRole("button", { name: "Abrir configurações avançadas" })
    .find((b) => !b.closest('[data-testid="erro-em-campo-avancado"]'));
  if (!botao) throw new Error("o botão de abrir o modo avançado não está na tela");
  fireEvent.click(botao);
}

async function opcoesDoEditor(provedoresOferecidos?: readonly string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={qc}>
      <AgentForm
        mode="create"
        credentials={CONECTADAS as never}
        channelSessions={[] as never}
        provedoresOferecidos={provedoresOferecidos}
      />
    </QueryClientProvider>,
  );
  abrirOAvancado(container);
  const user = userEvent.setup();
  await user.click(container.querySelector("#provider") as HTMLElement);
  const lista = await screen.findByRole("listbox");
  return within(lista)
    .getAllByRole("option")
    .map((o) => o.textContent);
}

function opcoesDoOnboarding() {
  const { container } = render(
    <InteligenciaDele
      inicial={{ origem: "nenhuma", provedor: "anthropic", rotulo: "Anthropic (Claude)", final: null }}
    />,
  );
  const select = container.querySelector("#provedor_da_ia") as HTMLSelectElement;
  return Array.from(select.options).map((o) => o.textContent);
}

describe("editor do agente", () => {
  // O botão do cabeçalho grava a preferência no navegador: limpa entre casos.
  beforeEach(() => window.localStorage.clear());

  it("módulo desligado: a assinatura não é oferecida, os outros sim", async () => {
    const opcoes = await opcoesDoEditor(SEM_ELA);
    expect(opcoes).not.toContain(ROTULO);
    expect(opcoes).toContain("Anthropic (Claude)");
  });

  it("sem a lista do servidor: falha fechada, sem a assinatura", async () => {
    expect(await opcoesDoEditor(undefined)).not.toContain(ROTULO);
  });

  it("módulo ligado: a assinatura aparece, como antes", async () => {
    expect(await opcoesDoEditor(COM_ELA)).toContain(ROTULO);
  });

  it("o agente novo não herda a assinatura como padrão com o módulo desligado", () => {
    expect(provedorInicial(PROVEDOR_POR_ASSINATURA, SEM_ELA)).toBe("anthropic");
    expect(provedorInicial(PROVEDOR_POR_ASSINATURA)).toBe("anthropic");
    expect(provedorInicial(PROVEDOR_POR_ASSINATURA, COM_ELA)).toBe(PROVEDOR_POR_ASSINATURA);
  });
});

// O passo pede uma chave COLADA, e a assinatura não se cola: ela se conecta pelo
// login em Credenciais. Por isso ela não é oferecida aqui nem com o módulo ligado.
describe("onboarding — o cérebro dele", () => {
  it("a assinatura nunca é oferecida no campo de colar chave; os outros sim", () => {
    const opcoes = opcoesDoOnboarding();
    expect(opcoes).not.toContain(ROTULO);
    expect(opcoes).toContain("Anthropic (Claude)");
  });
});
