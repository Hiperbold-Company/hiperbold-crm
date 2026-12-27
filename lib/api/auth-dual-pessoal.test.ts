/**
 * O TOKEN NÃO ALCANÇA CONTATO PESSOAL PELO ENDEREÇO (`lib/api/recurso-pessoal.ts`).
 *
 * A tabela de recursos é escrita aqui à mão, e não importada: tirar um recurso da guarda deixa este arquivo
 * vermelho. O banco falso APLICA os filtros que a guarda escreve.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

import { resolveAuthDual } from "./auth-dual";

vi.mock("@/lib/billing/planos/limites-com-cache-curto", () => ({
  limitesComCacheCurto: vi.fn(async () => ({ limites: {}, leituraFalhou: false })),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ session: true })) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/mcp/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/auth")>("@/lib/mcp/auth");
  return { ...actual, validateBearerToken: vi.fn() };
});
const { validateBearerToken } = await import("@/lib/mcp/auth");

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const COMUM = "11111111-1111-4111-8111-111111111111";
const PESSOAL = "22222222-2222-4222-8222-22222222222a";
const INEXISTENTE = "33333333-3333-4333-8333-333333333333";
const DA_OUTRA_ORG = "44444444-4444-4444-8444-444444444444";

const RECURSOS: ReadonlyArray<[recurso: string, tabela: string, coluna: string]> = [
  ["contacts", "contacts", "is_personal"],
  ["leads", "crm_leads", "contato_pessoal"],
  ["conversations", "conversations", "contato_pessoal"],
];

let erroDoBanco: { message: string } | null;

function banco(opcoes?: { semPessoal?: boolean }) {
  return {
    semPessoal: opcoes?.semPessoal === true,
    from(tabela: string) {
      const coluna = RECURSOS.find(([, t]) => t === tabela)?.[2] ?? "";
      const linhas: Array<Record<string, unknown>> = [
        { id: COMUM, organization_id: ORG, [coluna]: false },
        { id: PESSOAL, organization_id: ORG, [coluna]: true },
        { id: DA_OUTRA_ORG, organization_id: OUTRA_ORG, [coluna]: false },
      ];
      const filtros: Array<[string, unknown]> = [];
      const cadeia = {
        select: () => cadeia,
        eq: (c: string, v: unknown) => (filtros.push([c, v]), cadeia),
        maybeSingle: async () =>
          erroDoBanco
            ? { data: null, error: erroDoBanco }
            : { data: linhas.find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null, error: null },
      };
      return cadeia;
    },
  };
}

function pedir(caminho: string, { metodo = "GET", token = true }: { metodo?: string; token?: boolean } = {}) {
  const req = new NextRequest(`http://localhost${caminho}`, {
    method: metodo,
    headers: token ? { authorization: "Bearer dsk_abc" } : {},
  });
  return resolveAuthDual(req, { requestId: "req-1", resource: "x", role: "agent", scope: "mcp:write", tetoDeLeitura: false });
}

async function recusa(r: Awaited<ReturnType<typeof pedir>>) {
  if (r.ok) throw new Error("o pedido passou");
  return { status: r.response.status, corpo: await r.response.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  erroDoBanco = null;
  vi.mocked(createAdminClient).mockImplementation((o) => banco(o) as never);
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG,
    scopes: ["mcp:read", "mcp:write"],
    role: "admin",
    apiTokenId: "tok-1",
    actor: { type: "api_token", id: "tok-1" },
  } as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  } as never);
});

describe.each(RECURSOS)("token em /api/v1/%s/<id>", (recurso) => {
  it.each(["GET", "HEAD", "POST", "PATCH", "DELETE"])("%s: comum passa, pessoal é 404", async (metodo) => {
    for (const sub of ["", "/move"]) {
      expect((await pedir(`/api/v1/${recurso}/${COMUM}${sub}`, { metodo })).ok).toBe(true);
      expect((await recusa(await pedir(`/api/v1/${recurso}/${PESSOAL}${sub}`, { metodo }))).status).toBe(404);
    }
  });

  it("pessoal, inexistente e de outra organização respondem a mesma coisa", async () => {
    const pessoal = await recusa(await pedir(`/api/v1/${recurso}/${PESSOAL}`));
    expect(pessoal.corpo.error.code).toBe("not_found");
    expect(await recusa(await pedir(`/api/v1/${recurso}/${INEXISTENTE}`))).toEqual(pessoal);
    expect(await recusa(await pedir(`/api/v1/${recurso}/${DA_OUTRA_ORG}`))).toEqual(pessoal);
  });

  it("toda grafia de uuid que o Postgres aceita é reconhecida", async () => {
    for (const grafia of [PESSOAL.toUpperCase(), PESSOAL.replace(/-/g, ""), `%7B${PESSOAL}%7D`, `%32${PESSOAL.slice(1)}`]) {
      expect((await recusa(await pedir(`/api/v1/${recurso}/${grafia}`))).status, grafia).toBe(404);
    }
  });

  it("leitura que falha recusa o pedido", async () => {
    erroDoBanco = { message: "fora" };
    expect((await recusa(await pedir(`/api/v1/${recurso}/${COMUM}`))).status).toBe(500);
  });

  it("a sessão segue como era", async () => {
    expect((await pedir(`/api/v1/${recurso}/${PESSOAL}`, { token: false })).ok).toBe(true);
  });
});

it("a leitura do token usa o cliente sem contato pessoal; a escrita, o comum", async () => {
  for (const [metodo, esperado] of [["GET", true], ["HEAD", true], ["POST", false], ["PATCH", false]] as const) {
    const r = await pedir("/api/v1/leads", { metodo });
    if (!r.ok) throw new Error("recusou");
    expect((r.supabase as unknown as { semPessoal: boolean }).semPessoal, metodo).toBe(esperado);
  }
});
