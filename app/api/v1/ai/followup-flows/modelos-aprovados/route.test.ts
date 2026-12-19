/**
 * GET modelos-aprovados com `?channel_session_id=`: só os modelos daquela
 * conexão, e sempre da organização da sessão. O banco dublê filtra de verdade.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireRole, createClient } = vi.hoisted(() => ({ requireRole: vi.fn(), createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

import { GET } from "./route";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OUTRA_ORG = "00000000-0000-4000-8000-0000000000b2";
const CONEXAO = "40000000-0000-4000-8000-000000000001";
const SEGUNDA = "40000000-0000-4000-8000-000000000002";
const DE_FORA = "40000000-0000-4000-8000-000000000003";

type Linha = Record<string, unknown>;
const modelo = (name: string, organization_id: string, channel_session_id: string): Linha => ({
  id: name,
  name,
  language: "pt_BR",
  status: "APPROVED",
  parameter_format: "POSITIONAL",
  components: [{ type: "BODY", text: "Lead {{1}} chegou." }],
  organization_id,
  channel_session_id,
});
const TABELAS: Record<string, Linha[]> = {
  meta_templates: [
    modelo("da_conexao", ORG, CONEXAO),
    modelo("da_segunda", ORG, SEGUNDA),
    modelo("de_fora", OUTRA_ORG, DE_FORA),
  ],
  channel_sessions: [],
};

beforeEach(() => {
  requireRole.mockResolvedValue({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG, role: "viewer" } });
  createClient.mockResolvedValue({
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      const linhas = () => TABELAS[tabela]!.filter((l) => filtros.every((f) => f(l)));
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: () => b,
        order: () => b,
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b),
        is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), b),
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        then: (r: (v: unknown) => unknown) => r({ data: linhas(), error: null }),
      });
      return b;
    },
  });
});

async function pedir(busca = "") {
  const res = await GET(new NextRequest(`http://localhost/api/v1/ai/followup-flows/modelos-aprovados${busca}`));
  const corpo = (await res.json()) as { data?: Array<{ name: string }> };
  return { status: res.status, nomes: corpo.data?.map((m) => m.name) };
}

describe("GET modelos-aprovados", () => {
  it("sem conexão: todos os da organização, como antes", async () => {
    expect(await pedir()).toEqual({ status: 200, nomes: ["da_conexao", "da_segunda"] });
  });
  it("com conexão: só os dela", async () => {
    expect(await pedir(`?channel_session_id=${CONEXAO}`)).toEqual({ status: 200, nomes: ["da_conexao"] });
  });
  it("conexão de outra organização devolve vazio", async () => {
    expect(await pedir(`?channel_session_id=${DE_FORA}`)).toEqual({ status: 200, nomes: [] });
  });
  it("id que não é uuid é recusado", async () => {
    expect((await pedir("?channel_session_id=abc")).status).toBe(422);
  });
});
