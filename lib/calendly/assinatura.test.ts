import { describe, expect, it } from "vitest";

import { assinarComoOCalendly, conferirAssinaturaDoCalendly } from "./assinatura";

const CHAVE = "a".repeat(64);
const CORPO = '{"event":"invitee.created","payload":{"uri":"x"}}';
const AGORA = 1_800_000_000_000;
const T = Math.floor(AGORA / 1000);

describe("assinatura do webhook do Calendly", () => {
  it("aceita a assinatura válida dentro da janela", () => {
    const cabecalho = assinarComoOCalendly(CORPO, CHAVE, T - 10);
    expect(conferirAssinaturaDoCalendly({ corpo: CORPO, cabecalho, chave: CHAVE, agoraMs: AGORA })).toEqual({ ok: true });
  });

  it("recusa corpo adulterado", () => {
    const cabecalho = assinarComoOCalendly(CORPO, CHAVE, T);
    const r = conferirAssinaturaDoCalendly({ corpo: CORPO.replace("created", "canceled"), cabecalho, chave: CHAVE, agoraMs: AGORA });
    expect(r).toEqual({ ok: false, motivo: "nao_confere" });
  });

  it("recusa chave errada", () => {
    const cabecalho = assinarComoOCalendly(CORPO, "b".repeat(64), T);
    expect(conferirAssinaturaDoCalendly({ corpo: CORPO, cabecalho, chave: CHAVE, agoraMs: AGORA }).ok).toBe(false);
  });

  it("recusa carimbo fora da janela de 180 s, para os dois lados", () => {
    for (const t of [T - 181, T + 181]) {
      const cabecalho = assinarComoOCalendly(CORPO, CHAVE, t);
      expect(conferirAssinaturaDoCalendly({ corpo: CORPO, cabecalho, chave: CHAVE, agoraMs: AGORA })).toEqual({
        ok: false,
        motivo: "fora_da_janela",
      });
    }
  });

  it("recusa cabeçalho malformado ou ausente", () => {
    for (const cabecalho of ["v1=abc", `t=${T}`, `t=x,v1=${"0".repeat(64)}`, `t=${T},v1=zz`, "lixo"]) {
      expect(conferirAssinaturaDoCalendly({ corpo: CORPO, cabecalho, chave: CHAVE, agoraMs: AGORA })).toEqual({
        ok: false,
        motivo: "cabecalho_malformado",
      });
    }
    expect(conferirAssinaturaDoCalendly({ corpo: CORPO, cabecalho: null, chave: CHAVE, agoraMs: AGORA })).toEqual({
      ok: false,
      motivo: "sem_cabecalho",
    });
  });

  it("sem chave, recusa (falha fechada) mesmo com cabeçalho bem formado", () => {
    const cabecalho = assinarComoOCalendly(CORPO, CHAVE, T);
    expect(conferirAssinaturaDoCalendly({ corpo: CORPO, cabecalho, chave: null, agoraMs: AGORA })).toEqual({
      ok: false,
      motivo: "sem_chave",
    });
  });
});
