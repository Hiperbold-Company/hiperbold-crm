/**
 * O MODAL DE BLOQUEIO DA ASSINATURA SUSPENSA E A FAIXA DO PAGAMENTO ATRASADO (pedido do dono do
 * produto, 18/12/2026: só a suspensa trava; a atrasada só avisa, sem bloquear).
 *
 * Três camadas, cada uma pelo código de verdade:
 *  1. a leitura (`lerAssinaturaInativa`) com um cliente de serviço falso: modo, estado, carência,
 *     sem plano e falha de leitura;
 *  2. o componente, com a rota trocando SEM remontar (o layout de /app não roda de novo numa
 *     navegação de cliente, então quem decide pela rota é o navegador);
 *  3. o layout de /app executado, para provar que o motivo chega ao modal e que a conta de suporte
 *     não fica presa.
 *
 * O bloqueio de uso em si (IA, automação, campanha) é o modo leitura do banco, que não depende
 * deste modal.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const navegacao = vi.hoisted(() => ({ caminho: "/app/inbox" }));
const estado = vi.hoisted(() => ({
  caminhoDoCabecalho: "/app/inbox",
  modo: "bloquear" as string | null,
  contrato: null as null | Record<string, unknown>,
  falhaNoContrato: false,
  role: "admin",
  support: null as null | Record<string, unknown>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navegacao.caminho,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  redirect: (destino: string) => {
    throw new Error(`REDIRECT:${destino}`);
  },
}));
vi.mock("@/hooks/auth/AuthProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/auth/AuthProvider")>()),
  useAuth: () => ({ user: { id: "u-1", support: null }, activeOrg: null, signOut: vi.fn() }),
}));

// ── Dublês só do que é fronteira (banco, auth, cabeçalhos), para executar o layout ──────────────
const ONTEM = new Date(Date.now() - 86_400_000).toISOString();
const AMANHA = new Date(Date.now() + 86_400_000).toISOString();
const SUSPENSA = {
  status: "suspensa",
  cycle: "monthly",
  current_period_end: "2026-11-01T03:00:00Z",
  bloqueio_a_partir_de: ONTEM,
};

function clienteDeServico() {
  return {
    from(tabela: string) {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (tabela === "organizations") {
                return { data: { onboarded_at: "2026-01-01", status: "active", settings: null }, error: null };
              }
              if (tabela === "billing_settings") return { data: { modo: estado.modo }, error: null };
              if (tabela === "billing_contracts") {
                return estado.falhaNoContrato
                  ? { data: null, error: { message: "boom" } }
                  : { data: estado.contrato, error: null };
              }
              return { data: null, error: null };
            },
            limit: async () => ({ data: [], error: null }),
          }),
        }),
      };
    },
  };
}

vi.mock("@/lib/channels/health", () => ({ listarConexoesCaidas: async () => [] }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
// Um cliente novo por chamada: o cache de 60s do modo é por cliente (WeakMap), e cada caso troca o modo.
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteDeServico() }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({
    id: "user-1",
    idioma: "pt-BR",
    is_platform_admin: false,
    support: estado.support,
    organizations: [],
  }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: estado.role, interface_settings: null }),
  isMfaEnrolled: async () => false,
  requiresMfa: async () => false,
  exigirProvaDeMfa: async () => undefined,
}));
vi.mock("@/lib/auth/vinculo-revogado", () => ({ acessoFoiRevogado: async () => false }));
vi.mock("@/lib/instalacao/modulos", () => ({ modulosLigados: async () => [] }));
vi.mock("@/lib/telefonia/em-uso", () => ({ telefoniaEmUso: async () => false }));
vi.mock("@/lib/retencao/exclusao-de-organizacao/exclusao-programada", () => ({ lerExclusaoProgramada: async () => null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }),
  headers: async () => new Headers({ "x-pathname": estado.caminhoDoCabecalho }),
}));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacao: async () => ({}) }));
vi.mock("@/lib/branding/organizacao", () => ({
  resolverMarcaDaOrganizacao: () => ({
    name: "Deskcomm",
    logoUrl: null,
    cor: "#000000",
    origens: { nome: "instalacao", logoUrl: "instalacao", cor: "instalacao" },
  }),
}));

import { lerAssinaturaInativa, motivoDaAssinaturaInativa } from "@/lib/billing/assinatura/assinatura-inativa";
import { AssinaturaInativaModal, modalDaAssinaturaInativaAparece } from "@/components/app/AssinaturaInativaModal";
import { PagamentoAtrasadoBanner } from "@/components/app/PagamentoAtrasadoBanner";

beforeEach(() => {
  navegacao.caminho = "/app/inbox";
  estado.caminhoDoCabecalho = "/app/inbox";
  estado.modo = "bloquear";
  estado.contrato = SUSPENSA;
  estado.falhaNoContrato = false;
  estado.role = "admin";
  estado.support = null;
});
afterEach(() => cleanup());

const ler = () => lerAssinaturaInativa(clienteDeServico() as unknown as SupabaseClient, "org-1");

describe("lerAssinaturaInativa: quem ganha o modal", () => {
  it("suspensa com o bloqueio vencido → suspensa; atrasada → atrasada", async () => {
    expect(await ler()).toBe("suspensa");
    estado.contrato = { ...SUSPENSA, status: "atrasada", bloqueio_a_partir_de: null };
    expect(await ler()).toBe("atrasada");
  });

  it("ativa (acima do limite ou não), avaliação e cancelada → sem modal", async () => {
    for (const status of ["ativa", "avaliacao", "cancelada"]) {
      estado.contrato = { ...SUSPENSA, status };
      expect(await ler(), status).toBeNull();
    }
  });

  it("modo avisar ou desligado → sem modal, mesmo suspensa", async () => {
    for (const modo of ["avisar", "desligado", null]) {
      estado.modo = modo;
      expect(await ler(), String(modo)).toBeNull();
    }
  });

  it("leitura do contrato falhou → sem modal (fail-open), sem lançar", async () => {
    estado.falhaNoContrato = true;
    await expect(ler()).resolves.toBeNull();
  });

  it("suspensa com carência futura ou que nunca assinou (sem período e sem ciclo) → sem modal", async () => {
    estado.contrato = { ...SUSPENSA, bloqueio_a_partir_de: AMANHA };
    expect(await ler()).toBeNull();
    estado.contrato = { ...SUSPENSA, cycle: null, current_period_end: null };
    expect(await ler()).toBeNull();
    estado.contrato = null;
    expect(await ler()).toBeNull();
  });

  it("a regra pura concorda", () => {
    const c = { status: "suspensa", cycle: "monthly", currentPeriodEnd: "2026-11-01", bloqueioAPartirDe: ONTEM };
    expect(motivoDaAssinaturaInativa("bloquear", c)).toBe("suspensa");
    expect(motivoDaAssinaturaInativa("avisar", c)).toBeNull();
    expect(motivoDaAssinaturaInativa("bloquear", { ...c, bloqueioAPartirDe: null })).toBeNull();
  });
});

describe("modalDaAssinaturaInativaAparece: em que rota", () => {
  it("suspensa: rota comum sim; Meu plano, assinar, conta e segurança não", () => {
    for (const rota of ["/app", "/app/inbox", "/app/kanban", "/app/settings/tenant/pipelines", "/app/settings/plano-x"]) {
      expect(modalDaAssinaturaInativaAparece("suspensa", rota), rota).toBe(true);
    }
    for (const rota of [
      "/app/settings/plano",
      "/app/settings/plano/assinar",
      "/app/settings/plano/pedido/abc",
      "/app/settings/profile",
      "/app/settings/security",
      "/app/settings/notifications",
      "/app/settings",
      "/app/settings/tenant",
    ]) {
      expect(modalDaAssinaturaInativaAparece("suspensa", rota), rota).toBe(false);
    }
    // Atrasada nunca trava: nem em rota comum.
    expect(modalDaAssinaturaInativaAparece("atrasada", "/app/inbox")).toBe(false);
    expect(modalDaAssinaturaInativaAparece(null, "/app/inbox")).toBe(false);
    expect(modalDaAssinaturaInativaAparece("suspensa", "")).toBe(false);
  });
});

function Tela({ motivo, podePagar }: { motivo: "suspensa" | "atrasada" | null; podePagar: boolean }) {
  return (
    <IdiomaProvider locale="pt-BR">
      <AssinaturaInativaModal motivo={motivo} podePagar={podePagar} />
    </IdiomaProvider>
  );
}

describe("AssinaturaInativaModal na tela", () => {
  it("suspensa: aparece na rota comum e some em Meu plano, sem remontar", () => {
    const { rerender } = render(<Tela motivo="suspensa" podePagar />);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText(/suspensa por falta de pagamento/)).toBeTruthy();

    navegacao.caminho = "/app/settings/plano";
    rerender(<Tela motivo="suspensa" podePagar />);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    navegacao.caminho = "/app/contacts";
    rerender(<Tela motivo="suspensa" podePagar />);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("atrasada: sem modal, em rota comum", () => {
    render(<Tela motivo="atrasada" podePagar />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("admin vê o botão para Meu plano; quem não administra vê o pedido ao administrador e nenhum botão de pagar", () => {
    render(<Tela motivo="suspensa" podePagar />);
    const botao = screen.getByRole("link", { name: "Regularizar em Meu plano" });
    expect(botao.getAttribute("href")).toBe("/app/settings/plano");
    expect(screen.queryByTestId("assinatura-inativa-peca-ao-admin")).toBeNull();
    cleanup();

    render(<Tela motivo="suspensa" podePagar={false} />);
    expect(screen.queryByRole("link", { name: "Regularizar em Meu plano" })).toBeNull();
    expect(screen.getByText("Peça ao administrador da empresa para regularizar a assinatura.")).toBeTruthy();
    // Todos têm uma saída.
    expect(screen.getByRole("button", { name: "Sair" })).toBeTruthy();
  });

  it("sem motivo, nada", () => {
    render(<Tela motivo={null} podePagar />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

function Faixa({ atrasada, podePagar }: { atrasada: boolean; podePagar: boolean }) {
  return (
    <IdiomaProvider locale="pt-BR">
      <PagamentoAtrasadoBanner atrasada={atrasada} podePagar={podePagar} />
    </IdiomaProvider>
  );
}

describe("PagamentoAtrasadoBanner na tela", () => {
  it("atrasada: a faixa avisa sem bloquear; admin tem o link para Meu plano", () => {
    render(<Faixa atrasada podePagar />);
    const faixa = screen.getByTestId("pagamento-atrasado");
    expect(faixa.textContent).toContain(
      "Pagamento da assinatura atrasado. Regularize em Meu plano para não ter o acesso suspenso.",
    );
    expect(screen.getByRole("link", { name: "Ver meu plano" }).getAttribute("href")).toBe("/app/settings/plano");
    expect(faixa.textContent).not.toContain("Avise o administrador da empresa.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("quem não administra vê o aviso ao administrador e nenhum link", () => {
    render(<Faixa atrasada podePagar={false} />);
    expect(screen.getByTestId("pagamento-atrasado").textContent).toContain("Avise o administrador da empresa.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("sem atraso, nada", () => {
    render(<Faixa atrasada={false} podePagar />);
    expect(screen.queryByTestId("pagamento-atrasado")).toBeNull();
  });
});

// ── O layout de /app executado ──────────────────────────────────────────────────────────────────

/** As props do primeiro elemento do tipo `tipo` na árvore que o layout devolve. */
function propsDe(no: ReactNode, tipo: unknown): Record<string, unknown> | null {
  if (Array.isArray(no)) {
    for (const filho of no) {
      const achado = propsDe(filho, tipo);
      if (achado) return achado;
    }
    return null;
  }
  if (!isValidElement(no)) return null;
  const props = no.props as Record<string, unknown> & { children?: ReactNode };
  if (no.type === tipo) return props;
  return propsDe(props.children, tipo);
}

