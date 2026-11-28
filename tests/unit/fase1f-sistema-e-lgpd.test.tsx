/**
 * Fase 1f: D2 (quem pode liberar no 403), D4 (código do erro no 500),
 * C24 (causa "renove a autorização da Meta") e C11 (nome do titular na LGPD).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: { id: "u1" } as unknown,
  org: { orgId: "org-A" } as unknown,
  filtros: [] as Array<[string, unknown]>,
  linhas: [] as Array<{ user_id: string }>,
  donos: [] as Array<{ user_id: string }>,
  pedidos: [] as string[],
  nomes: new Map<string, string | null>(),
  copiado: [] as string[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => h.user,
  orgAtivaSemPortao: async () => h.org,
}));
vi.mock("@/lib/users/nome-do-atendente", () => ({
  nomesDosAtendentes: async (ids: string[]) => {
    h.pedidos = ids;
    return h.nomes;
  },
}));
vi.mock("@/lib/supabase/admin", () => {
  const consultaDe = (tabela: string) => {
    const consulta: Record<string, unknown> = {};
    const encadeia = (nome: string) => (...args: unknown[]) => {
      h.filtros.push([`${tabela}.${nome}`, args]);
      return consulta;
    };
    for (const m of ["select", "eq", "is", "not", "order"]) consulta[m] = encadeia(m);
    // Await direto na cadeia (sem .limit): devolve as linhas da tabela.
    consulta.then = (ok: (v: unknown) => unknown) =>
      ok({ data: tabela === "platform_admins" ? h.donos : h.linhas, error: null });
    return consulta;
  };
  return { createAdminClient: () => ({ from: consultaDe }) };
});
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(() => "evento-sentry") }));
vi.mock("@/lib/erros/relatar-erro-do-navegador", () => ({ relatarErroDoNavegador: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/clipboard", () => ({
  copyToClipboard: async (texto: string) => {
    h.copiado.push(texto);
    return true;
  },
}));

import { SegmentError } from "@/components/feedback/SegmentError";
import { QuemPodeLiberar } from "@/components/redesign/QuemPodeLiberar";
import { caiuPorAutorizacao } from "@/components/connections/RedesSociaisClient";
import { administradoresParaLiberar } from "@/lib/auth/quem-pode-liberar";
import { statusDaConta } from "@/lib/channels/meta-social/store";
import { nomeDoTitular } from "@/lib/lgpd/nome-do-titular";

beforeEach(() => {
  h.user = { id: "u1" };
  h.org = { orgId: "org-A" };
  h.filtros = [];
  h.linhas = [{ user_id: "a1" }, { user_id: "a2" }, { user_id: "a3" }];
  h.nomes = new Map([
    ["a1", "Ana Lima"],
    ["a2", null],
    ["a3", "Bruno Reis"],
  ]);
  h.copiado = [];
  h.donos = [];
  h.pedidos = [];
});
afterEach(cleanup);

describe("D2: quem pode liberar", () => {
  it("consulta só admins ativos da empresa da sessão e devolve só nomes", async () => {
    const nomes = await administradoresParaLiberar();
    expect(nomes).toEqual(["Ana Lima", "Bruno Reis"]);
    expect(h.filtros).toContainEqual(["user_organizations.eq", ["organization_id", "org-A"]]);
    expect(h.filtros).toContainEqual(["user_organizations.eq", ["role", "admin"]]);
    expect(h.filtros).toContainEqual(["user_organizations.eq", ["provisional_until_handover", false]]);
    expect(h.filtros).toContainEqual(["user_organizations.is", ["revoked_at", null]]);
    // A consulta nunca pede e-mail nem telefone.
    expect(JSON.stringify(h.filtros.filter(([n]) => String(n).endsWith(".select")))).not.toMatch(/email|phone/i);
  });

  it("outra empresa na sessão: o filtro acompanha a sessão, nunca fixo", async () => {
    h.org = { orgId: "org-B" };
    await administradoresParaLiberar();
    expect(h.filtros).toContainEqual(["user_organizations.eq", ["organization_id", "org-B"]]);
    expect(h.filtros).not.toContainEqual(["user_organizations.eq", ["organization_id", "org-A"]]);
  });

  it("sem sessão ou sem empresa: lista vazia, sem consultar o banco", async () => {
    h.user = null;
    expect(await administradoresParaLiberar()).toEqual([]);
    h.user = { id: "u1" };
    h.org = null;
    expect(await administradoresParaLiberar()).toEqual([]);
    expect(h.filtros).toEqual([]);
  });

  it("dono da plataforma não aparece e não gasta busca de nome", async () => {
    h.donos = [{ user_id: "a1" }];
    expect(await administradoresParaLiberar()).toEqual(["Bruno Reis"]);
    expect(h.pedidos).toEqual(["a2", "a3"]);
  });

  it("corta em 5 ANTES de buscar os nomes", async () => {
    h.linhas = Array.from({ length: 12 }, (_, i) => ({ user_id: `u${i}` }));
    await administradoresParaLiberar();
    expect(h.pedidos).toEqual(["u0", "u1", "u2", "u3", "u4"]);
  });

  it("o cartão some sem nomes e lista com nomes", () => {
    const { container, rerender } = render(<QuemPodeLiberar nomes={[]} idioma="pt-BR" />);
    expect(container.innerHTML).toBe("");
    rerender(<QuemPodeLiberar nomes={["Ana Lima"]} idioma="pt-BR" />);
    expect(screen.getByText("Quem pode liberar")).toBeTruthy();
    expect(screen.getByText("Ana Lima")).toBeTruthy();
  });
});

describe("D4: código do erro", () => {
  it("mostra o digest do Next, copia e não mostra mensagem nem stack", async () => {
    const erro = Object.assign(new Error("segredo interno do servidor"), { digest: "1234567890" });
    render(<SegmentError error={erro} reset={() => {}} />);
    expect(screen.getByText("ID: 1234567890")).toBeTruthy();
    expect(document.body.textContent).not.toContain("segredo interno");
    fireEvent.click(screen.getByText("Copiar ID"));
    await vi.waitFor(() => expect(h.copiado).toEqual(["1234567890"]));
  });

  it("sem digest cai no id do Sentry", () => {
    render(<SegmentError error={new Error("x")} reset={() => {}} />);
    expect(screen.getByText("ID: evento-sentry")).toBeTruthy();
  });
});

describe("C24: autorização da Meta", () => {
  it("token recusado no envio vira token_invalido; a ordem antiga segue", () => {
    const base = { status: "FAILED", meta_social_token_expires_at: null, metadata: null };
    expect(statusDaConta({ ...base, status_reason: "token_invalido" })).toBe("token_invalido");
    expect(statusDaConta({ ...base, status_reason: null })).toBe("precisa_reconectar");
    expect(statusDaConta({ ...base, status: "WORKING" })).toBe("conectado");
    expect(
      statusDaConta({ ...base, status: "WORKING", meta_social_token_expires_at: "2020-01-01T00:00:00Z" }),
    ).toBe("token_vencido");
  });

  it("só as causas de autorização pedem renovação", () => {
    for (const s of ["token_vencido", "token_falhou", "token_invalido"]) {
      expect(caiuPorAutorizacao({ status: s })).toBe(true);
    }
    for (const s of ["conectado", "precisa_reconectar"]) {
      expect(caiuPorAutorizacao({ status: s })).toBe(false);
    }
  });
});

describe("C11: nome do titular", () => {
  it("anonimizado mostra só o rótulo anonimizado, nunca o nome antigo", () => {
    expect(
      nomeDoTitular({ name: "Maria Antiga", display_name: "Contato Anonimizado #ab12", is_anonymized: true }),
    ).toBe("Contato Anonimizado #ab12");
    expect(nomeDoTitular({ name: "Maria Antiga", display_name: null, is_anonymized: true })).toBeNull();
  });

  it("titular normal: display_name, depois name; vazio vira null", () => {
    expect(nomeDoTitular({ name: "Maria", display_name: "Mari", is_anonymized: false })).toBe("Mari");
    expect(nomeDoTitular({ name: "Maria", display_name: " ", is_anonymized: false })).toBe("Maria");
    expect(nomeDoTitular({ name: null, display_name: null })).toBeNull();
  });
});
