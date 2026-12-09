/**
 * Mensagem com opções no Direct do Instagram: botões (até 3), texto numerado
 * com respostas rápidas (4 a 10), texto numerado no resto e na recusa da Meta.
 * O adapter roda de verdade, contra o banco em memória e um `fetch` falso que
 * faz o papel da Graph API; a ida e volta do toque passa pela ingestão real
 * (`lerEventosMetaSocial`) e pelo casamento real (`casarRespostaComOpcao`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { bancoFalso } from "./helpers/meta-social-banco-falso";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.db }));

import { metaSocialAdapter } from "@/lib/channels/meta-social/adapter";
import { formaDasOpcoesNoDirect } from "@/lib/channels/meta-social/opcoes-do-direct";
import { envelopeMetaSocial, lerEventosMetaSocial } from "@/lib/channels/meta-social/webhook";
import { casarRespostaComOpcao, textoComOpcoesNumeradas } from "@/lib/channels/opcoes-numeradas";
import type { OutboundInteractive } from "@/lib/channels/types";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const IG = "IG-A";
const IGSID = "IGSID-1";
const sessao = {
  id: "s1",
  organization_id: ORG,
  provider: "meta_social",
  meta_social_platform: "instagram",
  meta_social_account_id: IG,
  meta_social_token_encrypted: "cifrado:TOKEN-SECRETO",
  archived_at: null,
};

const TRES: OutboundInteractive = {
  kind: "buttons",
  items: [
    { id: "moradia", label: "Moradia" },
    { id: "invest", label: "Investimento" },
    { id: "outro", label: "Outro" },
  ],
};
const CINCO: OutboundInteractive = {
  kind: "list",
  button_label: "Ver opções",
  items: [
    { id: "a", label: "Casa" },
    { id: "b", label: "Apartamento" },
    { id: "c", label: "Terreno" },
    { id: "d", label: "Sala comercial" },
    { id: "e", label: "Galpão" },
  ],
};

afterEach(() => vi.unstubAllGlobals());

type Chamada = { url: string; corpo: Record<string, unknown> };

/** A Graph falsa: responde na ordem dada e guarda o que recebeu. */
function graph(respostas: Array<{ status: number; json: unknown }>) {
  const chamadas: Chamada[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      chamadas.push({ url, corpo: JSON.parse(String(init.body)) as Record<string, unknown> });
      const r = respostas[Math.min(i++, respostas.length - 1)]!;
      return new Response(JSON.stringify(r.json), { status: r.status });
    }),
  );
  return chamadas;
}

const ok = (mid: string) => ({ status: 200, json: { message_id: mid } });

async function enviarComOpcoes(
  body: string,
  interactive: OutboundInteractive,
  plataforma = "instagram",
) {
  const banco = bancoFalso({ channel_sessions: [{ ...sessao, meta_social_platform: plataforma }] });
  h.db = banco.db;
  const beforeSend = vi.fn(async () => undefined);
  const r = await metaSocialAdapter.send({
    organizationId: ORG,
    sessionRef: IG,
    to: "provider-thread",
    kind: "text",
    body,
    interactive,
    providerConversationId: IGSID,
    beforeSend,
  });
  return { r, beforeSend, envios: banco.t("meta_social_envios") };
}

