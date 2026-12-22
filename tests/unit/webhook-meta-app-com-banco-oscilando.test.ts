/**
 * O banco que oscila ao ler o app da Meta não pode virar "assinatura errada": o 401 (ou o memo com
 * o par do `.env`) recusaria entregas legítimas. As rotas são as reais, com a leitura real do app.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SEGREDO = "segredo-do-banco-de-teste";
const cifras: Record<string, string> = { "\\xs": SEGREDO, "\\xt": "token-do-banco" };
/** Código que a leitura (por coluna) ou a decifra devolve; ausente = de pé. */
let falha: { coluna?: string; decifra?: string; codigo?: string };

vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/channels/meta/session", () => ({
  metaSessionByWebhookToken: async () => ({ id: "s", organizationId: "o", wabaId: "w" }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      let colunas = "";
      const q: Record<string, unknown> = {
        select: (c: string) => ((colunas = c), q),
        eq: () => q,
        abortSignal: () => q,
        maybeSingle: async () =>
          falha.coluna && colunas.includes(falha.coluna)
            ? { data: null, error: { code: falha.codigo ?? "57014", message: "timeout" } }
            : {
                data: { app_secret_encrypted: "\\xs", verify_token_encrypted: "\\xt", app_id: "1", unified_config_id: "2" },
                error: null,
              },
      };
      return q;
    },
    rpc: async (_n: string, a: { ciphertext: string }) =>
      falha.decifra
        ? { data: null, error: { code: falha.decifra, message: "x" } }
        : { data: cifras[a.ciphertext] ?? null, error: null },
  }),
}));

import { invalidarAppDaMeta } from "@/lib/channels/meta/app";
import { configMetaSocial, invalidarConfigMetaSocial } from "@/lib/channels/meta-social/config";
import { GET as GET_NUMERO, POST as POST_NUMERO } from "@/app/api/v1/webhooks/meta/[token]/route";
import { GET as GET_SOCIAL, POST as POST_SOCIAL } from "@/app/api/v1/webhooks/meta-social/route";
import { NextRequest } from "next/server";

const ctx = { params: Promise.resolve({ token: "t" }) };
function entrega(objeto: string): NextRequest {
  const corpo = JSON.stringify({ object: objeto, entry: [] });
  return new NextRequest("http://x/api/v1/webhooks/x", {
    method: "POST",
    body: corpo,
    headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", SEGREDO).update(corpo).digest("hex")}` },
  });
}
const handshake = () =>
  new NextRequest("http://x/y?hub.mode=subscribe&hub.verify_token=token-do-banco&hub.challenge=ok");

const ROTAS = [
  ["número oficial", () => POST_NUMERO(entrega("whatsapp_business_account"), ctx), () => GET_NUMERO(handshake(), ctx)],
  ["redes sociais", () => POST_SOCIAL(entrega("instagram")), () => GET_SOCIAL(handshake())],
] as const;

beforeEach(() => {
  falha = {};
  vi.stubEnv("META_APP_SECRET", "outro-do-env");
  vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "outro-token-do-env");
  invalidarAppDaMeta();
  invalidarConfigMetaSocial();
});

describe.each(ROTAS)("webhook da Meta: %s", (_nome, post, get) => {
  it.each([
    ["na leitura da linha", { coluna: "app_secret_encrypted" }],
    ["na decifra", { decifra: "57014" }],
  ])("banco oscilando %s: 503, e a reentrega é aceita assim que ele volta", async (_n, f) => {
    falha = f;
    expect((await post()).status).toBe(503);
    expect((await get()).status).toBe(503);
    falha = {};
    expect((await post()).status).toBe(200);
    expect((await get()).status).toBe(200);
  });

  it("controle: segredo que não abre é estado, e não oscilação: vale o .env (401)", async () => {
    falha = { decifra: "39000" };
    expect((await post()).status).toBe(401);
  });
});

describe("configMetaSocial fora do webhook", () => {
  it.each(["app_id", "unified_config_id", "app_secret_encrypted"])("falha ao ler %s: não lança nem vai ao memo", async (coluna) => {
    falha = { coluna };
    await configMetaSocial();
    falha = {};
    expect((await configMetaSocial()).segredos).toContain(SEGREDO);
    expect((await configMetaSocial()).appIds).toContain("1");
  });

  it("clone sem a coluna do login unificado segue com o app da Meta", async () => {
    falha = { coluna: "unified_config_id", codigo: "42703" };
    expect((await configMetaSocial({ lancarSePassageira: true })).appIds).toContain("1");
  });
});
