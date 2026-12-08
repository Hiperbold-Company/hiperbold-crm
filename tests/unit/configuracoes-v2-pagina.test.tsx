/**
 * A página `/app/settings` passa as capacidades da empresa ao índice SÓ no v2:
 * sem a capacidade `propostas`, "Modelos de proposta" some do índice novo. No
 * visual antigo a página nem consulta as capacidades (o índice segue como era).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ v2: true, capacidades: [] as string[], consultou: 0 }));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ is_platform_admin: false, support: null, idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "admin", interface_settings: undefined }),
}));
vi.mock("@/lib/instalacao/modulos", () => ({ modulosLigados: async () => ["propostas"] }));
vi.mock("@/lib/organizacao/capacidades", () => ({
  capacidadesDaOrganizacao: async () => {
    h.consultou++;
    return h.capacidades;
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => h.v2 }));
vi.mock("@/components/ajuda/LinkDeAjudaDaTela", () => ({ LinkDeAjudaDaTela: () => null }));

import SettingsHubPage from "@/app/app/settings/page";

afterEach(() => {
  cleanup();
  h.consultou = 0;
});

describe("/app/settings — capacidades no índice do v2", () => {
  it("v2 sem a capacidade propostas: Regras das propostas sim, Modelos de proposta não", async () => {
    h.v2 = true;
    h.capacidades = [];
    render(await SettingsHubPage());
    expect(screen.getByText("Regras das propostas")).toBeTruthy();
    expect(screen.queryByText("Modelos de proposta")).toBeNull();
    expect(h.consultou).toBe(1);
  });

  it("v2 com a capacidade: Modelos de proposta aparece", async () => {
    h.v2 = true;
    h.capacidades = ["propostas"];
    render(await SettingsHubPage());
    expect(screen.getByText("Modelos de proposta")).toBeTruthy();
  });

  it("visual antigo: a página não consulta as capacidades", async () => {
    h.v2 = false;
    render(await SettingsHubPage());
    expect(h.consultou).toBe(0);
    expect(screen.getByText("Webhooks e regras")).toBeTruthy();
  });
});
