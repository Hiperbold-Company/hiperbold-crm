/** `{{contact.name}}` usa o nome que o CRM mostra (cadastro, depois perfil do WhatsApp). */
import { describe, expect, it } from "vitest";

import type { FatosDaAutomacao } from "./fatos";
import { renderizar } from "./template-vars";

const nome = (name: string | null, display_name?: string | null) =>
  renderizar(
    "Name: {{contact.name}}",
    { contato: { id: "c", name, display_name, phone_number: "+5535977778888" }, negocio: null, negocios: [], vars: {} } as unknown as FatosDaAutomacao,
    new Date("2026-12-20T12:00:00Z"),
  ).trim();

describe("{{contact.name}} numa automação", () => {
  it("lead novo sem nome no cadastro: vale o nome do perfil", () => {
    expect(nome(null, "Maria Silva")).toBe("Name: Maria Silva");
    expect(nome("  ", "Maria Silva")).toBe("Name: Maria Silva");
  });
  it("o nome do cadastro vence", () => {
    expect(nome("Maria Souza", "mari 🌸")).toBe("Name: Maria Souza");
  });
  it("sem nome nenhum fica vazio: nem telefone, nem identificador técnico", () => {
    expect(nome(null, null)).toBe("Name:");
    expect(nome(null, "5431@lid")).toBe("Name:");
    expect(nome(null)).toBe("Name:");
  });
});
