import { describe, expect, it, vi } from "vitest";

/**
 * A FOTO DE PERFIL GUARDADA SAI NO ACESSO DO TITULAR (oficial #5751, migration 1238).
 *
 * A anonimização apaga a foto (`trg_contato_anonimizado_esquece_a_foto`); pela
 * regra de `lgpd-exporta-o-que-redige.test.ts`, o que se apaga a pedido do
 * titular é o que se entrega a pedido dele. O binário não vai no pacote (a
 * mesma régua do `has_media` das mensagens): vão a existência, a origem e a data.
 *
 * O banco falso devolve só as colunas pedidas no `select` — senão a linha
 * chegaria inteira e o teste ficaria verde mesmo com a coluna fora da consulta.
 */

const LINHA = {
  id: "c1",
  name: null,
  display_name: null,
  address_book_name: null,
  email: null,
  phone_number: "+5511999998888",
  created_at: "2026-01-02T03:04:05.000Z",
  avatar_storage_path: "org-1/avatars/manual/55555555-5555-4555-8555-555555555555.png",
  avatar_source: "manual",
  avatar_updated_at: "2026-12-09T10:00:00.000Z",
};

let linhaAtual: Record<string, unknown> = LINHA;

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.test" } }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: "" }) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const org = { legal_name: "Bem Viver LTDA", display_name: "Bem Viver", country: null, timezone: "America/Sao_Paulo" };
    const consulta = (tabela: string): unknown => {
      let colunas: string[] | null = null;
      const linha = (): Record<string, unknown> | null => {
        if (tabela === "organizations") return org;
        if (tabela !== "contacts" || colunas === null) return null;
        const pedidas = colunas;
        return Object.fromEntries(Object.entries(linhaAtual).filter(([k]) => pedidas.includes(k)));
      };
      const q: unknown = new Proxy(
        {},
        {
          get(_, prop) {
            if (prop === "then")
              return (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
                Promise.resolve({ data: tabela === "organizations" ? [org] : [], error: null, count: 0 }).then(ok, erro);
            if (prop === "maybeSingle" || prop === "single") return async () => ({ data: linha(), error: null });
            if (prop === "select")
              return (sel?: string) => {
                if (typeof sel === "string") colunas = sel.split(",").map((c) => c.trim());
                return q;
              };
            return () => q;
          },
        },
      );
      return q;
    };
    return { from: consulta, rpc: async () => ({ data: null, error: null }) };
  },
}));

import { collectExportData } from "@/lib/lgpd/export-collector";

const pedido = { organizationId: "org-1", requestId: "r1", contactId: "c1", externalCustomerId: null };

describe("export LGPD: a foto de perfil do contato", () => {
  it("sai no contato do data.json com origem e data, sem o caminho do arquivo", async () => {
    linhaAtual = LINHA;
    const p = await collectExportData(pedido);
    // CONTROLE: o contato foi lido (senão o caso abaixo seria vazio por outro motivo).
    expect(p.contact?.phone_number).toBe("+5511999998888");
    expect(p.contact?.avatar).toEqual({
      present: true,
      source: "manual",
      updated_at: "2026-12-09T10:00:00.000Z",
    });
    // O caminho interno do bucket não é dado do titular e não vai no pacote.
    expect(JSON.stringify(p.contact)).not.toContain("avatars/manual");
  });

  it("contato sem foto não ganha a chave", async () => {
    linhaAtual = { ...LINHA, avatar_storage_path: null, avatar_source: "whatsapp", avatar_updated_at: null };
    const p = await collectExportData(pedido);
    expect(p.contact?.phone_number).toBe("+5511999998888");
    expect(p.contact && "avatar" in p.contact).toBe(false);
  });
});
