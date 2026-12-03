/**
 * D-172 item 2: o histórico do app WhatsApp Business (coexistência) entra no CRM.
 *
 * A Meta entrega no campo `history` (webhooks/reference/history): até 180 dias de conversas 1:1,
 * em fases (0, 1, 2) e pedaços (`chunk_order`), com `progress` 0..100. Mídia vem como
 * `media_placeholder` e o conteúdo chega DEPOIS, num segundo webhook do MESMO campo `history`,
 * mas com `messages` (enviada pelo cliente) ou `message_echoes` (enviada pela empresa) — só para
 * mídia dos últimos 14 dias. Se a empresa recusou compartilhar, chega um `history[].errors` com
 * o código 2593109.
 *
 * O que estes testes fixam:
 * - o normalizador entrega o campo `history` INTEIRO como um evento `history_chunk` (a rota só
 *   guarda; quem processa é a rodada), e NUNCA como `inbound_message`/`outbound_echo` — mensagem
 *   de meses atrás pelo caminho ao vivo acordaria a IA, pausaria o agente e abriria a janela de 24h;
 * - o leitor puro (`lerLoteDoHistorico`) traduz cada forma do payload para o que a importação grava.
 */
import { describe, expect, it } from "vitest";

import { lerLoteDoHistorico } from "@/lib/channels/meta/historico";
import { parseMetaWebhook } from "@/lib/channels/meta/webhook";

const NUMERO_DA_EMPRESA = "15550783881";

function envelope(value: Record<string, unknown>, field = "history") {
  return {
    object: "whatsapp_business_account",
    entry: [{ id: "waba-1", changes: [{ field, value }] }],
  };
}

const metadata = { display_phone_number: NUMERO_DA_EMPRESA, phone_number_id: "pn-1" };

/** O exemplo da referência da Meta, com uma terceira conversa sem telefone (só username). */
const loteDeConversas = {
  messaging_product: "whatsapp",
  metadata,
  history: [
    {
      metadata: { phase: 0, chunk_order: 1, progress: 55 },
      threads: [
        {
          id: "16505551234",
          context: { wa_id: "16505551234", user_id: "US.1" },
          messages: [
            {
              from: NUMERO_DA_EMPRESA,
              id: "wamid.A",
              timestamp: "1739230955",
              type: "text",
              text: { body: "Segue a informação" },
              history_context: { status: "READ" },
            },
            {
              from: NUMERO_DA_EMPRESA,
              id: "wamid.B",
              timestamp: "1739230970",
              type: "media_placeholder",
              history_context: { status: "PLAYED" },
            },
            {
              from: "16505551234",
              from_user_id: "US.1",
              id: "wamid.C",
              timestamp: "1739230971",
              type: "text",
              text: { body: "Obrigado!" },
              history_context: { status: "READ" },
            },
          ],
        },
        {
          id: "12125557890",
          context: { wa_id: "12125557890", user_id: "US.2" },
          messages: [
            {
              from: NUMERO_DA_EMPRESA,
              id: "wamid.D",
              timestamp: "1739230972",
              type: "text",
              text: { body: "Obrigado pelo pedido" },
              history_context: { status: "DELIVERED" },
            },
          ],
        },
        {
          // Usuário com username e telefone indisponível: sem `id` e sem `wa_id`.
          context: { user_id: "US.3", username: "fulano" },
          messages: [
            {
              from_user_id: "US.3",
              id: "wamid.E",
              timestamp: "1739230973",
              type: "text",
              text: { body: "oi" },
              history_context: { status: "READ" },
            },
          ],
        },
      ],
    },
  ],
};

describe("parseMetaWebhook · campo history", () => {
  it("⭐ vira UM evento history_chunk com o value cru, amarrado à WABA e ao número", () => {
    const eventos = parseMetaWebhook(envelope(loteDeConversas) as never);
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({ kind: "history_chunk", wabaId: "waba-1", phoneNumberId: "pn-1" });
    expect((eventos[0] as { value: unknown }).value).toEqual(loteDeConversas);
  });

  it("⭐ a mídia que chega depois (messages sob field history) NÃO vira inbound_message", () => {
    const midia = {
      messaging_product: "whatsapp",
      metadata,
      messages: [
        {
          from: "16505551234",
          from_user_id: "US.1",
          id: "wamid.B2",
          timestamp: "1738796547",
          type: "image",
          image: { caption: "Foto", mime_type: "image/jpeg", sha256: "x", id: "media-1" },
        },
      ],
    };
    const eventos = parseMetaWebhook(envelope(midia) as never);
    expect(eventos.map((e) => e.kind)).toEqual(["history_chunk"]);
  });

  it("⭐ o eco de mídia da empresa (message_echoes sob field history) NÃO vira outbound_echo", () => {
    const eco = {
      messaging_product: "whatsapp",
      metadata,
      message_echoes: [
        {
          from: NUMERO_DA_EMPRESA,
          to: "16505551234",
          id: "wamid.B",
          timestamp: "1738796547",
          type: "image",
          image: { mime_type: "image/jpeg", id: "media-2" },
        },
      ],
    };
    const eventos = parseMetaWebhook(envelope(eco) as never);
    expect(eventos.map((e) => e.kind)).toEqual(["history_chunk"]);
  });

  it("o campo messages comum continua indo pelo caminho ao vivo (nada muda fora de history)", () => {
    const ao_vivo = {
      messaging_product: "whatsapp",
      metadata,
      messages: [{ from: "16505551234", id: "wamid.Z", timestamp: "1", type: "text", text: { body: "oi" } }],
    };
    const eventos = parseMetaWebhook(envelope(ao_vivo, "messages") as never);
    expect(eventos.map((e) => e.kind)).toEqual(["inbound_message"]);
  });
});

