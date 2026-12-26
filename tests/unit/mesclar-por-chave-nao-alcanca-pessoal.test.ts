/**
 * POST /api/v1/contacts/merge por chave de integração: contato pessoal responde como contato que não existe, e a
 * fusão não é chamada. Pela sessão nada muda.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/v1/contacts/merge/route";
import { autorizarAdministracao } from "@/lib/api/auth-dual-admin";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/api/auth-dual-admin", () => ({ autorizarAdministracao: vi.fn(), atorDoAudit: () => ({}) }));

const ORG = "aaaaaaaa-0000-4000-8000-00000000000a";
const id = (n: number) => `bbbbbbbb-0000-4000-8000-00000000000${n}`;
const [LIVRE, OUTRO_LIVRE, PESSOAL, INEXISTENTE] = [id(1), id(2), id(3), id(4)] as const;
const contato = (cid: string, is_personal: boolean) => ({
  id: cid, organization_id: ORG, is_personal, is_anonymized: false, is_merged_into: null,
});
const CONTATOS = [contato(LIVRE, false), contato(OUTRO_LIVRE, false), contato(PESSOAL, true)];

const fusoes: unknown[] = [];
let leituraFalha = false;
/** PostgREST de mentira que corta linhas de verdade; `fn_mesclar_contatos` só registra e funde. */
const banco = {
  from: () => {
    const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
    const q = {
      select: () => q,
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      is: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
      then: (r: (x: unknown) => unknown) =>
        r(leituraFalha ? { data: null, error: { message: "caiu" } } : { data: CONTATOS.filter((l) => filtros.every((f) => f(l))), error: null }),
    };
    return q;
  },
  rpc: async (_nome: string, args: unknown) => {
    fusoes.push(args);
    return { data: { contato_id: LIVRE, contatos_mesclados: [], repontado: {}, nao_repontado: {}, atividades_emitidas: 0 }, error: null };
  },
};

async function mesclar(via: "token" | "session", principal: string, secundarios: string[]) {
  vi.mocked(autorizarAdministracao).mockResolvedValue({ ok: true, via, organizationId: ORG, supabase: banco } as never);
  const res = await POST(
    new NextRequest("http://localhost/api/v1/contacts/merge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ primary_contact_id: principal, secondary_contact_ids: secundarios }),
    }),
  );
  return { status: res.status, erro: ((await res.json()) as { error?: { message: string } }).error?.message };
}

beforeEach(() => {
  fusoes.length = 0;
  leituraFalha = false;
});

describe("mesclar por chave", () => {
  it("pessoal como principal ou absorvido: o mesmo 404 do inexistente, sem fundir", async () => {
    for (const quem of [PESSOAL, INEXISTENTE]) {
      const principal = await mesclar("token", quem, [LIVRE]);
      const absorvido = await mesclar("token", LIVRE, [OUTRO_LIVRE, quem]);
      expect(principal.status).toBe(404);
      expect(principal.erro).toMatch(/contato principal/);
      expect(absorvido.status).toBe(404);
      expect(absorvido.erro).toMatch(/Um dos contatos/);
    }
    // Dois problemas juntos: vale a ordem da função, sem denunciar o pessoal.
    expect((await mesclar("token", INEXISTENTE, [PESSOAL])).erro).toMatch(/contato principal/);
    expect(fusoes).toEqual([]);
  });

  it("contatos comuns seguem para a fusão", async () => {
    expect((await mesclar("token", LIVRE, [OUTRO_LIVRE])).status).toBe(200);
    expect(fusoes).toHaveLength(1);
  });

  it("sem conseguir conferir, recusa", async () => {
    leituraFalha = true;
    expect((await mesclar("token", LIVRE, [OUTRO_LIVRE])).status).toBe(500);
    expect(fusoes).toEqual([]);
  });

  it("a sessão segue como antes", async () => {
    expect((await mesclar("session", LIVRE, [PESSOAL])).status).toBe(200);
    expect(fusoes).toHaveLength(1);
  });
});
