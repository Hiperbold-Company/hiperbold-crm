import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ auditConfirmado: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ auditConfirmado: h.auditConfirmado }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { TEXTO_PADRAO_DO_ACEITE } from "./aceite-do-risco-no-qr";
import { cobrarAceiteDoRisco, lerConfiguracaoDoAceite } from "./aceite-do-risco-no-qr-servidor";

type Linha = { chave: string; valor: string | null };
function banco(linhas: Linha[], error: { message: string } | null = null) {
  const consulta = { in: async () => ({ data: error ? null : linhas, error }) };
  return { from: () => ({ select: () => consulta }) } as never;
}
const LIGADO: Linha = { chave: "EXIGIR_ACEITE_DO_RISCO_NO_QR", valor: "ligado" };
const TEXTO: Linha = { chave: "TEXTO_ACEITE_DO_RISCO_NO_QR", valor: "Meu aviso." };

const pedido = (aceitou: boolean) => ({
  aceitou,
  organizationId: "org-1",
  user: { id: "u1", full_name: "Ana Souza", email: "ana@exemplo.com" },
  requestId: "req-1",
  headers: new Headers(),
  t: (s: string) => s,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.auditConfirmado.mockResolvedValue(true);
});

describe("configuração do aceite", () => {
  it("sem ninguém ligar, não exige e o texto é o padrão", async () => {
    expect(await lerConfiguracaoDoAceite(banco([]))).toEqual({ exigir: false, texto: TEXTO_PADRAO_DO_ACEITE, lida: true });
  });

  it("ligado, exige com o texto gravado; texto em branco volta ao padrão", async () => {
    expect(await lerConfiguracaoDoAceite(banco([LIGADO, TEXTO]))).toMatchObject({ exigir: true, texto: "Meu aviso." });
    expect(await lerConfiguracaoDoAceite(banco([LIGADO, { ...TEXTO, valor: "  " }]))).toMatchObject({
      texto: TEXTO_PADRAO_DO_ACEITE,
    });
  });

  it("banco fora: não lança e não prende ninguém", async () => {
    expect(await lerConfiguracaoDoAceite(banco([], { message: "caiu" }))).toMatchObject({ exigir: false, lida: false });
  });
});

describe("cobrar o aceite antes de criar", () => {
  it("desligado: segue sem registrar nada", async () => {
    expect(await cobrarAceiteDoRisco(banco([]), pedido(false))).toEqual({ ok: true, aceite: null });
    expect(h.auditConfirmado).not.toHaveBeenCalled();
  });

  it("exigido e sem aceite: 422, sem registro", async () => {
    const r = await cobrarAceiteDoRisco(banco([LIGADO]), pedido(false));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(422);
    expect((await r.response.json()).error.code).toBe("aceite_do_risco_obrigatorio");
    expect(h.auditConfirmado).not.toHaveBeenCalled();
  });

  it("aceito: registra quem, a empresa e a versão do texto, e devolve o nome para a tela", async () => {
    const r = await cobrarAceiteDoRisco(banco([LIGADO, TEXTO]), pedido(true));
    expect(r).toMatchObject({ ok: true, aceite: { nome: "Ana Souza" } });
    expect(h.auditConfirmado).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.qr_risk_accepted",
        actorUserId: "u1",
        organizationId: "org-1",
        requestId: "req-1",
        metadata: { texto_hash: createHash("sha256").update("Meu aviso.").digest("hex") },
      }),
    );
  });

  it("registro que não gravou: 503, e quem chamou não cria a conexão", async () => {
    h.auditConfirmado.mockResolvedValue(false);
    const r = await cobrarAceiteDoRisco(banco([LIGADO]), pedido(true));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(503);
  });
});