describe("Direct com opções: a forma que sai", () => {
  it("até 3 opções: modelo de botões postback (btn:N), uma chamada, entrega nativa", async () => {
    const chamadas = graph([ok("mid.botoes")]);
    const { r, beforeSend, envios } = await enviarComOpcoes("Qual o seu interesse?", TRES);
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.corpo).toEqual({
      recipient: { id: IGSID },
      message: {
        attachment: {
          type: "template",
          payload: {
            template_type: "button",
            text: "Qual o seu interesse?",
            buttons: [
              { type: "postback", title: "Moradia", payload: "btn:1" },
              { type: "postback", title: "Investimento", payload: "btn:2" },
              { type: "postback", title: "Outro", payload: "btn:3" },
            ],
          },
        },
      },
    });
    // Saiu nativa: o handler grava `entrega: "nativa"`.
    expect(r).toEqual({ externalId: "mid.botoes" });
    expect(beforeSend).toHaveBeenCalledTimes(1);
    // O mid vira registro de envio nosso (o eco do webhook é reconhecido).
    expect(envios.map((e) => e.mid)).toEqual(["mid.botoes"]);
  });

  it("4 a 10 opções: texto numerado COM respostas rápidas (o computador não as mostra)", async () => {
    const chamadas = graph([ok("mid.rapidas")]);
    const { r } = await enviarComOpcoes("Que imóvel procura?", CINCO);
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.corpo).toEqual({
      recipient: { id: IGSID },
      message: {
        text: textoComOpcoesNumeradas("Que imóvel procura?", CINCO),
        quick_replies: [
          { content_type: "text", title: "Casa", payload: "btn:1" },
          { content_type: "text", title: "Apartamento", payload: "btn:2" },
          { content_type: "text", title: "Terreno", payload: "btn:3" },
          { content_type: "text", title: "Sala comercial", payload: "btn:4" },
          { content_type: "text", title: "Galpão", payload: "btn:5" },
        ],
      },
    });
    // O que a pessoa leu é o numerado: o handler grava o texto e `texto_numerado`.
    expect(r).toEqual({ externalId: "mid.rapidas", opcoesComoTexto: true });
  });

  it("título acima de 20 caracteres: texto numerado, sem cortar o rótulo", async () => {
    const longo: OutboundInteractive = {
      kind: "list",
      button_label: "Opções",
      items: [
        { id: "a", label: "Sim" },
        { id: "b", label: "Quero falar com alguém" }, // 22 caracteres
      ],
    };
    const chamadas = graph([ok("mid.texto")]);
    const { r } = await enviarComOpcoes("Posso ajudar?", longo);
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.corpo).toEqual({
      recipient: { id: IGSID },
      message: { text: "Posso ajudar?\n\n1) Sim\n2) Quero falar com alguém" },
    });
    expect(r).toEqual({ externalId: "mid.texto", opcoesComoTexto: true });
  });

  it("botões cujo recuo numerado passaria do teto do Direct: já sai numerado (não parte depois)", () => {
    // 400 "ã" = 400 caracteres e 800 bytes: com as opções numeradas, ~836 bytes.
    const corpo = "ã".repeat(400);
    const numerado = textoComOpcoesNumeradas(corpo, TRES);
    expect(new TextEncoder().encode(numerado).length).toBeLessThanOrEqual(1000);
    expect(
      formaDasOpcoesNoDirect({ plataforma: "instagram", corpo, opcoes: TRES, teto: 1000 }).forma,
    ).toBe("botoes");
    // …e com um teto menor que o numerado, nem desenha.
    expect(
      formaDasOpcoesNoDirect({ plataforma: "instagram", corpo, opcoes: TRES, teto: 820 }),
    ).toEqual({
      forma: "texto",
      motivo: "texto_longo",
    });
    // 500 "ã" = 500 caracteres (cabe nos 640 do modelo) e 1000 bytes: o numerado passa de 1000.
    expect(
      formaDasOpcoesNoDirect({
        plataforma: "instagram",
        corpo: "ã".repeat(500),
        opcoes: TRES,
        teto: 1000,
      }),
    ).toEqual({ forma: "texto", motivo: "texto_longo" });
  });

  it("texto acima de 640 caracteres com botões: texto numerado", () => {
    const forma = formaDasOpcoesNoDirect({
      plataforma: "instagram",
      corpo: "a".repeat(641),
      opcoes: TRES,
      teto: 1000,
    });
    expect(forma).toEqual({ forma: "texto", motivo: "texto_longo" });
    expect(
      formaDasOpcoesNoDirect({
        plataforma: "instagram",
        corpo: "a".repeat(640),
        opcoes: TRES,
        teto: 1000,
      }).forma,
    ).toBe("botoes");
  });

  it("opção com descrição, rótulos que o toque não devolveria à própria opção e o Messenger: texto numerado", () => {
    const comDescricao: OutboundInteractive = {
      kind: "list",
      button_label: "Opções",
      items: [
        { id: "a", label: "Casa", description: "até 2 quartos" },
        { id: "b", label: "Apartamento" },
      ],
    };
    expect(
      formaDasOpcoesNoDirect({
        plataforma: "instagram",
        corpo: "x",
        opcoes: comDescricao,
        teto: 1000,
      }),
    ).toEqual({
      forma: "texto",
      motivo: "descricao",
    });
    // Rótulo "2" na posição 1: o toque em "2" escolheria a opção 2 pelo número.
    const numerico: OutboundInteractive = {
      kind: "buttons",
      items: [
        { id: "dois", label: "2" },
        { id: "um", label: "1" },
      ],
    };
    expect(
      formaDasOpcoesNoDirect({ plataforma: "instagram", corpo: "x", opcoes: numerico, teto: 1000 }),
    ).toEqual({
      forma: "texto",
      motivo: "rotulo_ambiguo",
    });
    expect(
      formaDasOpcoesNoDirect({ plataforma: "messenger", corpo: "x", opcoes: TRES, teto: 2000 }),
    ).toEqual({
      forma: "texto",
      motivo: "plataforma",
    });
  });

  it("no Messenger o adapter manda o texto numerado (o postback de lá não volta)", async () => {
    const chamadas = graph([ok("mid.msgr")]);
    const { r } = await enviarComOpcoes("Qual o seu interesse?", TRES, "messenger");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.corpo).toMatchObject({
      messaging_type: "RESPONSE",
      message: { text: textoComOpcoesNumeradas("Qual o seu interesse?", TRES) },
    });
    expect(r).toEqual({ externalId: "mid.msgr", opcoesComoTexto: true });
  });
});

