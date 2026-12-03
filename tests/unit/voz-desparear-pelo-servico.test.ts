// @vitest-environment node
/**
 * Migration 1081 (D-249): a sessão do usuário não grava `wacalls_session_id` — a chave diz de qual
 * organização são os eventos e as chamadas da sessão de voz, e o gatilho
 * `trg_channel_sessions_trava_roteamento_do_webhook` recusa à sessão mudá-la, inclusive para nulo.
 * Desparear zera essa coluna, então as duas portas que despareiam (`DELETE /api/v1/voice/sessions` e
 * `PUT /api/v1/voice/opt-in` com `enabled: false`) gravam pelo cliente de serviço, filtrando pela
 * organização ativa, depois de `requireSupportWrite` e `requireRole`.
 *
 * O `despareaVoz` é o real; só o banco e o serviço de voz são dublês.
 *
 * SABOTAGEM: passar de volta o cliente da sessão a `despareaVoz` em qualquer das duas rotas deixa o
 * caso correspondente vermelho (o arquivamento aparece com `cliente: "sessao"`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";

const mocks = vi.hoisted(() => ({
  escritasNoCanal: [] as { cliente: "sessao" | "servico"; patch: Record<string, unknown>; filtros: string[] }[],
  logout: vi.fn(),
  apagar: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "admin", idioma: "pt-BR" },
    org: { orgId: "11111111-1111-4111-8111-111111111111", role: "admin" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/hiperbold/acesso-antecipado", () => ({ funcaoVisivel: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/env", () => ({
  env: { WACALLS_API_BASE_URL: "http://voz.invalid", WACALLS_API_TOKEN: "credencial-sintetica" },
}));
vi.mock("@/lib/channels/central-de-pausa", () => ({ fecharAvisoDePausaDoCanalArquivado: async () => undefined }));
vi.mock("@/lib/wacalls/client", () => ({
  getWacallsClient: () => ({ logoutSession: mocks.logout, deleteSession: mocks.apagar }),
  wacallsFriendlyError: () => "Falha no serviço de voz.",
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clienteFalso("sessao") }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso("servico") }));

/** O mesmo dublê para os dois clientes, marcando QUAL escreveu em `channel_sessions`. */
function clienteFalso(cliente: "sessao" | "servico") {
  return {
    from: (tabela: string) => {
      let escrita: { cliente: "sessao" | "servico"; patch: Record<string, unknown>; filtros: string[] } | null =
        null;
      const query = {
        select: () => query,
        eq: (coluna: string, valor: unknown) => {
          escrita?.filtros.push(`${coluna}=${String(valor)}`);
          return query;
        },
        is: () => query,
        maybeSingle: async () =>
          tabela === "channel_sessions"
            ? { data: { id: "canal-voz", wacalls_session_id: "sessao-voz" }, error: null }
            : { data: { enabled: false, risco_aceito_em: null }, error: null },
        update: (patch: Record<string, unknown>) => {
          if (tabela === "channel_sessions") {
            escrita = { cliente, patch, filtros: [] };
            mocks.escritasNoCanal.push(escrita);
          }
          return query;
        },
        upsert: () => query,
        then: (ok: (r: unknown) => unknown) => ok({ data: null, error: null }),
      };
      return query;
    },
  };
}

beforeEach(() => {
  mocks.escritasNoCanal = [];
  mocks.logout.mockReset().mockResolvedValue(undefined);
  mocks.apagar.mockReset().mockResolvedValue(undefined);
});

function arquivamentoPeloServico() {
  return [
    {
      cliente: "servico",
      patch: expect.objectContaining({ wacalls_session_id: null, archived_at: expect.any(String) }),
      filtros: [`organization_id=${ORG}`, "id=canal-voz"],
    },
  ];
}

describe("desparear grava pelo cliente de serviço (1081)", () => {
  it("DELETE /voice/sessions: logout e delete no serviço de voz, e o arquivamento é do serviço", async () => {
    const { DELETE } = await import("@/app/api/v1/voice/sessions/route");
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(mocks.logout).toHaveBeenCalledWith("sessao-voz");
    expect(mocks.apagar).toHaveBeenCalledWith("sessao-voz");
    expect(mocks.escritasNoCanal).toEqual(arquivamentoPeloServico());
  });

  it("PUT /voice/opt-in desligando: o arquivamento é do serviço", async () => {
    const { PUT } = await import("@/app/api/v1/voice/opt-in/route");
    const res = await PUT(
      new Request("http://local/api/v1/voice/opt-in", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      }) as never,
    );
    expect(res.status).toBe(200);
    expect(mocks.logout).toHaveBeenCalledWith("sessao-voz");
    expect(mocks.escritasNoCanal).toEqual(arquivamentoPeloServico());
  });
});
