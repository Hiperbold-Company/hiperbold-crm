/**
 * As duas ROTAS da agenda do celular (#5011) — o que a lib não prova sozinha:
 * organização, anonimizado, as fichas que a lista esconde, o teto e o papel.
 *
 * O banco é um dublê que APLICA os filtros que a rota encadeia (`eq`/`is`/`in`)
 * sobre linhas em memória. Assim, tirar um filtro da rota muda o que volta, e o
 * teste fica vermelho — em vez de só conferir que um método foi chamado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const deps = vi.hoisted(() => ({
  papel: { atual: "agent" as string },
  /** `org.permissoes` como `loadAuthUser` resolve; `null` = padrão do catálogo. */
  permissoes: { atual: null as Record<string, string[]> | null },
  support: vi.fn(),
  audit: vi.fn(),
  from: vi.fn(),
}));

const RANK: Record<string, number> = { viewer: 1, agent: 2, manager: 3, admin: 4 };

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async (min: string) =>
    RANK[deps.papel.atual]! >= RANK[min]!
      ? {
          ok: true,
          user: { id: "22222222-2222-4222-8222-222222222222", idioma: "pt-BR" },
          // O papel e as permissões vão no `org`: a rota passa pelo
          // `exigirPermissao` DE VERDADE, que lê os dois.
          org: { orgId: ORG, role: deps.papel.atual, permissoes: deps.permissoes.atual },
        }
      : { ok: false, response: new Response(null, { status: 403 }) },
  ),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: deps.from }) }));

import { GET } from "@/app/api/v1/contacts/[id]/para-a-agenda-do-celular/route";
import { POST } from "@/app/api/v1/contacts/para-a-agenda-do-celular/route";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;

type Linha = Record<string, unknown>;
const pessoa = (n: number, extra: Linha = {}): Linha => ({
  id: id(n),
  organization_id: ORG,
  kind: "person",
  is_merged_into: null,
  is_anonymized: false,
  name: `Pessoa ${n}`,
  display_name: null,
  phone_number: `+5511990000${String(n).padStart(3, "0")}`,
  email: null,
  ...extra,
});

let LINHAS: Linha[] = [];
const LINHAS_PADRAO: Linha[] = [
  pessoa(1),
  pessoa(2, { organization_id: OUTRA_ORG, name: "De Outra Empresa" }),
  pessoa(3, { is_anonymized: true, name: "Cliente Anonimizado #1", phone_number: null }),
  pessoa(4, { kind: "whatsapp_group", name: "Grupo da Família" }),
  pessoa(5, { is_merged_into: id(1), name: "Lápide da Fusão" }),
  pessoa(6),
];

/** Tamanho de cada `.in()` que a rota mandou ao banco. */
const tamanhosDoIn: number[] = [];

/** Query builder que filtra `LINHAS` pelos filtros encadeados. */
function tabela() {
  const filtros: Array<(l: Linha) => boolean> = [];
  const linhas = () => LINHAS.filter((l) => filtros.every((f) => f(l)));
  const q = {
    select: () => q,
    eq: (col: string, v: unknown) => (filtros.push((l) => l[col] === v), q),
    is: (col: string, v: unknown) => (filtros.push((l) => l[col] === v), q),
    in: (col: string, vs: unknown[]) => (
      tamanhosDoIn.push(vs.length), filtros.push((l) => vs.includes(l[col])), q
    ),
    maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
    then: (ok: (r: { data: Linha[]; error: null }) => unknown) => ok({ data: linhas(), error: null }),
  };
  return q;
}

const ficha = (n: number) =>
  GET(new NextRequest(`http://localhost/api/v1/contacts/${id(n)}/para-a-agenda-do-celular`), {
    params: Promise.resolve({ id: id(n) }),
  });

