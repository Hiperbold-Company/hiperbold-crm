/**
 * MEU PLANO NA ONDA 7 — igual ao protótipo v49 (MeuPlano.dc.html): título "Meu plano", cartão
 * "Plano atual" (nome, estado, renovação), "Uso do plano" em 4 barras (âmbar acima de 80%),
 * "Comparar planos" e o restante do que a tela mostra recolhido. Desligado, a tela de sempre.
 *
 * Falta dado: o preço do plano (esta tela não lê o preço) e a grade de planos por ciclo (mora em
 * `/app/settings/plano/assinar`, que "Ver planos" abre).
 *
 * A página (servidor) roda de verdade; só as leituras de banco/auth são substituídas. NÃO prova a
 * aparência: jsdom não pinta.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import type * as EstadoDaAssinatura from "@/lib/billing/assinatura/estado-da-assinatura";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false }));
const asaas = vi.hoisted(() => ({ compra: true }));
/** O contrato e o prazo extra que os casos da assinatura suspensa trocam. */
const cobranca = vi.hoisted(() => ({
  status: "ativa",
  comPeriodo: true,
  carenciaAte: null as string | null,
  emCarencia: false,
  modoLeitura: false,
}));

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
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: "admin" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const LIMITES = {
  funis: null,
  etapas_por_funil: null,
  membros: 15,
  conexoes: 10,
  integracoes_webhook: null,
  leads: null,
  agentes_ia: 3,
  automacoes: 20,
  mcp_req_min: null,
  acesso_api: null,
  automacao_comentario_instagram: null,
  fonte_dados_req_min: null,
  tokens_ia_mes: null,
};
vi.mock("@/lib/billing/planos/uso-da-organizacao", () => ({
  usoDaOrganizacao: async () => ({
    leituraFalhou: false,
    uso: {
      funis: 2,
      etapas_por_funil: 5,
      leads: 40,
      membros: 6,
      conexoes: 9,
      integracoes_webhook: 1,
      agentes_ia: 2,
      automacoes: 14,
      tokens_ia_mes: null,
    },
  }),
}));
vi.mock("@/lib/billing/planos/plano-da-organizacao", () => ({
  planoDaOrganizacao: async () => ({
    leituraFalhou: false,
    plano: { code: "max", name: "Max", version: 1 },
    contrato: { status: "ativa", cycle: "anual" },
    limites: LIMITES,
  }),
}));
vi.mock("@/lib/billing/planos/estado-do-bloqueio", () => ({
  estadoDoBloqueio: async () => ({
    vale: false,
    emCarencia: cobranca.emCarencia,
    carenciaAte: cobranca.carenciaAte,
    itensNoTeto: [],
    leituraFalhou: false,
  }),
}));
vi.mock("@/lib/billing/assinatura/estado-da-assinatura", async (original) => ({
  ...(await original<typeof EstadoDaAssinatura>()),
  estadoDaAssinatura: async () => ({
    leituraFalhou: false,
    modoLeituraValendo: cobranca.modoLeitura,
    contrato: {
      status: cobranca.status,
      cycle: cobranca.comPeriodo ? "anual" : null,
      currentPeriodStart: "2026-06-12T03:00:00.000Z",
      currentPeriodEnd: cobranca.comPeriodo ? "2026-12-13T02:59:59.000Z" : null,
      cancelAtPeriodEnd: false,
      dataPrevistaDaSuspensao: null,
    },
  }),
}));
vi.mock("@/lib/billing/tokens/saldo-da-organizacao", () => ({
  saldoDaOrganizacao: async () => ({ status: "leitura_falhou" }),
}));
vi.mock("@/lib/billing/tokens/extrato-do-ciclo", () => ({
  extratoDoCiclo: async () => ({ status: "leitura_falhou" }),
}));
vi.mock("@/lib/billing/tokens/estimativa-de-respostas", () => ({
  estimativaDeRespostas: async () => ({ status: "leitura_falhou" }),
}));
vi.mock("@/lib/billing/asaas/leitura", () => ({
  estadoDasChavesAsaas: async () => ({
    habilitado: asaas.compra,
    erroConfiguracao: null,
    ambiente: "sandbox",
    compraPeloCliente: asaas.compra,
  }),
  asaasDaOrganizacao: async () => ({ leituraFalhou: false, assinatura: null, pedidos: [] }),
}));

import PlanoEUsoPage from "@/app/app/settings/plano/page";

async function montar(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await PlanoEUsoPage();
  return render(ligado ? <div data-redesign="ligado">{ui}</div> : ui);
}

beforeEach(() => {
  asaas.compra = true;
  Object.assign(cobranca, {
    status: "ativa",
    comPeriodo: true,
    carenciaAte: null,
    emCarencia: false,
    modoLeitura: false,
  });
});
afterEach(cleanup);

