import { describe, expect, it } from "vitest";

import { filtroDeAudienciaSchema, temRecorte } from "@/lib/campanhas/audiencia";
import { CRITERIOS_DE_RECORTE } from "./publicoDoAssistente";

/**
 * A tela replica a lista de critérios de recorte (para não puxar o módulo do
 * servidor). Esta cerca prende a cópia à fonte: `temRecorte` em
 * `lib/campanhas/audiencia.ts`. Se um critério novo entrar lá e não aqui, o
 * modo "Uma lista que eu escolho" deixaria o critério escondido no filtro e
 * mandaria para mais gente do que a pessoa escolheu.
 */
const ID = "00000000-0000-4000-8000-000000000001";
const base = filtroDeAudienciaSchema.parse({ incluir_contatos: [ID] }) as Record<string, unknown>;

function preenchido(v: unknown): unknown {
  if (Array.isArray(v)) return ["x"];
  if (v === null) return 1;
  if (typeof v === "number") return v + 1;
  if (typeof v === "boolean") return !v;
  return "x";
}

describe("CRITERIOS_DE_RECORTE x temRecorte", () => {
  it("o filtro só com escolhidos não tem recorte", () => {
    expect(temRecorte(base as never)).toBe(false);
  });

  it("cada critério da tela é recorte para o servidor", () => {
    for (const k of CRITERIOS_DE_RECORTE) {
      expect(k in base, k).toBe(true);
      expect(temRecorte({ ...base, [k]: preenchido(base[k]) } as never), k).toBe(true);
    }
  });

  it("nenhum outro campo do filtro é recorte (a lista da tela está completa)", () => {
    const fora = Object.keys(base).filter((k) => !(CRITERIOS_DE_RECORTE as readonly string[]).includes(k));
    for (const k of fora) {
      expect(temRecorte({ ...base, [k]: preenchido(base[k]) } as never), k).toBe(false);
    }
  });
});
