/**
 * Leva 1 — "Uso por tipo" do Jev: decisões do mês corrente por tarefa.
 *
 * O dublê do banco se comporta como o PostgREST no que importa aqui: filtra de verdade
 * (organização, mês, tarefa, `not in`), devolve só a contagem em `head` e corta as linhas lidas
 * em 1000 — a conta só passa de 1000 se for feita no banco.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { lerUsoNoMes } from "@/lib/ai/decisao/uso-no-mes";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

import { UsoPorTipo } from "@/app/app/ai/jev/_components/UsoPorTipo";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const INICIO_DO_MES = new Date("2026-12-01T03:00:00.000Z");

type Linha = { organization_id: string; tarefa: string; concordou: boolean | null; created_at: string };

function linha(tarefa: string, extra: Partial<Linha> = {}): Linha {
  return { organization_id: ORG, tarefa, concordou: null, created_at: "2026-12-10T12:00:00.000Z", ...extra };
}

function bancoCom(linhas: Linha[]) {
  return {
    from(tabela: string) {
      expect(tabela).toBe("jev_observacoes");
      const filtros: Array<(l: Linha) => boolean> = [];
      let head = false;
      let colunas = "";
      let teto = 1000;
      const chain = {
        select: (c: string, o?: { head?: boolean }) => {
          colunas = c;
          head = o?.head === true;
          return chain;
        },
        eq: (col: string, v: unknown) => {
          filtros.push((l) => l[col as keyof Linha] === v);
          return chain;
        },
        gte: (col: string, v: string) => {
          filtros.push((l) => Date.parse(l[col as keyof Linha] as string) >= Date.parse(v));
          return chain;
        },
        not: (col: string, op: string, v: string) => {
          if (op === "is") filtros.push((l) => l[col as keyof Linha] !== null);
          else {
            const lista = v.slice(1, -1).split(",").map((x) => x.replace(/"/g, ""));
            filtros.push((l) => !lista.includes(l[col as keyof Linha] as string));
          }
          return chain;
        },
        limit: (n: number) => {
          teto = Math.min(n, 1000);
          return chain;
        },
        then: (ok: (r: unknown) => unknown, erro?: (e: unknown) => unknown) => {
          const casadas = linhas.filter((l) => filtros.every((f) => f(l)));
          const resposta = head
            ? { data: null, count: casadas.length, error: null }
            : {
                data: casadas.slice(0, teto).map((l) => Object.fromEntries(colunas.split(",").map((c) => [c.trim(), l[c.trim() as keyof Linha]]))),
                count: null,
                error: null,
              };
          return Promise.resolve(resposta).then(ok, erro);
        },
      };
      return chain;
    },
  } as unknown as Parameters<typeof lerUsoNoMes>[0];
}

afterEach(cleanup);

describe("lerUsoNoMes", () => {
  it("conta por tarefa só no mês corrente e só da organização da sessão", async () => {
    const db = bancoCom([
      linha("manipulacao"),
      linha("manipulacao", { concordou: true }),
      linha("manipulacao", { concordou: false }),
      linha("manipulacao", { created_at: "2026-11-30T12:00:00.000Z" }), // mês passado
      linha("manipulacao", { organization_id: OUTRA_ORG }), // outra organização
      linha("roteador", { concordou: true }),
    ]);
    const { uso, erro } = await lerUsoNoMes(db, ORG, INICIO_DO_MES);
    expect(erro).toBeNull();
    expect(uso.desde).toBe(INICIO_DO_MES.toISOString());
    const manip = uso.tipos.find((t) => t.tarefa === "manipulacao");
    expect(manip).toMatchObject({ decisoes: 3, comparadas: 2, concordaram: 1, rotulo: "Perceber tentativa de manipulação" });
    expect(uso.tipos.find((t) => t.tarefa === "roteador")).toMatchObject({ decisoes: 1, comparadas: 1, concordaram: 1 });
    expect(uso.tipos.map((t) => t.tarefa)).toEqual(["manipulacao", "roteador"]);
  });

  it("conta além de 1000 linhas (a conta é no banco, não soma de linhas lidas)", async () => {
    const muitas = Array.from({ length: 2500 }, () => linha("humano"));
    const { uso } = await lerUsoNoMes(bancoCom(muitas), ORG, INICIO_DO_MES);
    expect(uso.tipos).toHaveLength(1);
    expect(uso.tipos[0]).toMatchObject({ tarefa: "humano", decisoes: 2500 });
  });

  it("tarefa desconhecida entra com o nome cru e sem rótulo", async () => {
    const { uso } = await lerUsoNoMes(
      bancoCom([linha("manipulacao"), linha("tarefa_do_futuro"), linha("tarefa_do_futuro"), linha("outra_nova")]),
      ORG,
      INICIO_DO_MES,
    );
    const futuro = uso.tipos.find((t) => t.tarefa === "tarefa_do_futuro");
    expect(futuro).toMatchObject({ decisoes: 2, rotulo: null });
    expect(uso.tipos.find((t) => t.tarefa === "outra_nova")).toMatchObject({ decisoes: 1, rotulo: null });
    expect(uso.mais_tipos).toBe(false);
  });

  it("sem decisões no mês: lista vazia", async () => {
    const { uso, erro } = await lerUsoNoMes(
      bancoCom([linha("manipulacao", { created_at: "2026-11-02T12:00:00.000Z" }), linha("humano", { organization_id: OUTRA_ORG })]),
      ORG,
      INICIO_DO_MES,
    );
    expect(erro).toBeNull();
    expect(uso.tipos).toEqual([]);
    expect(uso.mais_tipos).toBe(false);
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
