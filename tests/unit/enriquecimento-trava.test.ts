/**
 * BAIXA 2 da auditoria de 04/12 — a trava do clique duplo é TRAVA (dono + prazo), não contador.
 *
 * Duas trilhas: o Redis (SET NX EX + liberação só pelo dono) com um Redis falso na fronteira do
 * SDK, e o fallback em memória (Redis não configurado), que precisa ter a MESMA semântica.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  ativo: false,
  quebrado: false,
  store: new Map<string, { valor: string; expiraEm: number }>(),
  sets: [] as Array<{ chave: string; opcoes: unknown }>,
}));

vi.mock("@/lib/redis-config", () => ({
  validarConfigRedisRest: () => (redis.ativo ? { ok: true } : { ok: false, reason: "ausente" }),
}));

vi.mock("@upstash/redis", () => ({
  Redis: class {
    async set(chave: string, valor: string, opcoes: { nx?: boolean; ex?: number }) {
      if (redis.quebrado) throw new Error("fetch failed");
      redis.sets.push({ chave, opcoes });
      const atual = redis.store.get(chave);
      if (opcoes.nx && atual && atual.expiraEm > Date.now()) return null;
      redis.store.set(chave, { valor, expiraEm: Date.now() + (opcoes.ex ?? 0) * 1000 });
      return "OK";
    }
    async eval(script: string, chaves: string[], args: string[]) {
      // O script real: apaga só se o valor guardado é o do dono.
      expect(script).toContain("redis.call('get', KEYS[1]) == ARGV[1]");
      const atual = redis.store.get(chaves[0]!);
      if (atual && atual.valor === args[0]) {
        redis.store.delete(chaves[0]!);
        return 1;
      }
      return 0;
    }
  },
}));

beforeEach(() => {
  vi.resetModules();
  redis.store.clear();
  redis.sets.length = 0;
  redis.quebrado = false;
});
afterEach(() => {
  vi.useRealTimers();
});

for (const trilha of ["redis", "memoria"] as const) {
  describe(`trava do contato (${trilha})`, () => {
    beforeEach(() => {
      redis.ativo = trilha === "redis";
    });

    it("o segundo pedido é recusado enquanto o primeiro segura; liberada, volta a valer", async () => {
      const { pegarTrava, soltarTrava } = await import("@/lib/enriquecimento/trava");
      const primeira = await pegarTrava("enriquecimento-contato:o:c", 120);
      expect(primeira).not.toBeNull();
      expect(primeira!.onde).toBe(trilha);
      expect(await pegarTrava("enriquecimento-contato:o:c", 120)).toBeNull();
      // Contato diferente não disputa a mesma trava.
      expect(await pegarTrava("enriquecimento-contato:o:outro", 120)).not.toBeNull();
      await soltarTrava(primeira!);
      expect(await pegarTrava("enriquecimento-contato:o:c", 120)).not.toBeNull();
    });

    it("quem não é o dono não solta a trava de quem veio depois", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
      const { pegarTrava, soltarTrava } = await import("@/lib/enriquecimento/trava");
      const lenta = await pegarTrava("k", 120);
      vi.advanceTimersByTime(121_000); // a busca lenta passou do TTL
      const nova = await pegarTrava("k", 120);
      expect(nova).not.toBeNull();
      await soltarTrava(lenta!); // a lenta termina e tenta soltar
      expect(await pegarTrava("k", 120)).toBeNull(); // a da nova continua de pé
      await soltarTrava(nova!);
      expect(await pegarTrava("k", 120)).not.toBeNull();
    });
  });
}

describe("trava do contato: detalhes da trilha Redis", () => {
  beforeEach(() => {
    redis.ativo = true;
  });

  it("usa SET NX EX (não INCR)", async () => {
    const { pegarTrava } = await import("@/lib/enriquecimento/trava");
    await pegarTrava("k2", 120);
    expect(redis.sets).toEqual([{ chave: "k2", opcoes: { nx: true, ex: 120 } }]);
  });

  it("Redis fora: cai na memória com a mesma semântica e solta no mesmo lugar", async () => {
    redis.quebrado = true;
    const { pegarTrava, soltarTrava } = await import("@/lib/enriquecimento/trava");
    const t = await pegarTrava("k3", 120);
    expect(t?.onde).toBe("memoria");
    expect(await pegarTrava("k3", 120)).toBeNull();
    await soltarTrava(t!);
    expect(await pegarTrava("k3", 120)).not.toBeNull();
  });
});
