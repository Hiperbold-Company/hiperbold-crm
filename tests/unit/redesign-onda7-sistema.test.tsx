/**
 * ONDA 7 D — páginas de sistema iguais ao protótipo v49.
 *
 * (a) Desligada, o DOM é o de sempre (sem `data-rd-sistema`, sem Motivo).
 * (b) Ligada: ícone do desenho do protótipo (lupa com menos na 404, pausa em
 *     círculo na conta pausada), logo e rodapé vindos da marca, e — na conta
 *     pausada por falta de pagamento — o bloco "Motivo" que lê o banco.
 * (c) As medidas do protótipo (ícone 112px, logo 19px, rótulo sem caixa alta,
 *     sombra do cartão) vivem só sob a chave ligada.
 *
 * Fica de fora, por falta de função/dado: "Pedir acesso" e cartão do
 * administrador (403), busca (404), código do erro, Copiar e Relatar (500).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cena = vi.hoisted(() => ({
  ligado: false,
  tipo: "cobranca" as "cobranca" | "manual",
  B: "00000000-0000-4000-8000-00000000000b",
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((destino: string) => {
    throw new Error(`NEXT_REDIRECT:${destino}`);
  }),
}));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => cena.ligado }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("@/lib/branding/saida", () => ({
  marcaDaSaida: async () => ({ nome: "Marca Teste", logoUrl: null, accent: "#123456" }),
  emailDeSuporte: async () => "",
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    email: "admin@empresa.test",
    is_platform_admin: false,
    support: null,
    idioma: "pt-BR",
    organizations: [{ organization_id: cena.B, organization_name: "Empresa B", role: "admin" }],
  }),
  orgAtivaSemPortao: async () => ({ orgId: cena.B, name: "Empresa B", role: "admin", org_status: "suspended" }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        in: async (_c: string, ids: string[]) => ({
          data: ids.map((id) => ({ id, status: "suspended", suspended_kind: cena.tipo })),
          error: null,
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/cobranca/hub", () => ({
  lerPainelDoHub: async () => null,
  oQueOHubMostra: ({ tipo }: { tipo: string }) => (tipo === "cobranca" ? "pagamento" : "contato"),
}));
vi.mock("@/app/actions/auth/signOut", () => ({ signOut: vi.fn() }));
vi.mock("@/app/app/lgpd/requests/RequestsTable", () => ({ RequestsTable: () => <p /> }));
vi.mock("@/app/app/lgpd/requests/[id]/_client", () => ({ LgpdRequestDetail: () => <p /> }));
vi.mock("@/app/onboarding/_components/OutrasOrganizacoes", () => ({ OutrasOrganizacoes: () => <p /> }));
vi.mock("@/components/cobranca/AcoesDaAssinatura", () => ({ AcoesDaAssinatura: () => <p /> }));
vi.mock("@/components/cobranca/PainelDaAssinatura", () => ({ PainelDaAssinatura: () => <p /> }));

import AccountSuspendedPage from "@/app/account-suspended/page";
import NotFound from "@/app/not-found";

beforeEach(() => {
  cena.ligado = false;
  cena.tipo = "cobranca";
});
afterEach(cleanup);

const montarSuspensa = async () =>
  renderToStaticMarkup(await AccountSuspendedPage({ searchParams: Promise.resolve({}) }));

describe("onda 7 D — conta pausada", () => {
  it("desligada: sem Motivo e sem peça da família nova", async () => {
    const html = await montarSuspensa();
    expect(html).not.toContain("data-rd-sistema");
    expect(html).not.toContain("Motivo");
  });

  it("ligada, pausa por pagamento: bloco Motivo com o que o banco diz", async () => {
    cena.ligado = true;
    const html = await montarSuspensa();
    expect(html).toContain("data-rd-motivo");
    expect(html).toMatch(/Motivo<\/small><b[^>]*>Pagamento pendente/);
  });

  it("ligada, pausa por outro motivo: não inventa 'Pagamento pendente'", async () => {
    cena.ligado = true;
    cena.tipo = "manual";
    const html = await montarSuspensa();
    expect(html).not.toContain("data-rd-motivo");
    expect(html).not.toContain("Pagamento pendente");
  });
});

describe("onda 7 D — 404 e marca", () => {
  it("ligada: ícone da lupa com menos, logo e rodapé da marca (nunca texto fixo)", async () => {
    cena.ligado = true;
    const { container } = render(await NotFound());
    expect(container.querySelector('[data-rd-sistema="icone"] svg')).toBeTruthy();
    expect(container.querySelector('[data-rd-sistema="logo"]')?.textContent).toContain("Marca Teste");
    expect(container.querySelector('[data-rd-sistema="rodape"]')?.textContent).toBe("Marca Teste");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Não achamos esta página");
  });

  it("não oferece o que não existe: sem busca, Pedir acesso nem Relatar", async () => {
    cena.ligado = true;
    const html = renderToStaticMarkup(await NotFound());
    expect(html).not.toMatch(/type="search"|Pedir acesso|Relatar/);
  });
});

describe("onda 7 D — medidas do protótipo só com a chave ligada", () => {
  const css = readFileSync("app/globals.css", "utf8");
  const bloco = css.slice(css.indexOf("Onda 7 D: medidas exatas"), css.indexOf("/* redesign: sistema — fim"));

  it("o bloco existe e traz as medidas", () => {
    expect(bloco).toContain("width: 112px");
    expect(bloco).toContain("height: 19px");
    expect(bloco).toContain("text-transform: none");
    expect(bloco).toContain("box-shadow: 0 8px 28px");
  });

  it("toda regra do bloco começa pela chave ligada", () => {
    const seletores = bloco
      .split("\n")
      .filter((l) => /\{\s*$/.test(l) && !l.trimStart().startsWith("/*"))
      .map((l) => l.trim());
    expect(seletores.length).toBeGreaterThan(5);
    for (const s of seletores) expect(s.startsWith('[data-redesign="ligado"]')).toBe(true);
  });
});
