import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { releituraDoModoDeTesteAlcanca } from "@/lib/ai/elegibilidade/pre-go-live-no-envio";

/**
 * Bug de 08/12/2026: a pausa/modo de teste da IA do canal (`pre_go_live`)
 * falhava o nó "Mensagem" das automações do Instagram ("Envio automático
 * bloqueado pelo modo de teste do canal"). A releitura do envio passou a valer
 * só para mensagem escrita pela IA.
 */
describe("a pausa da IA do canal só alcança mensagem escrita pela IA", () => {
  it("mensagem da IA continua bloqueada pela releitura", () => {
    expect(releituraDoModoDeTesteAlcanca("ai")).toBe(true);
  });

  it.each(["automation", "user", "system"] as const)("%s não passa pela releitura", (origem) => {
    expect(releituraDoModoDeTesteAlcanca(origem)).toBe(false);
  });

  it("o envio decide pela AUTORIA (origemDaMensagem), não por 'não é humano'", () => {
    const fonte = readFileSync("app/api/v1/messages/_handler.ts", "utf8");
    expect(fonte).toContain("releituraDoModoDeTesteAlcanca(origemDaMensagem(ctx.actor))");
    expect(fonte).not.toMatch(/ctx\.actor\.type === "user" \? null : await decidirPreGoLiveDoCanalViaSupabase/);
  });
});
