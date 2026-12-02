/**
 * B1: `auditConfirmado` diz se a linha de auditoria foi gravada — a leitura do
 * documento do contato só entrega o número quando a resposta é `true`. O banco
 * aqui é um cliente falso cujo INSERT falha ou passa; a função medida é a real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const banco = { erro: null as { message: string } | null, lancar: false, inserts: [] as unknown[] };

vi.mock("@/lib/env", () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: "sb_secret_de_teste" } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      insert: async (linha: unknown) => {
        if (banco.lancar) throw new Error("conexão caiu");
        banco.inserts.push(linha);
        return { error: banco.erro };
      },
    }),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

import { audit, auditConfirmado } from "./index";

const ENTRADA = { action: "contact.cpf_decrypted" as const, organizationId: "org-1", resourceType: "contact", resourceId: "c-1" };

beforeEach(() => {
  banco.erro = null;
  banco.lancar = false;
  banco.inserts = [];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("auditConfirmado", () => {
  it("INSERT gravado → true", async () => {
    expect(await auditConfirmado(ENTRADA)).toBe(true);
    expect(banco.inserts).toHaveLength(1);
  });

  it("INSERT recusado pelo banco → false", async () => {
    banco.erro = { message: "permission denied" };
    expect(await auditConfirmado(ENTRADA)).toBe(false);
  });

  it("cliente que lança → false (nunca propaga)", async () => {
    banco.lancar = true;
    expect(await auditConfirmado(ENTRADA)).toBe(false);
  });

  it("audit() segue sem resultado e sem lançar na mesma falha", async () => {
    banco.erro = { message: "permission denied" };
    await expect(audit(ENTRADA)).resolves.toBeUndefined();
  });
});
