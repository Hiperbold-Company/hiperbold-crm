import type { WahaClient } from "@/lib/waha/client";
import type * as WahaClientModule from "@/lib/waha/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listarGrupos = vi.fn();
const definirRecebimentoDeGrupos = vi.fn();
vi.mock("@/lib/waha/client", async () => {
  const actual = await vi.importActual<typeof WahaClientModule>("@/lib/waha/client");
  return {
    ...actual,
    getWahaClient: () => ({ listarGrupos, definirRecebimentoDeGrupos } as Partial<WahaClient>),
  };
});

// D-240: o webhook da sessão sai do BANCO (dublê de `webhook-da-sessao-waha`), e a leitura do
// segredo gravado é a do banco de mentira abaixo.
let baseConfigurada: string | null = null;
const webhookDaSessaoWaha = vi.fn();
vi.mock("../webhook-da-sessao-waha", () => ({
  baseDoWebhookDaSessao: () => baseConfigurada,
  webhookDaSessaoWaha: (...a: unknown[]) => webhookDaSessaoWaha(...a),
}));
let segredoGravado: string | null = "\\x00";
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: { webhook_secret_encrypted: segredoGravado }, error: null }),
    };
    return { from: () => q };
  },
}));

import { wahaAdapter } from "./waha";

beforeEach(() => {
  listarGrupos.mockReset();
  definirRecebimentoDeGrupos.mockReset();
  webhookDaSessaoWaha.mockReset();
  baseConfigurada = null;
  segredoGravado = "\\x00";
});

describe("adapter: grupos", () => {
  it("lista grupos pela sessão", async () => {
    listarGrupos.mockResolvedValue([{ chatId: "1@g.us", subject: "A" }]);
    await expect(wahaAdapter.listGroups!({ sessionRef: "s1" })).resolves.toEqual([
      { chatId: "1@g.us", subject: "A" },
    ]);
    expect(listarGrupos).toHaveBeenCalledWith("s1");
  });

  it("repassa a pós-condição do liga/desliga", async () => {
    definirRecebimentoDeGrupos.mockResolvedValue(false);
    await expect(wahaAdapter.setGroupIntake!({ sessionRef: "s1", receive: true })).resolves.toBe(false);
    expect(definirRecebimentoDeGrupos).toHaveBeenCalledWith("s1", true);
  });
});

describe("adapter: grupos — o PUT leva o webhook do banco, nunca o que o GET devolveu (D-240)", () => {
  const ALVO = { organizationId: "org-1", channelSessionId: "sess-1" };
  const WEBHOOK = { url: "https://crm.exemplo.com/api/v1/webhooks/waha/tok", segredo: "s".repeat(64) };

  it("com a base configurada, monta o webhook a partir do banco (só leitura) e o repassa ao transporte", async () => {
    baseConfigurada = "https://crm.exemplo.com";
    webhookDaSessaoWaha.mockResolvedValue(WEBHOOK);
    definirRecebimentoDeGrupos.mockResolvedValue(true);
    await expect(wahaAdapter.setGroupIntake!({ sessionRef: "s1", receive: true, ...ALVO })).resolves.toBe(true);
    expect(webhookDaSessaoWaha).toHaveBeenCalledWith(expect.anything(), ALVO, { gerarSegredo: false });
    expect(definirRecebimentoDeGrupos).toHaveBeenCalledWith("s1", true, WEBHOOK);
  });

  it("segredo gravado mas indisponível agora (decifra falhou): não escreve na sessão e devolve false", async () => {
    baseConfigurada = "https://crm.exemplo.com";
    webhookDaSessaoWaha.mockResolvedValue(null);
    segredoGravado = "\\xabcdef0123";
    await expect(wahaAdapter.setGroupIntake!({ sessionRef: "s1", receive: true, ...ALVO })).resolves.toBe(false);
    expect(definirRecebimentoDeGrupos).not.toHaveBeenCalled();
  });

  it("sessão ainda sem segredo próprio (placeholder): segue sem webhook, porque não há chave a mascarar", async () => {
    baseConfigurada = "https://crm.exemplo.com";
    webhookDaSessaoWaha.mockResolvedValue(null);
    definirRecebimentoDeGrupos.mockResolvedValue(true);
    await expect(wahaAdapter.setGroupIntake!({ sessionRef: "s1", receive: false, ...ALVO })).resolves.toBe(true);
    expect(definirRecebimentoDeGrupos).toHaveBeenCalledWith("s1", false);
  });

  it("sem a base do webhook por sessão (instalação sem URL pública): chamada de sempre, sem consultar o banco", async () => {
    definirRecebimentoDeGrupos.mockResolvedValue(true);
    await wahaAdapter.setGroupIntake!({ sessionRef: "s1", receive: true, ...ALVO });
    expect(webhookDaSessaoWaha).not.toHaveBeenCalled();
    expect(definirRecebimentoDeGrupos).toHaveBeenCalledWith("s1", true);
  });
});
