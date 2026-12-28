/** Rascunho salvo por chave de API ou aplicativo abre UM aviso na Central; pela tela, nenhum. Publicar o resolve. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));

import { criarAgenteMcp } from "@/lib/ai/agents/administracao";
import { avisaRascunhoPorAplicativo, resolveAvisoDeRascunho } from "@/lib/ai/agents/aviso-de-rascunho-por-aplicativo";
import { publishAgentVersion } from "@/lib/ai/agents/publish";

type Linha = Record<string, unknown>;

/** Dublê em memória que aplica os filtros de verdade. */
function banco() {
  const tabelas: Record<string, Linha[]> = {
    ai_agents: [{ id: "a1", organization_id: "org-1", name: "Sofia" }],
    organizations: [{ id: "org-1", locale: "pt-BR" }],
    ai_agent_versions: [
      { id: "v1", organization_id: "org-1", agent_id: "a1", version_number: 1, status: "published", provider: "openai", model: "m", credential_id: "k" },
    ],
    agent_inbox_items: [],
  };
  const client = {
    from(tabela: string) {
      const linhas = (tabelas[tabela] ??= []);
      const filtros: Array<(l: Linha) => boolean> = [];
      let patch: Linha | null = null;
      let nova: Linha | null = null;
      const rodar = () => {
        if (nova) return [nova];
        const alvos = linhas.filter((l) => filtros.every((f) => f(l)));
        if (patch) alvos.forEach((l) => Object.assign(l, patch));
        return alvos;
      };
      const q = {
        select: () => q,
        eq(c: string, v: unknown) { filtros.push((l) => l[c] === v); return q; },
        in(c: string, v: unknown[]) { filtros.push((l) => v.includes(l[c])); return q; },
        update(p: Linha) { patch = p; return q; },
        insert(l: Linha) {
          nova = { ...(tabela === "agent_inbox_items" ? { status: "open" } : {}), ...l };
          linhas.push(nova);
          return q;
        },
        limit: () => q,
        maybeSingle: async () => ({ data: rodar()[0] ?? null, error: null }),
        single: async () => ({ data: rodar()[0] ?? null, error: null }),
        then: (r: (v: unknown) => unknown) => Promise.resolve({ data: rodar(), error: null }).then(r),
      };
      return q;
    },
    rpc: async () => ({ data: [{ agent_id: "a1", version_id: "v2", previous_version_id: "v1", published_at: "x" }], error: null }),
  };
  return { client: client as never, tabelas, avisos: tabelas.agent_inbox_items! };
}
const entrada = { organizationId: "org-1", agentId: "a1", porAplicativo: true };
const abertos = (avisos: Linha[]) => avisos.filter((a) => a.status !== "resolved");

let b: ReturnType<typeof banco>;
beforeEach(() => {
  b = banco();
});

describe("avisaRascunhoPorAplicativo", () => {
  it("abre um aviso que leva ao agente, sem repetir", async () => {
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(true);
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(false);
    expect(b.avisos).toHaveLength(1);
    expect(b.avisos[0]).toMatchObject({ kind: "other", ref_kind: "ai_agent_rascunho", ref_id: "a1", organization_id: "org-1" });
    expect(b.avisos[0]!.title).toContain("Sofia");
  });

  it("renomear o agente ou trocar o idioma não abre um segundo aviso", async () => {
    await avisaRascunhoPorAplicativo(b.client, entrada);
    b.tabelas.ai_agents![0]!.name = "Marina";
    b.tabelas.organizations![0]!.locale = "es";
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(false);
    expect(b.avisos).toHaveLength(1);
  });

  it("aviso já visto não cala o rascunho novo, e não ficam dois na Central", async () => {
    await avisaRascunhoPorAplicativo(b.client, entrada);
    b.avisos[0]!.status = "ack";
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(true);
    expect(b.avisos.map((a) => a.status)).toEqual(["resolved", "open"]);
  });

  it("outro aviso do mesmo agente não cala este", async () => {
    b.avisos.push({ organization_id: "org-1", kind: "other", ref_kind: "ai_agent", ref_id: "a1", status: "open" });
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(true);
  });

  it("pela tela, ou com agente de outra empresa, não avisa", async () => {
    expect(await avisaRascunhoPorAplicativo(b.client, { ...entrada, porAplicativo: false })).toBe(false);
    expect(await avisaRascunhoPorAplicativo(b.client, { ...entrada, organizationId: "org-2" })).toBe(false);
    expect(b.avisos).toHaveLength(0);
  });

  it("banco fora do ar não lança: o rascunho já foi salvo", async () => {
    const quebrado = { from: () => { throw new Error("fora do ar"); } } as never;
    expect(await avisaRascunhoPorAplicativo(quebrado, entrada)).toBe(false);
    await expect(resolveAvisoDeRascunho(quebrado, { ...entrada, versionId: "v2" })).resolves.toBeUndefined();
  });
});

describe("publicar resolve o aviso", () => {
  const publicar = () => publishAgentVersion(b.client, { orgId: "org-1", agentId: "a1", versionId: "v2" });
  const versao = (id: string, version_number: number, status: string) => ({
    ...b.tabelas.ai_agent_versions![0]!, id, version_number, status,
  });

  it("aberto ou já visto, e só o do rascunho deste agente", async () => {
    b.tabelas.ai_agent_versions!.push(versao("v2", 2, "published"));
    await avisaRascunhoPorAplicativo(b.client, entrada);
    b.avisos.push(
      { organization_id: "org-1", ref_kind: "ai_agent", ref_id: "a1", status: "open" },
      { organization_id: "org-1", ref_kind: "ai_agent_rascunho", ref_id: "a2", status: "open" },
      { organization_id: "org-2", ref_kind: "ai_agent_rascunho", ref_id: "a1", status: "open" },
    );
    expect((await publicar()).ok).toBe(true);
    expect(b.avisos[0]).toMatchObject({ status: "resolved" });
    expect(b.avisos[0]!.resolved_at).toBeTruthy();
    expect(abertos(b.avisos)).toHaveLength(3);
  });

  it("continua aberto se ainda há um rascunho mais novo que o publicado", async () => {
    b.tabelas.ai_agent_versions!.push(versao("v2", 2, "published"), versao("v3", 3, "draft"));
    await avisaRascunhoPorAplicativo(b.client, entrada);
    await publicar();
    expect(abertos(b.avisos)).toHaveLength(1);
  });
});

describe("criar o agente", () => {
  const corpo = {
    name: "Bia",
    version: { system_prompt: "Atenda com acolhimento.", provider: "openai", model: "m", credential_id: null, channel_session_id: null },
  };
  const criar = (actor: unknown) =>
    criarAgenteMcp(
      { supabase: b.client, admin: b.client, organizationId: "org-1", actor: actor as never, responsavel: "u1", requestId: "r" },
      corpo,
    );

  it("por aplicativo avisa; pela sessão, não", async () => {
    await criar({ type: "user", id: "u1" });
    await new Promise((r) => setTimeout(r, 0));
    expect(b.avisos).toHaveLength(0);
    const { agent } = await criar({ type: "api_token", id: "tok", role: "admin" });
    await vi.waitFor(() => expect(b.avisos).toHaveLength(1));
    expect(b.avisos[0]).toMatchObject({ ref_id: agent.id });
    expect(b.avisos[0]!.title).toContain("Bia");
  });
});
