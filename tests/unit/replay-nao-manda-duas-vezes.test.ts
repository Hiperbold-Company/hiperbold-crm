/**
 * O REPLAY DO MESMO ENVIO SÓ MANDA A LINHA QUE CONSEGUE TRAVAR.
 *
 * O envio grava a linha `queued`, chama o canal e só depois marca `sent`. Se o
 * processo cai no meio, o job volta com o mesmo id e achava a linha `queued`: ia ao
 * canal de novo, e o cliente recebia a mensagem duas vezes. Agora o replay só leva a
 * linha que diz ter parado ANTES do canal (`lib/messaging/linha-em-espera.ts`).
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
const CONV = "22222222-2222-4222-8222-222222222222";
const MSG = "66666666-6666-4666-8666-666666666666";

const conversa = (status = "WORKING", extra: Record<string, unknown> = {}) => ({
  id: CONV,
  organization_id: ORG,
  contact_id: "33333333-3333-4333-8333-333333333333",
  channel_session_id: "44444444-4444-4444-8444-444444444444",
  is_group: false,
  group_chat_id: null,
  bot_silenced_until: null,
  assigned_to_user_id: null,
  contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
  channel_sessions: { provider: "waha", waha_session_name: "default", status },
  ...extra,
});

const linha = (metadata: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: MSG,
  organization_id: ORG,
  conversation_id: CONV,
  external_id: null,
  type: "text",
  direction: "outbound",
  status: "queued",
  body: "oi",
  sent_via: "ai",
  metadata,
  ...extra,
});

const input = { conversation_id: CONV, type: "text", body: "oi" } as SendMessageInput;
const ctx = (extra: Partial<HandlerCtx> = {}): HandlerCtx => ({
  organization_id: ORG,
  actor: { type: "webhook_source", id: "regra-1" },
  requestId: "req-1",
  internalMessageId: MSG,
  ...extra,
});

function canal() {
  vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
  vi.stubEnv("WAHA_API_KEY", "hash123");
  const envio = vi.fn(async () => new Response(JSON.stringify({ id: { id: "3EB0ABCDEF" } }), { status: 200 }));
  vi.stubGlobal("fetch", envio);
  return () => envio.mock.calls.filter((c) => String((c as unknown[])[0]).includes("/api/sendText")).length;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("replay do mesmo envio", () => {
  it("linha sem marca (em voo, ou saiu e não foi marcada): não vai ao canal e continua como está", async () => {
    const enviadas = canal();
    const { supabase, mensagens } = criarDubleDoHandler({ conversation: conversa(), mensagensIniciais: [linha({})] });

    const m = await sendMessageHandler(supabase, ctx(), input);

    expect(enviadas()).toBe(0);
    expect(m.status).toBe("queued");
    expect(mensagens[0]!.status).toBe("queued");
  });

  it("linha que esperava a conexão: o replay a leva, uma vez, e o seguinte não manda de novo", async () => {
    const enviadas = canal();
    const { supabase, mensagens } = criarDubleDoHandler({
      conversation: conversa(),
      mensagensIniciais: [linha({ queued_reason: "channel_session_not_working", outra: 1 })],
    });

    expect((await sendMessageHandler(supabase, ctx(), input)).status).toBe("sent");
    await sendMessageHandler(supabase, ctx(), input);

    expect(enviadas()).toBe(1);
    expect(mensagens[0]!.metadata).toEqual({ outra: 1 });
  });

  it("dois replays ao mesmo tempo: só um manda", async () => {
    const enviadas = canal();
    const { supabase } = criarDubleDoHandler({
      conversation: conversa(),
      mensagensIniciais: [linha({ queued_reason: "channel_session_not_working" })],
    });

    await Promise.all([sendMessageHandler(supabase, ctx(), input), sendMessageHandler(supabase, ctx(), input)]);

    expect(enviadas()).toBe(1);
  });

  it("conexão ainda caída: a linha recebe o motivo de volta e o próximo replay continua podendo levá-la", async () => {
    const enviadas = canal();
    const { supabase, mensagens } = criarDubleDoHandler({
      conversation: conversa("STARTING"),
      mensagensIniciais: [linha({ queued_reason: "channel_session_not_working" })],
    });

    await sendMessageHandler(supabase, ctx(), input);

    expect(enviadas()).toBe(0);
    expect(mensagens[0]!.metadata).toEqual({ queued_reason: "channel_session_not_working" });
  });

  it("adiada pela agenda: o replay do mesmo envio a leva", async () => {
    const enviadas = canal();
    const { supabase } = criarDubleDoHandler({
      conversation: conversa(),
      mensagensIniciais: [linha({ adiado_sem_envio: true })],
    });

    await sendMessageHandler(supabase, ctx(), input);

    expect(enviadas()).toBe(1);
  });

  it("vetada antes do canal: nenhum replay a manda", async () => {
    const enviadas = canal();
    const { supabase } = criarDubleDoHandler({
      conversation: conversa(),
      mensagensIniciais: [linha({ vetado_sem_envio: true })],
    });

    await sendMessageHandler(supabase, ctx(), input);

    expect(enviadas()).toBe(0);
  });

  it("reenvio manual (`linhaJaTravada`): quem chama já travou, e a linha sem marca sai", async () => {
    const enviadas = canal();
    const { supabase } = criarDubleDoHandler({ conversation: conversa(), mensagensIniciais: [linha({})] });

    await sendMessageHandler(supabase, ctx({ linhaJaTravada: true }), input);

    expect(enviadas()).toBe(1);
  });

  it("a trava sai pelo client de ESCRITA: a sessão não altera `messages`", async () => {
    canal();
    const conversation = conversa();
    const sessao = criarDubleDoHandler({
      conversation,
      mensagensIniciais: [linha({ queued_reason: "channel_session_not_working" })],
    });
    const admin = criarDubleDoHandler({
      conversation,
      mensagensIniciais: [linha({ queued_reason: "channel_session_not_working" })],
    });

    await sendMessageHandler(sessao.supabase, ctx(), input, admin.supabase);

    expect(sessao.capturas.patches.messages).toEqual([]);
    expect(admin.mensagens[0]!.status).toBe("sent");
  });
});

describe("o silêncio curto de quem respondeu sem ser o dono", () => {
  it("vai numa escrita própria, condicionada a nunca encurtar o silêncio gravado", async () => {
    canal();
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa() });

    await sendMessageHandler(
      supabase,
      ctx({ actor: { type: "user", id: "55555555-5555-4555-8555-555555555555" }, internalMessageId: undefined }),
      input,
    );

    const comSilencio = capturas.patches.conversations!.filter((p) => "bot_silenced_until" in p);
    expect(comSilencio).toHaveLength(1);
    expect(Object.keys(comSilencio[0]!)).toEqual(["bot_silenced_until"]);
    const ate = comSilencio[0]!.bot_silenced_until as string;
    expect(capturas.filtros.conversations).toContainEqual({
      coluna: "or",
      valor: `bot_silenced_until.is.null,bot_silenced_until.lt."${ate}"`,
    });
  });
});
