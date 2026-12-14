import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ORIGEM_DA_TELA, viaDoNascimento } from "@/lib/leads/origem-da-tela";
import { ORIGEM_DA_PLANILHA } from "@/lib/leads/planilha";

/**
 * Só a criação PELA TELA marca o `lead.created` com `via = "tela"` (revisão do
 * lote 1, oficial #5503). É essa marca que deixa o follow-up da etapa inscrever
 * o negócio que nasce nela; o consumidor está provado em Postgres por
 * `tests/invariants/followup-gatilho-etapa-nascimento.test.ts`.
 */
describe("viaDoNascimento — quem marca o lead.created", () => {
  it("sessão de pessoa pela tela marca 'tela'", () => {
    expect(viaDoNascimento({ via_tela: true }, "user", ORIGEM_DA_PLANILHA)).toBe(ORIGEM_DA_TELA);
  });

  it("token de API, webhook de entrada e agente/MCP não marcam, mesmo com via_tela", () => {
    for (const ator of ["api_token", "webhook_source", "ai_agent", "automation_rule"]) {
      expect(viaDoNascimento({ via_tela: true }, ator, ORIGEM_DA_PLANILHA)).toBeNull();
    }
  });

  it("pessoa sem via_tela (clone, importação, automação com ator user) não marca 'tela'", () => {
    expect(viaDoNascimento({}, "user", ORIGEM_DA_PLANILHA)).toBeNull();
  });

  it("planilha vence a tela", () => {
    expect(viaDoNascimento({ via_planilha: true, via_tela: true }, "user", ORIGEM_DA_PLANILHA)).toBe(
      ORIGEM_DA_PLANILHA,
    );
  });
});

describe("a rota POST /api/v1/leads decide a tela pela AUTENTICAÇÃO, nunca pelo corpo", () => {
  const rota = readFileSync(join(process.cwd(), "app/api/v1/leads/route.ts"), "utf8");

  it("via_tela vem de authz.via === 'session' com ator user", () => {
    expect(rota).toMatch(/via_tela:\s*authz\.via === "session" && authz\.actor\.type === "user"/);
  });

  it("o corpo validado não carrega via_tela: o schema de criação não declara o campo", async () => {
    const { createLeadSchema } = await import("@/lib/schemas");
    const lido = createLeadSchema.safeParse({
      pipeline_id: "00000000-0000-4000-8000-000000000001",
      stage_id: "00000000-0000-4000-8000-000000000002",
      title: "Negócio",
      via_tela: true,
    });
    expect(lido.success).toBe(true);
    if (lido.success) expect((lido.data as Record<string, unknown>).via_tela).toBeUndefined();
  });
});