describe("Direct com opções: recusa da Meta", () => {
  it("4xx de parâmetro nos botões: reenvia o texto numerado UMA vez e avisa o handler", async () => {
    const chamadas = graph([
      {
        status: 400,
        json: { error: { code: 100, message: "(#100) Invalid parameter: template not supported" } },
      },
      ok("mid.reserva"),
    ]);
    const { r, beforeSend, envios } = await enviarComOpcoes("Qual o seu interesse?", TRES);
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]!.corpo.message).toHaveProperty("attachment");
    expect(chamadas[1]!.corpo).toEqual({
      recipient: { id: IGSID },
      message: { text: textoComOpcoesNumeradas("Qual o seu interesse?", TRES) },
    });
    expect(r).toEqual({ externalId: "mid.reserva", opcoesComoTexto: true });
    // Um `beforeSend` só e um registro só: nada duplicado.
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(envios.map((e) => e.mid)).toEqual(["mid.reserva"]);
  });

  it("se o texto numerado também for recusado, sobe o erro — sem terceira tentativa", async () => {
    const chamadas = graph([
      { status: 400, json: { error: { code: 100, message: "(#100) Invalid template payload" } } },
      { status: 400, json: { error: { code: 100, message: "(#100) Invalid parameter" } } },
    ]);
    await expect(enviarComOpcoes("Qual o seu interesse?", TRES)).rejects.toThrow();
    expect(chamadas).toHaveLength(2);
  });

  it("código 100 sem citar a forma com opções (destinatário inválido) NÃO reenvia como texto", async () => {
    const chamadas = graph([
      {
        status: 400,
        json: { error: { code: 100, message: "(#100) The parameter recipient is invalid" } },
      },
      ok("nao-devia"),
    ]);
    await expect(enviarComOpcoes("Qual o seu interesse?", TRES)).rejects.toThrow();
    expect(chamadas).toHaveLength(1);
  });

  it("janela de 24h, token, limite, 5xx e rede NÃO reenviam como texto", async () => {
    const casos = [
      { status: 400, json: { error: { code: 10, message: "outside of allowed window" } } },
      { status: 400, json: { error: { code: 190, message: "Error validating access token" } } },
      {
        status: 400,
        json: { error: { code: 613, message: "Calls to this api have exceeded the rate limit" } },
      },
      { status: 500, json: { error: { code: 2, message: "Service temporarily unavailable" } } },
    ];
    for (const caso of casos) {
      const chamadas = graph([caso, ok("nao-devia")]);
      await expect(enviarComOpcoes("Qual o seu interesse?", TRES)).rejects.toThrow();
      expect(chamadas, JSON.stringify(caso)).toHaveLength(1);
    }
    const chamadas: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        chamadas.push(url);
        throw new TypeError("fetch failed");
      }),
    );
    await expect(enviarComOpcoes("Qual o seu interesse?", TRES)).rejects.toThrow();
    expect(chamadas).toHaveLength(1);
  });

  it("recusa das respostas rápidas também cai para o texto numerado puro, uma vez", async () => {
    const chamadas = graph([
      {
        status: 400,
        json: { error: { code: 100, message: "(#100) Param message[quick_replies] is invalid" } },
      },
      ok("mid.reserva"),
    ]);
    const { r } = await enviarComOpcoes("Que imóvel procura?", CINCO);
    expect(chamadas).toHaveLength(2);
    expect(chamadas[1]!.corpo.message).toEqual({
      text: textoComOpcoesNumeradas("Que imóvel procura?", CINCO),
    });
    expect(r).toEqual({ externalId: "mid.reserva", opcoesComoTexto: true });
  });
});

