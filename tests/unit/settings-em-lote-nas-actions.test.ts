/**
 * As actions que gravam MAIS DE UMA folha de `organizations.settings` de uma vez
 * vão ao banco numa chamada só (`fn_atualizar_settings_da_organizacao_em_lote`,
 * 1072). Em laço de uma chave por vez, uma falha na segunda chamada deixava a
 * primeira gravada: a Página nova da Meta com a WABA antiga, ou a opção ligada
 * sem a janela de pós-venda. Aqui a falha do banco é simulada e nada pode ficar
 * gravado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { aplicarLote, type ChamadaDoLote } from "@/tests/helpers/setting-da-organizacao";

const ORG = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  rpcs: [] as Array<{ nome: string; args: unknown }>,
  falhar: false,
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: "11111111-1111-4111-8111-111111111111", support: null })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG })),
  mfaEmDivida: vi.fn(async () => false),
}));
vi.mock("@/lib/auth/pode-administrar-empresa", () => ({ podeAdministrarEmpresa: () => true }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.rpcs.push({ nome, args });
      if (estado.falhar) return { data: null, error: { message: "falha simulada" } };
      if (nome === "fn_atualizar_settings_da_organizacao_em_lote") {
        estado.settings = aplicarLote(estado.settings, (args as unknown as ChamadaDoLote).p_pares);
        return { data: 1, error: null };
      }
      // Qualquer outra RPC (a de uma chave, em laço) grava de verdade aqui —
      // é o que faria o teste reprovar a forma antiga.
      return { data: 1, error: null };
    },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { settings: estado.settings }, error: null }) }),
      }),
    }),
  }),
}));

import { definirClientePelaVenda } from "@/app/actions/settings/definirClientePelaVenda";
import { definirIdentidadeDaConversao } from "@/app/actions/settings/definirIdentidadeDaConversao";

beforeEach(() => {
  estado.settings = { conversions: { report_via_channel: true }, crm: { cliente_pela_agenda: true } };
  estado.rpcs = [];
  estado.falhar = false;
});

describe("identidade da Meta: Página e WABA numa gravação só", () => {
  it("uma chamada com as duas folhas, e as outras chaves intactas", async () => {
    const r = await definirIdentidadeDaConversao({ page_id: "123456", whatsapp_business_account_id: "654321" });
    expect(r).toEqual({ ok: true });
    expect(estado.rpcs).toEqual([
      {
        nome: "fn_atualizar_settings_da_organizacao_em_lote",
        args: {
          p_org: ORG,
          p_pares: [
            { caminho: ["conversions", "meta_page_id"], valor: "123456" },
            { caminho: ["conversions", "meta_whatsapp_business_account_id"], valor: "654321" },
          ],
        },
      },
    ]);
    expect(estado.settings).toEqual({
      conversions: { report_via_channel: true, meta_page_id: "123456", meta_whatsapp_business_account_id: "654321" },
      crm: { cliente_pela_agenda: true },
    });
  });

  it("vazio apaga as duas folhas na mesma chamada (valor nulo, nunca ausente)", async () => {
    estado.settings = { conversions: { meta_page_id: "1", meta_whatsapp_business_account_id: "2" } };
    await definirIdentidadeDaConversao({ page_id: "", whatsapp_business_account_id: "" });
    expect(estado.rpcs).toHaveLength(1);
    expect(estado.settings).toEqual({ conversions: {} });
  });

  it("o banco falha: erro_ao_gravar, uma tentativa só", async () => {
    estado.falhar = true;
    const r = await definirIdentidadeDaConversao({ page_id: "123456", whatsapp_business_account_id: "654321" });
    expect(r).toEqual({ ok: false, error: "erro_ao_gravar" });
    expect(estado.rpcs).toHaveLength(1);
  });
});

describe("cliente pela venda: a opção e a janela numa gravação só", () => {
  it("uma chamada com as duas folhas de crm", async () => {
    const r = await definirClientePelaVenda({ ligado: true, posVendaDias: 2 });
    expect(r).toMatchObject({ ok: true, ligado: true, posVendaDias: 2 });
    expect(estado.rpcs).toEqual([
      {
        nome: "fn_atualizar_settings_da_organizacao_em_lote",
        args: {
          p_org: ORG,
          p_pares: [
            { caminho: ["crm", "cliente_pela_venda"], valor: true },
            { caminho: ["crm", "pos_venda_dias"], valor: 2 },
          ],
        },
      },
    ]);
    expect(estado.settings.crm).toEqual({ cliente_pela_agenda: true, cliente_pela_venda: true, pos_venda_dias: 2 });
  });

  it("o banco falha: erro_ao_gravar, uma tentativa só", async () => {
    estado.falhar = true;
    const r = await definirClientePelaVenda({ ligado: true, posVendaDias: 2 });
    expect(r).toEqual({ ok: false, error: "erro_ao_gravar" });
    expect(estado.rpcs).toHaveLength(1);
  });
});
