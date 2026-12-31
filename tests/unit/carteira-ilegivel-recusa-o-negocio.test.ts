/**
 * No "Só os seus", "não consegui ler a carteira" não é "cliente sem carteira": criar assim mesmo daria a um
 * atendente o cliente de um colega. Vale para a leitura do contato e para a do vínculo do dono.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { donoQualificado } from "@/lib/carteira/dono";
import { criadorNoModoOwn } from "@/lib/leads/dono-no-modo-own";

const ANA = "11111111-1111-4111-8111-111111111111";
const BRUNO = "22222222-2222-4222-8222-222222222222";
const FALHA = { data: null, error: { message: "canceling statement due to statement timeout" } };

function admin(falha: "contacts" | "vinculo" | "organizations" | null) {
  const from = (tabela: string) => {
    const filtros: Record<string, unknown> = {};
    const q = {
      select: () => q,
      eq: (coluna: string, valor: unknown) => ((filtros[coluna] = valor), q),
      maybeSingle: async () => {
        if (tabela === "organizations" && falha === "organizations") return FALHA;
        if (tabela === "organizations") return { data: { settings: { visibility_mode: "own" } }, error: null };
        if (tabela === "contacts") return falha === "contacts" ? FALHA : { data: { carteira_user_id: BRUNO }, error: null };
        if (filtros.user_id === ANA) return { data: { recebe_atendimento: true }, error: null };
        return falha === "vinculo" ? FALHA : { data: { role: "agent", accepted_at: "2026-01-01", revoked_at: null }, error: null };
      },
    };
    return q;
  };
  return { from } as never;
}

const donoPara = async (falha: Parameters<typeof admin>[0]) =>
  (await criadorNoModoOwn(admin(falha), { organizationId: "org", userId: ANA, papel: "agent", requestId: "r" }))!.donoPara("c1");

describe("carteira ilegível no «Só os seus»", () => {
  it.each(["contacts", "vinculo", "organizations"] as const)("falha ao ler (%s): erro interno, sem o texto do banco", async (falha) => {
    await expect(donoPara(falha)).rejects.toMatchObject({
      status: 500,
      code: "internal_error",
      message: "Não foi possível conferir a carteira do cliente. Tente de novo.",
    });
  });

  it("lendo bem, o cliente do colega é recusado com o motivo", async () => {
    await expect(donoPara(null)).rejects.toMatchObject({ status: 403, code: "carteira_de_outro_vendedor" });
  });

  it("os outros chamadores não mudam: o vínculo ilegível responde que não conta", async () => {
    expect(await donoQualificado(admin("vinculo"), "org", BRUNO)).toBe(false);
  });
});
