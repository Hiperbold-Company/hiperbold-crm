/**
 * `numeroVetadoNaOrganizacao` — a consulta de produção da porta `numeroVetado`
 * do "enviar um teste para mim". O teste da ação usa um dublê da porta; aqui se
 * mede a CONSULTA: as tabelas, a organização, as duas formas do telefone e os
 * dois vetos (bloqueado e marketing recusado), e que erro lança.
 */
import { describe, expect, it } from "vitest";

import { hashDoEndereco } from "@/lib/campanhas/exclusoes";
import { numeroVetadoNaOrganizacao } from "@/lib/campanhas/teste-para-mim";

const ORG = "org-1";
const OUTRA = "org-2";

type Linha = Record<string, unknown>;

/** Um PostgREST mínimo: `eq`, `in`, `limit`, com erro injetável por tabela. */
function banco(tabelas: Record<string, Linha[]>, erros: Record<string, string> = {}) {
  const consultas: Array<{ tabela: string; filtros: Array<[string, unknown]> }> = [];
  const admin = {
    from: (tabela: string) => {
      const filtros: Array<[string, unknown]> = [];
      consultas.push({ tabela, filtros });
      const rodar = () => {
        if (erros[tabela]) return { data: null, error: { message: erros[tabela] } };
        const linhas = (tabelas[tabela] ?? []).filter((l) =>
          filtros.every(([c, v]) => (Array.isArray(v) ? v.includes(l[c]) : l[c] === v)),
        );
        return { data: linhas, error: null };
      };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
        in: (c: string, v: unknown[]) => (filtros.push([c, v]), q),
        limit: () => q,
        then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) => Promise.resolve(rodar()).then(ok, erro),
      };
      return q;
    },
  };
  return { admin: admin as never, consultas };
}

const contato = (extra: Linha): Linha => ({
  organization_id: ORG,
  phone_number: "+5511987651234",
  is_blocked: false,
  consent: null,
  ...extra,
});

describe("numeroVetadoNaOrganizacao", () => {
  it("número na lista de exclusão da organização: vetado", async () => {
    const { admin } = banco({
      campaign_suppressions: [{ id: "s1", organization_id: ORG, recipient_address_hash: hashDoEndereco("+5511987651234") }],
    });
    expect(await numeroVetadoNaOrganizacao(admin, ORG, "+55 (11) 98765-1234")).toBe(true);
  });

  it("contato bloqueado com o telefone em `+dígitos`: vetado", async () => {
    const { admin } = banco({ contacts: [contato({ is_blocked: true })] });
    expect(await numeroVetadoNaOrganizacao(admin, ORG, "+5511987651234")).toBe(true);
  });

  it("contato com o telefone só em dígitos (cadastro antigo) e marketing recusado: vetado", async () => {
    const { admin } = banco({
      contacts: [contato({ phone_number: "5511987651234", consent: { marketing: { declined_at: "2026-11-01T00:00:00Z" } } })],
    });
    expect(await numeroVetadoNaOrganizacao(admin, ORG, "+5511987651234")).toBe(true);
  });

  it("um de dois contatos com o mesmo telefone vetado: basta um", async () => {
    const { admin } = banco({ contacts: [contato({}), contato({ is_blocked: true })] });
    expect(await numeroVetadoNaOrganizacao(admin, ORG, "+5511987651234")).toBe(true);
  });

  it("contato livre: não vetado, e as duas consultas filtram a organização", async () => {
    const { admin, consultas } = banco({ contacts: [contato({})] });
    expect(await numeroVetadoNaOrganizacao(admin, ORG, "+5511987651234")).toBe(false);
    expect(consultas.map((c) => c.tabela)).toEqual(["campaign_suppressions", "contacts"]);
    for (const c of consultas) expect(c.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("contato bloqueado de OUTRA organização não veta", async () => {
    const { admin } = banco({ contacts: [contato({ organization_id: OUTRA, is_blocked: true })] });
    expect(await numeroVetadoNaOrganizacao(admin, ORG, "+5511987651234")).toBe(false);
  });

  it("erro na leitura dos contatos lança (quem chama recusa)", async () => {
    const { admin } = banco({}, { contacts: "boom" });
    await expect(numeroVetadoNaOrganizacao(admin, ORG, "+5511987651234")).rejects.toThrow(/boom/);
  });

  it("erro na lista de exclusão lança", async () => {
    const { admin } = banco({}, { campaign_suppressions: "boom" });
    await expect(numeroVetadoNaOrganizacao(admin, ORG, "+5511987651234")).rejects.toThrow(/boom/);
  });
});
