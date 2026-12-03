import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AUDIT_ACTIONS } from "@/lib/audit/actions";
import {
  FRASES_DA_AUDITORIA,
  FRASES_POR_SUFIXO,
  ROTULO_DO_TIPO_DE_ATOR,
  fraseDaAcao,
  tipoDoAtor, ROTULO_DO_RECURSO, rotuloDoRecurso } from "@/lib/audit/frases";
import { DICIONARIO } from "@/lib/i18n/dicionario";

describe("fraseDaAcao", () => {
  it("ação conhecida vira frase legível", () => {
    expect(fraseDaAcao("lead.updated")).toBe("Alterou um negócio");
    expect(fraseDaAcao("lgpd.redact_executed")).toBe("Apagou os dados pessoais de uma pessoa (LGPD)");
  });

  it("ação desconhecida com sufixo genérico cai na frase do verbo", () => {
    expect(fraseDaAcao("coisa_nova.created")).toBe("Criou um registro");
  });

  it("ação desconhecida sem sufixo genérico mostra o código cru, sem inventar", () => {
    expect(fraseDaAcao("xyz.fez_algo_estranho")).toBe("xyz.fez_algo_estranho");
    expect(fraseDaAcao("semponto")).toBe("semponto");
    expect(fraseDaAcao("constructor")).toBe("constructor");
  });

  it("toda ação da tabela existe no vocabulário canônico de auditoria", () => {
    const canon = new Set<string>(AUDIT_ACTIONS);
    const fora = Object.keys(FRASES_DA_AUDITORIA).filter((a) => !canon.has(a) && /\.(created|updated|deleted|archived)$/.test(a) === false);
    expect(fora).toEqual([]);
  });
});

describe("i18n das frases", () => {
  const en = JSON.parse(readFileSync(join(process.cwd(), "lib/i18n/traducoes/en.json"), "utf8")) as Record<string, string>;
  const todas = [
    ...Object.values(FRASES_DA_AUDITORIA),
    ...Object.values(FRASES_POR_SUFIXO),
    ...Object.values(ROTULO_DO_TIPO_DE_ATOR),
    ...Object.values(ROTULO_DO_RECURSO),
  ];

  it("toda frase tem espanhol e inglês", () => {
    const semEs = todas.filter((f) => !DICIONARIO[f]?.es);
    const semEn = todas.filter((f) => !en[f]);
    expect({ semEs, semEn }).toEqual({ semEs: [], semEn: [] });
  });
});

describe("tipoDoAtor", () => {
  it("pessoa: usuário ou suporte da plataforma", () => {
    expect(tipoDoAtor({ actor_user_id: "u1", actor_api_token_id: null })).toBe("pessoa");
    expect(tipoDoAtor({ actor_user_id: null, acting_as_platform_admin: true })).toBe("pessoa");
  });
  it("integração: só a chave de API", () => {
    expect(tipoDoAtor({ actor_user_id: null, actor_api_token_id: "t1" })).toBe("integracao");
  });
  it("sistema: sem ator algum, inclusive quando a coluna do token nem veio", () => {
    expect(tipoDoAtor({ actor_user_id: null, actor_api_token_id: null })).toBe("sistema");
    expect(tipoDoAtor({ actor_user_id: null })).toBe("sistema");
  });
});

describe("rotuloDoRecurso", () => {
  it("nomeia o tipo conhecido e devolve o desconhecido como está", () => {
    expect(rotuloDoRecurso("organization")).toBe("Empresa");
    expect(rotuloDoRecurso("coisa_nova")).toBe("coisa_nova");
    expect(rotuloDoRecurso("constructor")).toBe("constructor");
  });
  it("as ações da plataforma e do novo visual têm frase", () => {
    expect(fraseDaAcao("platform_admin.tenant_viewed")).toBe("Abriu a ficha da empresa");
    expect(fraseDaAcao("tenant.redesign_changed")).toBe("Ligou ou desligou o novo visual da empresa");
  });
});