describe("Meu plano — onda 7", () => {
  it("desligado: a tela de sempre (título longo, 'Plano: Max', sem as peças novas)", async () => {
    const { container } = await montar(false);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Meu plano e consumo de IA");
    expect(screen.getByText("Max")).toBeTruthy();
    expect(container.querySelector("[data-rd-ajustes]")).toBeNull();
    expect(container.querySelector("details")).toBeNull();
    expect(screen.getByText("O que o plano inclui")).toBeTruthy();
    expect(screen.getByText("Tokens de IA")).toBeTruthy();
  });

  it("ligado: título 'Meu plano' e cartão Plano atual com nome, estado e renovação", async () => {
    const { container } = await montar(true);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Meu plano");
    expect(screen.getByText("O plano que você assina, quanto já usou e como pagar.")).toBeTruthy();
    const cartao = container.querySelector('[data-rd-ajustes="plano-atual"]') as HTMLElement;
    expect(within(cartao).getByText("Plano atual")).toBeTruthy();
    expect(within(cartao).getByText("Max")).toBeTruthy();
    expect(within(cartao).getByText("Em dia")).toBeTruthy();
    expect(cartao.textContent).toMatch(/renova em \d{2}\/\d{2}\/2026/);
    // o preço não existe nos dados da tela: nada de "R$" inventado
    expect(cartao.textContent).not.toMatch(/R\$/);
  });

  it("ligado: 'Uso do plano' tem as 4 barras da grade, âmbar acima de 80%", async () => {
    const { container } = await montar(true);
    const uso = container.querySelector('[data-rd-ajustes="uso-do-plano"]') as HTMLElement;
    const barras = within(uso).getAllByRole("progressbar");
    expect(barras.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Agentes de IA",
      "Automações",
      "Pessoas",
      "Conexões",
    ]);
    expect(within(uso).getByText("2 de 3")).toBeTruthy();
    expect(within(uso).getByText("14 de 20")).toBeTruthy();
    expect(within(uso).getByText("6 de 15")).toBeTruthy();
    expect(within(uso).getByText("9 de 10")).toBeTruthy();
    // 9/10 = 90% (âmbar, com aviso); 14/20 = 70% (marca)
    expect(barras[3]!.firstElementChild?.className).toMatch(/bg-warning/);
    expect(barras[1]!.firstElementChild?.className).toMatch(/bg-accent/);
    expect(within(uso).getByText("Perto do limite do plano.")).toBeTruthy();
    expect(within(uso).getAllByText(/Perto do limite|No limite/)).toHaveLength(1);
  });

  it("ligado: 'Comparar planos' leva à tela de assinatura, só para quem pode comprar", async () => {
    await montar(true);
    const secao = screen.getByRole("region", { name: "Comparar planos" });
    expect(within(secao).getByRole("link", { name: "Ver planos" }).getAttribute("href")).toBe(
      "/app/settings/plano/assinar#planos",
    );
    cleanup();
    asaas.compra = false;
    await montar(true);
    expect(screen.queryByRole("region", { name: "Comparar planos" })).toBeNull();
  });

  it("ligado: nada se perde: itens do plano, tokens e pagamento seguem na tela (recolhidos)", async () => {
    const { container } = await montar(true);
    const detalhes = container.querySelector("details") as HTMLElement;
    expect(within(detalhes).getByText("Todos os itens do plano e consumo de IA")).toBeTruthy();
    expect(within(detalhes).getByText("Funis")).toBeTruthy();
    expect(within(detalhes).getByText("O que o plano inclui")).toBeTruthy();
    expect(within(detalhes).getByText("Tokens de IA")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Assinar um plano" })).toBeTruthy();
  });
});

describe("Meu plano — assinatura suspensa com prazo extra", () => {
  // 05/01/2027 23:59:59 em Brasília: em UTC já é dia 06.
  const PRAZO = "2027-01-06T02:59:59+00:00";

  it.each([false, true])("prazo correndo (redesign %s): pagamento pendente e a data, nunca 'Suspensa'", async (ligado) => {
    Object.assign(cobranca, { status: "suspensa", carenciaAte: PRAZO, emCarencia: true });
    const { container } = await montar(ligado);
    expect(screen.getAllByText("Pagamento pendente")).toHaveLength(ligado ? 2 : 1);
    expect(container.textContent).toContain("Acesso liberado até 05/01/2027");
    expect(container.textContent).toContain("Venceu em");
    expect(container.textContent).not.toContain("Suspensa");
    expect(container.textContent).not.toContain("renova em");
    expect(container.textContent).not.toContain("06/01/2027");
  });

  it("prazo vencido: volta a dizer 'Suspensa' e não promete acesso", async () => {
    Object.assign(cobranca, { status: "suspensa", carenciaAte: PRAZO, emCarencia: false, modoLeitura: true });
    const { container } = await montar(false);
    expect(screen.getByText("Suspensa")).toBeTruthy();
    expect(container.textContent).not.toContain("Acesso liberado até");
  });

  it("quem nunca assinou continua 'Sem plano'", async () => {
    Object.assign(cobranca, { status: "suspensa", comPeriodo: false, carenciaAte: PRAZO, emCarencia: true });
    const { container } = await montar(false);
    expect(screen.getByText("Sem plano")).toBeTruthy();
    expect(container.textContent).not.toContain("Pagamento pendente");
  });
});
