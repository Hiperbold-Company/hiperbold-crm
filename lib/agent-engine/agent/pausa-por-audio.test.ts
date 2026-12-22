/**
 * A régua de "áudio sem resposta" (oficial #6498), pura. O SQL que lê os
 * carimbos (`temAudioSemResposta`) só se prova contra Postgres de verdade; aqui
 * se prova a decisão sobre eles.
 */
import { describe, expect, it } from "vitest";

import { audioSemResposta } from "./pausa-por-audio";

describe("audioSemResposta — os três cortes", () => {
  const audio = "2026-10-06T18:00:00.000Z";
  const antes = "2026-10-06T17:59:00.000Z";
  const depois = "2026-10-06T18:01:00.000Z";

  it("áudio mais novo que tudo: sem resposta", () => {
    expect(audioSemResposta({ audioEm: audio, saidaEm: antes, passagemEm: antes, metadata: {} })).toBe(true);
    // O driver `pg` entrega `Date`; o dublê, string. Os dois valem.
    expect(audioSemResposta({ audioEm: new Date(audio), saidaEm: null, passagemEm: null, metadata: null })).toBe(true);
  });

  it("sem áudio, ou áudio já respondido, passado ou devolvido: nada a fazer", () => {
    expect(audioSemResposta({ audioEm: null, saidaEm: null, passagemEm: null, metadata: {} })).toBe(false);
    expect(audioSemResposta({ audioEm: audio, saidaEm: depois, passagemEm: null, metadata: {} })).toBe(false);
    expect(audioSemResposta({ audioEm: audio, saidaEm: null, passagemEm: depois, metadata: {} })).toBe(false);
    expect(
      audioSemResposta({
        audioEm: audio,
        saidaEm: null,
        passagemEm: antes,
        metadata: { ia_retomada: { em: depois, por: "pessoa" } },
      }),
    ).toBe(false);
  });

  it("marca de devolução torta não corta (o jsonb é livre)", () => {
    expect(
      audioSemResposta({ audioEm: audio, saidaEm: null, passagemEm: null, metadata: { ia_retomada: { em: "x" } } }),
    ).toBe(true);
  });
});
