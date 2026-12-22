import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * As contagens do Inbox NÃO caem quando `fn_inbox_contagens` falha (revisão do
 * lote 1, migration 1234).
 *
 * Banco que ainda não recebeu a 1234, ou PostgREST com o cache de schema velho
 * logo depois do update, responde erro ao `rpc`. A rota passava esse erro adiante
 * como 500 e o Inbox ficava sem badge nenhum. Agora ela segue pelas seis
 * consultas do caminho antigo, que já existiam no arquivo para o filtro por
 * etiqueta.
 */
const ORG = "0b0b0b0b-0000-4000-8000-000000000001";
const EU = "0b0b0b0b-2222-4000-8000-000000000001";
const OUTRA = "0b0b0b0b-2222-4000-8000-000000000002";

type Linha = Record<string, unknown>;
let tabelas: Record<string, Linha[]> = {};
let respostaDoRpc: { data: unknown; error: { message: string; code?: string } | null };
let chamadasDoRpc = 0;

function consulta(nome: string, filtros: Array<(l: Linha) => boolean> = []) {
  const linhas = tabelas[nome] ?? [];
  const com = (f: (l: Linha) => boolean) => consulta(nome, [...filtros, f]);
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => com((l) => l[c] === v),
    is: (c: string, v: unknown) => com((l) => (v === null ? l[c] == null : l[c] === v)),
    in: (c: string, vs: unknown[]) => com((l) => vs.includes(l[c])),
    not: (c: string, _op: "in", lista: string) =>
      com((l) => !lista.slice(1, -1).split(",").includes(String(l[c]))),
    gt: (c: string, v: number) => com((l) => Number(l[c]) > v),
    then: (ok: (r: { count: number; error: null; data: Linha[] }) => unknown) =>
      Promise.resolve({
        count: linhas.filter((l) => filtros.every((f) => f(l))).length,
        error: null,
        data: linhas.filter((l) => filtros.every((f) => f(l))),
      }).then(ok),
  };
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: EU } }, error: null }) },
    from: (nome: string) => consulta(nome),
    rpc: async () => {
      chamadasDoRpc += 1;
      return respostaDoRpc;
    },
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: EU }, org: { orgId: ORG, role: "manager" } }),
}));
vi.mock("@/lib/channels/desativado", () => ({ idsDosCanaisDesativados: async () => [] }));
vi.mock("@/lib/ai/agents/org-tem-automatico", () => ({ orgTemAutomatico: async () => false }));

const { GET } = await import("@/app/api/v1/conversations/counts/route");

async function contagens() {
  const req = { nextUrl: new URL("http://x/api/v1/conversations/counts") } as unknown as NextRequest;
  const resposta = await GET(req);
  return { status: resposta.status, corpo: (await resposta.json()) as { data?: Record<string, number> } };
}

const conversa = (id: string, dono: string | null, status: string): Linha => ({
  id,
  organization_id: ORG,
  assigned_to_user_id: dono,
  status,
  comando_da_conversa: dono ? "humano" : "fila",
  contato_pessoal: false,
});

beforeEach(() => {
  chamadasDoRpc = 0;
  tabelas = {
    conversations: [
      conversa("c1", EU, "open"),
      conversa("c2", OUTRA, "open"),
      conversa("c3", null, "closed"),
      conversa("c4", null, "archived"),
      // De contato pessoal: a lista esconde, o badge não pode contar.
      { ...conversa("c5", EU, "open"), contato_pessoal: true },
    ],
    conversation_participants: [],
  };
});

describe("fn_inbox_contagens falhou ⇒ as seis consultas do caminho antigo", () => {
  it("função ausente no cache do PostgREST: responde 200 com as contagens das consultas", async () => {
    respostaDoRpc = {
      data: null,
      error: { code: "PGRST202", message: "Could not find the function public.fn_inbox_contagens" },
    };
    const { status, corpo } = await contagens();
    expect(chamadasDoRpc).toBe(1);
    expect(status).toBe(200);
    expect(corpo.data).toMatchObject({ mine: 1, all: 4, closed: 1, archived: 1 });
  });

  it("com a função de pé, o número vem dela e as consultas não são o caminho", async () => {
    respostaDoRpc = {
      data: { fila: 7, automatico: 6, mine: 5, all: 40, closed: 3, archived: 2 },
      error: null,
    };
    const { status, corpo } = await contagens();
    expect(status).toBe(200);
    expect(corpo.data).toMatchObject({ fila: 7, mine: 5, all: 40, closed: 3, archived: 2 });
  });
});