describe("Direct com opções: o toque volta e escolhe a opção", () => {
  const evento = (item: Record<string, unknown>) =>
    lerEventosMetaSocial(
      envelopeMetaSocial.parse({
        object: "instagram",
        entry: [
          {
            id: IG,
            messaging: [
              {
                sender: { id: IGSID },
                recipient: { id: IG },
                timestamp: 1_765_000_000_000,
                ...item,
              },
            ],
          },
        ],
      }),
    );

  it("toque no botão (postback) vira entrada com o título, que casa com a opção da automação", () => {
    const [e] = evento({
      postback: { mid: "mid.botoes", title: "Investimento", payload: "btn:2" },
    });
    expect(e).toMatchObject({ tipo: "mensagem", direcao: "inbound", texto: "Investimento" });
    const texto = e && e.tipo === "mensagem" ? e.texto : null;
    expect(casarRespostaComOpcao({ texto }, TRES.items)).toBe("invest");
  });

  it("toque na resposta rápida vira mensagem com o título, que casa com a opção", () => {
    const [e] = evento({
      message: { mid: "mid.r", text: "Sala comercial", quick_reply: { payload: "btn:4" } },
    });
    expect(e).toMatchObject({ tipo: "mensagem", direcao: "inbound", texto: "Sala comercial" });
    const texto = e && e.tipo === "mensagem" ? e.texto : null;
    expect(casarRespostaComOpcao({ texto }, CINCO.items)).toBe("d");
  });

  it("todo botão desenhado devolve a própria opção (a guarda da forma vale para o que sai)", () => {
    for (const opcoes of [TRES, CINCO]) {
      const forma = formaDasOpcoesNoDirect({
        plataforma: "instagram",
        corpo: "x",
        opcoes,
        teto: 1000,
      });
      expect(forma.forma).not.toBe("texto");
      for (const item of opcoes.items)
        expect(casarRespostaComOpcao({ texto: item.label }, opcoes.items)).toBe(item.id);
    }
  });
});
