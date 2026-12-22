/**
 * A régua de "áudio sem resposta" (oficial #6498), pura. O SQL que lê os
 * carimbos (`temAudioSemResposta`) só se prova contra Postgres de verdade; aqui
 * se prova a decisão sobre eles.
 */
import { describe, expect, it } from "vitest";

import { JANELA_DO_AUDIO_DO_TURNO_MS, audioSemResposta } from "./pausa-por-audio";

describe("audioSemResposta — os três cortes", () => {
  const audio = "2026-10-06T18:00:00.000Z";
  const antes = "2026-10-06T17:59:00.000Z";
  const depois = "2026-10-06T18:01:00.000Z";

  it("áudio mais novo que tudo: sem resposta", () => {
    expect(audioSemResposta({ audioEm: audio, saidaEm: antes, passagemEm: antes, metadata: {}, turnoEm: audio })).toBe(true);
    // O driver `pg` entrega `Date`; o dublê, string. Os dois valem.
    expect(audioSemResposta({ audioEm: new Date(audio), saidaEm: null, passagemEm: null, metadata: null, turnoEm: audio })).toBe(true);
  });

  it("sem áudio, ou áudio já respondido, passado ou devolvido: nada a fazer", () => {
    expect(audioSemResposta({ audioEm: null, saidaEm: null, passagemEm: null, metadata: {}, turnoEm: audio })).toBe(false);
    expect(audioSemResposta({ audioEm: audio, saidaEm: depois, passagemEm: null, metadata: {}, turnoEm: audio })).toBe(false);
    expect(audioSemResposta({ audioEm: audio, saidaEm: null, passagemEm: depois, metadata: {}, turnoEm: audio })).toBe(false);
    expect(
      audioSemResposta({
        audioEm: audio,
        saidaEm: null,
        passagemEm: antes,
        metadata: { ia_retomada: { em: depois, por: "pessoa" } },
        turnoEm: audio,
      }),
    ).toBe(false);
  });

  it("marca de devolução torta não corta (o jsonb é livre)", () => {
    expect(
      audioSemResposta({ audioEm: audio, saidaEm: null, passagemEm: null, metadata: { ia_retomada: { em: "x" } }, turnoEm: audio }),
    ).toBe(true);
  });
});

describe("audioSemResposta — só o áudio deste turno", () => {
  const turno = "2026-10-06T18:00:00.000Z";
  const msAntes = (ms: number) => new Date(Date.parse(turno) - ms).toISOString();
  const fatos = (audioEm: string, turnoEm: unknown = turno) => ({
    audioEm,
    saidaEm: null,
    passagemEm: null,
    metadata: {},
    turnoEm,
  });

  it("áudio de meses atrás sem resposta não passa a conversa", () => {
    expect(audioSemResposta(fatos(msAntes(90 * 24 * 3_600_000)))).toBe(false);
  });

  it("áudio da rajada do turno passa; a borda da janela ainda é do turno", () => {
    expect(audioSemResposta(fatos(msAntes(20_000)))).toBe(true);
    expect(audioSemResposta(fatos(msAntes(JANELA_DO_AUDIO_DO_TURNO_MS)))).toBe(true);
    expect(audioSemResposta(fatos(msAntes(JANELA_DO_AUDIO_DO_TURNO_MS + 1)))).toBe(false);
  });

  it("áudio que chegou depois da mensagem do turno também é do turno", () => {
    expect(audioSemResposta(fatos(new Date(Date.parse(turno) + 5_000).toISOString()))).toBe(true);
  });

  it("sem âncora do turno legível: não passa (sem prova, a IA atende)", () => {
    expect(audioSemResposta(fatos(turno, null))).toBe(false);
    expect(audioSemResposta(fatos(turno, "x"))).toBe(false);
  });
});
