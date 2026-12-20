/**
 * A entrega do aviso ao atendente, pelo webhook REAL da Meta (corpo assinado).
 *
 * O aviso não tem linha em `messages`: o retorno volta pelo rastreio que mandamos
 * no envio e vira uma linha no histórico da execução. Organização é a da conexão
 * que recebeu o webhook; vale o primeiro desfecho.
 */
import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria } from "../helpers/banco-em-memoria";

const ORG = "org-1";
const EXECUCAO = "60000000-0000-4000-8000-000000000001";
const DE_FORA = "60000000-0000-4000-8000-000000000002";
const FONE = "5531999998888";

let banco: BancoEmMemoria;
let erroAoGravar: { code: string; message: string } | null = null;

const { emitirFalha } = vi.hoisted(() => ({ emitirFalha: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/channels/meta/app", () => ({ appDaMeta: async () => ({ appSecret: "segredo", verifyToken: "v" }) }));
vi.mock("@/lib/channels/meta/session", () => ({
  metaSessionByWebhookToken: async () => ({ id: "sess", organizationId: ORG, wabaId: null }),
}));
vi.mock("@/lib/messaging/falha-de-entrega", () => ({
  emitirFalhaDeEntrega: emitirFalha,
  telefoneDoEmbed: () => null,
}));

import { POST } from "@/app/api/v1/webhooks/meta/[token]/route";
import { lerRastreioDoAviso, rastreioDoAviso, referenciaDoAviso } from "@/lib/automacoes/entrega-do-aviso";
import { descreveEvento } from "@/lib/followup/eventos-legiveis";

const REF = referenciaDoAviso(EXECUCAO, "whatsapp:3", "user-1");
const RASTREIO = rastreioDoAviso(EXECUCAO, REF, "whatsapp:3");

beforeEach(() => {
  erroAoGravar = null;
  emitirFalha.mockClear();
  banco = criarBancoEmMemoria(
    {
      messages: [{ id: "m1", organization_id: ORG, external_id: "wamid.CONVERSA", status: "sent", delivered_at: null }],
      followup_enrollments: [
        // Terminada: o status quase sempre chega depois do fim da execução.
        { id: EXECUCAO, organization_id: ORG, lane: "automacao", status: "completed", current_node_id: "fim" },
        { id: DE_FORA, organization_id: "org-2", lane: "automacao", status: "completed", current_node_id: "fim" },
      ],
      followup_enrollment_events: [],
    },
    {
      aoEscrever: {
        followup_enrollment_events: (modo, linhas) => {
          if (modo !== "insert") return null;
          if (erroAoGravar) return erroAoGravar;
          const existe = banco.tabelas["followup_enrollment_events"]!.some(
            (e) =>
              e["enrollment_id"] === linhas[0]!["enrollment_id"] &&
              e["idempotency_key"] === linhas[0]!["idempotency_key"],
          );
          return existe ? { code: "23505", message: "duplicate key" } : null;
        },
      },
    },
  );
});

const eventos = () => banco.tabelas["followup_enrollment_events"]!;

function status(nome: string, over: Record<string, unknown> = {}): Promise<Response> {
  const corpo = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "PN" },
              // Uma organização no corpo não pode valer nada.
              organization_id: "org-2",
              statuses: [
                { id: "wamid.AVISO", status: nome, recipient_id: FONE, biz_opaque_callback_data: RASTREIO, ...over },
              ],
            },
          },
        ],
      },
    ],
  });
  const req = new NextRequest("http://localhost/api/v1/webhooks/meta/t", {
    method: "POST",
    headers: {
      "x-hub-signature-256": "sha256=" + createHmac("sha256", "segredo").update(corpo, "utf8").digest("hex"),
      "content-type": "application/json",
    },
    body: corpo,
  });
  return POST(req, { params: Promise.resolve({ token: "t" }) }) as Promise<Response>;
}

const FALHA = { errors: [{ code: 131026, title: `Undeliverable ${FONE}` }] };

const lido = () => {
  const e = eventos()[0]!;
  return descreveEvento(
    {
      id: "1",
      node_id: String(e["node_id"]),
      event_type: String(e["event_type"]),
      payload: e["payload"] as Record<string, unknown>,
      created_at: "2026-12-20T12:00:00Z",
    },
    {},
    "pt-BR",
  );
};

