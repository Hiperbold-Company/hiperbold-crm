import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  ehRespostaAutomaticaDoApp,
  saidaEhRespostaAutomaticaDoApp,
} from "./resposta-automatica-do-app";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const ENTRADA = new Date("2026-09-03T14:00:00.000Z");
const depois = (ms: number) => new Date(ENTRADA.getTime() + ms);

describe("a regra: até 5 s depois de o cliente começar a falar", () => {
  const regra = (ms: number, tipo = "text") =>
    ehRespostaAutomaticaDoApp({
      tipo,
      enviadaEm: depois(ms),
      inicioDaFalaEm: ENTRADA.toISOString(),
    });

  it.each([
    ["mesmo instante (a Meta carimba em segundos)", 0, true],
    ["1 s", 1_000, true],
    ["5 s", 5_000, true],
    ["6 s", 6_000, false],
    ["eco ANTES da entrada", -1_000, false],
  ])("%s", (_nome, ms, esperado) => {
    expect(regra(ms)).toBe(esperado);
  });

  it("mídia é de pessoa: a saudação do app é texto", () => {
    expect(regra(1_000, "image")).toBe(false);
    expect(regra(1_000, "audio")).toBe(false);
  });

  it("instante ausente ou ilegível vale como pessoa, sem lançar", () => {
    const base = { tipo: "text", enviadaEm: depois(1_000) };
    expect(ehRespostaAutomaticaDoApp({ ...base, inicioDaFalaEm: null })).toBe(false);
    expect(ehRespostaAutomaticaDoApp({ ...base, inicioDaFalaEm: "xx" })).toBe(false);
    expect(
      ehRespostaAutomaticaDoApp({
        tipo: "text",
        enviadaEm: new Date(NaN),
        inicioDaFalaEm: ENTRADA.toISOString(),
      }),
    ).toBe(false);
    // Dois carimbos ausentes viram 1970 no parser: não são simultâneos.
    expect(
      ehRespostaAutomaticaDoApp({
        tipo: "text",
        enviadaEm: new Date(0),
        inicioDaFalaEm: new Date(0).toISOString(),
      }),
    ).toBe(false);
  });
});

interface Linha {
  organization_id: string;
  conversation_id: string;
  direction: string;
  sent_at: string;
  sent_via?: string;
  metadata?: Record<string, unknown> | null;
}

/** Um `messages` em memória que aplica os filtros de verdade. */
function banco(linhas: Linha[]) {
  const leituras = { n: 0 };
  const from = (tabela: string) => {
    if (tabela !== "messages") throw new Error(`tabela inesperada: ${tabela}`);
    let r = [...linhas];
    const q = {
      select: () => q,
      eq: (c: keyof Linha, v: string) => ((r = r.filter((l) => l[c] === v)), q),
      gte: (c: "sent_at", v: string) => ((r = r.filter((l) => l[c] >= v)), q),
      lte: (c: "sent_at", v: string) => ((r = r.filter((l) => l[c] <= v)), q),
      order: (c: "sent_at", o: { ascending: boolean }) => (
        r.sort((a, b) => (o.ascending ? 1 : -1) * a[c].localeCompare(b[c])), q
      ),
      in: (c: keyof Linha, v: string[]) => ((r = r.filter((l) => v.includes(String(l[c])))), q),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: r, error: null }).then(ok),
      limit: (n: number) => ((r = r.slice(0, n)), q),
      maybeSingle: async () => {
        leituras.n += 1;
        return { data: r[0] ?? null, error: null };
      },
    };
    return q;
  };
  return { admin: { from } as unknown as SupabaseClient, leituras, linhas };
}

const entrada = (em: Date, extra: Partial<Linha> = {}): Linha => ({
  organization_id: ORG,
  conversation_id: CONV,
  direction: "inbound",
  sent_at: em.toISOString(),
  ...extra,
});

const saida = (em: Date) => ({
  organizationId: ORG,
  conversationId: CONV,
  tipo: "text",
  enviadaEm: em,
});

