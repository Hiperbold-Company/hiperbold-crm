import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria } from "../../../../../../tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ banco: null as unknown, processados: [] as Array<{ org: string; evento: string }> }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/calendly/processar", () => ({
  processarAvisoDoCalendly: vi.fn(async (_db: unknown, ctx: { organizationId: string }, evento: string) => {
    estado.processados.push({ org: ctx.organizationId, evento });
    return { acao: "criada", appointmentId: "x" };
  }),
}));

const CHAVE_A = "c".repeat(64);

import { assinarComoOCalendly } from "@/lib/calendly/assinatura";

import { POST } from "./route";

const ORG_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const ORG_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const TOKEN_A = "a1".repeat(24);
const TOKEN_B = "b2".repeat(24);
const config = {
  calendly_user_uri: "u",
  calendly_org_uri: "o",
  calendly_email: null,
  webhook_uri: null,
  event_type_id: "cccccccc-0000-4000-8000-00000000000c",
  owner_user_id: "dddddddd-0000-4000-8000-00000000000d",
  etapa_ao_agendar_id: null,
  etapa_ao_cancelar_id: null,
  importadas: 0,
};

const corpo = JSON.stringify({
  event: "invitee.created",
  // Um organization_id no corpo não pode mudar nada: a org vem do caminho.
  organization_id: ORG_B,
  payload: {
    uri: "https://api.calendly.com/scheduled_events/E/invitees/I",
    scheduled_event: { uri: "https://api.calendly.com/scheduled_events/E", start_time: "2027-01-10T17:00:00Z", end_time: "2027-01-10T17:30:00Z" },
  },
});

function pedido(token: string, assinatura: string | null) {
  const headers = new Headers({ "content-type": "application/json" });
  if (assinatura) headers.set("calendly-webhook-signature", assinatura);
  const req = new Request(`http://localhost/api/v1/webhooks/calendly/${token}`, { method: "POST", headers, body: corpo });
  return POST(req as never, { params: Promise.resolve({ token }) });
}

let banco: BancoEmMemoria;
/** O que o RPC de decifra responde; `null` = o normal, pela cifra. */
let decifra: { data: null; error: { code: string; message: string } } | null = null;
beforeEach(() => {
  decifra = null;
  estado.processados.length = 0;
  banco = criarBancoEmMemoria({
    tenant_integrations: [
      { id: "i-a", organization_id: ORG_A, provider: "calendly", status: "healthy", webhook_path_token: TOKEN_A, webhook_secret_encrypted: "cifrado-a", store_metadata: config },
      { id: "i-b", organization_id: ORG_B, provider: "calendly", status: "disconnected", webhook_path_token: TOKEN_B, webhook_secret_encrypted: "\\x", store_metadata: config },
    ],
    organizations: [
      { id: ORG_A, settings: { calendly: { enabled: true } } },
      { id: ORG_B, settings: { calendly: { enabled: true } } },
    ],
  });
  banco.rpc = (async (_nome: string, a: { ciphertext: string }) =>
    decifra ?? { data: a.ciphertext === "\\xcifrado-a" ? CHAVE_A : null, error: null }) as never;
  estado.banco = banco;
});

const agora = () => Math.floor(Date.now() / 1000);

describe("POST /api/v1/webhooks/calendly/[token]", () => {
  it("resolve a organização SÓ pelo token do caminho", async () => {
    const res = await pedido(TOKEN_A, assinarComoOCalendly(corpo, CHAVE_A, agora()));
    expect(res.status).toBe(200);
    expect(estado.processados).toEqual([{ org: ORG_A, evento: "invitee.created" }]);
  });

  it("assinatura inválida é 401 e não processa", async () => {
    const res = await pedido(TOKEN_A, assinarComoOCalendly(corpo, "e".repeat(64), agora()));
    expect(res.status).toBe(401);
    const res2 = await pedido(TOKEN_A, null);
    expect(res2.status).toBe(401);
    expect(estado.processados).toHaveLength(0);
  });

  it("banco oscilando na decifra ou na empresa: 5xx para o Calendly reentregar, nunca 401 nem 200", async () => {
    const assinatura = () => assinarComoOCalendly(corpo, CHAVE_A, agora());
    decifra = { data: null, error: { code: "57014", message: "statement timeout" } };
    expect((await pedido(TOKEN_A, assinatura())).status).toBe(500);

    // Controle: segredo que não abre (chave trocada) continua assinatura inválida.
    decifra = { data: null, error: { code: "39000", message: "Wrong key or corrupt data" } };
    expect((await pedido(TOKEN_A, assinatura())).status).toBe(401);

    decifra = null;
    const from = banco.from.bind(banco);
    banco.from = ((tabela: string) => {
      const q = from(tabela);
      if (tabela === "organizations") {
        const falha = Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } });
        (q as { maybeSingle: unknown }).maybeSingle = () => falha;
      }
      return q;
    }) as BancoEmMemoria["from"];
    expect((await pedido(TOKEN_A, assinatura())).status).toBe(500);
    expect(estado.processados).toHaveLength(0);
  });

  it("integração desconectada ou token desconhecido é 404", async () => {
    expect((await pedido(TOKEN_B, assinarComoOCalendly(corpo, CHAVE_A, agora()))).status).toBe(404);
    expect((await pedido("f0".repeat(24), assinarComoOCalendly(corpo, CHAVE_A, agora()))).status).toBe(404);
    expect(estado.processados).toHaveLength(0);
  });

  it("recurso desligado na empresa: 200 e nada processado", async () => {
    banco.tabelas.organizations![0]!.settings = { calendly: { enabled: false } };
    const res = await pedido(TOKEN_A, assinarComoOCalendly(corpo, CHAVE_A, agora()));
    expect(res.status).toBe(200);
    expect(estado.processados).toHaveLength(0);
  });
});
