/**
 * TRAVA CURTA COM DONO — contra o clique duplo na busca de um contato.
 *
 * Não é contador: `SET chave <valor-único> NX EX <ttl>` no Upstash. Quem pegou
 * recebe o valor (o "dono"); o segundo pedido recebe `null` enquanto a trava
 * vive. Liberar só apaga se o valor ainda é o do dono (script atômico), então
 * a busca que demorou além do TTL nunca solta a trava de quem veio depois.
 *
 * Sem Redis (variáveis malformadas) ou com o Redis fora, cai num mapa em
 * memória com a MESMA semântica (dono + prazo), por processo. Onde a trava foi
 * tomada fica guardado no resultado, e a liberação vai ao mesmo lugar.
 */
import { randomUUID } from "node:crypto";

import { Redis } from "@upstash/redis";

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { validarConfigRedisRest } from "@/lib/redis-config";

let _redis: Redis | null = null;

function getRedis(): Redis | null {
  if (_redis) return _redis;
  const config = validarConfigRedisRest(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN);
  if (!config.ok) return null;
  // `retry: false`: Redis inalcançável cai rápido para a memória (ver `lib/ai/dispatcher/rate-limit.ts`).
  _redis = new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN, retry: false });
  return _redis;
}

const _memoria = new Map<string, { dono: string; expiraEm: number }>();

function pegarNaMemoria(chave: string, dono: string, ttlSegundos: number): boolean {
  const agora = Date.now();
  const atual = _memoria.get(chave);
  if (atual && atual.expiraEm > agora) return false;
  _memoria.set(chave, { dono, expiraEm: agora + ttlSegundos * 1000 });
  return true;
}

function soltarNaMemoria(chave: string, dono: string): void {
  if (_memoria.get(chave)?.dono === dono) _memoria.delete(chave);
}

export interface TravaTomada {
  chave: string;
  dono: string;
  onde: "redis" | "memoria";
}

const SOLTAR_SE_DONO =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/** Pega a trava; `null` quando outro pedido a segura. */
export async function pegarTrava(chave: string, ttlSegundos: number): Promise<TravaTomada | null> {
  const dono = randomUUID();
  const redis = getRedis();
  if (redis) {
    try {
      const r = await redis.set(chave, dono, { nx: true, ex: ttlSegundos });
      return r === "OK" ? { chave, dono, onde: "redis" } : null;
    } catch (err) {
      logger.warn("[enriquecimento.trava] redis set falhou; usando a trava em memória", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return pegarNaMemoria(chave, dono, ttlSegundos) ? { chave, dono, onde: "memoria" } : null;
}

/** Solta a trava só se ainda for deste dono. Nunca lança. */
export async function soltarTrava(trava: TravaTomada): Promise<void> {
  if (trava.onde === "memoria") {
    soltarNaMemoria(trava.chave, trava.dono);
    return;
  }
  try {
    await getRedis()?.eval(SOLTAR_SE_DONO, [trava.chave], [trava.dono]);
  } catch (err) {
    // Sem soltar, a trava vence pelo próprio TTL.
    logger.warn("[enriquecimento.trava] redis eval falhou; a trava vence pelo TTL", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
