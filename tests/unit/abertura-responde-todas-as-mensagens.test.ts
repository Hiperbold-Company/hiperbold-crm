/**
 * A abertura manda responder a TODAS as mensagens que o turno tem de responder.
 *
 * O turno do "oi" já lia a pergunta que veio logo depois, mas a instrução mandava
 * responder só ao "oi"; e o turno da pergunta era pulado, porque um turno que a
 * tinha visto já havia respondido. Aqui fica o texto da abertura.
 */
import { describe, expect, it } from "vitest";

import {
  buildOpeningMessage,
  type OutraMensagemDoTurno,
} from "@/lib/agent-engine/agent/abertura/ritual";

type Fala = Record<string, unknown>;
const contexto = (messages: Fala[] = []) =>
  ({ contact: { name: "Cliente", email: null }, messages }) as never;

const abrir = (
  texto: string | undefined,
  outras: OutraMensagemDoTurno[] = [],
  opts: { messages?: Fala[]; remetente?: { name: string | null; phone: string | null } } = {},
): string =>
  buildOpeningMessage(
    null,
    null,
    contexto(opts.messages),
    "sem notas",
    false,
    [],
    "",
    texto,
    opts.remetente,
    "",
    outras,
  );

const depois = (body: string, sender: OutraMensagemDoTurno["sender"] = null) => ({
  body,
  sender,
  antes: false,
});

describe("abertura com mais de uma mensagem a responder", () => {
  it("com uma mensagem só, é a de sempre", () => {
    const abertura = abrir("Bom dia");
    expect(abertura).toContain("## Mensagem atual do cliente — fonte prioritária");
    expect(abertura).toContain('{"texto":"Bom dia"}');
    expect(abertura).toContain("a última inbound do histórico abaixo");
  });

  it("'oi' e a pergunta: as duas, na ordem", () => {
    const abertura = abrir("oi", [depois("Vocês atendem sábado?")]);
    expect(abertura).toContain("O cliente mandou 2 mensagens");
    expect(abertura).toContain('[{"texto":"oi"},{"texto":"Vocês atendem sábado?"}]');
    expect(abertura).not.toContain("Responda a ESTA mensagem");
    expect(abertura).not.toContain("a última inbound do histórico abaixo");
    expect(abertura).not.toContain("remetente");
    expect(abertura).not.toContain("opcao_escolhida");
  });

  it("a que ficou sem resposta vem antes da mensagem do job", () => {
    const abertura = abrir("E tem fidelidade?", [
      { body: "Quanto custa?", sender: null, antes: true },
      depois("Obrigado"),
    ]);
    expect(abertura).toContain(
      '[{"texto":"Quanto custa?"},{"texto":"E tem fidelidade?"},{"texto":"Obrigado"}]',
    );
  });

  it("conta as que têm texto: vazia não entra, e a do job vazia dá lugar à outra", () => {
    expect(abrir("Bom dia", [depois("  ")])).toContain("## Mensagem atual do cliente");
    const abertura = abrir("", [depois("Vocês atendem sábado?")]);
    expect(abertura).toContain('{"texto":"Vocês atendem sábado?"}');
    expect(abertura).not.toContain("Não há texto utilizável");
  });

  it("num grupo, cada mensagem leva quem a escreveu", () => {
    const abertura = abrir("Bom dia", [depois("e os horários?", { name: "Bia", phone: null })], {
      remetente: { name: "Ana", phone: null },
    });
    expect(abertura).toMatch(/"texto":"Bom dia","remetente":"[^"]*Ana/);
    expect(abertura).toMatch(/"texto":"e os horários\?","remetente":"[^"]*Bia/);
  });

  it("a opção escolhida acompanha a mensagem que a escolheu", () => {
    const abertura = abrir("2", [depois("e quanto custa?")], {
      messages: [
        { direction: "outbound", body: "Qual?", opcoes_oferecidas: ["Mensal", "Anual"] },
        { direction: "inbound", body: "2", opcao_escolhida: "Anual" },
        { direction: "inbound", body: "e quanto custa?" },
      ],
    });
    expect(abertura).toContain(
      '[{"texto":"2","opcao_escolhida":"Anual"},{"texto":"e quanto custa?"}]',
    );
    expect(abertura).toContain("A `opcao_escolhida` de um item");
  });

  it("a escolha de uma pergunta antiga não gruda na fala de agora", () => {
    const abertura = abrir("Sim", [depois("e quanto custa?")], {
      messages: [
        { direction: "inbound", body: "Sim", opcao_escolhida: "Sim" },
        { direction: "outbound", body: "Fechado! Mais alguma coisa?" },
        { direction: "inbound", body: "Sim" },
        { direction: "inbound", body: "e quanto custa?" },
      ],
    });
    expect(abertura).toContain('[{"texto":"Sim"},{"texto":"e quanto custa?"}]');
  });
});
