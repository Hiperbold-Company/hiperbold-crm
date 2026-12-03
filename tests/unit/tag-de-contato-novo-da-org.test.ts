import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { lerTagDeContatoNovo } from "@/lib/contacts/tag-de-contato-novo";

import { tagDeContatoNovoDaOrg } from "@/lib/schemas/settings";

/**
 * A leitura da tag de contato novo (doc 436) nunca lança e diz "desligada"
 * para tudo que o banco também lê como desligado (migration 1086).
 */
describe("tagDeContatoNovoDaOrg", () => {
  it("devolve a tag normalizada quando a opção está ligada", () => {
    expect(tagDeContatoNovoDaOrg({ crm: { tag_de_contato_novo: " Novo Contato " } })).toBe("novo contato");
  });

  it.each([
    ["settings nulo", null],
    ["settings que não é objeto", "x"],
    ["sem crm", {}],
    ["crm sem a chave", { crm: { internal_contact_tags: ["interno"] } }],
    ["chave vazia", { crm: { tag_de_contato_novo: "   " } }],
    ["chave número", { crm: { tag_de_contato_novo: 7 } }],
    ["chave lista", { crm: { tag_de_contato_novo: ["novocontato"] } }],
    ["crm lista", { crm: ["x"] }],
  ])("%s: desligada, sem lançar", (_caso, settings) => {
    expect(tagDeContatoNovoDaOrg(settings)).toBeNull();
  });
});

/**
 * O leitor do Instagram/Messenger (`upsertSocialContact` não passa por
 * `fn_upsert_wa_contact`): lê a organização pedida e falha ABERTO — erro de
 * leitura é "sem tag", nunca a mensagem do cliente perdida.
 */

function dbCom(resposta: { data: unknown; error: unknown }) {
  const filtros: unknown[][] = [];
  const consulta = {
    select: () => consulta,
    eq: (...args: unknown[]) => {
      filtros.push(args);
      return consulta;
    },
    maybeSingle: async () => resposta,
  };
  return { db: { from: (t: string) => (t === "organizations" ? consulta : null) } as unknown as SupabaseClient, filtros };
}

describe("lerTagDeContatoNovo", () => {
  it("lê a tag da organização pedida, já normalizada", async () => {
    const { db, filtros } = dbCom({ data: { settings: { crm: { tag_de_contato_novo: " Insta Novo " } } }, error: null });
    expect(await lerTagDeContatoNovo(db, "org-a")).toBe("insta novo");
    expect(filtros).toEqual([["id", "org-a"]]);
  });

  it("opção desligada: null", async () => {
    const { db } = dbCom({ data: { settings: {} }, error: null });
    expect(await lerTagDeContatoNovo(db, "org-a")).toBeNull();
  });

  it("erro de leitura: null, sem lançar", async () => {
    const { db } = dbCom({ data: null, error: { code: "57014", message: "timeout" } });
    expect(await lerTagDeContatoNovo(db, "org-a")).toBeNull();
  });
});