describe("entrega do aviso ao atendente", () => {
  it("entregue vira uma linha no histórico, mesmo com a execução terminada", async () => {
    expect((await status("delivered")).status).toBe(200);
    expect(eventos()).toHaveLength(1);
    expect(eventos()[0]).toMatchObject({
      organization_id: ORG,
      enrollment_id: EXECUCAO,
      node_id: "fim",
      event_type: "aviso_entregue",
      payload: { aviso: REF, no_id: "whatsapp" },
    });
    expect(lido().titulo).toBe("Aviso entregue ao atendente no WhatsApp");
  });

  it("falha depois do aceite diz o motivo", async () => {
    await status("failed", FALHA);
    expect(eventos()[0]).toMatchObject({ event_type: "aviso_nao_entregue", payload: { codigo: "131026" } });
    expect(lido()).toMatchObject({
      titulo: "O aviso não chegou ao atendente",
      detalhe: "Não foi possível entregar: o número não tem WhatsApp ou o aplicativo está desatualizado.",
    });
  });

  it("código desconhecido e falha sem código têm frase", async () => {
    await status("failed", { errors: [{ code: 999999 }] });
    expect(lido().detalhe).toBe("o WhatsApp devolveu o erro 999999");
    eventos().length = 0;
    await status("failed");
    expect(lido().detalhe).toBe("o WhatsApp não informou o motivo");
  });

  it("execução de outra organização se comporta como inexistente", async () => {
    const r = await status("delivered", { biz_opaque_callback_data: rastreioDoAviso(DE_FORA, REF, "whatsapp:3") });
    expect(r.status).toBe(200);
    expect(eventos()).toHaveLength(0);
  });

  it.each([
    ["lido antes de entregue", ["read", "delivered", "sent"], "aviso_entregue"],
    ["entregue repetido", ["delivered", "delivered", "read"], "aviso_entregue"],
    ["entregue atrasado depois da falha", ["failed", "delivered", "failed"], "aviso_nao_entregue"],
    ["falha depois de entregue", ["delivered", "failed"], "aviso_entregue"],
  ])("%s: uma linha só, e vale o primeiro", async (_nome, ordem, esperado) => {
    for (const s of ordem) expect((await status(s)).status).toBe(200);
    expect(eventos().map((e) => e["event_type"])).toEqual([esperado]);
  });

  it("`sent` sozinho não afirma entrega", async () => {
    await status("sent");
    expect(eventos()).toHaveLength(0);
  });

  it("sem rastreio ou com rastreio alheio, segue como hoje", async () => {
    for (const alheio of [undefined, "pedido-123", "aviso:nao-uuid:x", `aviso:${EXECUCAO}:curta`]) {
      expect((await status("delivered", { biz_opaque_callback_data: alheio })).status).toBe(200);
      expect((await status("failed", { biz_opaque_callback_data: alheio, ...FALHA })).status).toBe(200);
    }
    expect(eventos()).toHaveLength(0);
    expect(emitirFalha).not.toHaveBeenCalled();
    // E a mensagem de conversa continua recebendo o carimbo dela.
    await status("delivered", { id: "wamid.CONVERSA", biz_opaque_callback_data: undefined });
    expect(banco.tabelas["messages"]![0]!["delivered_at"]).toEqual(expect.any(String));
  });

  it("erro do banco não derruba o webhook", async () => {
    erroAoGravar = { code: "57014", message: "timeout" };
    expect((await status("delivered")).status).toBe(200);
  });

  it("nada gravado carrega telefone, id da mensagem ou texto da plataforma", async () => {
    await status("failed", FALHA);
    const tudo = JSON.stringify(eventos());
    for (const proibido of [FONE, "wamid", "Undeliverable"]) expect(tudo).not.toContain(proibido);
  });

  it("a chave não tem a forma da chave de passo do motor", async () => {
    await status("delivered");
    expect(String(eventos()[0]!["idempotency_key"])).not.toMatch(/:[0-9]+$/);
  });
});

describe("rastreio", () => {
  it("ida e volta, inclusive com `:` no nó", () => {
    expect(lerRastreioDoAviso(rastreioDoAviso(EXECUCAO, REF, "a:b:7"))).toEqual({
      enrollmentId: EXECUCAO,
      referencia: REF,
      noId: "a:b",
    });
  });

  it("nó longo demais sai do rastreio e o resto continua legível", () => {
    const r = rastreioDoAviso(EXECUCAO, REF, `${"n".repeat(600)}:1`);
    expect(r.length).toBeLessThanOrEqual(512);
    expect(lerRastreioDoAviso(r)).toEqual({ enrollmentId: EXECUCAO, referencia: REF, noId: null });
  });

  it("cada pessoa e cada passo têm a sua referência", () => {
    const refs = [
      referenciaDoAviso(EXECUCAO, "a:1", "u1"),
      referenciaDoAviso(EXECUCAO, "a:1", "u2"),
      referenciaDoAviso(EXECUCAO, "a:2", "u1"),
    ];
    expect(new Set(refs).size).toBe(3);
    expect(referenciaDoAviso(EXECUCAO, "a:1", "u1")).toBe(refs[0]);
  });
});
