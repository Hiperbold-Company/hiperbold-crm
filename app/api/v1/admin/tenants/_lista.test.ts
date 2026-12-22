/**
 * O filtro `q` da listagem de empresas não pode levar cast (`slug::text`) dentro de `or(...)`: a
 * gramática do PostgREST recusa e a busca inteira responde 500, na tela e no export (os dois leem
 * daqui). Aconteceu e foi corrigido na 2.30.1; este arquivo prende a string do filtro.
 */
import { describe, expect, it } from "vitest";

import { listarTenants } from "./_lista";

function stubAdmin() {
  const chamadas = { or: [] as string[], eq: [] as Array<[string, string]>, is: [] as string[] };
  const builder: Record<string, unknown> = {
    from: () => builder,
    select: () => builder,
    order: () => builder,
    limit: () => builder,
    eq(coluna: string, valor: string) {
      chamadas.eq.push([coluna, valor]);
      return builder;
    },
    is(coluna: string) {
      chamadas.is.push(coluna);
      return builder;
    },
    or(filtro: string) {
      chamadas.or.push(filtro);
      return builder;
    },
    then: (ok: (r: { data: unknown[]; error: null }) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(ok),
  };
  return { admin: builder as never, chamadas };
}

describe("listarTenants: filtro q", () => {
  it("é ilike em três colunas, sem cast", async () => {
    const { admin, chamadas } = stubAdmin();
    await listarTenants(admin, { q: "acme", limit: 30 });
    expect(chamadas.or).toEqual([
      'display_name.ilike."%acme%",slug.ilike."%acme%",cnpj.ilike."%acme%"',
    ]);
  });

  it("status de onboarding e cursor seguem ao lado do filtro, sem cast", async () => {
    const { admin, chamadas } = stubAdmin();
    await listarTenants(admin, {
      q: "acme",
      status: "onboarding",
      cursor: Buffer.from(JSON.stringify({ display_name: "Beta", id: "11111111-1111-4111-8111-111111111111" })).toString("base64url"),
      limit: 30,
    });
    expect(chamadas.eq).toEqual([["status", "active"]]);
    expect(chamadas.is).toEqual(["onboarded_at"]);
    expect(chamadas.or).toHaveLength(2);
    expect(chamadas.or.join()).not.toContain("::");
  });
});
