import { describe, expect, it } from "vitest";
import { loadSkills } from "@/lib/agent-engine/agent/skills";

const linha = { id: "v1", organization_id: null, name: "boas-vindas", description: "d", body: "b", matcher: {}, manifest: [] };

function banco(erro: { code: string } | null) {
  const sqls: string[] = [];
  return {
    sqls,
    query: async (sql: string) => {
      sqls.push(sql);
      if (erro && sqls.length === 1) throw Object.assign(new Error("x"), erro);
      return { rows: [linha] };
    },
  };
}

describe("loadSkills num banco sem a migration 1043", () => {
  it("sem a tabela de desligadas, carrega todas as skills em vez de derrubar o turno", async () => {
    const db = banco({ code: "42P01" });
    const skills = await loadSkills(db as never, "org-1");
    expect(skills.map((s) => s.name)).toEqual(["boas-vindas"]);
    expect(db.sqls).toHaveLength(2);
    expect(db.sqls[1]).not.toContain("ai_skills_desligadas");
  });

  it("outro erro do banco continua subindo", async () => {
    const db = banco({ code: "57014" });
    await expect(loadSkills(db as never, "org-1")).rejects.toThrow();
  });

  it("com a tabela, filtra as desligadas numa consulta só", async () => {
    const db = banco(null);
    await loadSkills(db as never, "org-1");
    expect(db.sqls).toHaveLength(1);
    expect(db.sqls[0]).toContain("ai_skills_desligadas");
  });
});