describe("lerLoteDoHistorico", () => {
  it("⭐ empresa recusou compartilhar: devolve recusado com o código da Meta", () => {
    const r = lerLoteDoHistorico({
      messaging_product: "whatsapp",
      metadata,
      history: [{ errors: [{ code: 2593109, title: "History sync is turned off" }] }],
    });
    expect(r).toEqual({ tipo: "recusado", codigo: 2593109 });
  });

  it("⭐ conversas: direção, texto, data e marcação da mídia que ainda vai chegar", () => {
    const r = lerLoteDoHistorico(loteDeConversas);
    expect(r.tipo).toBe("conversas");
    if (r.tipo !== "conversas") return;
    expect(r).toMatchObject({ fase: 0, ordem: 1, progresso: 55, semTelefone: 1 });
    expect(r.conversas.map((c) => c.waId)).toEqual(["16505551234", "12125557890"]);

    const [primeira] = r.conversas;
    expect(primeira!.mensagens).toEqual([
      {
        externalId: "wamid.A",
        direcao: "outbound",
        tipo: "text",
        texto: "Segue a informação",
        enviadaEm: new Date(1739230955 * 1000),
        midia: null,
        aguardandoMidia: false,
      },
      {
        externalId: "wamid.B",
        direcao: "outbound",
        tipo: "text",
        texto: null,
        enviadaEm: new Date(1739230970 * 1000),
        midia: null,
        aguardandoMidia: true,
      },
      {
        externalId: "wamid.C",
        direcao: "inbound",
        tipo: "text",
        texto: "Obrigado!",
        enviadaEm: new Date(1739230971 * 1000),
        midia: null,
        aguardandoMidia: false,
      },
    ]);
  });

  it("a conversa sem telefone (username) fica de fora e é contada, não inventada", () => {
    const r = lerLoteDoHistorico(loteDeConversas);
    if (r.tipo !== "conversas") throw new Error("esperava conversas");
    expect(r.conversas.some((c) => c.mensagens.some((m) => m.externalId === "wamid.E"))).toBe(false);
    expect(r.semTelefone).toBe(1);
  });

  it("⭐ wa_id que não é telefone (letras, curto ou longo demais) fica de fora e soma em semTelefone", () => {
    const thread = (wa: string) => ({
      id: wa,
      context: { wa_id: wa },
      messages: [{ from: wa, id: `wamid.${wa}`, timestamp: "5", type: "text", text: { body: "x" } }],
    });
    const r = lerLoteDoHistorico({
      metadata,
      history: [
        {
          metadata: { phase: 0, chunk_order: 1, progress: 10 },
          threads: [thread("fulano.123"), thread("1234567"), thread("1234567890123456"), thread("5511999990000")],
        },
      ],
    });
    if (r.tipo !== "conversas") throw new Error("esperava conversas");
    expect(r.conversas.map((c) => c.waId)).toEqual(["5511999990000"]);
    expect(r.semTelefone).toBe(3);
  });

  it("mensagem sem id ou sem timestamp é descartada (payload capenga não vira linha)", () => {
    const r = lerLoteDoHistorico({
      metadata,
      history: [
        {
          metadata: { phase: 1, chunk_order: 2, progress: 80 },
          threads: [
            {
              id: "5511999990000",
              context: { wa_id: "5511999990000" },
              messages: [
                { from: "5511999990000", timestamp: "1", type: "text", text: { body: "sem id" } },
                { from: "5511999990000", id: "wamid.X", type: "text", text: { body: "sem data" } },
                { from: "5511999990000", id: "wamid.Y", timestamp: "2", type: "text", text: { body: "ok" } },
              ],
            },
          ],
        },
      ],
    });
    if (r.tipo !== "conversas") throw new Error("esperava conversas");
    expect(r.conversas[0]!.mensagens.map((m) => m.externalId)).toEqual(["wamid.Y"]);
  });

  it("⭐ mídia que chega depois: cliente (messages) e empresa (message_echoes)", () => {
    const r = lerLoteDoHistorico({
      metadata,
      messages: [
        {
          from: "16505551234",
          from_user_id: "US.1",
          id: "wamid.C2",
          timestamp: "1738796547",
          type: "image",
          image: { caption: "Foto", mime_type: "image/jpeg", id: "media-1" },
        },
      ],
      message_echoes: [
        {
          from: NUMERO_DA_EMPRESA,
          to: "16505551234",
          id: "wamid.B",
          timestamp: "1738796548",
          type: "document",
          document: { mime_type: "application/pdf", id: "media-2", filename: "orcamento.pdf" },
        },
      ],
    });
    expect(r).toEqual({
      tipo: "midias",
      mensagens: [
        {
          externalId: "wamid.C2",
          waId: "16505551234",
          direcao: "inbound",
          tipo: "image",
          texto: "Foto",
          enviadaEm: new Date(1738796547 * 1000),
          midia: { id: "media-1", mime: "image/jpeg", filename: null, voice: false },
        },
        {
          externalId: "wamid.B",
          waId: "16505551234",
          direcao: "outbound",
          tipo: "document",
          texto: null,
          enviadaEm: new Date(1738796548 * 1000),
          midia: { id: "media-2", mime: "application/pdf", filename: "orcamento.pdf", voice: false },
        },
      ],
    });
  });

  it("value sem nada que se leia: vazio", () => {
    expect(lerLoteDoHistorico({ metadata })).toEqual({ tipo: "vazio" });
    expect(lerLoteDoHistorico(null)).toEqual({ tipo: "vazio" });
  });
});
