import { describe, expect, it } from "vitest";

import {
  lerContagensEmUmaPassada,
  parametrosDaPassada,
  placarDaPassada,
  type FiltrosDaPassada,
} from "@/lib/inbox/contagens-em-uma-passada";

/**
 * Oficial #5856 — o lado TypeScript da passada única: o que vai para
 * `fn_inbox_contagens` e como a resposta volta. A regra das contagens (e a
 * igualdade com as seis consultas antigas, sob RLS) é medida em Postgres por
 * `tests/invariants/contagens-em-uma-passada.test.ts`.
 */
const FILTROS: FiltrosDaPassada = {
  organizacao: "org-1",
  canal: "canal-1",
  atendente: null,
  aguardando: true,
  soNaoLidas: false,
  usuario: "eu",
  participadas: ["conv-9"],
  comandos: ["aguardando"],
  desativados: ["canal-off"],
  pessoais: ["contato-p"],
};

describe("parametrosDaPassada", () => {
  it("leva as réguas da rota por nome, e os terminais da lista canônica", () => {
    expect(parametrosDaPassada(FILTROS)).toEqual({
      p_org: "org-1",
      p_canal: "canal-1",
      p_atendente: null,
      p_aguardando: true,
      p_so_nao_lidas: false,
      p_usuario: "eu",
      p_participadas: ["conv-9"],
      p_comandos: ["aguardando"],
      p_terminais: ["closed", "archived"],
      p_desativados: ["canal-off"],
      p_pessoais: ["contato-p"],
    });
  });
});

describe("placarDaPassada — fecha para o lado seguro", () => {
  const CHEIO = { fila: 1, automatico: 2, mine: 3, all: 9, closed: 4, archived: 5 };

  it("resposta completa vira o placar", () => {
    expect(placarDaPassada(CHEIO)).toEqual(CHEIO);
  });

  it.each([
    ["nula", null],
    ["campo faltando", { ...CHEIO, archived: undefined }],
    ["campo não numérico", { ...CHEIO, all: "9" }],
  ])("resposta %s vira null (a rota responde 500, nunca zero inventado)", (_r, cru) => {
    expect(placarDaPassada(cru)).toBeNull();
  });
});

describe("lerContagensEmUmaPassada", () => {
  it("erro do banco volta como erro", async () => {
    const r = await lerContagensEmUmaPassada(
      { rpc: async () => ({ data: null, error: { message: "boom" } }) },
      FILTROS,
    );
    expect(r).toEqual({ erro: "boom" });
  });

  it("chama fn_inbox_contagens e devolve o placar", async () => {
    let nome = "";
    const r = await lerContagensEmUmaPassada(
      {
        rpc: async (n) => {
          nome = n;
          return { data: { fila: 0, automatico: 0, mine: 1, all: 2, closed: 0, archived: 0 }, error: null };
        },
      },
      FILTROS,
    );
    expect(nome).toBe("fn_inbox_contagens");
    expect(r).toEqual({ placar: { fila: 0, automatico: 0, mine: 1, all: 2, closed: 0, archived: 0 } });
  });
});
