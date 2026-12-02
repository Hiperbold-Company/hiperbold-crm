/**
 * O `'infinity'` DA RESPOSTA DO DONO só é gravado se o remetente AINDA for o dono.
 *
 * O handler lê a conversa (`c`), envia, e só depois escreve. Se a devolução
 * automática (cron `handoff-devolucao`) ou "Devolver ao automático" soltar o
 * dono nesse meio-tempo, gravar `'infinity'` filtrando só pelo `id` calaria a IA
 * para sempre numa conversa que já não tem dono. O conserto: a escrita do
 * `'infinity'` é própria e leva a condição de dono (`assigned_to_user_id` =
 * remetente, `assignee_kind = 'user'`) e a organização; e envio que FALHOU não
 * grava `'infinity'` (o cliente não recebeu nada).
 *
 * Dublê COMPARTILHADO (`tests/helpers/duble-do-handler.ts`). Limite declarado: ele
 * REGISTRA os filtros mas não os aplica — o que se prova aqui é que a escrita do
 * `'infinity'` sai separada e carrega as condições; o efeito delas numa linha
 * real é o do PostgREST (`eq` em UPDATE), não deste dublê.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: vi.fn() }) } }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "33333333-3333-4333-8333-333333333333";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const SESSAO = "55555555-5555-4555-8555-555555555555";
const DONO = "66666666-6666-4666-8666-666666666666";

function duble() {
  return criarDubleDoHandler({
    conversation: {
      id: CONV,
      organization_id: ORG,
      contact_id: CONTATO,
      channel_session_id: SESSAO,
      is_group: false,
      group_chat_id: null,
      bot_silenced_until: null,
      assigned_to_user_id: DONO,
      assignee_kind: "user",
      metadata: {},
      contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
      channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING" },
    },
    rpcData: {
      organization_id: ORG,
      contact_id: CONTATO,
      conversation_id: CONV,
      service_revision: 1,
      demanda_id: null,
      demanda_revision: null,
      status: "open",
      demanda_fechada_em: null,
    },
  });
}

const ctx: HandlerCtx = { organization_id: ORG, actor: { type: "user", id: DONO }, requestId: "req-dono" };
const entrada = { conversation_id: CONV, type: "text", body: "Oi, sou a atendente." } as SendMessageInput;

// Uma Response NOVA por chamada: o corpo só pode ser lido uma vez.
function waha(resposta: () => Response) {
  vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
  vi.stubEnv("WAHA_API_KEY", "hash123");
  vi.stubGlobal("fetch", vi.fn(async () => resposta()));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("o 'infinity' da resposta do dono", () => {
  // SABOTAGEM: devolver o `'infinity'` ao update geral (filtrado só pelo id).
  it("⭐ sai numa escrita própria, condicionada ao dono e à organização", async () => {
    waha(() => new Response(JSON.stringify({ id: { id: "MSG_OK" } }), { status: 200 }));
    const { supabase, capturas } = duble();

    await sendMessageHandler(supabase, ctx, entrada);

    const patches = capturas.patches.conversations!;
    const geral = patches.find((p) => "last_message_at" in p);
    expect(geral, "o update geral continua existindo").toBeDefined();
    expect(geral!.bot_silenced_until, "o 'infinity' não pode ir no update filtrado só pelo id").toBeUndefined();
    expect(patches.at(-1)).toEqual({ bot_silenced_until: "infinity" });

    const filtros = capturas.filtros.conversations!;
    expect(filtros).toContainEqual({ coluna: "assigned_to_user_id", valor: DONO });
    expect(filtros).toContainEqual({ coluna: "assignee_kind", valor: "user" });
    expect(filtros).toContainEqual({ coluna: "organization_id", valor: ORG });
  });

  it("envio que FALHOU não cala a IA para sempre", async () => {
    waha(() => new Response(JSON.stringify({ error: "session down" }), { status: 500 }));
    const { supabase, capturas } = duble();

    await sendMessageHandler(supabase, ctx, entrada).catch(() => undefined);

    const patches = capturas.patches.conversations!;
    // O caminho chegou à escrita da conversa (senão o "não gravou" não mediria nada).
    expect(patches.some((p) => "last_message_at" in p && !("last_outbound_at" in p))).toBe(true);
    expect(patches.some((p) => p.bot_silenced_until === "infinity")).toBe(false);
  });
});
