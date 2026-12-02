/**
 * A gravação de "Bloquear chamadas recebidas".
 *
 * O que se prova: só o admin da empresa EM ACESSO ANTECIPADO da voz grava (a
 * Server Action é endpoint público — a tela esconder não basta); o org vem da
 * sessão; o merge do jsonb preserva o resto de `settings`; a troca entra no
 * audit log; suporte temporário é recusado antes de qualquer leitura.
 *
 * SABOTAGEM: tirar o `funcaoVisivel("voz-whatsapp", …)` da action deixa o
 * primeiro caso vermelho.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  loadAuthUser: vi.fn(),
  resolveActiveOrg: vi.fn(),
  mfaEmDivida: vi.fn(),
  createAdminClient: vi.fn(),
  supportWriteError: vi.fn(),
  vozVisivel: false,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: mocks.loadAuthUser,
  resolveActiveOrg: mocks.resolveActiveOrg,
  mfaEmDivida: mocks.mfaEmDivida,
}));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: mocks.supportWriteError }));
vi.mock("@/lib/hiperbold/acesso-antecipado", () => ({ funcaoVisivel: () => mocks.vozVisivel }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));

import { definirBloqueioDeChamadas } from "./definirBloqueioDeChamadas";

const USER = { id: "00000000-0000-4000-8000-000000000001", support: null, is_platform_admin: false };
const ORG = "11111111-1111-4111-8111-111111111111";

/**
 * O banco só pela RPC atômica (`fn_atualizar_setting_da_organizacao`): a action não lê nem regrava
 * `settings` inteiro. `linhas` = o que a função devolve (0 = organização não encontrada).
 */
function adminQueGrava(opts: { linhas?: number; erro?: string } = {}) {
  const gravado = { updates: [] as Array<Record<string, unknown>>, leituras: 0 };
  const admin = {
    from() {
      gravado.leituras += 1;
      throw new Error("a action não pode ler/regravar organizations direto");
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      expect(nome).toBe("fn_atualizar_setting_da_organizacao");
      gravado.updates.push(args);
      return opts.erro ? { data: null, error: { message: opts.erro } } : { data: opts.linhas ?? 1, error: null };
    },
  };
  return { admin, gravado };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.vozVisivel = true;
  mocks.loadAuthUser.mockResolvedValue(USER);
  mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role: "admin" });
  mocks.mfaEmDivida.mockResolvedValue(false);
  mocks.supportWriteError.mockReturnValue(null);
});

describe("definirBloqueioDeChamadas", () => {
  it("empresa fora do acesso antecipado da voz não grava", async () => {
    mocks.vozVisivel = false;
    const { admin, gravado } = adminQueGrava();
    mocks.createAdminClient.mockReturnValue(admin);
    expect(await definirBloqueioDeChamadas(true)).toEqual({ ok: false, error: "forbidden_role" });
    expect(gravado.updates).toHaveLength(0);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("quem não é admin não grava", async () => {
    mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role: "manager" });
    const { admin, gravado } = adminQueGrava();
    mocks.createAdminClient.mockReturnValue(admin);
    expect(await definirBloqueioDeChamadas(true)).toEqual({ ok: false, error: "forbidden_role" });
    expect(gravado.updates).toHaveLength(0);
  });

  it("suporte temporário é recusado antes de ler o banco", async () => {
    mocks.supportWriteError.mockReturnValue("support_read_only");
    const { admin, gravado } = adminQueGrava();
    mocks.createAdminClient.mockReturnValue(admin);
    expect(await definirBloqueioDeChamadas(true)).toEqual({ ok: false, error: "forbidden_role" });
    expect(gravado.leituras).toBe(0);
    expect(gravado.updates).toHaveLength(0);
  });

  it("valor que não é booleano é recusado", async () => {
    expect(await definirBloqueioDeChamadas("sim" as unknown as boolean)).toEqual({
      ok: false,
      error: "validation_failed",
    });
  });

  it("admin em acesso antecipado grava na organização da sessão, preserva o resto e audita", async () => {
    const { admin, gravado } = adminQueGrava();
    mocks.createAdminClient.mockReturnValue(admin);
    expect(await definirBloqueioDeChamadas(true)).toEqual({ ok: true });
    // Só a chave `calls.block_incoming`, na organização da sessão: o resto de `settings` nem passa pelo Node.
    expect(gravado.updates).toEqual([{ p_org: ORG, p_caminho: ["calls", "block_incoming"], p_valor: true }]);
    expect(gravado.leituras).toBe(0);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "calls.block_incoming_updated",
        organizationId: ORG,
        metadata: { ligado: true },
      }),
    );
  });

  it("falha do banco não audita e devolve erro_ao_gravar", async () => {
    for (const opts of [{ erro: "fora do ar" }, { linhas: 0 }]) {
      vi.clearAllMocks();
      const { admin } = adminQueGrava(opts);
      mocks.createAdminClient.mockReturnValue(admin);
      expect(await definirBloqueioDeChamadas(false)).toEqual({ ok: false, error: "erro_ao_gravar" });
      expect(mocks.audit).not.toHaveBeenCalled();
    }
  });
});
