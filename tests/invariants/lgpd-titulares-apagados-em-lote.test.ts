import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Migration 1054 (porte da 9321 do oficial, #3432): a pergunta "foi apagado a
 * pedido?" em LOTE, usada pela "Sincronizar agenda do celular" antes de
 * qualquer escrita. Mesma régua da unitária (`lgpd-marca-de-apagamento.test.ts`):
 * variantes do nono dígito, isolada por organização, só o servidor executa.
 */
const ORG_A = "1054a000-0000-4000-8000-00000000000a";
const ORG_B = "1054a000-0000-4000-8000-00000000000b";
const APAGADO = "1054a000-2222-4000-8000-000000000001";
const VIVO = "1054a000-2222-4000-8000-000000000002";
const TELEFONE = "+5531988887777";
const OUTRO = "+5531977776666";

function lote(org: string, telefones: string[]): string {
  const arr = `array[${telefones.map((t) => `'${t}'`).join(",")}]::text[]`;
  return sql(`select array_to_string(public.fn_titulares_apagados_a_pedido('${org}', ${arr}), ',');`);
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'lote-apagados-a', 'Lote A', 'Lote A'),
      ('${ORG_B}', 'lote-apagados-b', 'Lote B', 'Lote B')
      on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, name, phone_number) values
      ('${APAGADO}', '${ORG_A}', 'Ana Apagada', '${TELEFONE}'),
      ('${VIVO}', '${ORG_A}', 'Bia Viva', '${OUTRO}')
      on conflict (id) do nothing;
  `);
  sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_A}', '${APAGADO}', gen_random_uuid());`);
});

describe("fn_titulares_apagados_a_pedido (lote)", () => {
  it("devolve só os telefones marcados, inclusive a grafia sem o nono dígito", () => {
    expect(lote(ORG_A, [TELEFONE, OUTRO])).toBe(TELEFONE);
    expect(lote(ORG_A, ["+553188887777", OUTRO])).toBe("+553188887777");
  });

  it("outra organização não enxerga a marca", () => {
    expect(lote(ORG_B, [TELEFONE])).toBe("");
  });

  it("lote vazio ou nulo devolve vazio", () => {
    expect(sql(`select cardinality(public.fn_titulares_apagados_a_pedido('${ORG_A}', '{}'::text[]));`)).toBe("0");
    expect(sql(`select cardinality(public.fn_titulares_apagados_a_pedido('${ORG_A}', null));`)).toBe("0");
  });

  it("só o servidor executa: anon e authenticated sem EXECUTE", () => {
    const sig = "public.fn_titulares_apagados_a_pedido(uuid, text[])";
    expect(sql(`select has_function_privilege('anon', '${sig}', 'execute');`)).toBe("f");
    expect(sql(`select has_function_privilege('authenticated', '${sig}', 'execute');`)).toBe("f");
    expect(sql(`select has_function_privilege('service_role', '${sig}', 'execute');`)).toBe("t");
  });
});
