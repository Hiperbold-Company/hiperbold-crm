/**
 * A Timeline do contato dava 500 (statement timeout do Postgres) porque as
 * consultas a `crm_lead_activities` e `crm_leads` filtravam só `contact_id` /
 * `lead_id`. Os índices dessas tabelas começam por `organization_id`; sem ele o
 * banco percorre o índice inteiro (825 ms medidos contra 0,7 ms em 18/12/2026),
 * e com a RLS por cima isso passa do limite de 8 s do papel `authenticated`.
 *
 * Cerca de texto: toda consulta da rota a essas duas tabelas leva o filtro.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROTA = join(process.cwd(), "app/api/v1/contacts/[id]/timeline/route.ts");

function consultas(fonte: string, tabela: string): string[] {
  const marca = `.from("${tabela}")`;
  const saida: string[] = [];
  let i = fonte.indexOf(marca);
  while (i >= 0) {
    // A cadeia vai até o fim da instrução (`;`) ou do `return` do construtor.
    const fim = fonte.indexOf(";", i);
    saida.push(fonte.slice(i, fim));
    i = fonte.indexOf(marca, i + marca.length);
  }
  return saida;
}

describe("Timeline do contato: toda consulta filtra a organização", () => {
  const fonte = readFileSync(ROTA, "utf8");

  for (const tabela of ["crm_lead_activities", "crm_leads"]) {
    it(`${tabela}`, () => {
      const lista = consultas(fonte, tabela);
      expect(lista.length).toBeGreaterThan(0);
      for (const c of lista) expect(c).toContain('.eq("organization_id", organizationId)');
    });
  }

  it("a organização vem do contato lido pela RLS, não da requisição", () => {
    expect(fonte).toMatch(/select\("id, organization_id"\)/);
    expect(fonte).not.toMatch(/searchParams\.get\("organization_id"\)/);
  });
});
