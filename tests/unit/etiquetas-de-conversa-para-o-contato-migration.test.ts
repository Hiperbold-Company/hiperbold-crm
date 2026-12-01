import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Migration 1048 ("no chat, a etiqueta vai para o contato") — a FORMA, sem banco.
 * O comportamento sobre linhas de verdade está em
 * `tests/invariants/etiquetas-de-conversa-vao-para-o-contato.test.ts` (só no `pnpm test:db`).
 * Aqui: o espelho do baseline é o MESMO bloco da migration, no lugar certo, e o bloco
 * não abre caminho para disparo em massa.
 */
const MIGRATION = readFileSync(
  "supabase/migrations/20261201122000_1048_etiquetas_de_conversa_para_o_contato.sql",
  "utf8",
);
const BASELINE = readFileSync("supabase/baseline.sql", "utf8");
const BLOCO = MIGRATION.slice(MIGRATION.indexOf("create or replace function public.fn_marca_1048_etiquetas_levadas()")).trim();
const DO = MIGRATION.slice(MIGRATION.indexOf("do $hb_1048$")).trim();

describe("migration 1048 — etiquetas de conversa para o contato", () => {
  it("tem a linha -- manifest: e nenhum BEGIN/COMMIT", () => {
    expect(MIGRATION.startsWith("-- manifest: ")).toBe(true);
    expect(MIGRATION).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });

  it("o baseline traz o MESMO bloco, uma vez, antes da VARREDURA anon", () => {
    expect(BLOCO.length).toBeGreaterThan(200);
    const i = BASELINE.indexOf(BLOCO);
    expect(i).toBeGreaterThan(0);
    expect(BASELINE.indexOf(BLOCO, i + 1)).toBe(-1);
    const varredura = BASELINE.indexOf("-- ---- VARREDURA anon: função nova nasce exposta");
    expect(i).toBeLessThan(varredura);
  });

  it("nunca copia a etiqueta de sistema 'cliente' (dono automático)", () => {
    expect(BLOCO).toContain("and cr.tag <> 'cliente'");
  });

  it("lock_timeout de 3s em volta do do, e o SET deduplica e aplica o teto contra o c.tags ATUAL", () => {
    const set = BLOCO.indexOf("set lock_timeout = '3s';");
    const inicio = BLOCO.indexOf("do $hb_1048$");
    const reset = BLOCO.indexOf("reset lock_timeout;");
    expect(set).toBeGreaterThan(0);
    expect(set).toBeLessThan(inicio);
    expect(reset).toBeGreaterThan(BLOCO.indexOf("$hb_1048$;"));
    const update = BLOCO.slice(BLOCO.indexOf("update public.contacts c"), BLOCO.indexOf("returning c.id"));
    expect(update).toContain("from unnest(c.tags) as y(v)");
    expect(update).toContain("greatest(c_teto - cardinality(c.tags), 0)");
    expect(update).toContain("and cardinality(c.tags) < c_teto");
  });

  it("não grava em event_log nem emite evento", () => {
    expect(BLOCO).not.toMatch(/event_log|emit_event|fn_emit/i);
  });

  it("a trava é o COMMENT da função-marcador, gravado só DENTRO do do — nunca a auditoria, que o expurgo apaga", () => {
    expect(DO).toContain("obj_description('public.fn_marca_1048_etiquetas_levadas()'::regprocedure, 'pg_proc')");
    expect(DO).toContain("like '%[copia_1048_feita]%'");
    expect(DO).not.toMatch(/if\s+(not\s+)?exists\s*\(\s*select[^;]*api_audit_log/i);
    // o marcador é gravado depois da cópia, no mesmo bloco
    const copia = DO.indexOf("update public.contacts");
    const marca = DO.indexOf("comment on function public.fn_marca_1048_etiquetas_levadas() is");
    expect(copia).toBeGreaterThan(0);
    expect(marca).toBeGreaterThan(copia);
    // fora do do, nenhum comment solto apagaria a marca (migration e baseline inteiro)
    const fora = (txt: string) =>
      txt.split("\n").filter((l) => /^\s*comment on function public\.fn_marca_1048/i.test(l)).length;
    expect(fora(MIGRATION)).toBe(0);
    expect(fora(BASELINE)).toBe(0);
    // a função-marcador não é RPC
    expect(BLOCO).toContain(
      "revoke execute on function public.fn_marca_1048_etiquetas_levadas() from public, anon, authenticated, service_role;",
    );
  });

  it("não apaga nem altera conversations.tags: o único UPDATE é em contacts", () => {
    const updates = BLOCO.match(/update\s+public\.\w+/gi) ?? [];
    expect(updates).toEqual(["update public.contacts"]);
    expect(BLOCO).not.toMatch(/delete\s+from/i);
  });

  it("pula grupo, anonimizado e mesclado, e casa a organização da conversa com a do contato", () => {
    expect(BLOCO).toContain("ct.kind <> 'whatsapp_group'");
    expect(BLOCO).toContain("cv.is_group = false");
    expect(BLOCO).toContain("ct.is_anonymized = false");
    expect(BLOCO).toContain("ct.is_merged_into is null");
    expect(BLOCO).toContain("ct.organization_id = cv.organization_id");
  });
});
