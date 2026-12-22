import { describe, expect, it } from "vitest";

import { montarCartoesDaPassagem, type PassagemDaConversa } from "@/lib/escalacao/cartao-da-passagem";

/**
 * O cartão "Por que a IA passou para você" não pode contar como já dito o que a
 * revisão barrou antes de chegar ao cliente.
 */
const QUEM = { usuarioId: "u-eu", donoId: null, donoNome: null };
const PRECO = "Informei que o plano anual sai por R$ 990 com retorno gratuito";
const OUTRA = "Perguntei qual o melhor horário para a visita";

function passagem(over: Partial<PassagemDaConversa> = {}): PassagemDaConversa {
  return {
    id: "p1",
    origem: "pedido_explicito",
    motivo_codigo: "requested_human",
    title: "preço",
    body: "Cliente quer o preço.",
    notes: null,
    content: null,
    tentativas: [{ o_que: PRECO }, { o_que: OUTRA }],
    cliente_avisado: true,
    aviso_motivo_codigo: null,
    caso_id: null,
    criado_em: "2026-12-21T12:00:00.000Z",
    reconhecido_em: null,
    reconhecido_por: null,
    ...over,
  };
}

const vetado = {
  nome: "send_message",
  estado: "falhou",
  erro: 'frase suspeita: "o plano anual sai por R$ 990 com retorno gratuito" — promessa não autorizada',
};
const enviado = { nome: "send_message", estado: "ok", erro: null };

const ditas = (envios?: unknown) =>
  montarCartoesDaPassagem([passagem({ envios_do_turno: envios })], QUEM)[0]!.tentativas.map(
    (t) => t.o_que,
  );

describe("cartão da passagem x envio barrado", () => {
  it("turno em que nada chegou ao cliente: nenhuma tentativa conta como dita", () => {
    expect(ditas([vetado])).toEqual([]);
  });

  it("com outra mensagem entregue, só sai a tentativa que é a frase barrada", () => {
    expect(ditas([vetado, enviado])).toEqual([OUTRA]);
  });

  it("o aviso de passagem não conta como entrega", () => {
    expect(ditas([vetado, { nome: "request_human_handoff", estado: "ok", erro: null }])).toEqual([]);
  });

  it("sem rastro, ou sem veto, o cartão fica como era", () => {
    expect(ditas(undefined)).toEqual([PRECO, OUTRA]);
    expect(ditas([enviado])).toEqual([PRECO, OUTRA]);
  });
});