describe("a leitura da conversa", () => {
  it("primeira mensagem do lead e saudação 1 s depois", async () => {
    const { admin } = banco([entrada(ENTRADA)]);
    expect(await saidaEhRespostaAutomaticaDoApp(admin, saida(depois(1_000)))).toBe(true);
  });

  it("segunda mensagem do lead gravada antes do eco não atrapalha", async () => {
    const { admin } = banco([entrada(ENTRADA), entrada(depois(2_000))]);
    expect(await saidaEhRespostaAutomaticaDoApp(admin, saida(depois(1_000)))).toBe(true);
  });

  it("pessoa que digitava e enviou 2 s depois da SEGUNDA mensagem é pessoa", async () => {
    const { admin } = banco([entrada(ENTRADA), entrada(depois(40_000))]);
    expect(await saidaEhRespostaAutomaticaDoApp(admin, saida(depois(42_000)))).toBe(false);
  });

  it("conversa parada há mais de 10 min recomeça: a saudação vale de novo", async () => {
    const { admin } = banco([entrada(ENTRADA), entrada(depois(3_600_000))]);
    expect(await saidaEhRespostaAutomaticaDoApp(admin, saida(depois(3_601_000)))).toBe(true);
  });

  it("pessoa que falou nas últimas 24 h e responde em 3 s é pessoa", async () => {
    const fala = (antes: number, extra: Partial<Linha> = {}) =>
      entrada(depois(-antes), { direction: "outbound", sent_via: "external_device", ...extra });
    const classifica = (linha: Linha) =>
      saidaEhRespostaAutomaticaDoApp(banco([linha, entrada(ENTRADA)]).admin, saida(depois(3_000)));
    expect(await classifica(fala(2 * 3_600_000))).toBe(false);
    expect(await classifica(fala(2 * 3_600_000, { sent_via: "crm" }))).toBe(false);
    // Não provam pessoa: a saudação anterior, a própria IA, outra conversa e gente de ontem.
    expect(
      await classifica(fala(2 * 3_600_000, { metadata: { resposta_automatica_do_app: true } })),
    ).toBe(true);
    expect(await classifica(fala(2 * 3_600_000, { sent_via: "ai" }))).toBe(true);
    expect(await classifica(fala(2 * 3_600_000, { conversation_id: "outra" }))).toBe(true);
    expect(await classifica(fala(25 * 3_600_000))).toBe(true);
  });

  it("entrada de outra organização ou de outra conversa não explica a saída", async () => {
    const { admin } = banco([
      entrada(ENTRADA, { organization_id: "outra" }),
      entrada(ENTRADA, { conversation_id: "outra" }),
    ]);
    expect(await saidaEhRespostaAutomaticaDoApp(admin, saida(depois(1_000)))).toBe(false);
  });

  it("erro de leitura vale como pessoa", async () => {
    const admin = {
      from: () => {
        throw new Error("banco fora");
      },
    } as unknown as SupabaseClient;
    expect(await saidaEhRespostaAutomaticaDoApp(admin, saida(depois(1_000)))).toBe(false);
  });
});

describe("o eco processado antes de a entrada estar gravada", () => {
  it("espera uma vez e reconhece a entrada que chegou no meio-tempo", async () => {
    const agora = new Date();
    const b = banco([]);
    const esperar = vi.fn(async () => {
      b.linhas.push(entrada(new Date(agora.getTime() - 1_000)));
    });
    expect(
      await saidaEhRespostaAutomaticaDoApp(b.admin, {
        ...saida(agora),
        relerDepoisDeMs: 1_500,
        esperar,
      }),
    ).toBe(true);
    expect(esperar).toHaveBeenCalledExactlyOnceWith(1_500);
  });

  it("sem entrada depois da espera, é pessoa — e só relê uma vez", async () => {
    const b = banco([]);
    const esperar = vi.fn(async () => undefined);
    expect(
      await saidaEhRespostaAutomaticaDoApp(b.admin, {
        ...saida(new Date()),
        relerDepoisDeMs: 1_500,
        esperar,
      }),
    ).toBe(false);
    expect(b.leituras.n).toBe(2);
  });

  it("saída antiga (reentrega) ou entrada já visível não esperam", async () => {
    const esperar = vi.fn(async () => undefined);
    await saidaEhRespostaAutomaticaDoApp(banco([]).admin, {
      ...saida(ENTRADA),
      relerDepoisDeMs: 1_500,
      esperar,
    });
    const agora = new Date();
    await saidaEhRespostaAutomaticaDoApp(banco([entrada(new Date(agora.getTime() - 60_000))]).admin, {
      ...saida(agora),
      relerDepoisDeMs: 1_500,
      esperar,
    });
    expect(esperar).not.toHaveBeenCalled();
  });
});
