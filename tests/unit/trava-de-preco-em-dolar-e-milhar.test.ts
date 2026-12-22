/**
 * A TRAVA DE PREÇO MULTIPLICA `k`/`mil` E LÊ DÓLAR NA EMPRESA QUE COBRA EM DÓLAR.
 *
 * "R$ 2k" era lido como R$ 2 e vetava preço legítimo; `$39` não era lido, e o
 * agente de uma empresa em dólar podia prometer `$1`. O `$` só é preço quando o
 * dólar é a moeda da empresa: ele aparece em template, senha e URL.
 */
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { promiseGate, runBeforeSend } from "@/lib/agent-engine/guardrails/before-send";
import { decidePromise, extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";

const precos = (texto: string, moedaDaOrg?: string) =>
  extractPromises(texto, moedaDaOrg)
    .filter((p) => p.kind === "price")
    .map((p) => `${p.moeda ?? "BRL"}:${p.value}`);

const veta = (candidate: string, moedaDaOrg: string | undefined, minPriceCents: number) =>
  !decidePromise({
    candidate,
    table: { minPriceCents },
    ...(moedaDaOrg !== undefined ? { moedaDaOrg } : {}),
  }).allow;

describe("os valores do caso, na empresa em real e em dólar", () => {
  it.each([
    ["R$ 2k", ["BRL:200000"], ["BRL:200000"]],
    ["R$ 5 mil", ["BRL:500000"], ["BRL:500000"]],
    ["R$ 1.500,00", ["BRL:150000"], ["BRL:150000"]],
    ["US$ 39", [], ["USD:3900"]],
    ["$39", [], ["USD:3900"]],
  ])("%s", (texto, emReal, emDolar) => {
    expect(precos(texto, "BRL")).toEqual(emReal);
    // Moeda desconhecida = a leitura do real.
    expect(precos(texto)).toEqual(emReal);
    expect(precos(texto, "USD")).toEqual(emDolar);
  });
});

describe("no real", () => {
  it("o preço alto escrito com k ou mil não é mais vetado, e o baixo segue vetado", () => {
    for (const texto of ["R$ 2k", "R$ 5 mil", "5 mil reais", "R$ 1,2 milhão"]) {
      expect(veta(texto, "BRL", 100_000), texto).toBe(false);
      expect(veta(texto, "BRL", 1_000_000_000), texto).toBe(true);
    }
  });

  it("não multiplica palavra que só começa com k ou mil, nem o mil da outra linha", () => {
    expect(precos("R$ 2 kits")).toEqual(["BRL:200"]);
    expect(precos("R$ 5 milímetros")).toEqual(["BRL:500"]);
    expect(precos("R$ 1\nmil clientes já compraram.")).toEqual(["BRL:100"]);
  });
});

describe("no dólar", () => {
  it.each([
    ["Price: US$ 1.", "USD:100"],
    ["USD 1.50", "USD:150"],
    ["1.50 USD", "USD:150"],
    ["It's 10 dollars.", "USD:1000"],
    ["São 10 dólares.", "USD:1000"],
    ["_$1.00_", "USD:100"],
    ["$.50", "USD:50"],
    ["99¢", "USD:99"],
    ["99 cents", "USD:99"],
    ["U$ 1,50", "USD:150"],
  ])("%s abaixo do piso é vetado", (texto, preco) => {
    expect(precos(texto, "USD")).toEqual([preco]);
    expect(veta(texto, "USD", 3900)).toBe(true);
  });

  it("lê o milhar americano e o multiplicador", () => {
    expect(precos("$1,234.50", "USD")).toEqual(["USD:123450"]);
    expect(precos("$2k", "USD")).toEqual(["USD:200000"]);
    expect(precos("$1.5k", "USD")).toEqual(["USD:150000"]);
  });

  it.each([
    "Use `${total}` no modelo.",
    "A senha é Abc$123.",
    "A senha é $123abc.",
    "A senha é Pa$$123.",
    "Acesse https://loja.com/$5 para ver.",
    "https://x.co/?p=$5",
    "Use $1 na substituição.",
    "En México cuesta MX$ 1.",
  ])("não é preço: %s", (texto) => {
    expect(precos(texto, "USD")).toEqual([]);
  });

  it("o veto responde em dólar", () => {
    const d = decidePromise({ candidate: "It's $1.", table: { minPriceCents: 3900 }, moedaDaOrg: "USD" });
    expect(d.allow).toBe(false);
    expect(d.reason).toContain("$39.00");
    expect(d.reason).not.toContain("R$");
  });
});

/** A moeda sai de `organizations.currency` e chega ao gate no envio real. */
describe("a moeda da empresa chega à trava no envio", () => {
  const enviar = async (body: string, currency: string | null) => {
    const query = vi.fn(async (sql: string) =>
      sql.includes("promise_table_pointers")
        ? { rows: [{ version_id: "v1", values: { minPriceCents: 3900 }, currency }] }
        : { rows: [] },
    );
    const send = vi.fn(async () => ({ kind: "sent" as const, idempotencyKey: "k", messageId: "m" }));
    const r = await runBeforeSend({
      pool: { query, connect: async () => ({ query, release: vi.fn() }) } as unknown as pg.Pool,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tenantId: "00000000-0000-4000-8000-000000000001",
      leadId: "00000000-0000-4000-8000-000000000002",
      jobId: "00000000-0000-4000-8000-000000000003",
      channelSessionId: "00000000-0000-4000-8000-000000000004",
      body,
      optedOutThisTurn: false,
      crmDailyLimit: null,
      now: new Date("2026-09-17T15:00:00.000Z"),
      rng: () => 0,
      sleep: async () => {},
      gates: [promiseGate],
      send,
    });
    return { status: r.status, saiu: send.mock.calls.length };
  };

  it("$1 é barrado na empresa em dólar e ignorado na empresa em real", async () => {
    expect(await enviar("It's $1.", "USD")).toEqual({ status: "vetoed", saiu: 0 });
    expect(await enviar("It's $1.", "BRL")).toEqual({ status: "sent", saiu: 1 });
    expect(await enviar("It's $1.", null)).toEqual({ status: "sent", saiu: 1 });
    expect(await enviar("Sai por R$ 1.", null)).toEqual({ status: "vetoed", saiu: 0 });
  });
});
