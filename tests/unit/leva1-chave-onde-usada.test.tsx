/**
 * "Onde é usada" da Chave de IA própria: nomes de agentes (versão publicada) e
 * recursos (vínculo de propósito ligado), sempre da empresa da sessão.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CredentialCard, textoDeOndeUsada } from "@/app/app/ai/credentials/_components/CredentialCard";
import { carregarOndeUsada, type ClienteDeConsulta } from "@/lib/ai/credenciais/onde-usada";
import type { CredentialRow } from "@/hooks/ai/useCredentials";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/app/ai/credentials/_actions", () => ({ refreshCredentialsView: vi.fn() }));

type Linha = Record<string, unknown>;

/** Banco em memória que APLICA os filtros que a consulta pede (eq/is/not/in). */
function banco(tabelas: Record<string, Linha[]>): ClienteDeConsulta {
  return {
    from(tabela) {
      let linhas = [...(tabelas[tabela] ?? [])];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q),
        is: (c: string, v: null) => ((linhas = linhas.filter((l) => l[c] === v)), q),
        not: (c: string) => ((linhas = linhas.filter((l) => l[c] !== null)), q),
        in: (c: string, vs: readonly string[]) => ((linhas = linhas.filter((l) => vs.includes(l[c] as string))), q),
        then: (res: (v: { data: Linha[] }) => unknown) => Promise.resolve({ data: linhas }).then(res),
      };
      return q as never;
    },
  };
}

const ORG = "org-a";
const OUTRA = "org-b";

describe("carregarOndeUsada", () => {
  it("agente com 2 versões na mesma chave aparece uma vez", async () => {
    const r = await carregarOndeUsada(
      banco({
        ai_agents: [{ organization_id: ORG, name: "Ana", archived_at: null, published_version_id: "v2" }],
        ai_agent_versions: [
          { organization_id: ORG, id: "v1", credential_id: "k1" },
          { organization_id: ORG, id: "v2", credential_id: "k1" },
        ],
      }),
      ORG,
      ["k1"],
    );
    expect(r?.k1?.agentes).toEqual(["Ana"]);
  });

  it("versão antiga (não publicada) não conta", async () => {
    const r = await carregarOndeUsada(
      banco({
        ai_agents: [{ organization_id: ORG, name: "Ana", archived_at: null, published_version_id: "v2" }],
        ai_agent_versions: [
          { organization_id: ORG, id: "v1", credential_id: "k-velha" },
          { organization_id: ORG, id: "v2", credential_id: "k-nova" },
        ],
      }),
      ORG,
      ["k-velha", "k-nova"],
    );
    expect(r?.["k-velha"]).toBeUndefined();
    expect(r?.["k-nova"]?.agentes).toEqual(["Ana"]);
  });

  it("agente arquivado não conta", async () => {
    const r = await carregarOndeUsada(
      banco({
        ai_agents: [{ organization_id: ORG, name: "Zé", archived_at: "2026-01-01", published_version_id: "v1" }],
        ai_agent_versions: [{ organization_id: ORG, id: "v1", credential_id: "k1" }],
      }),
      ORG,
      ["k1"],
    );
    expect(r).toEqual({});
  });

  it("binding de propósito aparece com rótulo legível, e desligado não conta", async () => {
    const r = await carregarOndeUsada(
      banco({
        ai_purpose_bindings: [
          { organization_id: ORG, purpose: "transcricao_de_audio", credential_id: "k1", is_enabled: true },
          { organization_id: ORG, purpose: "visao_de_imagem", credential_id: "k1", is_enabled: false },
        ],
      }),
      ORG,
      ["k1"],
    );
    expect(r?.k1?.recursos).toEqual(["Ouvir o áudio do cliente"]);
  });

  it("dados de outra organização não aparecem", async () => {
    const r = await carregarOndeUsada(
      banco({
        ai_agents: [{ organization_id: OUTRA, name: "Intruso", archived_at: null, published_version_id: "v9" }],
        ai_agent_versions: [{ organization_id: OUTRA, id: "v9", credential_id: "k1" }],
        ai_purpose_bindings: [
          { organization_id: OUTRA, purpose: "transcricao_de_audio", credential_id: "k1", is_enabled: true },
        ],
      }),
      ORG,
      ["k1"],
    );
    expect(r).toEqual({});
  });
});

function credencial(): CredentialRow {
  return {
    id: "k1",
    organization_id: ORG,
    provider: "anthropic",
    label: "Produção",
    api_key_last4: "abcd",
    validated_at: "2026-09-02T00:00:00Z",
    validation_error: null,
    models_available: null,
    is_active: true,
    created_by: null,
    created_at: "2026-09-02T00:00:00Z",
    updated_at: "2026-09-02T00:00:00Z",
  };
}

function montar(ondeUsada?: { agentes: string[]; recursos: string[] }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CredentialCard credential={credencial()} canWrite usageCount={0} ondeUsada={ondeUsada} />
    </QueryClientProvider>,
  );
}

describe("CredentialCard: Onde é usada", () => {
  it("chave sem uso mostra Não usada", () => {
    montar(undefined);
    expect(screen.getByTestId("credencial-onde-usada")).toHaveTextContent("Não usada");
  });

  it("lista agentes e recursos, com +N acima de 3", () => {
    montar({ agentes: ["Ana", "Bruno", "Carla", "Davi", "Eva"], recursos: ["Ouvir o áudio do cliente"] });
    expect(screen.getByTestId("credencial-onde-usada")).toHaveTextContent(
      "Agentes: Ana, Bruno, Carla +2 · Recursos: Ouvir o áudio do cliente",
    );
  });
});

describe("onde a chave é usada: nunca 'Não usada' com uso (auditoria da leva 1)", () => {
  const t = (s: string) => s;

  it("leitura falhou (mapa nulo) e há versões usando: mostra a contagem que trava a exclusão", () => {
    expect(textoDeOndeUsada(undefined, t, 2)).toBe("Em uso por 2 versão(ões) de agente");
  });

  it("chave só em versão antiga ou rascunho (sem nome publicado): mostra a contagem", () => {
    expect(textoDeOndeUsada({ agentes: [], recursos: [] }, t, 1)).toBe("Em uso por 1 versão(ões) de agente");
  });

  it("sem nome e sem versão: 'Não usada'", () => {
    expect(textoDeOndeUsada(undefined, t, 0)).toBe("Não usada");
    expect(textoDeOndeUsada({ agentes: [], recursos: [] }, t, 0)).toBe("Não usada");
  });

  it("carregarOndeUsada devolve null quando uma das leituras falha", async () => {
    const consulta = (erro: boolean) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "not", "in"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => ok({ data: [], error: erro ? { message: "falhou" } : null });
      return q;
    };
    const client = {
      from: (tabela: string) => consulta(tabela === "ai_agent_versions"),
    } as unknown as ClienteDeConsulta;
    await expect(carregarOndeUsada(client, "org-1", ["k1"])).resolves.toBeNull();
  });
});
