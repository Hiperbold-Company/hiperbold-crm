/**
 * A faixa da mudança da Política de Privacidade: aparece antes e depois da vigência, some no prazo e
 * "Entendi" dispensa por pessoa, mesmo com o armazenamento do navegador recusando.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AvisoPrivacidadeBanner } from "@/components/app/AvisoPrivacidadeBanner";
import { AuthProvider } from "@/hooks/auth/AuthProvider";
import type { AuthUser } from "@/lib/auth/types";
import type { Idioma } from "@/lib/i18n/idiomas";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/lib/supabase/browser", () => ({
  resetRealtimeAuthentication: vi.fn(),
  createClient: () => ({ auth: { refreshSession: vi.fn() } }),
}));

function arvore(userId: string, idioma: Idioma = "pt-BR", papel: "admin" | "viewer" = "viewer") {
  const user: AuthUser = {
    id: userId,
    email: "pessoa@plata.test",
    full_name: null,
    avatar_url: null,
    organizations: [{ organization_id: "org", organization_name: "Plata", role: papel }],
    idioma,
    is_platform_admin: false,
  };
  return (
    <AuthProvider user={user} activeOrg={{ orgId: "org", name: "Plata", role: papel }}>
      <IdiomaProvider locale={idioma}>
        <AvisoPrivacidadeBanner />
      </IdiomaProvider>
    </AuthProvider>
  );
}

const faixa = () => screen.queryByTestId("aviso-privacidade");
const entendi = () => userEvent.setup().click(screen.getByRole("button", { name: "Entendi" }));
/** Meio-dia no fuso de quem lê. */
const hoje = (ano: number, mes: number, dia: number) => vi.setSystemTime(new Date(ano, mes - 1, dia, 12));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  hoje(2026, 12, 28);
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("quando a faixa aparece", () => {
  it("antes da vigência: avisa a data e leva à política em outra aba", () => {
    render(arvore("antes"));
    expect(faixa()).toHaveTextContent("A nova versão vale a partir de 4 de janeiro de 2027.");
    const link = screen.getByRole("link", { name: "Ler a Política de Privacidade" });
    expect(link).toHaveAttribute("href", "/legal/privacy");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it.each(["admin", "viewer"] as const)("aparece para o papel %s", (papel) => {
    render(arvore(`papel-${papel}`, "pt-BR", papel));
    expect(faixa()).not.toBeNull();
  });

  it("em inglês a data segue o idioma", () => {
    render(arvore("ingles", "en"));
    expect(faixa()).toHaveTextContent("The new version takes effect on January 4, 2027.");
  });

  it.each([4, 31])("a partir da vigência (dia %i de janeiro) diz que já está valendo", (dia) => {
    hoje(2027, 1, dia);
    render(arvore("depois"));
    expect(faixa()).toHaveTextContent("A nova versão já está valendo.");
    expect(faixa()).not.toHaveTextContent("a partir de");
  });

  it("some 30 dias depois da vigência", () => {
    hoje(2027, 2, 2);
    const vista = render(arvore("prazo"));
    expect(faixa()).not.toBeNull();
    vista.unmount();
    hoje(2027, 2, 3);
    render(arvore("prazo"));
    expect(faixa()).toBeNull();
  });

  it("não sai no HTML do servidor", () => {
    expect(renderToString(arvore("servidor"))).not.toContain("aviso-privacidade");
  });
});

describe("Entendi", () => {
  it("dispensa na hora e continua dispensada ao remontar; outra pessoa ainda vê", async () => {
    const vista = render(arvore("u1"));
    await entendi();
    expect(faixa()).toBeNull();
    vista.unmount();

    const outraVez = render(arvore("u1"));
    expect(faixa()).toBeNull();
    outraVez.unmount();

    render(arvore("u2"));
    expect(faixa()).not.toBeNull();
  });

  it("armazenamento que lança erro: a tela não quebra e a faixa ainda é dispensada", async () => {
    const recusa = () => {
      throw new Error("SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(recusa);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(recusa);
    render(arvore("sem-armazenamento"));
    expect(faixa()).not.toBeNull();
    await entendi();
    expect(faixa()).toBeNull();
  });
});
