/**
 * Condição de regra sobre as colunas de CPF responde só "está preenchido" /
 * "está vazio" (porte do oficial 1.104, d563ebb760). No fork o motor nem
 * carrega essas colunas (D-216); a guarda cobre contexto que as traga por
 * outro caminho. Sabotagem: tirar a guarda de `matches` deixa os casos vermelhos.
 */
import { describe, expect, it } from "vitest";

import { conditionsSchema, evaluateConditions } from "@/lib/automation/conditions";

describe("colunas de CPF do contato na condição", () => {
  const HASH = "a".repeat(64);
  const contexto = {
    contact: { email: "ana@example.com", cpf_hash: HASH, cpf_encrypted: "\\xc30d" },
  };

  it.each([
    ["contact.cpf_hash", "eq", HASH],
    ["contact.cpf_hash", "neq", "outro"],
    ["contact.cpf_hash", "contains", HASH.slice(0, 8)],
    ["contact.cpf_hash", "not_contains", "zzz"],
    ["contact.cpf_encrypted", "contains", "c30d"],
  ])("%s %s não responde pelo valor", (field, op, value) => {
    const conditions = conditionsSchema.parse([{ field, op, value }]);
    expect(evaluateConditions(conditions, contexto)).toBe(false);
  });

  it("preenchido e vazio seguem respondendo", () => {
    const preenchido = [{ field: "contact.cpf_hash", op: "is_not_empty", value: "" }];
    const vazio = [{ field: "contact.cpf_hash", op: "is_empty", value: "" }];
    expect(evaluateConditions(conditionsSchema.parse(preenchido), contexto)).toBe(true);
    expect(evaluateConditions(conditionsSchema.parse(vazio), contexto)).toBe(false);
    expect(evaluateConditions(conditionsSchema.parse(vazio), { contact: { cpf_hash: null } })).toBe(true);
  });

  it("CONTROLE — outro campo do contato segue comparando pelo valor", () => {
    const conditions = conditionsSchema.parse([{ field: "contact.email", op: "eq", value: "ana@example.com" }]);
    expect(evaluateConditions(conditions, contexto)).toBe(true);
  });
});
