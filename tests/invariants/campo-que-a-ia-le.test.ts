import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 1053 — "A IA pode ler este campo" (`custom_field_definitions.ia_pode_ler`).
 *
 * O que a migration promete, medido no banco que o kit aplica (baseline):
 *  - o que JÁ existia quando a coluna chega nasce marcado (nada muda para quem já usa);
 *  - a adoção do legado (que insere sem nomear a coluna) cria marcado;
 *  - o app cria desmarcado gravando `false` explícito, e o banco guarda;
 *  - reaplicar o bloco (o `update.sh` re-aplica o baseline inteiro) não remarca o que o dono desmarcou;
 *  - o apêndice do baseline é o corpo da migration.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  ).trim();
}

const ORG = "eeeeeeee-1053-4000-8000-00000000000a";
const ORG_LEGADO = "eeeeeeee-1053-4000-8000-00000000000c";
const FUNIL_LEGADO = "eeeeeeee-1053-4000-8000-0000000000c1";

const MIGRATION = "supabase/migrations/20261201133200_1053_campo_que_a_ia_le.sql";

/** O corpo da migration sem a linha `-- manifest:` — é o que o apêndice do baseline repete. */
function corpoDaMigration(): string {
  return readFileSync(MIGRATION, "utf8")
    .split("\n")
    .filter((linha) => !linha.startsWith("-- manifest:"))
    .join("\n")
    .trim();
}

function iaPodeLer(org: string, chave: string): string {
  return sql(`select ia_pode_ler from public.custom_field_definitions where organization_id = '${org}' and key = '${chave}';`);
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'ia-le-inv-a', 'IA A', 'IA A'), ('${ORG_LEGADO}', 'ia-le-inv-c', 'IA C', 'IA C')
      on conflict (id) do nothing;
    insert into public.crm_pipelines (id, organization_id, name, slug, settings) values
      ('${FUNIL_LEGADO}', '${ORG_LEGADO}', 'Legado', 'ia-le-legado',
       '{"fields": [{"key": "cpf_legado", "label": "CPF", "type": "text"}]}')
      on conflict (id) do nothing;
  `);
});

describe("1053 — a coluna ia_pode_ler", () => {
  it("existe, não aceita nulo e o default é true", () => {
    const linha = sql(`
      select is_nullable || '|' || column_default from information_schema.columns
       where table_schema = 'public' and table_name = 'custom_field_definitions' and column_name = 'ia_pode_ler';
    `);
    expect(linha).toBe("NO|true");
  });

  it("o que já existia quando a coluna chega nasce MARCADO", () => {
    // Recria o banco de antes da 1053 dentro de uma transação que é desfeita: sem a coluna, com uma
    // definição já gravada; aplica o corpo da migration e lê.
    const lido = sql(`
      begin;
      alter table public.custom_field_definitions drop column ia_pode_ler;
      insert into public.custom_field_definitions (organization_id, entidade, key, label, type)
        values ('${ORG}', 'negocio', 'antigo', 'Antigo', 'text');
      ${corpoDaMigration()}
      select ia_pode_ler from public.custom_field_definitions where organization_id = '${ORG}' and key = 'antigo';
      rollback;
    `);
    // O psql também imprime as etiquetas dos comandos (BEGIN, INSERT, ROLLBACK): só o booleano conta.
    expect(lido.split("\n").filter((linha) => linha === "t" || linha === "f")).toEqual(["t"]);
  });

  it("campo criado com false explícito (o caminho do app) fica desmarcado", () => {
    sql(`
      insert into public.custom_field_definitions (organization_id, entidade, key, label, type, ia_pode_ler)
        values ('${ORG}', 'negocio', 'novo', 'Novo', 'text', false);
    `);
    expect(iaPodeLer(ORG, "novo")).toBe("f");
  });

  it("reaplicar o bloco não remarca o que o dono desmarcou", () => {
    sql(`
      insert into public.custom_field_definitions (organization_id, entidade, key, label, type)
        values ('${ORG}', 'contato', 'desmarcado_pelo_dono', 'Desmarcado', 'text');
      update public.custom_field_definitions set ia_pode_ler = false
       where organization_id = '${ORG}' and key = 'desmarcado_pelo_dono';
    `);
    sql(corpoDaMigration());
    sql(corpoDaMigration());
    expect(iaPodeLer(ORG, "desmarcado_pelo_dono")).toBe("f");
    expect(iaPodeLer(ORG, "novo")).toBe("f");
  });

  it("a adoção do legado cria a definição MARCADA (o campo que a IA lia continua lido)", () => {
    sql(`select public.fn_adotar_campos_legados_da_organizacao('${ORG_LEGADO}');`);
    expect(iaPodeLer(ORG_LEGADO, "cpf_legado")).toBe("t");
  });

  it("o apêndice do baseline repete o corpo da migration", () => {
    const baseline = readFileSync("supabase/baseline.sql", "utf8");
    expect(baseline).toContain(corpoDaMigration());
    const varredura = baseline.indexOf("-- ---- VARREDURA anon:");
    expect(baseline.indexOf(corpoDaMigration())).toBeLessThan(varredura);
  });
});
