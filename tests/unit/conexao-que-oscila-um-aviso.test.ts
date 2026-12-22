import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria, type Linha } from "../helpers/banco-em-memoria";

/**
 * AS IDAS E VOLTAS DA CONEXÃO SÃO UM AVISO SÓ (oficial #6098). O fato é o que fica na Central depois
 * de uma sequência de quedas, com o relógio controlado.
 */
vi.mock("@/lib/channels/aviso-por-email", () => ({ avisarConexaoPorEmail: vi.fn(async () => "enviado") }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { sincronizarSaudeDaConexao } from "@/lib/channels/health";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
let banco: BancoEmMemoria;

const observar = (status: string, origem: "varredura" | "empurrao" = "varredura") =>
  sincronizarSaudeDaConexao(
    banco as never,
    { id: ID, organization_id: ORG, status },
    { reachable: true, status, detail: null },
    "Vendas",
    origem,
  );
const itens = () => banco.tabelas.agent_inbox_items!;
const minutos = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T16:19:00Z"));
  const saude: Linha[] = [];
  banco = criarBancoEmMemoria(
    {
      channel_sessions: [{ id: ID, organization_id: ORG, status: "WORKING", metadata: {} }],
      channel_session_health: saude,
      agent_inbox_items: [],
    },
    {
      aoEscrever: {
        // O par (organização, conexão) é único: o `upsert` substitui a linha.
        channel_session_health: (modo, novas) => {
          if (modo === "insert") for (const l of novas) Object.assign(l, { ...saude.splice(0)[0], ...l });
          return null;
        },
        // O default da coluna `status`.
        agent_inbox_items: (modo, novas) => {
          if (modo === "insert") for (const l of novas) l.status ??= "open";
          return null;
        },
      },
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(["varredura", "empurrao"] as const)("queda observada por %s", (origem) => {
  it("três quedas em sequência são um item só, com o estado atual e a contagem; a volta fecha", async () => {
    await observar("FAILED", origem);
    expect(itens()[0]!.body).not.toContain("quedas");
    minutos(3);
    expect(await observar("WORKING", origem)).toBe("resolvido");
    expect(itens()[0]).toMatchObject({ status: "resolved" });
    minutos(4);
    expect(await observar("SCAN_QR_CODE", origem)).toBe("avisado");
    minutos(3);
    await observar("WORKING", origem);
    minutos(5);
    await observar("FAILED", origem);

    expect(itens()).toHaveLength(1);
    expect(itens()[0]).toMatchObject({ status: "open", kind: "channel_number_alert" });
    expect(itens()[0]!.body).toContain("3 quedas desde 13:19.");

    await observar("WORKING", origem);
    expect(itens()[0]).toMatchObject({ status: "resolved" });
  });

  it("queda depois de mais de 10 minutos de pé é aviso novo", async () => {
    await observar("FAILED", origem);
    await observar("WORKING", origem);
    minutos(11);
    await observar("FAILED", origem);
    expect(itens()).toHaveLength(2);
    expect(itens()[1]!.body).not.toContain("quedas");
  });
});

it("mudar de FAILED para QR sem voltar é a mesma queda: atualiza o item, sem contar outra", async () => {
  await observar("FAILED");
  await observar("SCAN_QR_CODE");
  expect(itens()).toHaveLength(1);
  expect(itens()[0]).toMatchObject({ kind: "qr_rescan" });
  expect(itens()[0]!.body).not.toContain("quedas");
});

it("item apagado no meio: a queda seguinte abre outro, nunca fica muda", async () => {
  await observar("FAILED");
  await observar("WORKING");
  itens().length = 0;
  minutos(2);
  await observar("FAILED");
  expect(itens()).toHaveLength(1);
  expect(itens()[0]).toMatchObject({ status: "open" });
});
