import { describe, expect, it } from "vitest";

import { anotacaoDasRespostas, lerAvisoDoCalendly, linkDaReuniao, telefoneDoConvidado, textoDoLocal } from "./payload";

function aviso(location: unknown, extra: Record<string, unknown> = {}) {
  return {
    event: "invitee.created",
    created_at: "2027-01-01T00:00:00Z",
    payload: {
      uri: "https://api.calendly.com/scheduled_events/E/invitees/I",
      email: "a@b.com",
      campo_novo_do_calendly: { qualquer: true },
      scheduled_event: {
        uri: "https://api.calendly.com/scheduled_events/E",
        name: "Reunião",
        start_time: "2027-01-10T17:00:00.000000Z",
        end_time: "2027-01-10T17:30:00.000000Z",
        location,
      },
      ...extra,
    },
  };
}

function valido(corpo: unknown) {
  const r = lerAvisoDoCalendly(corpo);
  if (r.tipo !== "valido") throw new Error(`esperava válido, veio ${r.tipo}`);
  return r.convidado;
}

describe("payload do Calendly", () => {
  it("join_url do Meet vira o link", () => {
    expect(linkDaReuniao(valido(aviso({ type: "google_conference", join_url: "https://meet.google.com/x" })))).toBe("https://meet.google.com/x");
  });

  it("Meet sem join_url (ainda não gerado) não inventa link", () => {
    const c = valido(aviso({ type: "google_conference" }));
    expect(linkDaReuniao(c)).toBeNull();
    expect(textoDoLocal(c)).toBeNull();
  });

  it("local físico vira texto, e local que é URL vira link", () => {
    expect(textoDoLocal(valido(aviso({ type: "physical", location: "Rua A, 10" })))).toBe("Rua A, 10");
    expect(linkDaReuniao(valido(aviso({ type: "custom", location: "https://zoom.us/j/1" })))).toBe("https://zoom.us/j/1");
  });

  it("sem location nenhuma continua válido", () => {
    const c = valido(aviso(null));
    expect(linkDaReuniao(c)).toBeNull();
  });

  it("evento desconhecido é ignorado, não inválido", () => {
    expect(lerAvisoDoCalendly({ event: "routing_form_submission.created", payload: {} })).toEqual({
      tipo: "ignorado",
      motivo: "evento_desconhecido",
    });
  });

  it("corpo sem o essencial é inválido", () => {
    expect(lerAvisoDoCalendly({ event: "invitee.created", payload: { uri: "x" } }).tipo).toBe("invalido");
    expect(lerAvisoDoCalendly("lixo").tipo).toBe("invalido");
  });

  it("telefone: o do lembrete por SMS vence; senão a resposta de pergunta de telefone", () => {
    expect(telefoneDoConvidado(valido(aviso(null, { text_reminder_number: "+55 35 99148-5627" })))).toBe("+55 35 99148-5627");
    const c = valido(aviso(null, { questions_and_answers: [{ question: "Empresa", answer: "X" }, { question: "Celular", answer: "35991485627" }] }));
    expect(telefoneDoConvidado(c)).toBe("35991485627");
    expect(anotacaoDasRespostas(c)).toContain("Empresa: X");
  });
});
