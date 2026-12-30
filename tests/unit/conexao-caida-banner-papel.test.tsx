import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConexaoCaidaBanner } from "@/components/app/ConexaoCaidaBanner";
import { AuthProvider } from "@/hooks/auth/AuthProvider";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { AuthUser, Role } from "@/lib/auth/types";
import type { ConexaoCaida } from "@/lib/channels/health";

vi.mock("@/lib/supabase/browser", () => ({
  resetRealtimeAuthentication: vi.fn(),
  createClient: () => ({ auth: { refreshSession: vi.fn() } }),
}));

const baseUser: AuthUser = {
  id: "actor", email: "actor@example.test", full_name: null, avatar_url: null,
  organizations: [{ organization_id: "org", organization_name: "Organização", role: "admin" }],
  idioma: "pt-BR", is_platform_admin: false,
};
const support: NonNullable<AuthUser["support"]> = {
  id: "support", organization_id: "org", actor_user_id: "actor", auth_session_id: "session",
  previous_organization_id: null, expires_at: "2030-01-01T00:00:00Z", name: "Organização",
  locale: "pt-BR", access_mode: "support_readonly", status: "active",
};
function view(role: Role, locale: "pt-BR" | "es", who = baseUser, caidas: ConexaoCaida[] = [{ id: "channel", apelido: "Vendas", status: "SCAN_QR_CODE" }]) {
  return <AuthProvider user={who} activeOrg={{ orgId: "org", name: "Organização", role }}>
    <IdiomaProvider locale={locale}><ConexaoCaidaBanner caidas={caidas} /></IdiomaProvider>
  </AuthProvider>;
}
const copy = {
  "pt-BR": { qr: "Escanear o QR", connections: "Ver conexões", help: "Peça a um administrador ou gerente para revisar a conexão do WhatsApp.", outage: "nenhuma mensagem entra nem sai." },
  es: { qr: "Escanear el QR", connections: "Ver conexiones", help: "Pide a un administrador o gerente que revise la conexión de WhatsApp.", outage: "ningún mensaje entra ni sale." },
};

beforeEach(() => window.sessionStorage.clear());

describe.each(["pt-BR", "es"] as const)("alerta de conexão em %s", locale => {
  it.each([
    ["admin do tenant", "admin", baseUser],
    // Decisão do dono do produto (03/11/2026): gerente também abre Conexões.
    ["gerente", "manager", baseUser],
    ["plataforma fora do suporte", "agent", { ...baseUser, is_platform_admin: true }],
    ["suporte de edição", "admin", { ...baseUser, is_platform_admin: true, support: { ...support, access_mode: "full" } }],
  ] as const)("%s abre Conexões com a ação adequada ao estado", (_name, role, who) => {
    const mounted = render(view(role, locale, who));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Vendas");
    // Uma conexão só que precisa de QR: o link leva ao cartão dela, que já abre o QR.
    expect(within(alert).getByRole("link", { name: copy[locale].qr })).toHaveAttribute("href", "/app/connections?reconectar=channel");
    expect(within(alert).queryByText(copy[locale].help)).toBeNull();
    mounted.rerender(view(role, locale, who, [{ id: "channel", apelido: "Vendas", status: "FAILED" }]));
    expect(within(screen.getByRole("alert")).getByRole("link", { name: copy[locale].connections })).toHaveAttribute("href", "/app/connections");
  });

  it.each([
    ["atendente", "agent", baseUser],
    ["viewer", "viewer", baseUser],
    ["plataforma em suporte somente leitura com vínculo físico admin", "viewer", { ...baseUser, is_platform_admin: true, support }],
  ] as const)("%s recebe o alerta e uma orientação, sem CTA proibida", (_name, role, who) => {
    render(view(role, locale, who));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Vendas");
    expect(alert).toHaveTextContent(copy[locale].outage);
    expect(within(alert).queryByRole("link")).toBeNull();
    expect(within(alert).getByText(copy[locale].help)).toBeVisible();
  });

  it("retira o alerta quando não há conexão caída", () => {
    const mounted = render(view("agent", locale));
    expect(screen.getByRole("alert")).toBeVisible();
    mounted.rerender(view("agent", locale, baseUser, []));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("o X da faixa", () => {
  const vendas = { id: "channel", apelido: "Vendas", status: "FAILED" };
  const suporte = { id: "outro", apelido: "Suporte", status: "FAILED" };
  const fechar = () => fireEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));

  it("fecha a queda de agora e continua fechada na mesma aba", () => {
    const mounted = render(view("admin", "pt-BR", baseUser, [vendas]));
    fechar();
    expect(screen.queryByRole("alert")).toBeNull();
    mounted.unmount();
    render(view("admin", "pt-BR", baseUser, [vendas]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("volta quando cai outra conexão", () => {
    const mounted = render(view("admin", "pt-BR", baseUser, [vendas]));
    fechar();
    mounted.rerender(view("admin", "pt-BR", baseUser, [vendas, suporte]));
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("volta quando a mesma conexão religa e cai de novo", () => {
    const mounted = render(view("admin", "pt-BR", baseUser, [vendas]));
    fechar();
    mounted.rerender(view("admin", "pt-BR", baseUser, []));
    mounted.rerender(view("admin", "pt-BR", baseUser, [vendas]));
    expect(screen.getByRole("alert")).toBeVisible();
  });
});
