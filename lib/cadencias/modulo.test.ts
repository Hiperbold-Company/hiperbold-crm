import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { cadenciasHabilitadas, cadenciasLigadas } from "./modulo";

describe("habilitação explícita das cadências", () => {
  it.each([null, {}, { cadencias: true }, { cadencias: { enabled: "true" } }, { cadencias: { enabled: false } }])(
    "falha fechada para configuração ausente ou malformada: %j", (settings) => {
      expect(cadenciasHabilitadas(settings)).toBe(false);
    },
  );
  it("só o booleano verdadeiro da empresa habilita", () => {
    expect(cadenciasHabilitadas({ cadencias: { enabled: true } })).toBe(true);
  });
});

/** Banco falso mínimo: a tabela de módulos e a linha da organização. */
function banco(modulos: { modulo: string; estado: string }[], org: { settings: unknown; status: string } | null) {
  return {
    from(tabela: string) {
      if (tabela === "modulos_instalados") {
        const filtro: { in?: string[]; estado?: string } = {};
        const q = {
          select: () => q,
          in: (_c: string, v: string[]) => ((filtro.in = v), q),
          eq: (_c: string, v: string) => {
            filtro.estado = v;
            return Promise.resolve({
              data: modulos.filter((m) => filtro.in!.includes(m.modulo) && m.estado === filtro.estado),
              error: null,
            });
          },
        };
        return q;
      }
      const q = { select: () => q, eq: () => q, maybeSingle: () => Promise.resolve({ data: org, error: null }) };
      return q;
    },
  } as unknown as SupabaseClient;
}

describe("cadenciasLigadas soma a instalação e a empresa", () => {
  const ligada = { settings: { cadencias: { enabled: true } }, status: "active" };
  it("módulo não instalado: desligada, mesmo com a empresa ligada", async () => {
    expect(await cadenciasLigadas(banco([], ligada), "o")).toBe(false);
  });
  it("módulo desligado pela instalação (1016): desligada", async () => {
    expect(await cadenciasLigadas(banco([{ modulo: "cadencias", estado: "desligado" }], ligada), "o")).toBe(false);
  });
  it("módulo ativo, mas a empresa não ligou: desligada", async () => {
    const org = { settings: {}, status: "active" };
    expect(await cadenciasLigadas(banco([{ modulo: "cadencias", estado: "ativo" }], org), "o")).toBe(false);
  });
  it("módulo ativo e empresa ligada e operante: ligada", async () => {
    expect(await cadenciasLigadas(banco([{ modulo: "cadencias", estado: "ativo" }], ligada), "o")).toBe(true);
  });
  it("empresa suspensa: desligada", async () => {
    const org = { ...ligada, status: "suspended" };
    expect(await cadenciasLigadas(banco([{ modulo: "cadencias", estado: "ativo" }], org), "o")).toBe(false);
  });
});
