/**
 * Mensagem com opções pelo `sendMessageHandler` no Direct oficial: o handler e
 * o adapter do canal social rodam de verdade, contra o dublê compartilhado do
 * handler, o banco em memória do canal (credencial e registro de envio) e um
 * `fetch` falso no papel da Graph API.
 *
 *   - botões no Instagram → a linha guarda o corpo cru e `entrega: "nativa"`;
 *   - respostas rápidas (4+ opções) e Messenger → o adapter devolve
 *     `opcoesComoTexto`, e o UPDATE da linha grava o texto numerado e
 *     `entrega: "texto_numerado"` (é o que a pessoa leu);
 *   - corpo acima de 1024 → o handler numera antes do canal;
 *   - o agente de IA passa pelo mesmo handler e também manda botões.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { bancoFalso } from "./helpers/meta-social-banco-falso";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.db }));

import { sendMessageHandler, type SendMessageHandlerInput } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { textoComOpcoesNumeradas } from "@/lib/channels/opcoes-numeradas";
import type { OutboundInteractive } from "@/lib/channels/types";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const ENROLLMENT = "66666666-6666-4666-8666-666666666666";
const CONTA = "IG-A";
const IGSID = "IGSID-1";

const ctxAutomacao: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "webhook_source", id: ENROLLMENT },
  requestId: "req-direct",
};
const ctxDoAgente: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "ai_agent", id: "agent-engine", role: "manager" },
  requestId: "req-agente-direct",
};

const BOTOES: OutboundInteractive = {
  kind: "buttons",
  items: [
    { id: "moradia", label: "Moradia" },
    { id: "investimento", label: "Investimento" },
  ],
};
const LISTA: OutboundInteractive = {
  kind: "list",
  button_label: "Ver opções",
  items: [
    { id: "a", label: "Casa" },
    { id: "b", label: "Apartamento" },
    { id: "c", label: "Terreno" },
    { id: "d", label: "Sala comercial" },
  ],
};

function conversa() {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    is_group: false,
    group_chat_id: null,
    bot_silenced_until: null,
    provider_conversation_id: IGSID,
    last_inbound_at: new Date(Date.now() - 3_600_000).toISOString(),
    contacts: { phone_number: null, wa_identity: null, wa_lid: null, is_blocked: false },
    channel_sessions: {
      id: SESSION,
      organization_id: ORG,
      provider: "meta_social",
      meta_social_account_id: CONTA,
      waha_session_name: null,
      status: "WORKING",
      archived_at: null,
    },
  };
}

/** A conta na tabela do canal (credencial cifrada) e a Graph falsa. */
function canal(plataforma: "instagram" | "messenger") {
  h.db = bancoFalso({
    channel_sessions: [
      {
        id: SESSION,
        organization_id: ORG,
        provider: "meta_social",
        meta_social_platform: plataforma,
        meta_social_account_id: CONTA,
        meta_social_token_encrypted: "cifrado:TOKEN",
        archived_at: null,
      },
    ],
  }).db;
  const corpos: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      corpos.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ message_id: `mid.${corpos.length}` }), { status: 200 });
    }),
  );
  return corpos;
}

function comOpcoes(
  interactive: OutboundInteractive,
  body = "Qual o objetivo?",
): SendMessageHandlerInput {
  return { conversation_id: CONV, type: "text", body, interactive };
}

/** O último patch de `messages` que corrigiu corpo/opções (o UPDATE pós-envio). */
function correcao(patches: Array<Record<string, unknown>>) {
  return [...patches].reverse().find((p) => "metadata" in p && "body" in p);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("mensagem com opções no Direct oficial", () => {
  it("botões no Instagram: modelo de botões na Graph, linha com corpo cru e entrega nativa, sem correção", async () => {
    const corpos = canal("instagram");
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa() });

    await sendMessageHandler(supabase, ctxAutomacao, comOpcoes(BOTOES));

    expect(corpos).toHaveLength(1);
    expect(corpos[0]!.message).toMatchObject({
      attachment: { payload: { template_type: "button" } },
    });
    const linha = capturas.inserts.messages![0]!;
    expect(linha.body).toBe("Qual o objetivo?");
    expect((linha.metadata as Record<string, unknown>).interactive).toEqual({
      ...BOTOES,
      entrega: "nativa",
    });
    expect(correcao(capturas.patches.messages!)).toBeUndefined();
  });

  it("respostas rápidas (4 opções): o UPDATE grava o texto numerado e entrega texto_numerado", async () => {
    const corpos = canal("instagram");
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa() });

    await sendMessageHandler(supabase, ctxAutomacao, comOpcoes(LISTA));

    const numerado = textoComOpcoesNumeradas("Qual o objetivo?", LISTA);
    expect(corpos).toHaveLength(1);
    expect(corpos[0]!.message).toMatchObject({ text: numerado });
    expect((corpos[0]!.message as { quick_replies: unknown[] }).quick_replies).toHaveLength(4);
    const patch = correcao(capturas.patches.messages!);
    expect(patch?.body).toBe(numerado);
    expect((patch?.metadata as Record<string, unknown>).interactive).toEqual({
      ...LISTA,
      entrega: "texto_numerado",
    });
  });

  it("Messenger: sai numerado, e o UPDATE grava o texto numerado e entrega texto_numerado", async () => {
    const corpos = canal("messenger");
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa() });

    await sendMessageHandler(supabase, ctxAutomacao, comOpcoes(BOTOES));

    const numerado = textoComOpcoesNumeradas("Qual o objetivo?", BOTOES);
    expect(corpos).toHaveLength(1);
    expect(corpos[0]!.message).toEqual({ text: numerado });
    const patch = correcao(capturas.patches.messages!);
    expect(patch?.body).toBe(numerado);
    expect((patch?.metadata as Record<string, unknown>).interactive).toEqual({
      ...BOTOES,
      entrega: "texto_numerado",
    });
  });

  it("corpo acima de 1024 caracteres: o handler numera antes do canal, nenhum botão sai", async () => {
    const corpos = canal("instagram");
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa() });
    const corpo = "x".repeat(1025);

    await sendMessageHandler(supabase, ctxAutomacao, comOpcoes(BOTOES, corpo)).catch(
      () => undefined,
    );

    const linha = capturas.inserts.messages![0]!;
    expect(linha.body).toBe(textoComOpcoesNumeradas(corpo, BOTOES));
    expect((linha.metadata as Record<string, unknown>).interactive).toMatchObject({
      entrega: "texto_numerado",
    });
    for (const c of corpos) expect(c.message).not.toHaveProperty("attachment");
  });

  it("o agente de IA, pelo mesmo handler, também manda botões no Instagram", async () => {
    const corpos = canal("instagram");
    const { supabase, capturas } = criarDubleDoHandler({ conversation: conversa() });

    await sendMessageHandler(supabase, ctxDoAgente, comOpcoes(BOTOES));

    expect(corpos).toHaveLength(1);
    expect(corpos[0]!.message).toMatchObject({
      attachment: { payload: { template_type: "button" } },
    });
    const linha = capturas.inserts.messages![0]!;
    expect((linha.metadata as Record<string, unknown>).interactive).toEqual({
      ...BOTOES,
      entrega: "nativa",
    });
  });
});
