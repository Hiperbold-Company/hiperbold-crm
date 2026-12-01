/**
 * Leva 1 — "Uso por tipo" do Jev: decisões do mês corrente por tarefa.
 *
 * O dublê do banco se comporta como o PostgREST no que importa aqui: filtra de verdade
 * (organização, mês, tarefa, `not in`), devolve só a contagem em `head` e corta as linhas lidas
 * em 1000 — a conta só passa de 1000 se for feita no banco.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lerUsoNoMes, TIPOS_DESCONHECIDOS_MAX } from "@/lib/ai/decisao/uso-no-mes";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

import { UsoPorTipo } from "@/app/app/ai/jev/_components/UsoPorTipo";

const ORG = "22222222-2222-4222-8222-222222222222";
const INICIO_DO_MES = new Date("2026-12-01T03:00:00.000Z");

type Linha = { tarefa: string; decisoes: number | string; comparadas: number | string; concordaram: number | string };

const linha = (tarefa: string, decisoes: number | string, comparadas = 0, concordaram = 0): Linha => ({
  tarefa,
  decisoes,
  comparadas,
  concordaram,
});

/**
 * A agregação é a RPC `fn_jev_uso_no_mes` (migration 1037); a prova de que ela conta só o mês e só a
 * organização, e além de 1000 linhas, está em `tests/invariants/leva2-rpcs-de-contagem.test.ts`.
 * Aqui: o contrato com a RPC e o que o TypeScript faz com as linhas (rótulo, desconhecidas, teto).
 */
function bancoCom(data: Linha[] | null, error: { message: string } | null = null) {
  const chamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chamadas.push({ nome, args });
      return { data, error };
    },
  } as unknown as Parameters<typeof lerUsoNoMes>[0];
  return Object.assign(db, { chamadas });
}

afterEach(cleanup);

describe("lerUsoNoMes", () => {
  it("uma só chamada à RPC, com a organização e o início do mês", async () => {
    const db = bancoCom([linha("manipulacao", 3, 2, 1), linha("roteador", 1, 1, 1)]);
    const { uso, erro } = await lerUsoNoMes(db, ORG, INICIO_DO_MES);
    expect(erro).toBeNull();
    expect(db.chamadas).toEqual([
      { nome: "fn_jev_uso_no_mes", args: { p_org: ORG, p_desde: INICIO_DO_MES.toISOString() } },
    ]);
    expect(uso.desde).toBe(INICIO_DO_MES.toISOString());
    expect(uso.tipos.find((t) => t.tarefa === "manipulacao")).toMatchObject({
      decisoes: 3,
      comparadas: 2,
      concordaram: 1,
      rotulo: "Perceber tentativa de manipulação",
    });
    expect(uso.tipos.map((t) => t.tarefa)).toEqual(["manipulacao", "roteador"]);
  });

  it("bigint vindo como texto vira número (além de 1000)", async () => {
    const { uso } = await lerUsoNoMes(bancoCom([linha("humano", "2500")]), ORG, INICIO_DO_MES);
    expect(uso.tipos[0]).toMatchObject({ tarefa: "humano", decisoes: 2500 });
  });

  it("tarefa desconhecida entra com o nome cru e sem rótulo", async () => {
    const { uso } = await lerUsoNoMes(
      bancoCom([linha("manipulacao", 1), linha("tarefa_do_futuro", 2), linha("outra_nova", 1)]),
      ORG,
      INICIO_DO_MES,
    );
    expect(uso.tipos.find((t) => t.tarefa === "tarefa_do_futuro")).toMatchObject({ decisoes: 2, rotulo: null });
    expect(uso.tipos.find((t) => t.tarefa === "outra_nova")).toMatchObject({ decisoes: 1, rotulo: null });
    expect(uso.mais_tipos).toBe(false);
  });

  it("passou do teto de desconhecidos: fica com os mais usados e avisa mais_tipos", async () => {
    const muitos = Array.from({ length: TIPOS_DESCONHECIDOS_MAX + 2 }, (_, i) => linha(`nova_${i}`, i + 1));
    const { uso } = await lerUsoNoMes(bancoCom(muitos), ORG, INICIO_DO_MES);
    expect(uso.tipos).toHaveLength(TIPOS_DESCONHECIDOS_MAX);
    expect(uso.mais_tipos).toBe(true);
    expect(uso.tipos[0]!.decisoes).toBe(TIPOS_DESCONHECIDOS_MAX + 2);
  });

  it("sem decisões no mês: lista vazia", async () => {
    const { uso, erro } = await lerUsoNoMes(bancoCom([]), ORG, INICIO_DO_MES);
    expect(erro).toBeNull();
    expect(uso.tipos).toEqual([]);
    expect(uso.mais_tipos).toBe(false);
  });

  it("falha da RPC volta como erro e lista vazia", async () => {
    const { uso, erro } = await lerUsoNoMes(bancoCom(null, { message: "boom" }), ORG, INICIO_DO_MES);
    expect(erro).toBe("boom");
    expect(uso.tipos).toEqual([]);
  });
});

describe("UsoPorTipo (tela)", () => {
  it("mostra rótulo, volume e % de concordância; o desconhecido com o nome cru", () => {
    render(
      <UsoPorTipo
        uso={{
          desde: INICIO_DO_MES.toISOString(),
          mais_tipos: false,
          tipos: [
            { tarefa: "manipulacao", rotulo: "Perceber tentativa de manipulação", decisoes: 4, comparadas: 4, concordaram: 3 },
            { tarefa: "tarefa_do_futuro", rotulo: null, decisoes: 2, comparadas: 0, concordaram: 0 },
          ],
        }}
      />,
    );
    const linhas = screen.getAllByTestId("jev-uso-linha");
    expect(linhas).toHaveLength(2);
    expect(linhas[0]!.textContent).toContain("Perceber tentativa de manipulação");
    expect(linhas[0]!.textContent).toContain("4");
    expect(linhas[0]!.textContent).toContain("75%");
    expect(linhas[1]!.textContent).toContain("tarefa_do_futuro");
    expect(linhas[1]!.textContent).not.toContain("%");
  });

  it("sem decisões: estado vazio legível", () => {
    render(<UsoPorTipo uso={{ desde: INICIO_DO_MES.toISOString(), mais_tipos: false, tipos: [] }} />);
    expect(screen.getByTestId("jev-uso-vazio").textContent).toBe("Nenhuma decisão do Jev neste mês ainda.");
  });

  it("dado ausente (imagem anterior): não desenha nada", () => {
    const { container } = render(<UsoPorTipo uso={undefined} />);
    expect(container.firstChild).toBeNull();
  });
});