const lote = (ids: string[]) =>
  POST(
    new NextRequest("http://localhost/api/v1/contacts/para-a-agenda-do-celular", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
  );

const cartoes = (texto: string) => texto.match(/BEGIN:VCARD/g)?.length ?? 0;

beforeEach(() => {
  vi.clearAllMocks();
  deps.papel.atual = "manager";
  deps.permissoes.atual = null;
  LINHAS = LINHAS_PADRAO;
  tamanhosDoIn.length = 0;
  deps.support.mockResolvedValue(null);
  deps.from.mockImplementation(() => tabela());
});

describe("GET da ficha", () => {
  it("gerente baixa o cartão do contato da própria organização", async () => {
    const res = await ficha(1);
    expect(res.status).toBe(200);
    expect(cartoes(await res.text())).toBe(1);
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "contacts.exported", organizationId: ORG }),
    );
  });

  it("segue `contatos.exportar`: atendente no padrão toma 403, com a exportação liberada baixa", async () => {
    deps.papel.atual = "agent";
    expect((await ficha(1)).status).toBe(403);
    expect(deps.from).not.toHaveBeenCalled();

    deps.permissoes.atual = { "contatos.exportar": ["manager", "agent"] };
    const res = await ficha(1);
    expect(res.status).toBe(200);
    expect(cartoes(await res.text())).toBe(1);
  });

  it("gerente com a exportação desligada toma 403 sem leitura", async () => {
    deps.permissoes.atual = { "contatos.exportar": [] };
    expect((await ficha(1)).status).toBe(403);
    expect(deps.from).not.toHaveBeenCalled();
  });

  it("suporte somente-leitura é recusado antes de qualquer leitura", async () => {
    deps.support.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await ficha(1)).status).toBe(403);
    expect(deps.from).not.toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("id de outra organização devolve 404 e não audita", async () => {
    const res = await ficha(2);
    expect(res.status).toBe(404);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("placeholder de grupo e lápide de fusão devolvem 404 e não auditam", async () => {
    expect((await ficha(4)).status).toBe(404);
    expect((await ficha(5)).status).toBe(404);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("anonimizado devolve 422 e não audita", async () => {
    const res = await ficha(3);
    expect(res.status).toBe(422);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("quem só lê toma 403 antes de qualquer leitura", async () => {
    deps.papel.atual = "viewer";
    expect((await ficha(1)).status).toBe(403);
    expect(deps.from).not.toHaveBeenCalled();
  });
});

describe("POST do lote", () => {
  it("é do piso do export: atendente toma 403 sem leitura, gerente baixa", async () => {
    deps.papel.atual = "agent";
    expect((await lote([id(1)])).status).toBe(403);
    expect(deps.from).not.toHaveBeenCalled();

    deps.papel.atual = "manager";
    expect((await lote([id(1)])).status).toBe(200);
  });

  it("segue a permissão por perfil `contatos.exportar`: gerente com a exportação desligada toma 403", async () => {
    deps.papel.atual = "manager";
    deps.permissoes.atual = { "contatos.exportar": [] };
    const res = await lote([id(1)]);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_permission");
    expect(deps.from).not.toHaveBeenCalled();
  });

  it("atendente com a exportação liberada baixa o lote", async () => {
    deps.papel.atual = "agent";
    deps.permissoes.atual = { "contatos.exportar": ["manager", "agent"] };
    const res = await lote([id(1), id(6)]);
    expect(res.status).toBe(200);
    expect(cartoes(await res.text())).toBe(2);
  });

  it("só a organização, só pessoa, só ficha viva, sem anonimizado — na ordem da seleção", async () => {
    const res = await lote([id(6), id(2), id(3), id(4), id(5), id(1)]);
    expect(res.status).toBe(200);
    const texto = await res.text();
    expect(cartoes(texto)).toBe(2);
    expect(texto.indexOf("Pessoa 6")).toBeLessThan(texto.indexOf("Pessoa 1"));
    for (const fora of ["De Outra Empresa", "Anonimizado", "Grupo da Família", "Lápide da Fusão"]) {
      expect(texto).not.toContain(fora);
    }
  });

  it("o audit conta os cartões que saíram, não os ids lidos", async () => {
    LINHAS = [...LINHAS_PADRAO, pessoa(7, { name: null, display_name: null, phone_number: null })];
    const res = await lote([id(1), id(7), id(6)]);
    expect(res.status).toBe(200);
    expect(cartoes(await res.text())).toBe(2);
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "contacts.exported",
        metadata: expect.objectContaining({ total: 2 }),
      }),
    );
  });

  it("seleção só de outra organização devolve 404", async () => {
    expect((await lote([id(2)])).status).toBe(404);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("500 selecionados vão ao banco em lotes de no máximo 100 ids, e todos viram cartão", async () => {
    LINHAS = Array.from({ length: 500 }, (_, i) => pessoa(2000 + i));
    const ids = LINHAS.map((l) => l.id as string);
    const res = await lote(ids);
    expect(res.status).toBe(200);
    expect(cartoes(await res.text())).toBe(500);
    expect(tamanhosDoIn.length).toBe(5);
    expect(Math.max(...tamanhosDoIn)).toBeLessThanOrEqual(100);
  });

  it("501 ids devolvem 422 sem tocar no banco", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => id(1000 + i));
    expect((await lote(ids)).status).toBe(422);
    expect(deps.from).not.toHaveBeenCalled();
  });
});
