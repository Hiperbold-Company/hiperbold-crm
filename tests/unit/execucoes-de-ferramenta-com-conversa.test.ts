/**
 * Migration 1073 (últimas execuções de ferramenta com a conversa) × apêndice do baseline, e a
 * data relativa que o painel de IA › Ações mostra.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { tempoRelativo } from "@/lib/tempo/tempo-relativo";

describe("migration 1073 e o apêndice do baseline", () => {
  const raiz = process.cwd();
  const migration = readFileSync(
    join(raiz, "supabase/migrations/20261201142000_1073_execucoes_de_ferramenta_com_conversa.sql"),
    "utf8",
  );
  const baseline = readFileSync(join(raiz, "supabase/baseline.sql"), "utf8");
  const rotulo = "-- ---- execuções de ferramenta da IA com a conversa (migration 1073) ----";

  it("o bloco existe uma vez, antes da varredura anon", () => {
    expect(baseline.split(rotulo).length - 1).toBe(1);
    expect(baseline.indexOf(rotulo)).toBeLessThan(baseline.indexOf("-- ---- VARREDURA anon:"));
  });

  it("o apêndice é o corpo da migration (sem a linha de manifest)", () => {
    expect(baseline).toContain(migration.split("\n").slice(1).join("\n").trim());
  });

  it("invoker, search_path fixo, revogada das duas origens e só para o service_role; sem begin/commit", () => {
    expect(migration.split("\n")[0]).toMatch(/^-- manifest: /);
    expect(migration).toContain("security invoker");
    expect(migration).toContain("set search_path = public, pg_temp");
    expect(migration).toContain(
      "revoke execute on function public.fn_execucoes_recentes_de_ferramenta(uuid, text, timestamptz, int) from public, anon, authenticated;",
    );
    expect(migration).toContain(
      "grant execute on function public.fn_execucoes_recentes_de_ferramenta(uuid, text, timestamptz, int) to service_role;",
    );
    // Os joins sem FK exigem a mesma organização do traço.
    expect(migration).toContain("on c.id = t.conversation_id and c.organization_id = t.organization_id");
    expect(migration).toContain("on ct.id = c.contact_id and ct.organization_id = c.organization_id");
    expect(migration).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });
});

describe("tempoRelativo", () => {
  const agora = new Date("2026-12-02T12:00:00Z");
  it("agora, minutos, horas, dias e meses, no idioma pedido", () => {
    expect(tempoRelativo("2026-12-02T11:59:30Z", "pt-BR", agora)).toBe("agora");
    expect(tempoRelativo("2026-12-02T11:55:00Z", "pt-BR", agora)).toBe("há 5 minutos");
    expect(tempoRelativo("2026-12-02T09:00:00Z", "pt-BR", agora)).toBe("há 3 horas");
    expect(tempoRelativo("2026-12-01T10:00:00Z", "pt-BR", agora)).toBe("ontem");
    expect(tempoRelativo("2026-11-25T12:00:00Z", "pt-BR", agora)).toBe("há 7 dias");
    expect(tempoRelativo("2026-09-02T12:00:00Z", "pt-BR", agora)).toBe("há 3 meses");
    expect(tempoRelativo("2026-11-25T12:00:00Z", "en", agora)).toBe("7 days ago");
  });
});
