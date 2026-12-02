/**
 * Leitura CARA por chave (etiquetas da empresa inteira, equipe atribuível): além
 * do teto geral de leitura (300/1500), conta num teto próprio e menor (60/600).
 * O banco e o serviço de autenticação são divididos entre todas as empresas.
 */
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import {
  TETO_DE_LEITURA_CARA_POR_CHAVE,
  TETO_DE_LEITURA_CARA_POR_EMPRESA,
  tetoDeLeituraDoToken,
} from "@/lib/api/auth-dual";

const CHAVE = { apiTokenId: "tok-1", organizationId: "org-1" };

function contador(estoura?: string) {
  vi.mocked(checkRateLimit).mockImplementation(
    async (balde: string, limite: number) =>
      ({
        allowed: !(estoura && balde.startsWith(estoura)),
        count: estoura && balde.startsWith(estoura) ? limite + 1 : 1,
        limit: limite,
        window_sec: 60,
      }) as never,
  );
}
const baldes = () => vi.mocked(checkRateLimit).mock.calls.map(([b]) => b);

beforeEach(() => vi.clearAllMocks());

describe("teto de leitura cara", () => {
  it("leitura comum não toca os baldes da leitura cara", async () => {
    contador();
    expect(await tetoDeLeituraDoToken(CHAVE, "r")).toBeNull();
    expect(baldes()).toEqual(["api:leitura:tok:tok-1", "api:leitura:org:org-1"]);
  });

  it("leitura cara conta nos quatro baldes, o caro primeiro", async () => {
    contador();
    expect(await tetoDeLeituraDoToken(CHAVE, "r", { cara: true })).toBeNull();
    expect(baldes()).toEqual([
      "api:leitura:cara:tok:tok-1",
      "api:leitura:cara:org:org-1",
      "api:leitura:tok:tok-1",
      "api:leitura:org:org-1",
    ]);
  });

  it("chave no teto caro: 429 com o limite de 60, sem gastar a cota da empresa", async () => {
    contador("api:leitura:cara:tok:");
    const r = await tetoDeLeituraDoToken(CHAVE, "r", { cara: true });
    expect(r?.status).toBe(429);
    expect(r?.headers.get("X-RateLimit-Limit")).toBe(String(TETO_DE_LEITURA_CARA_POR_CHAVE));
    expect(r?.headers.get("Retry-After")).toBeTruthy();
    expect(baldes()).toEqual(["api:leitura:cara:tok:tok-1"]);
  });

  it("empresa no teto caro: 429 com o limite de 600", async () => {
    contador("api:leitura:cara:org:");
    const r = await tetoDeLeituraDoToken(CHAVE, "r", { cara: true });
    expect(r?.status).toBe(429);
    expect(r?.headers.get("X-RateLimit-Limit")).toBe(String(TETO_DE_LEITURA_CARA_POR_EMPRESA));
  });

  it.each([
    "app/api/v1/contact-tags/route.ts",
    "app/api/v1/conversation-tags/route.ts",
    "app/api/v1/team/assignable/route.ts",
  ])("%s declara a leitura como cara", (arquivo) => {
    expect(readFileSync(arquivo, "utf8")).toMatch(/leituraCara:\s*true/);
  });
});
