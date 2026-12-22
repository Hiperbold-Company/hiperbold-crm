import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A aba Minhas IGNORA o atendente escolhido pelo gerente (a lista da aba pede
 * `assigned_to=me`, que vence a escolha). O badge dela tem de
 * ignorar também: com o atendente X escolhido numa outra aba, "Minhas" contava
 * `eu E X` — zero — e ao clicar a lista mostrava as conversas do gerente.
 * Badge que conta o que a aba não mostra é o defeito que a rota existe para impedir.
 */
const ORG = "0a0a0a0a-0000-4000-8000-000000000001";
const GERENTE = "0a0a0a0a-1111-4000-8000-000000000001";
const ATENDENTE = "0a0a0a0a-1111-4000-8000-000000000002";

type Linha = Record<string, unknown>;
let linhas: Linha[] = [];
/** O que a rota mandou para `fn_inbox_contagens` (oficial #5856). */
let chamadasDoRpc: Array<{ nome: string; args: Record<string, unknown> }> = [];

/** Builder falso do supabase-js: aplica eq/in/not-in/gt sobre `linhas` e conta. */
function consulta(filtros: Array<(l: Linha) => boolean> = []) {
  const com = (f: (l: Linha) => boolean) => consulta([...filtros, f]);
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => com((l) => l[c] === v),
    in: (c: string, vs: unknown[]) => com((l) => vs.includes(l[c])),
    not: (c: string, _op: "in", lista: string) =>
      com((l) => !lista.slice(1, -1).split(",").includes(String(l[c]))),
    gt: (c: string, v: number) => com((l) => Number(l[c]) > v),
    or: () => q,
    then: (ok: (r: { count: number; error: null }) => unknown) =>
      Promise.resolve({ count: linhas.filter((l) => filtros.every((f) => f(l))).length, error: null }).then(ok),
  };
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: GERENTE } }, error: null }) },
    from: () => consulta(),
    // Oficial #5856: sem etiqueta, as seis contagens saem de UMA chamada a
    // `fn_inbox_contagens`. O dublê só REGISTRA os parâmetros — a regra de
    // "Minhas ignora o atendente" mora no SQL e é medida em Postgres por
    // `tests/invariants/contagens-em-uma-passada.test.ts` ("atendente escolhido").
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chamadasDoRpc.push({ nome, args });
      return {
        data: { fila: 0, automatico: 0, mine: 0, all: 0, closed: 0, archived: 0 },
        error: null,
      };
    },
  }),
}));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: async () => ({ id: GERENTE }) }));
vi.mock("@/lib/auth/require-role", () => ({
  orgAtivaDaApi: async () => ({ ok: true, org: { orgId: ORG, role: "manager" } }),
  // A rota passa pelo gate único de leitura (D-092, fork Hiperbold).
  requireRole: async () => ({
    ok: true,
    user: { id: GERENTE, idioma: "pt-BR" },
    org: { orgId: ORG, role: "manager" },
  }),
}));
vi.mock("@/lib/channels/desativado", () => ({ idsDosCanaisDesativados: async () => [] }));
vi.mock("@/lib/ai/agents/org-tem-automatico", () => ({ orgTemAutomatico: async () => false }));

const { GET } = await import("@/app/api/v1/conversations/counts/route");

async function contagens(qs: string) {
  const req = { nextUrl: new URL(`http://x/api/v1/conversations/counts?${qs}`) } as unknown as NextRequest;
  const corpo = (await (await GET(req)).json()) as { data: Record<string, number> };
  return corpo.data;
}

const conversa = (dono: string): Linha => ({
  organization_id: ORG,
  assigned_to_user_id: dono,
  status: "open",
  comando_da_conversa: "humano",
  // Campo calculado do banco (migration 1290): o dublê o serve como coluna.
  contato_pessoal: false,
});

describe("filtro por atendente — o badge de Minhas espelha a aba Minhas", () => {
  beforeEach(() => {
    chamadasDoRpc = [];
    linhas = [conversa(GERENTE), conversa(GERENTE), conversa(ATENDENTE), conversa(ATENDENTE), conversa(ATENDENTE)];
  });

  it("CONTROLE: sem atendente escolhido, a passada única vai sem atendente e com o gerente como usuário", async () => {
    await contagens("");
    expect(chamadasDoRpc).toHaveLength(1);
    expect(chamadasDoRpc[0]!.nome).toBe("fn_inbox_contagens");
    expect(chamadasDoRpc[0]!.args).toMatchObject({ p_org: ORG, p_atendente: null, p_usuario: GERENTE });
  });

  it("com o atendente escolhido, ele vai em p_atendente e Minhas continua sendo do gerente (p_usuario)", async () => {
    await contagens(`assigned_to=${ATENDENTE}`);
    expect(chamadasDoRpc[0]!.args).toMatchObject({ p_atendente: ATENDENTE, p_usuario: GERENTE });
  });

  it("com etiqueta escolhida, o caminho antigo: Todas conta só as do atendente e Minhas as do gerente", async () => {
    // O marcador não entra na passada única (a régua dele é `aplicarMarcadores`);
    // o dublê aceita o `or=` do marcador sem filtrar, então só o atendente pesa.
    const c = await contagens(`assigned_to=${ATENDENTE}&tag=vip`);
    expect(chamadasDoRpc).toHaveLength(0);
    expect(c.all).toBe(3);
    expect(c.mine).toBe(2);
  });
});
