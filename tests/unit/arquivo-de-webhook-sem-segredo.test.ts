// @vitest-environment node
/**
 * D-249 item 5: as fontes do arquivo de webhook (`webhook_events_log`) que não são o WAHA também não guardam
 * o par corpo + assinatura crua nem credencial, porque o arquivo é legível por gerente+ pela REST.
 *
 * Dirige a rota real da Nuvemshop (o caminho mais exposto: a assinatura é HMAC só do corpo, sem carimbo de
 * tempo) com o banco num dublê que guarda o que foi inserido, e confere o que ficou gravado.
 */
import { createHash, createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import { createAdminClient } from "@/lib/supabase/admin";
import { cabecalhosSemSegredo } from "@/lib/webhooks/arquivo-sem-segredo";

const sha = (v: string) => `sha256:${createHash("sha256").update(v, "utf8").digest("hex")}`;

describe("cabecalhosSemSegredo", () => {
  it("tira credencial e troca o valor da assinatura pelo hash", () => {
    const h = new Headers({
      authorization: "Bearer x",
      cookie: "s=1",
      "x-api-key": "k",
      "asaas-access-token": "tok-asaas",
      "x-turnstile-token": "ts",
      "x-linkedstore-hmac-sha256": "deadbeef",
      "x-hub-signature-256": "sha256=abc",
      "user-agent": "Nuvemshop",
    });
    const out = cabecalhosSemSegredo(h);
    expect(Object.keys(out).sort()).toEqual(["user-agent", "x-hub-signature-256", "x-linkedstore-hmac-sha256"]);
    expect(out["x-linkedstore-hmac-sha256"]).toBe(sha("deadbeef"));
    expect(out["x-hub-signature-256"]).toBe(sha("sha256=abc"));
    expect(out["user-agent"]).toBe("Nuvemshop");
  });

  it("assinatura que já chega com cara de hash recebe o hash do mesmo jeito (o remetente não escolhe o formato)", () => {
    const fingido = "sha256:" + "a".repeat(64);
    expect(cabecalhosSemSegredo(new Headers({ "x-webhook-hmac": fingido }))["x-webhook-hmac"]).toBe(sha(fingido));
  });

  it("x-pathname e os irmãos que carregam o caminho (com o token) saem", () => {
    const caminho = "/api/v1/webhooks/waha/tok-0123456789abcdef";
    const h = new Headers({
      "x-pathname": caminho,
      "x-forwarded-uri": caminho,
      "x-original-uri": caminho,
      "x-original-url": caminho,
      "x-rewrite-url": caminho,
      "x-invoke-path": caminho,
      "x-matched-path": caminho,
      "proxy-authorization": "Basic abc",
      "x-webhook-token": "t",
      "x-auth-token": "t",
      apikey: "k",
      "x-access-token": "t",
      "content-type": "application/json",
    });
    expect(cabecalhosSemSegredo(h)).toEqual({ "content-type": "application/json" });
  });

  it("segredos: cabeçalho cujo valor contém o segredo sai; segredo curto ou vazio não conta", () => {
    const token = "tok-0123456789abcdef";
    const h = new Headers({
      referer: `https://x.test/api/v1/webhooks/in/${token}`,
      "x-qualquer": `a-${token}-b`,
      "user-agent": "abc",
    });
    expect(cabecalhosSemSegredo(h, { segredos: [token] })).toEqual({ "user-agent": "abc" });
    // segredo de 3 letras, vazio ou nulo não filtra nada
    expect(Object.keys(cabecalhosSemSegredo(h, { segredos: ["abc", "", null, undefined] })).sort()).toEqual([
      "referer",
      "user-agent",
      "x-qualquer",
    ]);
  });
});

describe("webhook da Nuvemshop: o arquivo não serve de reenvio", () => {
  const SEGREDO = "segredo-do-app";
  const ORG = "11111111-1111-4111-8111-111111111111";
  let inseridos: Array<Record<string, unknown>>;

  beforeEach(() => {
    inseridos = [];
    const cadeia = (tabela: string) => {
      const c: Record<string, unknown> = {};
      const devolve = () => c;
      for (const m of ["select", "eq", "in", "is", "order", "limit"]) c[m] = devolve;
      c.maybeSingle = async () =>
        tabela === "tenant_integrations"
          ? { data: { id: "int-1", organization_id: ORG, webhook_secret_encrypted: "\\x00" }, error: null }
          : { data: null, error: null };
      c.insert = (linha: Record<string, unknown>) => {
        if (tabela === "webhook_events_log") inseridos.push(linha);
        return Promise.resolve({ data: null, error: null });
      };
      c.update = () => c;
      return c;
    };
    vi.mocked(createAdminClient).mockReturnValue({
      from: (t: string) => cadeia(t),
      rpc: async (fn: string) => (fn === "fn_decrypt_oauth" ? { data: SEGREDO, error: null } : { data: null, error: null }),
    } as never);
  });

  it("grava o hash da assinatura, e nem a coluna nem os cabeçalhos levam a assinatura crua", async () => {
    const corpo = JSON.stringify({ store_id: 123, event: "order/created", id: 9 });
    const assinatura = createHmac("sha256", SEGREDO).update(corpo, "utf8").digest("hex");
    const { POST } = await import("@/app/api/v1/webhooks/nuvemshop/[event]/route");
    const res = await POST(
      new NextRequest("http://localhost/api/v1/webhooks/nuvemshop/order-created", {
        method: "POST",
        body: corpo,
        headers: { "content-type": "application/json", "x-linkedstore-hmac-sha256": assinatura, cookie: "s=1" },
      }),
      { params: Promise.resolve({ event: "order-created" }) },
    );
    expect(res.status).toBe(200);
    expect(inseridos).toHaveLength(1);
    const linha = inseridos[0]!;
    expect(linha.signature_header).toBe(sha(assinatura));
    expect(JSON.stringify(linha)).not.toContain(assinatura);
    expect(linha.headers).not.toHaveProperty("cookie");
    // CONTROLE: o corpo fica (é o que o reprocessamento e a investigação leem).
    expect(linha.raw_body).toBe(corpo);
    expect(linha.valid_signature).toBe(true);
  });
});