async function arvoreDoLayout() {
  const { default: AppLayout } = await import("@/app/app/layout");
  return (await AppLayout({ children: null })) as ReactElement;
}

async function modalDoLayout() {
  const achado = propsDe(await arvoreDoLayout(), AssinaturaInativaModal);
  expect(achado, "o layout não renderizou o AssinaturaInativaModal").not.toBeNull();
  return { motivo: achado!.motivo, podePagar: achado!.podePagar };
}

async function faixaDoLayout() {
  const achado = propsDe(await arvoreDoLayout(), PagamentoAtrasadoBanner);
  expect(achado, "o layout não renderizou o PagamentoAtrasadoBanner").not.toBeNull();
  return { atrasada: achado!.atrasada, podePagar: achado!.podePagar };
}

describe("layout de /app", () => {
  it("suspensa chega ao modal com o motivo; admin pode pagar, agente não", async () => {
    expect(await modalDoLayout()).toEqual({ motivo: "suspensa", podePagar: true });
    estado.role = "agent";
    expect(await modalDoLayout()).toEqual({ motivo: "suspensa", podePagar: false });
    estado.role = "manager";
    expect((await modalDoLayout()).podePagar).toBe(false);
  });

  it("suspensa não liga a faixa do atraso", async () => {
    expect((await faixaDoLayout()).atrasada).toBe(false);
  });

  it("atrasada liga a faixa (admin com link, agente sem) e o modal não aparece", async () => {
    estado.contrato = { ...SUSPENSA, status: "atrasada" };
    expect(await faixaDoLayout()).toEqual({ atrasada: true, podePagar: true });
    estado.role = "agent";
    expect(await faixaDoLayout()).toEqual({ atrasada: true, podePagar: false });
    // O modal recebe o motivo, mas ele mesmo recusa a atrasada (provado na tela acima).
    expect(modalDaAssinaturaInativaAparece((await modalDoLayout()).motivo as "atrasada", "/app/inbox")).toBe(false);
  });

  it("ativa, modo avisar e leitura falha: nem modal nem faixa", async () => {
    estado.contrato = { ...SUSPENSA, status: "ativa" };
    expect((await modalDoLayout()).motivo).toBeNull();
    expect((await faixaDoLayout()).atrasada).toBe(false);
    for (const contrato of [SUSPENSA, { ...SUSPENSA, status: "atrasada" }]) {
      estado.contrato = contrato;
      estado.modo = "avisar";
      estado.falhaNoContrato = false;
      expect((await modalDoLayout()).motivo).toBeNull();
      expect((await faixaDoLayout()).atrasada).toBe(false);
      estado.modo = "bloquear";
      estado.falhaNoContrato = true;
      expect((await modalDoLayout()).motivo).toBeNull();
      expect((await faixaDoLayout()).atrasada).toBe(false);
    }
  });

  it("a conta de suporte (acesso de plataforma) não fica presa", async () => {
    estado.support = { organization_id: "org-1", name: "X", expires_at: "2099-01-01", access_mode: "read" };
    expect((await modalDoLayout()).motivo).toBeNull();
    estado.contrato = { ...SUSPENSA, status: "atrasada" };
    expect((await faixaDoLayout()).atrasada).toBe(false);
  });
});
