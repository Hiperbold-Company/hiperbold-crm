/**
 * D-239: a exclusão programada dos dados de uma organização encerra no provedor também as sessões
 * por QR Code (WAHA), e não só as instâncias por servidor e token (UAZAPI).
 *
 * O que é dublê: o transporte (`getWahaClient`), a face das instâncias (`lib/channels/instancia`) e o
 * banco. O que é real: `encerrarConexoesDaOrganizacao` e `desligarSessoesPorQrDaOrganizacao`, que é
 * o que se mede — quem é desligado, o que conta como encerrado ou falha, e que uma falha do servidor
 * nunca lança (a exclusão segue).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const logoutSession = vi.fn<(nome: string) => Promise<void>>();
const deleteSession = vi.fn<(nome: string) => Promise<void>>();
let wahaConfigurado = true;
vi.mock("@/lib/waha/client", () => ({
  getWahaClient: () => (wahaConfigurado ? { logoutSession, deleteSession } : null),
}));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn() }));
vi.mock("@/lib/channels/meta/webhook-override", () => ({ desfazerWebhookDoNumero: vi.fn() }));

const listarConexoesPorInstancia = vi.fn();
const removerConexaoPorInstancia = vi.fn();
vi.mock("@/lib/channels/instancia", () => ({
  listarConexoesPorInstancia: (...a: unknown[]) => listarConexoesPorInstancia(...a),
  removerConexaoPorInstancia: (...a: unknown[]) => removerConexaoPorInstancia(...a),
}));

import { encerrarConexoesDaOrganizacao } from "@/lib/retencao/exclusao-de-organizacao/conexoes";

type Linha = { id: string; organization_id: string; provider: string; waha_session_name: string | null; archived_at: string | null };

/** Banco de mentira: aplica os filtros `eq` sobre as linhas, como o PostgREST. */
function bancoCom(linhas: Linha[], erro: string | null = null) {
  const filtros: Array<[string, unknown]> = [];
  const consulta = {
    select: () => consulta,
    eq: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return consulta;
    },
    then: (resolve: (r: unknown) => void) =>
      resolve(
        erro
          ? { data: null, error: { message: erro } }
          : { data: linhas.filter((l) => filtros.every(([c, v]) => (l as Record<string, unknown>)[c] === v)), error: null },
      ),
  };
  return { from: (tabela: string) => (tabela === "channel_sessions" ? consulta : null) } as never;
}

const ORG = "org-1";
const linha = (over: Partial<Linha>): Linha => ({
  id: "c",
  organization_id: ORG,
  provider: "waha",
  waha_session_name: "sessao-1",
  archived_at: null,
  ...over,
});

beforeEach(() => {
  wahaConfigurado = true;
  logoutSession.mockReset().mockResolvedValue(undefined);
  deleteSession.mockReset().mockResolvedValue(undefined);
  listarConexoesPorInstancia.mockReset().mockResolvedValue([]);
  removerConexaoPorInstancia.mockReset().mockResolvedValue({ ok: true });
});

describe("exclusão de organização: sessões por QR Code (D-239)", () => {
  it("desliga e apaga no servidor a sessão por QR da organização, e conta como encerrada", async () => {
    const admin = bancoCom([linha({ id: "q1", waha_session_name: "org_aaa_1" })]);
    const r = await encerrarConexoesDaOrganizacao(admin, ORG);
    expect(logoutSession).toHaveBeenCalledWith("org_aaa_1");
    expect(deleteSession).toHaveBeenCalledWith("org_aaa_1");
    expect(r).toEqual({ encerradas: 1, falhas: 0 });
  });

  it("só a organização pedida, só WAHA, e não a sessão já arquivada", async () => {
    const admin = bancoCom([
      linha({ id: "q1", waha_session_name: "minha" }),
      linha({ id: "q2", waha_session_name: "arquivada", archived_at: "2026-11-01T00:00:00Z" }),
      linha({ id: "q3", waha_session_name: "de-outra-org", organization_id: "org-2" }),
      linha({ id: "u1", provider: "uazapi", waha_session_name: null }),
    ]);
    await encerrarConexoesDaOrganizacao(admin, ORG);
    expect(logoutSession.mock.calls.map((c) => c[0])).toEqual(["minha"]);
    expect(deleteSession.mock.calls.map((c) => c[0])).toEqual(["minha"]);
  });

  it("instância por servidor e token continua sendo removida, ao lado da sessão por QR", async () => {
    listarConexoesPorInstancia.mockResolvedValue([{ id: "u1" }]);
    const admin = bancoCom([linha({ id: "q1" })]);
    const r = await encerrarConexoesDaOrganizacao(admin, ORG);
    expect(removerConexaoPorInstancia).toHaveBeenCalledWith(admin, ORG, "u1");
    expect(r).toEqual({ encerradas: 2, falhas: 0 });
  });

  it("servidor do WAHA fora do ar: não lança, conta a falha e segue com as outras sessões", async () => {
    logoutSession.mockImplementation(async (nome) => {
      if (nome === "cai") throw new Error("ECONNREFUSED");
    });
    const admin = bancoCom([linha({ id: "q1", waha_session_name: "cai" }), linha({ id: "q2", waha_session_name: "passa" })]);
    const r = await encerrarConexoesDaOrganizacao(admin, ORG);
    expect(r).toEqual({ encerradas: 1, falhas: 1 });
    expect(deleteSession).toHaveBeenCalledWith("passa");
  });

  it("falha ao listar as instâncias não impede o desligamento das sessões por QR", async () => {
    listarConexoesPorInstancia.mockRejectedValue(new Error("banco fora"));
    const admin = bancoCom([linha({ id: "q1" })]);
    const r = await encerrarConexoesDaOrganizacao(admin, ORG);
    expect(logoutSession).toHaveBeenCalledWith("sessao-1");
    expect(r).toEqual({ encerradas: 1, falhas: 1 });
  });

  it("falha ao ler as sessões por QR vira falha contada, sem lançar", async () => {
    const r = await encerrarConexoesDaOrganizacao(bancoCom([], "timeout"), ORG);
    expect(r).toEqual({ encerradas: 0, falhas: 1 });
    expect(logoutSession).not.toHaveBeenCalled();
  });

  it("instalação sem WAHA configurado: nada a desligar, nem encerrada nem falha", async () => {
    wahaConfigurado = false;
    const r = await encerrarConexoesDaOrganizacao(bancoCom([linha({ id: "q1" })]), ORG);
    expect(r).toEqual({ encerradas: 0, falhas: 0 });
  });
});
